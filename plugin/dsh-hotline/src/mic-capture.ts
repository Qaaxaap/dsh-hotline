/**
 * 麦克风采集模块（从 src/asr.ts 的 startRecorder/stopRecorder/handleAudio 抽取）。
 *
 * 职责：getUserMedia 单声道采集、AudioWorklet 优先 / ScriptProcessor 回退、16k 重采样、
 * 固定 64ms 帧输出、归一化电平、设备音轨意外结束通知，以及启动/停止竞态释放。
 * 不包含 ASR 交互状态机（唤醒词、分段、VAD、上传）；这些由新 voice controller 负责。
 *
 * 保留的旧实现边界（均来自真机/审查修复，勿随手改写）：
 *  - 约束固定：channelCount:1、echoCancellation:true、noiseSuppression:false、
 *    autoGainControl:false（AGC/NS 时变非线性会破坏线性回声路径，放 AEC 前会消不净）。
 *  - 启动序号（startSeq）+ 取消标记（stopRequested）在 getUserMedia / resume /
 *    addModule 每个 await 之后复检；旧启动迟到返回时必须释放本启动资源，不能碰新启动。
 *  - addModule reject 不跳过复检：抢占后不得回退 ScriptProcessor 置 active（幽灵开麦）；
 *    catch 只断开本启动创建的 worklet 节点（不能断新启动的节点）。
 *  - abandonStart / stopRecorder 对模块级 stream / audioCtx 做 identity 守卫：旧 stop
 *    的异步 close 迟到不得清掉新启动已装配的上下文。旧 stop 也不等待 close 才关麦。
 *  - 取流之后任何异常（AudioContext 构造、createMediaStreamSource、节点 connect 等）
 *    都释放本启动的流与上下文再重抛（I-6）。
 *  - 非有限样本（NaN/±Inf）在送交 onFrame 前清零；不改调用方传入的原始缓冲。
 *  - 原生 AEC 是否生效由 track.getSettings().echoCancellation 读取并通知；未生效时
 *    保持旧告警文案，提醒外放可能自打断。
 *
 * 与旧实现的差异（新模块的明确契约）：
 *  - onFrame 始终是 16k、frameSamples（默认 1024=64ms）的定长帧。ScriptProcessor 回退
 *    路径（Safari 忽略 AudioContext({sampleRate}) 时为 44.1k/48k）先按旧方式逐回调重采样
 *    到 16k，再攒满 64ms 才输出一帧；stop 时丢弃不足一帧的尾巴。旧 handleAudio 会按
 *    回调大小（48k 下约 21ms）即时处理。
 *  - 节点回调带 identity 守卫，并清空 onmessage/onaudioprocess；旧 stop 后迟到的端口消息
 *    不会再进入共享状态。
 */
import { resampleLinear } from './resample.ts'

// AudioWorklet 源码字符串（build.mjs 经 esbuild define 注入）：运行时转 Blob URL 供 addModule。
declare const __AUDIO_WORKLET__: string

export const MIC_SAMPLE_RATE = 16000
/** 默认帧长：16k 下 1024 样本 = 64ms（与 audio-worklet.ts 输出块一致）。 */
export const MIC_FRAME_SAMPLES = 1024
/** ScriptProcessor 缓冲必须为 2 的幂（已知坑）。 */
export const MIC_BUFFER_SIZE = 1024
/** RMS 映射满格波形的电平（与旧 LEVEL_CEILING 一致）。 */
export const MIC_LEVEL_CEILING = 0.25
/** iOS Safari 恢复 AudioContext 的等待上限（旧实现 3500ms）。 */
export const MIC_RESUME_TIMEOUT_MS = 3500

export type MicCaptureMode = 'worklet' | 'script-processor'

