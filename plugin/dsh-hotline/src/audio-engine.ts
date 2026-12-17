/**
 * 客户端音频播放引擎（从 client.tsx 拆出）。
 *
 * 负责 TTS 整句帧的播放队列：Web Audio 解码调度、AudioContext 生命周期与挂起恢复、
 * <audio> 降级与卡死兜底、播报电平分析。不依赖 React 或 VoiceUiState：UI 写入经
 * AudioUiSink 注入，调试日志经 AudioDebugLog 注入，遥测开关与 playing 降沿等
 * 判定逻辑仍留在 client.tsx。
 */
import { fixtureRecorder } from './fixture-recorder.ts'

/** 播放引擎的整句帧（客户端按句拼帧后的产物；P1-2 Web Audio 队列的输入）。 */
export interface PlayFrame {
  sessionId: string
  seq: number
  /** 剥离 markdown 后的句子文本（实时字幕）。 */
  text: string
  /** 整句音频字节（MP3 或 WAV；自有 ArrayBuffer 缓冲，可直接入 Blob）。 */
  audio: Uint8Array<ArrayBuffer>
  /** 音频 MIME（audio/mpeg = Edge；audio/wav = 本地 VITS/Kokoro；降级 <audio> 路径用）。 */
  mime?: string
}

/** 播放引擎写入 UI 的字段子集（与 client.tsx 的 VoiceUiState 对应字段结构兼容）。 */
export interface AudioUiPatch {
  playing?: boolean
  playingCaption?: string | null
  ttsNotice?: string | null
}

/** UI 状态写入出口（client.tsx 注入共享 setUi：playing 降沿与字幕驻留由它统一记录）。 */
export type AudioUiSink = (patch: AudioUiPatch) => void

/** 调试日志出口（client.tsx 注入 debugLog，遥测开关只在 client 判定）。 */
export type AudioDebugLog = (event: string, fields?: Record<string, unknown>) => void

/** 播放引擎对外接口。 */
export interface AudioEngine {
  push(frame: PlayFrame): void
  skip(): void
  /** 手势栈内预热 AudioContext（Safari 非手势栈新建会 suspended 静默）。 */
  warm(): void
  /** P3-3：恢复 TTS 增益（≥30ms 斜坡，无爆音；打断后调用）。 */
  unduck(): void
  /** 当前播放电平 0..1（输出侧 AnalyserNode 的 RMS；麦克风按钮「朗读中」动画用）。 */
  level(): number
  /** I-4：复位 <audio> 降级粘滞（enter/exit/SSE open 调用）。 */
  resetFallback(): void
  /** Issue #78：停掉 AudioContext 挂起兜底重试（skip/dispose 时调用）。 */
  stopResumeWatchdog(): void
  /** Issue #78：页面恢复可见/需要时，若上下文非 running 且有在途源，主动恢复并武装看门狗。 */
  recoverIfSuspended(): void
  /** 释放音频引擎持有的全部资源：在播源、定时器、statechange 监听与 AudioContext（dispose 调用）。 */
  close(): void
}

/**
 * 播放引擎（P1-2 Web Audio 队列）：句级 decodeAudioData → AudioBufferSourceNode
 * 以 start(max(now+lead, 上一句结束)) 链式调度（音频线程精度，句间缝隙 ≤50ms）；
 * GainNode 预留 ducking 挂点（P3 打断强化用）；decodeAudioData 失败（如极端帧/老
 * Safari）整段降级 <audio> 元素，保顺序播放。P1-5 起播埋点 = 首次调度发声时刻。
 *
 * setUi 必须传 client.tsx 的共享 setUi（playing 降沿由它记录），不能用裸闭包；
 * onPlaybackRef 把播放 PCM 与调度墙钟回传 AEC 参考池；onAllPlayed 在队列播空时
 * 清空参考池；log 缺省静默。
 */
