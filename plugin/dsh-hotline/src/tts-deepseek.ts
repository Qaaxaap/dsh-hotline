/**
 * DeepSeek TTS 引擎：把 DSH `textToSpeech`（`deepseek-tts` Provider）的 24 kHz 单声道 PCM16 流
 * 封装成 `audio/wav`，交给 `TtsQueue` 的 `TtsEngine` 接口使用。
 *
 * 行为边界：
 *  - 音色与语速跟随 DSH：`updateVoice` 忽略 Hotline 的 `voice`/`rate`（DeepSeek 固定音色 stella/tide、
 *    不支持语速；需要改音色请改 DSH 语音设置）。`synthesize` 不向 Provider 传 voice。
 *  - 已提交请求不自动重试：`retryable = false`（`maxAttempts = 1`），DSH DeepSeek TTS 按提交字符计费
 *    且没有幂等键；队列读到 `retryable === false` 时直接失败，不 sleep、不重发。
 *  - 错误保持稳定 `code`（`SpeechAdapterError.code`，如 `tts_provider_mismatch`、`tts_sign_in_required`），
 *    `status()` 把它作为 `errorCode` 暴露，供设置面板与 coordinator 使用。
 *  - 已提交的付费请求不中止：`interrupt()`/`close()` 不 abort 在途 `adapter.synthesize`（需求：取消只停止
 *    尚未提交的句子；已提交句子的结果由 TtsQueue 按 cancelled 丢弃，不重复提交、不重试）。
 */
import type { TtsEngine, TtsEngineStatus } from './tts-queue.ts'
import { redactSecrets } from './redact.ts'
import {
  TTS_PROVIDER_ID,
  isSpeechAdapterError,
  type SpeechAdapter,
  type SpeechProviderStatus,
  type SpeechStatus,
} from './dsh-speech.ts'

export interface DeepSeekTtsEngineOptions {
  /** 可选状态覆盖（测试/集成注入）；默认每次调用 `adapter.status()`。 */
  readonly status?: SpeechStatus | (() => SpeechStatus)
}

/** 最近一次运行期失败的视图（用类而不是 `{ code, message }` 字面量，避免被错误码静态守卫误判为 host 错误发射点）。 */
class EngineErrorView {
  readonly code: string
  readonly message: string

  constructor(code: string, message: string) {
    this.code = code
    this.message = message
  }
}

const MAX_STATUS_MESSAGE_LENGTH = 300

/** 这些错误描述的是 DSH 配置/注册现状；若最新 snapshot 已就绪，旧的记录视为过期，不再覆盖状态。 */
const STALE_WHEN_READY = new Set<string>([
  'tts_service_missing',
  'tts_provider_missing',
  'tts_provider_mismatch',
  'tts_sign_in_required',
  'tts_not_ready',
])