export interface MicCaptureOptions {
  /** 处理后的 16k 定长帧回调（默认 1024 样本 = 64ms，位于 processFrame 之后）。 */
  onFrame?: (frame: Float32Array) => void
  /** 归一化电平 0..1（在 processFrame 之后按 rms / levelCeiling 计算并封顶）。 */
  onLevel?: (level: number) => void
  /**
   * 可选逐帧处理钩子（供 AEC 使用，对应旧 handleAudio 中 echo.process 的位置）：
   * 接收重采样后的 16k 帧，返回等长处理结果。抛错会原样传播。
   */
  processFrame?: (frame: Float32Array) => Float32Array
  /** 原生 AEC 是否真正生效（getUserMedia 后读取 track.getSettings().echoCancellation）。 */
  onAecState?: (on: boolean) => void
  /** 设备音轨意外结束（拔麦/切蓝牙/系统回收权限）；模块随后自动释放采集资源。 */
  onDeviceEnded?: () => void
  /** 告警出口（缺省 console.warn）。 */
  logger?: { warn?: (message: string) => void }
  /** AudioWorklet 源码（测试/注入用）；缺省使用构建注入的 __AUDIO_WORKLET__。 */
  workletSource?: string
  /** 请求 AudioContext 的采样率，默认 16000；实际采样率以 audioCtx.sampleRate 为准。 */
  sampleRate?: number
  /** 每帧样本数，默认 1024（16k 下 64ms）。 */
  frameSamples?: number
  /** ScriptProcessor 缓冲大小（2 的幂），默认 1024。 */
  bufferSize?: number
  /** 电平满格 RMS，默认 0.25。 */
  levelCeiling?: number
  /** AudioContext.resume() 等待上限（ms），默认 3500。 */
  resumeTimeoutMs?: number
}

export interface MicCapture {
  /** 是否正在采集（已拿到流并装配好采集图）。 */
  readonly active: boolean
  /** 是否已 dispose（之后 start() 拒绝）。 */
  readonly disposed: boolean
  /** 当前采集路径；未启动或已停止为 null。 */
  readonly mode: MicCaptureMode | null
  readonly sampleRate: number
  readonly frameSamples: number
  /** 启动采集；已 active 时直接返回。失败会释放已取得的资源后 reject。 */
  start(): Promise<void>
  /** 停止采集并释放流/节点/上下文；可重复调用。 */
  stop(): Promise<void>
  /** 卸载释放：同步关麦/断开节点/发起 close，不等待 close；阻止后续 start。 */
  dispose(): void
}

/** 模块级 worklet Blob URL（旧实现同款单例；源码变化时重建）。 */
let workletBlobUrl: string | null = null
let workletBlobSource: string | null = null

function resolveWorkletSource(option?: string): string {
  if (typeof option === 'string') return option
  return typeof __AUDIO_WORKLET__ !== 'undefined' ? __AUDIO_WORKLET__ : ''
}

function loadWorkletUrl(source: string): string {
  if (workletBlobUrl === null || workletBlobSource !== source) {
    workletBlobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    workletBlobSource = source
  }
  return workletBlobUrl
}

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext

function resolveAudioContext(): AudioContextCtor | undefined {
  const w =
    typeof window !== 'undefined'
      ? (window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor })
      : undefined
  if (w?.AudioContext) return w.AudioContext
  if (w?.webkitAudioContext) return w.webkitAudioContext
  return (globalThis as unknown as { AudioContext?: AudioContextCtor }).AudioContext
}

/** 非有限样本清零并计算 RMS（沿用旧 handleAudio 的统计口径：有限样本平方和 / 全帧长度）。 */
function sanitizeAndRms(data: Float32Array): { frame: Float32Array; rms: number } {
  let sum = 0
  let nonFinite = 0
  for (let i = 0; i < data.length; i++) {
    const v = data[i]
    if (Number.isFinite(v)) sum += v * v
    else nonFinite++
  }
  let rms = Math.sqrt(sum / data.length)
  if (nonFinite > 0) {
    const clean = new Float32Array(data)
    for (let i = 0; i < clean.length; i++) if (!Number.isFinite(clean[i])) clean[i] = 0
    data = clean
    if (!Number.isFinite(rms)) rms = 0
  }
  return { frame: data, rms }
}

