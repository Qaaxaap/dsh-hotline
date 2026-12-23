/**
 * 监听管线的 Silero VAD：复用现有 `csukuangfj/vad` 模型与 `ensureModelFile` 下载器。
 *
 * 端点 VAD（threshold 0.5）决定语音起止；检测 VAD（threshold 0.35）只用于向客户端
 * 回报帧级 isSpeech，驱动开口打断（与旧 ASR 检测通道的阈值口径一致）。
 * 模型只在开始监听时懒下载；下载失败不阻塞按键说话（PTT）和其余功能。
 */
import sherpa_onnx from 'sherpa-onnx'
import { join } from 'node:path'
import { ensureModelFile, type ModelFileSpec } from './models.ts'

export const VAD_REPO = 'csukuangfj/vad'
export const VAD_FILE_SPEC: ModelFileSpec = {
  file: 'silero_vad.onnx',
  sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
}

interface SherpaVad {
  acceptWaveform(samples: Float32Array): void
  isDetected(): boolean
  isEmpty(): boolean
  front(): { samples: Float32Array; start: number }
  pop(): void
  clear(): void
  free(): void
}

const { createVad } = sherpa_onnx as unknown as {
  createVad(config: Record<string, unknown>): SherpaVad
}

function newVad(path: string, threshold: number, minSilenceDuration: number): SherpaVad {
  return createVad({
    sileroVad: {
      model: path,
      threshold,
      minSilenceDuration,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 30,
      windowSize: 512,
    },
    sampleRate: 16000,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
    bufferSizeInSeconds: 30,
  })
}

export interface ListenerVadOptions {
  cacheDir: string
  modelHost: () => string
  allowCustomHost: boolean
  broadcast: (event: string, payload: unknown) => void
  ensureModel?: (opts: {
    cacheDir: string
    modelHost: () => string
    allowCustomHost: boolean
    broadcast: (event: string, payload: unknown) => void
    signal: AbortSignal
  }) => Promise<string | null>
}

export interface ListenerVad {
  /** 确保模型已下载；失败返回 null（会短暂退避，避免每帧重试下载）。 */
  ensure(): Promise<boolean>
  /** 喂一帧 16k f32 PCM；返回帧级语音检测结果（端点 VAD 与检测 VAD 的或）。 */
  feed(samples: Float32Array): { endpointSpeech: boolean; detectSpeech: boolean }
  /** 重置两个 VAD 的流状态（新段/打断后按需调用）。 */
  reset(): void
  ready(): boolean
  /** 模型下载/解析的最近错误（诊断用，不下发原文）。 */
  error(): string | null
  setEndpointParams(threshold: number, silenceSeconds: number): void
  dispose(): void
  /** 手动重试：清除失败退避并重新 ensure（`/models/retry {kind:'vad'}` 用）。 */
  retry(): Promise<boolean>
}

export function createListenerVad(options: ListenerVadOptions): ListenerVad {
  let loading: Promise<boolean> | null = null
  let modelPath: string | null = null
  let failAt = 0
  let lastError: string | null = null
  let disposed = false
  let downloadAbort: AbortController | null = null
  let endpointVad: SherpaVad | null = null
  let detectVad: SherpaVad | null = null
  let endpointThreshold = 0.5
  let endpointSilence = 1.5
  let endpointKey = ''

  const ensure = async (): Promise<boolean> => {
    if (disposed) return false
    if (modelPath !== null) return true
    if (Date.now() < failAt) return false
    if (loading !== null) return loading
    const controller = new AbortController()
    downloadAbort = controller
    loading = (async () => {
      try {
        const path =
          options.ensureModel !== undefined
            ? await options.ensureModel({
                cacheDir: options.cacheDir,
                modelHost: options.modelHost,
                allowCustomHost: options.allowCustomHost,
                broadcast: options.broadcast,
                signal: controller.signal,
              })
            : await (async () => {
                const dir = join(options.cacheDir, VAD_REPO)
                const ok = await ensureModelFile({
                  repo: VAD_REPO,
                  repoDir: dir,
                  spec: VAD_FILE_SPEC,
                  primaryHost: options.modelHost(),
                  allowCustomHost: options.allowCustomHost,
                  broadcast: options.broadcast,
                })
                return ok ? join(dir, VAD_FILE_SPEC.file) : null
              })()
        if (disposed || controller.signal.aborted) return false
        if (path === null) {
          failAt = Date.now() + 60000
          lastError = 'vad model unavailable'
          return false
        }
        modelPath = path
        lastError = null
        return true
      } catch (e) {
        // dispose 触发的 abort 不是模型故障：不写错误、不进入退避。
        if (disposed || controller.signal.aborted) return false
        failAt = Date.now() + 60000
        lastError = e instanceof Error ? e.message : String(e)
        return false
      } finally {
        loading = null
        if (downloadAbort === controller) downloadAbort = null
      }
    })()
    return loading
  }

  const getVads = (): { endpoint: SherpaVad; detect: SherpaVad } | null => {
    if (!modelPath || disposed) return null
    // 只重建参数发生变化的端点 VAD；检测 VAD 参数固定，保留其流状态（旧实现改 silenceMs
    // 会连 detect 一起重建，丢掉正在进行的语音检测状态）。
    if (detectVad === null) detectVad = newVad(modelPath, 0.35, 0.5)
    const key = `${endpointThreshold}:${endpointSilence}`
    if (endpointVad === null || endpointKey !== key) {
      try {
        endpointVad?.free?.()
      } catch {
        // ignore double free
      }
      endpointKey = key
      endpointVad = newVad(modelPath, endpointThreshold, endpointSilence)
    }
    return { endpoint: endpointVad, detect: detectVad }
  }

  return {
    ensure,
    ready: () => modelPath !== null && !disposed,
    error: () => lastError,
    feed(samples) {
      const vads = getVads()
      if (vads === null) return { endpointSpeech: false, detectSpeech: false }
      try {
        vads.endpoint.acceptWaveform(samples)
        vads.detect.acceptWaveform(samples)
        // 排空已完成段（sherpa 按段分配内存；只读帧级状态时也要 pop，避免累积）。
        while (!vads.endpoint.isEmpty()) vads.endpoint.pop()
        while (!vads.detect.isEmpty()) vads.detect.pop()
        return {
          endpointSpeech: vads.endpoint.isDetected(),
          detectSpeech: vads.detect.isDetected(),
        }
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
        return { endpointSpeech: false, detectSpeech: false }
      }
    },
    reset() {
      try {
        endpointVad?.clear?.()
        detectVad?.clear?.()
      } catch {
        // ignore
      }
    },
    /** 端点 VAD 的静音阈值随设置调整；变化时重建实例（旧实现同款）。 */
    setEndpointParams(threshold: number, silenceSeconds: number): void {
      if (threshold === endpointThreshold && silenceSeconds === endpointSilence) return
      endpointThreshold = threshold
      endpointSilence = silenceSeconds
      endpointKey = '' // 下次 feed 时重建
    },
    retry() {
      if (disposed) return Promise.resolve(false)
      failAt = 0
      lastError = null
      return ensure()
    },
    dispose() {
      disposed = true
      try {
        downloadAbort?.abort()
      } catch {
        // ignore
      }
      downloadAbort = null
      try {
        endpointVad?.free?.()
        detectVad?.free?.()
      } catch {
        // ignore
      }
      endpointVad = null
      detectVad = null
      endpointKey = ''
    },
  }
}