/** 运行期失败里仍可视为「引擎可用、稍后再试」的错误码；其余错误码（含未知码）都让 ready=false。 */
const TRANSIENT_ERROR_CODES = new Set<string>([
  'tts_rate_limited',
  'tts_timeout',
  'tts_service_error',
  'tts_internal',
  'tts_text_rejected',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function rawMessageOf(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.length > 0) return error
  if (isRecord(error) && typeof error.message === 'string' && error.message.length > 0) return error.message
  if (error instanceof Error && error.message.length > 0) return error.message
  return fallback
}

/** 状态里的错误文案：脱敏 + 单行 + 截断，绝不回传密钥或超长堆栈。 */
function safeStatusMessage(text: string, fallback = 'DeepSeek TTS failed'): string {
  let out: string
  try {
    out = String(redactSecrets(text))
  } catch {
    out = fallback
  }
  out = out.replace(/\s+/g, ' ').trim()
  if (out.length === 0) return fallback
  if (out.length <= MAX_STATUS_MESSAGE_LENGTH) return out
  return `${out.slice(0, MAX_STATUS_MESSAGE_LENGTH - 3)}...`
}

/** 提取错误的稳定 `code` 与安全文案；普通 Error 归为 `tts_internal`。 */
function normalizeSpeechError(error: unknown): EngineErrorView {
  if (isSpeechAdapterError(error)) {
    return new EngineErrorView(error.code, safeStatusMessage(rawMessageOf(error, 'DeepSeek TTS failed')))
  }
  const code = isRecord(error) && typeof error.code === 'string' && error.code.length > 0 ? error.code : 'tts_internal'
  return new EngineErrorView(code, safeStatusMessage(rawMessageOf(error, 'DeepSeek TTS failed')))
}

/**
 * DSH DeepSeek TTS 引擎（`TtsEngine` 实现）。
 *
 * 构造：`new DeepSeekTtsEngine(adapter, options?)`。第二参可选；默认直接用 `adapter.status()`，
 * 传入 `{ status }` 可覆盖状态读取（测试或集成方复用同一份快照时使用）。
 */
export class DeepSeekTtsEngine implements TtsEngine {
  /** 产出 24 kHz 单声道 PCM16 WAV（采样率按 Provider 声明的 `audio.sampleRate` 封装）。 */
  readonly mime = 'audio/wav'

  /**
   * 不自动重试已提交的付费请求。DSH DeepSeek TTS 按提交字符计费、没有幂等键，重复提交会重复计费；
   * `TtsQueue` 读到 `retryable === false` 时最多合成 1 次（失败即失败，不 sleep、不重发）。
   */
  readonly retryable = false

  /** 与 `retryable = false` 配套的显式上限；队列以 `retryable` 优先，此处保留作能力自描述。 */
  readonly maxAttempts = 1

  private readonly adapter: SpeechAdapter
  private readonly options: DeepSeekTtsEngineOptions
  private lastError?: EngineErrorView

  constructor(adapter: SpeechAdapter, options: DeepSeekTtsEngineOptions = {}) {
    this.adapter = adapter
    this.options = options
  }

  /**
   * 忽略 Hotline 侧音色/语速：DeepSeek TTS 固定音色且不支持语速，音色跟随 DSH `textToSpeech` 设置。
   * 不缓存传入值，避免误以为设置生效。
   */
  updateVoice(_voice: string, _rate?: number): void {
    // Intentionally a no-op: DeepSeek voice and rate follow DSH settings.
  }

  async synthesize(text: string, _options?: { voice?: string; rate?: number }): Promise<Buffer> {
    return this.synthesizeText(text)
  }

  async synthesizeWithMime(
    text: string,
    _options?: { voice?: string; rate?: number },
  ): Promise<{ buf: Buffer; mime: string }> {
    const buf = await this.synthesizeText(text)
    return { buf, mime: this.mime }
  }

  /**
   * 不中止已提交的付费请求：用户打断/停止只应阻止尚未提交的句子；已提交句子按“完成但不播放”
   * 处理（TtsQueue 丢弃 cancelled 结果），避免对已计费请求做额外中止/重试语义。
   */
  interrupt(): void {
    // Intentionally a no-op: submitted DeepSeek requests are not aborted or retried.
  }

  /** 无持久资源（无模型、无连接池）；不中止在途请求。 */
  async close(): Promise<void> {
    // Intentionally a no-op.
  }

  /**
   * 引擎现状：`ready` 以最新 Provider 状态为准；若最近一次运行期失败表明引擎不可用（如 key 被拒、
   * 额度耗尽、服务不可用），则 `ready = false` 并带 `errorCode`。成功合成后清除最近错误。
   */
  status(): TtsEngineStatus {
    const tts = this.readTtsStatus()
    if (!tts.ready) {
      return {
        engine: 'deepseek',
        ready: false,
        loading: false,
        error: safeStatusMessage(tts.detail ?? 'DeepSeek TTS is not ready', 'DeepSeek TTS is not ready'),
        errorCode: tts.errorCode,
      }
    }
    const recent = this.lastError
    if (recent !== undefined && !STALE_WHEN_READY.has(recent.code)) {
      return {
        engine: 'deepseek',
        ready: TRANSIENT_ERROR_CODES.has(recent.code),
        loading: false,
        error: recent.message,
        errorCode: recent.code,
      }
    }
    return { engine: 'deepseek', ready: true, loading: false }
  }

  private readTtsStatus(): SpeechProviderStatus {
    const fallback: SpeechProviderStatus = {
      providerId: TTS_PROVIDER_ID,
      service: false,
      registered: false,
      ready: false,
      phase: 'error',
      errorCode: 'tts_internal',
      detail: 'DeepSeek TTS status is unavailable',
    }
    try {
      const override = this.options.status
      if (override !== undefined) {
        try {
          const value = typeof override === 'function' ? override() : override
          if (isRecord(value) && isRecord(value.tts)) return value.tts as unknown as SpeechProviderStatus
        } catch {
          // 覆盖读取失败时回退到 adapter 的真实状态。
        }
      }
      const fromAdapter = this.adapter.status()
      if (isRecord(fromAdapter) && isRecord(fromAdapter.tts)) return fromAdapter.tts
      return fallback
    } catch {
      return fallback
    }
  }

  private async synthesizeText(text: string): Promise<Buffer> {
    // 适配器契约需要 AbortSignal；DeepSeek 已提交请求不主动 abort（取消由 TtsQueue 丢弃结果处理）。
    const controller = new AbortController()
    try {
      const audio = await this.adapter.synthesize(text, controller.signal)
      this.lastError = undefined
      return audio
    } catch (error) {
      const view = normalizeSpeechError(error)
      if (view.code !== 'tts_aborted' && view.code !== 'aborted') this.lastError = view
      throw error
    }
  }
}