export function createMicCapture(options: MicCaptureOptions = {}): MicCapture {
  const sampleRate = options.sampleRate ?? MIC_SAMPLE_RATE
  const frameSamples = Math.max(1, Math.floor(options.frameSamples ?? MIC_FRAME_SAMPLES))
  const bufferSize = options.bufferSize ?? MIC_BUFFER_SIZE
  const levelCeiling =
    typeof options.levelCeiling === 'number' && Number.isFinite(options.levelCeiling) && options.levelCeiling > 0
      ? options.levelCeiling
      : MIC_LEVEL_CEILING
  const resumeTimeoutMs = options.resumeTimeoutMs ?? MIC_RESUME_TIMEOUT_MS
  const workletSource = resolveWorkletSource(options.workletSource)

  let audioCtx: AudioContext | null = null
  let stream: MediaStream | null = null
  let processor: ScriptProcessorNode | null = null
  let workletNode: AudioWorkletNode | null = null
  let active = false
  let disposed = false
  /** 取消请求（Fix8：授权返回时若已被 stop 抢占则释放，防无人能停的常开泄漏）。 */
  let stopRequested = false
  /** 启动序号（防授权/异步窗口内快速 start→stop→start 双路开麦：旧启动因序号落后而放弃）。 */
  let startSeq = 0
  let mode: MicCaptureMode | null = null
  /** 16k 定长帧攒帧缓冲。 */
  const pcmBuf = new Float32Array(frameSamples)
  let pcmLen = 0

  const safeWarn = (message: string): void => {
    try {
      const warn = options.logger?.warn ?? console.warn
      warn(message)
    } catch {
      // 告警失败不影响采集
    }
  }

  /**
   * 逐帧处理：processFrame（AEC）→ 非有限清理/RMS → 电平 → onFrame。
   * 与旧 handleAudio 的「AEC 后算 rms/电平/上行」顺序一致。
   */
  const handleFrame = (frame: Float32Array): void => {
    let data = frame
    if (options.processFrame) data = options.processFrame(frame)
    if (data.length === 0) return
    const measured = sanitizeAndRms(data)
    data = measured.frame
    const level = Math.min(1, measured.rms / levelCeiling)
    try {
      options.onLevel?.(level)
    } catch {
      // 与旧 levelListeners 隔离：单个监听异常不打断采集
    }
    options.onFrame?.(data)
  }

  /** 把重采样后的 16k 样本攒成定长帧；不足一帧的尾巴留待下一块或停止时丢弃。 */
  const push16k = (data: Float32Array): void => {
    let offset = 0
    while (offset < data.length) {
      if (!active) {
        pcmLen = 0
        return
      }
      const take = Math.min(frameSamples - pcmLen, data.length - offset)
      pcmBuf.set(data.subarray(offset, offset + take), pcmLen)
      pcmLen += take
      offset += take
      if (pcmLen === frameSamples) {
        const out = pcmBuf.slice(0, frameSamples)
        pcmLen = 0
        handleFrame(out)
      }
    }
  }

  /** 原始采集块 → 16k（必要时重采样）→ 定长帧。 */
  const handleChunk = (raw: unknown, rate: number): void => {
    if (!active) return
    if (!(raw instanceof Float32Array) || raw.length === 0) return
    const data = rate !== sampleRate ? resampleLinear(raw, rate, sampleRate) : raw
    if (data.length === 0) return
    push16k(data)
  }

  /**
   * 释放本启动独有的麦克风与 AudioContext（I2 identity 守卫）：
   * 只有模块级引用仍指向本启动对象才清空，防旧续体误伤新启动已装配的流/上下文。
   */
  const abandonStart = async (myStream: MediaStream, myCtx: AudioContext | null): Promise<void> => {
    // 只释放仍属于本启动的资源：stop()/dispose() 可能已先行关麦/关上下文并置空，
    // 这里再做一次 stop/close 会造成重复释放（真机可能触发麦克风指示灯/关闭竞态）。
    if (stream === myStream) {
      try {
        myStream.getTracks().forEach((t) => {
          t.onended = null
          t.stop()
        })
      } catch {
        // ignore
      }
      stream = null
    }
    if (!myCtx) return
    if (audioCtx !== myCtx) return
    try {
      await myCtx.close()
    } catch {
      // ignore
    }
    if (audioCtx === myCtx) {
      audioCtx = null
      mode = null
    }
  }

  /** I-6：取流之后任何异常都要释放本启动取得的麦克风与 ctx 再重抛。 */
  const startRecorder = async (): Promise<void> => {
    const owned: { stream?: MediaStream; ctx?: AudioContext } = {}
    try {
      await startRecorderInner(owned)
    } catch (error) {
      if (owned.stream) await abandonStart(owned.stream, owned.ctx ?? null)
      throw error
    }
  }

  const startRecorderInner = async (owned: { stream?: MediaStream; ctx?: AudioContext }): Promise<void> => {
    // 捕获本启动序号：getUserMedia 异步授权返回期间若发生 stop→start（或再次 start），
    // startSeq 被推进，据此放弃本启动（不能用模块级最新序号比较）。
    const mySeq = startSeq
    const myStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        // AGC/NS 是时变非线性，会破坏线性回声路径（WebRTC/Speex 均把增益放 AEC 之后）；
        // 关闭后原生 AEC 与自研 AEC 的输入才线性。
        noiseSuppression: false,
        autoGainControl: false,
      },
    })
    // Fix8：授权返回时若已被 stop 抢占（stopRequested）或已被更新的启动取代
    // （序号落后 → 双路开麦防呆）则立即释放本启动的麦克风（不能只看 active）。
    owned.stream = myStream
    if (stopRequested || mySeq !== startSeq) {
      myStream.getTracks().forEach((t) => t.stop())
      return
    }
    stream = myStream
    // I4：监听音轨意外中断（拔麦/切蓝牙/系统回收权限），避免永久卡在收音无提示。
    const primaryTrack = myStream.getAudioTracks()[0]
    if (primaryTrack) {
      primaryTrack.onended = () => {
        if (stream !== myStream || !active) return
        active = false
        try {
          options.onDeviceEnded?.()
        } catch {
          // 通知异常不阻塞释放
        }
        void stopRecorder()
      }
    }
    // A1：验证浏览器原生 AEC 是否真正生效。track.getSettings() 是唯一可见信号；
    // false 时外放回声几乎必然漏进 → 自打断。
    const aecOn = primaryTrack?.getSettings?.().echoCancellation === true
    if (!aecOn) {
      safeWarn(
        '[dsh-hotline] native browser echoCancellation is not in effect (speakers may self-interrupt); use headphones or manual barge-in',
      )
    }
    try {
      options.onAecState?.(aecOn)
    } catch {
      // 监听异常不打断启动（与旧 level/error 监听隔离口径一致）
    }
    const AC = resolveAudioContext()
    if (!AC) throw new Error('AudioContext is not available')
    const myCtx = new AC({ sampleRate })
    owned.ctx = myCtx
    audioCtx = myCtx
    // iOS Safari：非手势栈创建的上下文初始为 suspended，不恢复则 onaudioprocess
    // 永不触发——在 getUserMedia 手势栈内尝试恢复，带超时防挂死。
    try {
      const resumeP = myCtx.resume?.()
      if (resumeP) {
        let resumeTimer: ReturnType<typeof setTimeout> | null = null
        await Promise.race([
          resumeP,
          new Promise<void>((resolve) => {
            resumeTimer = setTimeout(resolve, resumeTimeoutMs)
          }),
        ]).finally(() => {
          if (resumeTimer) clearTimeout(resumeTimer)
        })
      }
    } catch {
      // 恢复失败不阻塞（部分场景仍可用；状态条会提示收音异常）
    }
    // I2：resume await 后复检抢占。stop() 落入 resume/addModule 异步窗口时，
    // 不能等续体自然走到 active=true。
    if (stopRequested || mySeq !== startSeq) {
      await abandonStart(myStream, myCtx)
      return
    }
    // 浏览器可能忽略 sampleRate 选项（Safari 等）：记录真实采样率供重采样。
    const myRate =
      typeof myCtx.sampleRate === 'number' && Number.isFinite(myCtx.sampleRate) && myCtx.sampleRate > 0
        ? myCtx.sampleRate
        : sampleRate
    const source = myCtx.createMediaStreamSource(myStream)
    // 优先 AudioWorklet（专用音频线程，摆脱 ScriptProcessor 主线程卡顿/glitch）；
    // 不支持或 addModule 失败时回退 ScriptProcessor（跨浏览器兜底，行为与旧版一致）。
    if (myCtx.audioWorklet) {
      // Important-3（R2）：节点先存局部、connect 成功后才赋模块级——catch 回退只断
      // 本启动创建的节点，不能断新启动已装配的节点。
      let myNode: AudioWorkletNode | null = null
      try {
        const url = loadWorkletUrl(workletSource)
        await myCtx.audioWorklet.addModule(url)
        // I2：addModule await 后同样复检（Safari/慢宿主上 addModule 可达数百 ms）。
        if (stopRequested || mySeq !== startSeq) {
          await abandonStart(myStream, myCtx)
          return
        }
        const node = new AudioWorkletNode(myCtx, 'voice-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        })
        myNode = node
        node.port.onmessage = (e: MessageEvent<Float32Array>) => {
          // identity 守卫：旧启动/已停止节点的迟到消息不得进入当前采集。
          if (!active || workletNode !== node) return
          // worklet 已重采样到 16k（audio-worklet.ts），无需再次重采样。
          handleChunk(e.data, sampleRate)
        }
        source.connect(node)
        node.connect(myCtx.destination) // 保持图活跃；worklet 不写输出 = 静音，无反馈
        workletNode = node // connect 成功后才赋模块级（失败也不留半装配节点）
        mode = 'worklet'
        active = true
        return
      } catch {
        if (myNode) {
          try {
            myNode.port.onmessage = null
          } catch {
            // ignore
          }
          try {
            myNode.disconnect() // 只断本启动创建的节点
          } catch {
            // ignore
          }
        }
        // Important-3（R2）：addModule reject 会跳过上方 await 后的复检——在回退
        // ScriptProcessor 之前补同一复检；否则抢占/停止已发生（ctx 已被关）时，
        // 旧启动仍会走回退路径置 active=true。
        if (stopRequested || mySeq !== startSeq) {
          await abandonStart(myStream, myCtx)
          return
        }
      }
    }
    const myProcessor = myCtx.createScriptProcessor(bufferSize, 1, 1)
    myProcessor.onaudioprocess = (e: AudioProcessingEvent) => {
      if (!active || processor !== myProcessor) return
      handleChunk(new Float32Array(e.inputBuffer.getChannelData(0)), myRate)
    }
    processor = myProcessor
    source.connect(myProcessor)
    myProcessor.connect(myCtx.destination)
    mode = 'script-processor'
    active = true
  }

  /**
   * 停止收尾：同步断开节点、停止全部音轨并置空模块级引用，再等待 close。
   * 观察项 2（Issue #15 批 8）：只清「仍属于本次收尾」的 audioCtx——stop 的 await 期间
   * 新 start() 可能已装配新上下文，旧收尾不得把它置空（否则新 ctx 永无人 close）。
   */
  const stopRecorder = async (): Promise<void> => {
    const myCtx = audioCtx
    pcmLen = 0
    const proc = processor
    processor = null
    if (proc) {
      try {
        proc.onaudioprocess = null
      } catch {
        // ignore
      }
      try {
        proc.disconnect()
      } catch {
        // ignore
      }
    }
    const node = workletNode
    workletNode = null
    if (node) {
      try {
        node.port.onmessage = null
      } catch {
        // ignore
      }
      try {
        node.disconnect()
      } catch {
        // ignore
      }
    }
    const s = stream
    stream = null
    if (s) {
      try {
        s.getTracks().forEach((t) => {
          t.onended = null
          t.stop()
        })
      } catch {
        // ignore
      }
    }
    mode = null
    try {
      await myCtx?.close()
    } catch {
      // ignore
    }
    // identity 守卫：仅当模块级引用仍属于本次收尾才重置（新启动已接管时不动它的 ctx）。
    if (audioCtx === myCtx) {
      audioCtx = null
    }
  }

  return {
    get active() {
      return active
    },
    get disposed() {
      return disposed
    },
    get mode() {
      return mode
    },
    sampleRate,
    frameSamples,
    async start() {
      if (disposed) throw new Error('mic capture has been disposed')
      if (active) return
      stopRequested = false // Fix8：新一次启动清除取消标记
      startSeq++ // 防双路开麦：推进启动序号
      mode = null
      pcmLen = 0
      await startRecorder()
    },
    async stop() {
      // Fix8：即使 active=false（授权挂起中被抢占）也要标记取消，让授权返回后释放。
      stopRequested = true
      // I2：递增启动序号作废在途启动（stop 落入 resume/addModule 异步窗口也能放弃）。
      startSeq++
      // 根治 403：stop 立即置 active=false，阻止在停采完成前继续产出帧。
      const wasActive = active
      active = false
      // 启动尚未 active 但已取到流/上下文时，也要立即释放，不能等 resume/addModule 返回。
      if (!wasActive && !stream && !audioCtx) return
      await stopRecorder()
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopRequested = true
      startSeq++
      active = false
      pcmLen = 0
      const proc = processor
      processor = null
      if (proc) {
        try {
          proc.onaudioprocess = null
        } catch {
          // ignore
        }
        try {
          proc.disconnect()
        } catch {
          // ignore
        }
      }
      const node = workletNode
      workletNode = null
      if (node) {
        try {
          node.port.onmessage = null
        } catch {
          // ignore
        }
        try {
          node.disconnect()
        } catch {
          // ignore
        }
      }
      const s = stream
      stream = null
      if (s) {
        try {
          s.getTracks().forEach((t) => {
            t.onended = null
            t.stop()
          })
        } catch {
          // ignore
        }
      }
      mode = null
      const myCtx = audioCtx
      if (audioCtx === myCtx) audioCtx = null
      if (myCtx) {
        try {
          void myCtx.close().catch(() => {})
        } catch {
          // ignore
        }
      }
    },
  }
}