export function createAudioEngine(
  setUi: AudioUiSink,
  onPlayed?: () => void,
  onPlaybackRef?: (pcm: Float32Array, sampleRate: number, startWallMs: number) => void,
  /** Fix：全队列播完回调（参考池据此清空，防旧回合参考漂移）。 */
  onAllPlayed?: () => void,
  /** 调试日志出口（client 注入 debugLog；缺省静默）。 */
  log?: AudioDebugLog,
): AudioEngine {
  // --- 待播放：串行解码，decode 完成即调度（句序天然保持）。 ---
  const pending: PlayFrame[] = []
  // <audio> 降级路径（decodeAudioData 失败后整段使用，逻辑与原引擎一致）。
  const fallbackAudio = new Audio()
  let fallback = false
  /** I-4：连续 decodeAudioData 失败次数。单句失败只对该句一次性降级；连续 2 次才粘滞 fallback。 */
  let decodeFailStreak = 0
  /** I-4：一次性降级的 <audio> 正在播本句——期间 drainPending 不得并发起 Web Audio（防双声）。 */
  let fallbackBusy = false
  /** I16：记录当前降级 ObjectURL 与代际号，确保 skip()/onerror/play 失败无泄漏且 AbortError 不重入。 */
  let activeFallbackUrl: string | null = null
  let fallbackGen = 0
  const revokeFallbackUrl = (): void => {
    if (activeFallbackUrl) {
      URL.revokeObjectURL(activeFallbackUrl)
      activeFallbackUrl = null
    }
  }
  let ctx: AudioContext | null = null
  /** 已释放：close() 后再来的异步回调（decode 失败、音频元素事件）不得重建/重播。 */
  let closed = false
  /** 保存 statechange 监听函数引用，close() 时按引用摘除（匿名函数无法移除）。 */
  let stateChangeHandler: (() => void) | null = null
  let duckGain: GainNode | null = null
  let analyser: AnalyserNode | null = null
  let levelBuf: Float32Array<ArrayBuffer> | null = null
  /** 上一句的调度结束时刻（context.currentTime 对齐；无缝衔接基准）。 */
  let nextEndAt = 0
  /** 当前已 start 的源（skip 时全部 stop）。 */
  const activeSrcs = new Set<AudioBufferSourceNode>()
  let decoding = false
  /** 字幕队列：随真实起播推进（多句连播时字幕不能领先音频一整句）。 */
  const captionQueue: string[] = []

  const warm = (): void => {
    if (closed) return
    if (ctx) {
      void ctx.resume?.()
      return
    }
    try {
      const AC: typeof AudioContext =
        window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      ctx = new AC()
      duckGain = ctx.createGain()
      duckGain.gain.value = 1 // P3 ducking 挂点：打断时降增益、恢复斜坡
      // 电平分析是纯装饰（按钮光圈）：建不出来就直连输出，绝不拖垮播放。
      try {
        analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        duckGain.connect(analyser)
        analyser.connect(ctx.destination)
      } catch {
        analyser = null
        duckGain.connect(ctx.destination)
      }
      // Issue #78 补强：挂起可能发生在「调度完成之后」（设备休眠/独占切换），此时没有
      // 新帧来触发 push→warm。监听 statechange，一旦落回非 running 且有在途源就武装看门狗。
      try {
        stateChangeHandler = () => {
          if (ctx && ctx.state !== 'running' && (activeSrcs.size > 0 || pending.length > 0)) armResumeWatchdog()
        }
        ctx.addEventListener?.('statechange', stateChangeHandler)
      } catch {
        // 老浏览器/无事件支持：忽略（warm 路径仍覆盖「调度时已挂起」）
        stateChangeHandler = null
      }
      void ctx.resume?.()
    } catch {
      // warm 中途失败：已注册的 statechange 监听也要摘除，避免半装配的上下文留下闭包。
      if (ctx && stateChangeHandler) {
        try {
          ctx.removeEventListener?.('statechange', stateChangeHandler)
        } catch {
          // ignore
        }
      }
      stateChangeHandler = null
      ctx = null // warm 失败：后续整段走 <audio> 降级
    }
  }

  /**
   * AudioContext 挂起兜底（Issue #78「下一轮才念」的可解释机制之一）。
   *
   * 浏览器/系统（Windows 音频设备休眠、独占设备切换、标签页策略）会把上下文挂起。
   * 正常路径由每次 `push()` 的 `warm()` 恢复；但**最后一句**后面不再有帧，
   * 若挂起恰好发生在「已调度、尚未走动」的窗口，该句会静默停在原地，直到下一轮
   * 第一个帧才被 resume 补响——真机表现为「最后一句不播，下一轮开头才响」。
   * 这里在有声源在途且上下文非 running 时做有限次 resume 重试（≤5s），不改变正常路径。
   */
  let resumeWatchdog: ReturnType<typeof setInterval> | null = null
  const armResumeWatchdog = (): void => {
    if (closed || !ctx || ctx.state === 'running' || resumeWatchdog !== null) return
    const startedAt = Date.now()
    resumeWatchdog = setInterval(() => {
      if (!ctx || ctx.state === 'running' || Date.now() - startedAt > 5000) {
        if (resumeWatchdog !== null) clearInterval(resumeWatchdog)
        resumeWatchdog = null
        return
      }
      void ctx.resume?.()
    }, 200)
  }

  /** 降级播放卡死兜底：单句等待上限（有元数据取时长+宽限，否则用固定上限）。 */
  let fallbackGuardTimer: ReturnType<typeof setTimeout> | null = null
  const clearFallbackGuard = (): void => {
    if (fallbackGuardTimer !== null) {
      clearTimeout(fallbackGuardTimer)
      fallbackGuardTimer = null
    }
  }
  const armFallbackStallGuard = (myGen: number, advance: () => void): void => {
    clearFallbackGuard()
    const dur = Number.isFinite(fallbackAudio.duration) && fallbackAudio.duration > 0 ? fallbackAudio.duration : 0
    const waitMs = Math.min(30000, Math.round((dur > 0 ? dur * 1000 : 8000) + 3000))
    fallbackGuardTimer = setTimeout(() => {
      fallbackGuardTimer = null
      if (myGen !== fallbackGen || !fallbackBusy) return
      // 只在仍停在同一句（未 ended/未 error）时推进；推进走与 onended 相同的 next() 语义。
      try {
        fallbackAudio.pause()
      } catch {
        // 忽略：暂停失败不影响推进
      }
      log?.('tts-fallback-stall', { dur, waitMs })
      advance()
    }, waitMs)
  }

  const playFallback = (): void => {
    if (closed) return
    const frame = pending.shift() ?? null
    if (!frame) {
      revokeFallbackUrl()
      fallbackBusy = false
      setUi({ playing: false, playingCaption: null })
      onAllPlayed?.()
      return
    }
    fallbackBusy = true
    const myGen = ++fallbackGen
    revokeFallbackUrl()
    // B7：沿用宿主校验通过的 audio/* MIME（WAV / MP3 / Ogg / FLAC / AAC），未知回退 audio/mpeg。
    const blobMime =
      typeof frame.mime === 'string' && frame.mime.toLowerCase().startsWith('audio/')
        ? frame.mime
        : 'audio/mpeg'
    const url = URL.createObjectURL(new Blob([frame.audio], { type: blobMime }))
    activeFallbackUrl = url
    fallbackAudio.src = url
    // I-4 + I16：非粘滞降级只负责这一句——播完释放 URL 并回调 onAllPlayed，有待播帧则回到 Web Audio 路径。
    const next = (): void => {
      if (myGen !== fallbackGen) return
      clearFallbackGuard()
      revokeFallbackUrl()
      fallbackBusy = false
      if (!fallback && ctx) {
        if (pending.length > 0) drainPending()
        else {
          setUi({ playing: false, playingCaption: null })
          onAllPlayed?.()
        }
      } else playFallback()
    }
    fallbackAudio.onended = next
    fallbackAudio.onerror = next
    fallbackAudio.onplaying = () => {
      try {
        onPlayed?.()
      } catch {
        // 埋点失败不影响播放
      }
      // AEC 参考完整性：降级 <audio> 播放也喂参考池（尽力解码，失败则依赖浏览器原生 AEC）。
      // 缺此路时外放/半开放耳机的 TTS 会被麦克风采到 → 回声被识别成新语音（复述回环）。
      try {
        if (ctx && frame.audio.length) {
          void ctx
            .decodeAudioData(frame.audio.buffer.slice(0))
            .then((buf) => {
              onPlaybackRef?.(buf.getChannelData(0), buf.sampleRate, performance.now())
            })
            .catch(() => {})
        }
      } catch {
        // 忽略：无 ctx（全面降级）时由浏览器原生 echoCancellation 兜底
      }
    }
    setUi({ playing: true, playingCaption: frame.text, ttsNotice: null })
    fixtureRecorder.mark('tts-sentence', frame.text)
    // Issue #78 审计补强：<audio> 元素在某些环境（媒体解码器挂死、系统音频服务卡住）
    // 既不派发 ended 也不派发 error —— fallbackBusy 永久为真，pending 从此不再推进，
    // 真机表现为「某一轮之后朗读再也不响」。按元数据时长 + 宽限推进一次，避免永久卡死。
    armFallbackStallGuard(myGen, next)
    void fallbackAudio.play().catch((err) => {
      // I16：skip() 触发的 AbortError 或过期代际不得重入 playFallback；真失败走 next() 释放 URL 再继续。
      if (myGen !== fallbackGen || (err as { name?: string })?.name === 'AbortError') return
      next()
    })
  }

  /** 解码串行队列：保持句序，decode 完成即无缝调度（音频线程精度）。 */
  const drainPending = (): void => {
    if (decoding || fallbackBusy || !ctx || !duckGain || pending.length === 0) return
    decoding = true
    void (async () => {
      try {
        while (pending.length > 0) {
          const frame = pending[0]
          // decodeAudioData 会 transfer 掉传入 buffer；传拷贝以保留原字节供降级路径用。
          const buf = await ctx!.decodeAudioData(frame.audio.buffer.slice(0))
          decodeFailStreak = 0
          // skip/打断防护（Q2 真静音）：解码期间框架被清空则放弃播放。
          if (pending.length === 0 || pending[0] !== frame) return
          pending.shift()
          const t0 = ctx!.currentTime
          const at = Math.max(t0 + 0.02, nextEndAt)
          const src = ctx!.createBufferSource()
          src.buffer = buf
          src.connect(duckGain!)
          activeSrcs.add(src)
          src.onended = () => {
            activeSrcs.delete(src)
            // 字幕随真实起播推进：本句播完才切下一句（调度时刻不写，否则领先一整句）。
            captionQueue.shift()
            // 全队列播完才收门面状态（以在播源数为准：多句连播时 pending 会先空）。
            if (activeSrcs.size === 0 && pending.length === 0) {
              setUi({ playing: false, playingCaption: null })
              onAllPlayed?.()
            } else if (captionQueue.length > 0) {
              setUi({ playingCaption: captionQueue[0] })
            }
          }
          src.start(at)
          nextEndAt = at + buf.duration
          armResumeWatchdog()
          // P3-2：把播放 PCM（decodeAudioData 输出的 buffer 采样率）+ 调度墙钟
          // 回传给回声参考池（采集侧经 windowAt 对齐取参考，前导 ECHO_DELAY_MS）。
          try {
            // L2：参考时间戳补 AudioContext outputLatency——声音实际出 DAC 在 at+outputLatency，
            // 之前只记 at 导致参考比回声早一拍（delay 估计常失败 → 0）。确定性对齐，
            // 不依赖混合信号上的互相关。
            const outLat = ctx!.outputLatency ?? 0
            const wallMs = performance.now() + (at + outLat - ctx!.currentTime) * 1000
            onPlaybackRef?.(buf.getChannelData(0), buf.sampleRate, wallMs)
          } catch {
            // 参考捕获失败不影响播放
          }
          // P1-5：真实起播（Web Audio 调度瞬间即发声；取调度时刻近似）。
          try {
            onPlayed?.()
          } catch {
            // 埋点失败不影响播放
          }
          // 字幕按真实起播推进：这里只登记（切句在 onended 里做），否则多句连播领先一整句。
          captionQueue.push(frame.text)
          setUi({ playing: true, playingCaption: captionQueue[0], ttsNotice: null })
          // fixture 录制：主路径（Web Audio）的句边界。此前只接了 <audio> 降级路径，
          // 实测两次真机录制的 tts-sentence 标注全为空——就是漏在这里。
          fixtureRecorder.mark('tts-sentence', frame.text)
        }
      } catch {
        // 解码失败：先摘除 onended 再停掉 Web Audio 在途源（防迟到 onended 误清 UI/captionQueue），整段降级（保句序）。
        for (const src of activeSrcs) {
          src.onended = null
          try {
            src.stop()
          } catch {
            // ignore
          }
        }
        activeSrcs.clear()
        captionQueue.length = 0
        // I-4：按句一次性重试——首次失败仅本句走 <audio>，连续失败 2 次才粘滞。
        if (++decodeFailStreak >= 2) fallback = true
        playFallback()
      } finally {
        decoding = false
        // I16：decode 期间若发生 skip()+push(f2) 使循环提前 return，退出后立刻续拉待播新帧避免滞留。
        if (pending.length > 0 && !fallbackBusy && !fallback && ctx) drainPending()
      }
    })()
  }

  return {
    push(frame) {
      if (closed) return
      // C3 静默播放根治：浏览器会在后台标签页/长时间静音后挂起 AudioContext——此时播放
      // 被正常调度但**无声**（UI 仍显示「朗读中」、字幕照走），真机表现为「AI 回复偶尔
      // 不朗读」。每次入队先尝试 resume（用户已与页面交互过，粘性激活下可即时生效）。
      warm()
      if (fallback || !ctx) {
        pending.push(frame)
        // 已在播则等 onended/onerror 链续播（与原引擎 paused 守卫同语义）。
        if (fallbackAudio.paused && !fallbackBusy) playFallback()
        return
      }
      pending.push(frame)
      drainPending()
    },
    skip() {
      pending.length = 0
      fallbackGen++
      clearFallbackGuard()
      fallbackBusy = false
      revokeFallbackUrl()
      nextEndAt = 0 // P1-2/I1：打断后清调度基准，下句从 now 起播（防空窗）
      fallbackAudio.onended = null
      fallbackAudio.onerror = null
      fallbackAudio.onplaying = null
      fallbackAudio.pause()
      for (const src of activeSrcs) {
        src.onended = null
        try {
          src.stop()
        } catch {
          // ignore
        }
      }
      activeSrcs.clear()
      captionQueue.length = 0
      setUi({ playing: false, playingCaption: null })
    },
    warm,
    /** Issue #78：停掉挂起兜底重试（skip/dispose 时调用，避免卸载后仍在 resume）。 */
    stopResumeWatchdog() {
      if (resumeWatchdog !== null) {
        clearInterval(resumeWatchdog)
        resumeWatchdog = null
      }
    },
    /** Issue #78：上下文被挂起且有在途音频时主动恢复（可见性恢复等时机调用）。 */
    recoverIfSuspended() {
      if (closed) return
      if (ctx && ctx.state !== 'running' && (activeSrcs.size > 0 || pending.length > 0)) {
        void ctx.resume?.()
        armResumeWatchdog()
      }
    },
    close() {
      if (closed) return
      closed = true
      if (resumeWatchdog !== null) {
        clearInterval(resumeWatchdog)
        resumeWatchdog = null
      }
      clearFallbackGuard()
      fallbackGen++
      fallbackBusy = false
      pending.length = 0
      captionQueue.length = 0
      for (const src of activeSrcs) {
        src.onended = null
        try {
          src.stop()
        } catch {
          // ignore
        }
      }
      activeSrcs.clear()
      revokeFallbackUrl()
      try {
        fallbackAudio.pause()
      } catch {
        // ignore
      }
      fallbackAudio.onended = null
      fallbackAudio.onerror = null
      fallbackAudio.onplaying = null
      const closingCtx = ctx
      const handler = stateChangeHandler
      stateChangeHandler = null
      ctx = null
      duckGain = null
      analyser = null
      levelBuf = null
      nextEndAt = 0
      if (closingCtx) {
        if (handler) {
          try {
            closingCtx.removeEventListener?.('statechange', handler)
          } catch {
            // ignore
          }
        }
        try {
          void closingCtx.close?.()?.catch?.(() => undefined)
        } catch {
          // ignore
        }
      }
    },
    resetFallback() {
      fallback = false
      decodeFailStreak = 0
    },
    unduck() {
      if (!ctx || !duckGain) return
      const now = ctx.currentTime
      duckGain.gain.cancelScheduledValues(now)
      duckGain.gain.setTargetAtTime(1, now, 0.035) // ≥30ms 斜坡恢复，无爆音
    },
    level() {
      if (!analyser) return 0
      if (!levelBuf || levelBuf.length !== analyser.fftSize) levelBuf = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(levelBuf)
      let sum = 0
      for (const v of levelBuf) sum += v * v
      return Math.min(1, Math.sqrt(sum / levelBuf.length) / 0.2)
    },
  }
}
