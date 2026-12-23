/**
 * DSH 语音服务适配层（SpeechToText / TextToSpeech 的 DeepSeek Provider）。
 *
 * 设计边界：
 *  - 这里只通过 `ctx.get('speechToText')` / `ctx.get('textToSpeech')` 可选读取宿主服务，并用本地最小
 *    结构类型描述用到的成员；不运行时 import 任何 DSH 宿主包，也不把服务实现打进本插件 bundle。
 *    凭据由 DSH 侧的 `deepseekAuth` 处理，本模块不新增 key、不读凭据文件、不构造鉴权头。
 *  - ASR 显式指定 `providerId: 'deepseek-asr'`、`language: 'auto'`，只接受规范 16 kHz 单声道 PCM16 WAV，
 *    发送前检查 120 秒 / 8 MiB 限制；TTS 不能按请求选 Provider：先确认 `snapshot().selected === 'deepseek-tts'`、
 *    已注册且 availability 为 ready，`resolve` 后再复核 `spec.provider.info.id`，音色/语速跟随 DSH。
 *  - 已提交的付费请求不自动重试：每次调用只提交一次；失败按稳定错误码抛出，由调用方决定提示或回退。
 *  - 错误分类按结构识别 DSH 的 `SpeechTranscriptionError` / `SpeechSynthesisError`（`name` + `code`），
 *    普通 Error 归为配置错误（resolve/preparation 阶段）或内部错误（执行阶段）。错误消息经
 *    `redactSecrets` 脱敏且不含转写文本与音频字节。
 */
import { redactSecrets } from './redact.ts'

/** 目标 ASR Provider id（DSH voice-input bundle 的 DeepSeek 识别）。 */
export const ASR_PROVIDER_ID = 'deepseek-asr'
/** 目标 TTS Provider id（DSH read-aloud bundle 的 DeepSeek 合成）。 */
export const TTS_PROVIDER_ID = 'deepseek-tts'
/** ASR 语言提示：由服务自动判断（中英混合优先）。 */
export const ASR_LANGUAGE = 'auto'
/** DeepSeek ASR 单段录音时长上限（秒）。 */
export const ASR_MAX_DURATION_SECONDS = 120
/** DeepSeek ASR 单个录音文件大小上限（字节，8 MiB）。 */
export const ASR_MAX_BYTES = 8 * 1024 * 1024
/** 规范 ASR WAV 采样率（Hz）。 */
export const ASR_SAMPLE_RATE = 16_000
/** 规范 ASR WAV 声道数。 */
export const ASR_CHANNELS = 1
/** 规范 ASR WAV 位深。 */
export const ASR_BITS_PER_SAMPLE = 16

/** 稳定错误码元数据：客户端词典键与是否值得稍后重试（不表示自动重试；已提交请求一律不自动重试）。 */
const SPEECH_ERROR_META = {
  asr_service_missing: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrServiceMissing' },
  asr_provider_missing: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrProviderMissing' },
  asr_sign_in_required: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrSignInRequired' },
  asr_api_key_invalid: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrApiKeyInvalid' },
  asr_not_ready: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrNotReady' },
  asr_config_error: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrConfigError' },
  asr_rate_limited: { operation: 'asr', retryable: true, i18nKey: 'speechErrAsrRateLimited' },
  asr_quota_exceeded: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrQuotaExceeded' },
  asr_service_unavailable: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrServiceUnavailable' },
  asr_service_error: { operation: 'asr', retryable: true, i18nKey: 'speechErrAsrServiceError' },
  asr_timeout: { operation: 'asr', retryable: true, i18nKey: 'speechErrAsrTimeout' },
  asr_invalid_audio: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrInvalidAudio' },
  audio_too_long: { operation: 'asr', retryable: false, i18nKey: 'speechErrAudioTooLong' },
  asr_aborted: { operation: 'asr', retryable: false, i18nKey: 'speechErrAsrAborted' },
  asr_internal: { operation: 'asr', retryable: true, i18nKey: 'speechErrAsrInternal' },
  tts_service_missing: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsServiceMissing' },
  tts_provider_missing: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsProviderMissing' },
  tts_provider_mismatch: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsProviderMismatch' },
  tts_sign_in_required: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsSignInRequired' },
  tts_api_key_invalid: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsApiKeyInvalid' },
  tts_not_ready: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsNotReady' },
  tts_config_error: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsConfigError' },
  tts_rate_limited: { operation: 'tts', retryable: true, i18nKey: 'speechErrTtsRateLimited' },
  tts_quota_exceeded: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsQuotaExceeded' },
  tts_service_unavailable: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsServiceUnavailable' },
  tts_service_error: { operation: 'tts', retryable: true, i18nKey: 'speechErrTtsServiceError' },
  tts_timeout: { operation: 'tts', retryable: true, i18nKey: 'speechErrTtsTimeout' },
  tts_text_rejected: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsTextRejected' },
  tts_aborted: { operation: 'tts', retryable: false, i18nKey: 'speechErrTtsAborted' },
  tts_internal: { operation: 'tts', retryable: true, i18nKey: 'speechErrTtsInternal' },
} as const satisfies Readonly<Record<string, { operation: 'asr' | 'tts'; retryable: boolean; i18nKey: string }>>

/** 稳定的语音适配错误码；客户端按 `SPEECH_ERROR_META[code].i18nKey` 映射词典文案。 */
export type SpeechErrorCode = keyof typeof SPEECH_ERROR_META
export { SPEECH_ERROR_META }

export type SpeechOperation = 'asr' | 'tts'

/** 全部错误码（声明顺序即元数据顺序），便于测试与客户端词典覆盖检查。 */
export const SPEECH_ERROR_CODES: readonly SpeechErrorCode[] = Object.freeze(
  Object.keys(SPEECH_ERROR_META) as SpeechErrorCode[],
)

export const isSpeechErrorCode = (value: unknown): value is SpeechErrorCode =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(SPEECH_ERROR_META, value)

/** 适配层错误：稳定 `code` 供客户端映射文案；`message` 是脱敏后的英文诊断，不含密钥/文本/音频。 */
export class SpeechAdapterError extends Error {
  readonly code: SpeechErrorCode
  readonly operation: SpeechOperation
  readonly retryable: boolean

  constructor(
    code: SpeechErrorCode,
    message: string,
    options: { cause?: unknown; operation?: SpeechOperation } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'SpeechAdapterError'
    this.code = code
    this.operation = options.operation ?? SPEECH_ERROR_META[code].operation
    this.retryable = SPEECH_ERROR_META[code].retryable
  }
}

/**
 * 结构识别适配层错误。除 `instanceof` 外也接受同名同码的跨模块/跨 realm 错误对象，
 * 便于调用方在只拿到普通对象时做稳定判断。
 */
export const isSpeechAdapterError = (value: unknown): value is SpeechAdapterError =>
  value instanceof SpeechAdapterError ||
  (isRecord(value) &&
    value.name === 'SpeechAdapterError' &&
    typeof value.code === 'string' &&
    isSpeechErrorCode(value.code))

/** 宿主 ctx 的最小面：只要求可选 `get`，避免未 inject 时的属性访问依赖。 */
export interface SpeechHostCtx {
  get?(name: string): unknown
}

/** ASR 转写结果（保留 DSH Transcript 的耗时字段，缺失时不填）。 */
export interface SpeechTranscript {
  readonly text: string
  readonly audioSeconds?: number
  readonly inferenceSeconds?: number
}

/** 单个 Provider 的现状（设置/状态条/监听器共用）。 */
export interface SpeechProviderStatus {
  /** 目标 Provider id（`deepseek-asr` / `deepseek-tts`）。 */
  readonly providerId: string
  /** `ctx.get` 是否找到了对应 DSH 服务（官方 bundle 是否启用）。 */
  readonly service: boolean
  /** 目标 Provider 是否出现在 snapshot 的注册列表里。 */
  readonly registered: boolean
  /** 当前是否可以提交请求（只基于 snapshot 判断，不发起任何网络调用）。 */
  readonly ready: boolean
  /** DSH 阶段（ASR preparation phase / TTS availability phase）或本地标记（missing/unregistered/mismatch/invalid/error）。 */
  readonly phase: string
  /** TTS：DSH snapshot 当前选中的 Provider id。 */
  readonly selected?: string
  /** 未就绪时的稳定错误码。 */
  readonly errorCode?: SpeechErrorCode
  /** 脱敏诊断信息（不含密钥、转写文本、音频字节）。 */
  readonly detail?: string
  /** TTS：DSH 将使用的音色（已保存音色或 Provider 默认）。 */
  readonly voice?: string
  /** TTS：Provider 声明的 PCM 采样率（DeepSeek 为 24 kHz）。 */
  readonly sampleRate?: number
  /** TTS：Provider 声明的单次请求最大字符数（UTF-16 code units）。 */
  readonly maxCharacters?: number
}

export interface SpeechStatus {
  readonly asr: SpeechProviderStatus
  readonly tts: SpeechProviderStatus
}

/**
 * 语音适配器接口。
 *  - `transcribe(wav, signal)`：输入必须是规范 16 kHz 单声道 PCM16 WAV；只提交一次，不自动重试。
 *  - `synthesize(text, signal)`：返回 24 kHz 单声道 PCM16 WAV（按 Provider 声明的采样率封装）；
 *    按 `maxCharacters` 切段后逐段提交，不自动重试；`text` 为空/纯空白时不调用服务、返回空 Buffer。
 */
export interface SpeechAdapter {
  status(): SpeechStatus
  transcribe(wav: Uint8Array, signal?: AbortSignal): Promise<SpeechTranscript>
  synthesize(text: string, signal?: AbortSignal): Promise<Buffer>
}

// ── 本地结构类型（只描述用到的 DSH 服务成员，不 import 宿主包）────────────────────────────

interface SpeechPreparationStateLike {
  readonly phase?: string
  readonly reason?: string
  readonly message?: string
}

interface AsrProviderViewLike {
  readonly id?: string
  readonly name?: string
  readonly languages?: readonly string[]
  readonly preparation?: SpeechPreparationStateLike | null
}

interface SpeechSnapshotLike {
  readonly providers?: readonly AsrProviderViewLike[]
}

interface SpeechSpecLike {
  readonly provider?: { readonly info?: { readonly id?: string } }
  readonly audio?: Uint8Array
  readonly language?: string
}

interface TranscriptLike {
  readonly text?: unknown
  readonly audioSeconds?: unknown
  readonly inferenceSeconds?: unknown
}

interface SpeechToTextServiceLike {
  snapshot(): SpeechSnapshotLike
  resolve(request: { audio: Uint8Array; providerId?: string; language?: string }): SpeechSpecLike
  transcribe(spec: SpeechSpecLike, signal: AbortSignal): Promise<TranscriptLike>
}

interface SynthesisAudioFormatLike {
  readonly encoding?: string
  readonly sampleRate?: number
}

interface SynthesisAvailabilityLike {
  readonly phase?: string
  readonly reason?: string
  readonly message?: string
}

interface TtsProviderViewLike {
  readonly id?: string
  readonly name?: string
  readonly audio?: SynthesisAudioFormatLike
  readonly maxCharacters?: number
  readonly voices?: readonly string[]
  readonly voice?: string
  readonly availability?: SynthesisAvailabilityLike | null
}

interface SynthesisSnapshotLike {
  readonly providers?: readonly TtsProviderViewLike[]
  readonly selected?: string
}

interface SynthesisSpecLike {
  readonly provider?: {
    readonly info?: {
      readonly id?: string
      readonly audio?: SynthesisAudioFormatLike
      readonly maxCharacters?: number
    }
  }
  readonly text?: string
  readonly voice?: string
}

interface TextToSpeechServiceLike {
  snapshot(): SynthesisSnapshotLike
  resolve(request: { text: string; voice?: string }): SynthesisSpecLike
  synthesize(spec: SynthesisSpecLike, signal: AbortSignal): AsyncIterable<Uint8Array>
}

// ── 小工具 ────────────────────────────────────────────────────────────────────────────────

const MAX_DETAIL_LENGTH = 300

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasMethods(value: unknown, methods: readonly string[]): boolean {
  if (!isRecord(value)) return false
  for (const method of methods) {
    if (typeof value[method] !== 'function') return false
  }
  return true
}

/** 取原始消息文本（不含堆栈），用于生成脱敏后的诊断。 */
function rawMessage(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value
  if (isRecord(value) && typeof value.message === 'string') return value.message
  if (value === undefined || value === null) return fallback
  try {
    return String(value)
  } catch {
    return fallback
  }
}

/** 脱敏 + 单行化 + 截断；绝不返回多行堆栈或超长文本。 */
function safeDetail(value: unknown, fallback = 'unknown error'): string {
  let text: string
  try {
    text = String(redactSecrets(rawMessage(value, fallback)))
  } catch {
    text = fallback
  }
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length === 0) return fallback
  if (text.length <= MAX_DETAIL_LENGTH) return text
  return `${text.slice(0, MAX_DETAIL_LENGTH - 3)}...`
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

const ASR_SERVICE_MISSING_MESSAGE = 'DSH speechToText service is not available; enable the official voice-input bundle'
const TTS_SERVICE_MISSING_MESSAGE = 'DSH textToSpeech service is not available; enable the official read-aloud bundle'

// ── DSH 错误识别与映射 ────────────────────────────────────────────────────────────────────

const ASR_PROVIDER_CODE_MAP: Readonly<Record<string, SpeechErrorCode>> = {
  'sign-in-required': 'asr_sign_in_required',
  'api-key-invalid': 'asr_api_key_invalid',
  'rate-limited': 'asr_rate_limited',
  'quota-exceeded': 'asr_quota_exceeded',
  'service-unavailable': 'asr_service_unavailable',
  'invalid-audio': 'asr_invalid_audio',
  timeout: 'asr_timeout',
  'service-error': 'asr_service_error',
}

const TTS_PROVIDER_CODE_MAP: Readonly<Record<string, SpeechErrorCode>> = {
  'sign-in-required': 'tts_sign_in_required',
  'api-key-invalid': 'tts_api_key_invalid',
  'rate-limited': 'tts_rate_limited',
  'quota-exceeded': 'tts_quota_exceeded',
  'service-unavailable': 'tts_service_unavailable',
  'text-rejected': 'tts_text_rejected',
  timeout: 'tts_timeout',
  'service-error': 'tts_service_error',
}

/**
 * 按 `name` + `code` 结构识别 DSH 的分类错误，不依赖 `instanceof`（避免跨模块/跨 realm 失配）。
 * 只认两个官方错误类名，普通 Error 即使带 `code` 也按未分类处理（符合「普通 Error 归内部/配置错误」）。
 */
function classifiedProviderCode(error: unknown, expectedName: 'SpeechTranscriptionError' | 'SpeechSynthesisError'): string | undefined {
  if (!isRecord(error) || error.name !== expectedName) return undefined
  return typeof error.code === 'string' && error.code.length > 0 ? error.code : undefined
}

function isAbortedError(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted) return true
  return isRecord(error) && error.name === 'AbortError'
}

function abortedError(operation: SpeechOperation): SpeechAdapterError {
  return operation === 'asr'
    ? new SpeechAdapterError('asr_aborted', 'DeepSeek speech recognition was cancelled', { operation })
    : new SpeechAdapterError('tts_aborted', 'DeepSeek speech synthesis was cancelled', { operation })
}

function throwIfAborted(signal: AbortSignal | undefined, operation: SpeechOperation): void {
  if (signal?.aborted) throw abortedError(operation)
}

function toAsrError(error: unknown, signal: AbortSignal | undefined, stage: 'resolve' | 'execute'): SpeechAdapterError {
  if (error instanceof SpeechAdapterError) return error
  // 不保留原始 error 作为 cause：底层错误消息可能带密钥或敏感上下文，而 cause 会绕过
  // 我们脱敏后的 message 被日志/调试输出打印出来；可读诊断统一放在脱敏后的 message 里。
  if (isAbortedError(error, signal)) {
    return new SpeechAdapterError('asr_aborted', 'DeepSeek speech recognition was cancelled', { operation: 'asr' })
  }
  const providerCode = classifiedProviderCode(error, 'SpeechTranscriptionError')
  if (providerCode !== undefined) {
    const code = ASR_PROVIDER_CODE_MAP[providerCode] ?? 'asr_service_error'
    const detail = safeDetail(error, providerCode)
    return new SpeechAdapterError(code, `DeepSeek speech recognition failed (${safeDetail(providerCode)}): ${detail}`, {
      operation: 'asr',
    })
  }
  const detail = safeDetail(error, 'unexpected error')
  if (stage === 'resolve') {
    return new SpeechAdapterError('asr_config_error', `DeepSeek speech recognition configuration failed: ${detail}`, {
      operation: 'asr',
    })
  }
  return new SpeechAdapterError('asr_internal', `DeepSeek speech recognition failed: ${detail}`, { operation: 'asr' })
}

function toTtsError(error: unknown, signal: AbortSignal | undefined, stage: 'resolve' | 'execute'): SpeechAdapterError {
  if (error instanceof SpeechAdapterError) return error
  // 同 toAsrError：不把可能含密钥的原始错误挂到 cause 上。
  if (isAbortedError(error, signal)) {
    return new SpeechAdapterError('tts_aborted', 'DeepSeek speech synthesis was cancelled', { operation: 'tts' })
  }
  const providerCode = classifiedProviderCode(error, 'SpeechSynthesisError')
  if (providerCode !== undefined) {
    const code = TTS_PROVIDER_CODE_MAP[providerCode] ?? 'tts_service_error'
    const detail = safeDetail(error, providerCode)
    return new SpeechAdapterError(code, `DeepSeek speech synthesis failed (${safeDetail(providerCode)}): ${detail}`, {
      operation: 'tts',
    })
  }
  const detail = safeDetail(error, 'unexpected error')
  if (stage === 'resolve') {
    return new SpeechAdapterError('tts_config_error', `DeepSeek speech synthesis configuration failed: ${detail}`, {
      operation: 'tts',
    })
  }
  return new SpeechAdapterError('tts_internal', `DeepSeek speech synthesis failed: ${detail}`, { operation: 'tts' })
}

// ── WAV / PCM 工具 ────────────────────────────────────────────────────────────────────────

const WAV_HEADER_BYTES = 44

/** 规范 ASR WAV 的校验结果。 */
export interface AsrWavInfo {
  /** 录音时长（秒，按 16 kHz 单声道 PCM16 数据长度计算）。 */
  readonly durationSeconds: number
  /** WAV 总字节数（含 44 字节头）。 */
  readonly byteLength: number
}

/** Float32 采样（[-1, 1]）转 Int16（小端由编码器负责）；非有限值按静音处理。 */
export function float32ToPcm16(samples: Float32Array): Int16Array {
  if (!(samples instanceof Float32Array)) throw new TypeError('samples must be a Float32Array')
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    let value = samples[i] ?? 0
    if (!Number.isFinite(value)) value = 0
    value = value < -1 ? -1 : value > 1 ? 1 : value
    out[i] = Math.round(value < 0 ? value * 0x8000 : value * 0x7fff)
  }
  return out
}

/**
 * 原始 PCM16 小端字节封装为规范 WAV：单声道、16 bit、44 字节标准头。
 * 采样率由调用方给出（ASR 固定 16 kHz；DeepSeek TTS 用 Provider 声明的 24 kHz）。
 */
export function encodePcm16Wav(pcmBytes: Uint8Array, sampleRate: number): Buffer {
  if (!(pcmBytes instanceof Uint8Array)) throw new TypeError('PCM bytes must be a Uint8Array')
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 0xffffffff) {
    throw new RangeError('sampleRate must be a positive 32-bit integer')
  }
  if (pcmBytes.byteLength % 2 !== 0) throw new RangeError('PCM16 byte length must be even')
  const data = Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength)
  const out = Buffer.alloc(WAV_HEADER_BYTES + data.length)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(out.length - 8, 4)
  out.write('WAVE', 8, 'ascii')
  out.write('fmt ', 12, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20) // PCM
  out.writeUInt16LE(ASR_CHANNELS, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * 2, 28) // byteRate = sampleRate * channels * bytesPerSample
  out.writeUInt16LE(2, 32) // blockAlign
  out.writeUInt16LE(ASR_BITS_PER_SAMPLE, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(data.length, 40)
  data.copy(out, WAV_HEADER_BYTES)
  return out
}

/** Float32 16 kHz 单声道 PCM 直接封装规范 ASR WAV（listener 组段后调用）。 */
export function encodeFloat32Wav(samples: Float32Array, sampleRate: number = ASR_SAMPLE_RATE): Buffer {
  const pcm = float32ToPcm16(samples)
  const bytes = Buffer.alloc(pcm.length * 2)
  for (let i = 0; i < pcm.length; i++) bytes.writeInt16LE(pcm[i] ?? 0, i * 2)
  return encodePcm16Wav(bytes, sampleRate)
}

/**
 * 校验输入是 DSH 接受的规范 16 kHz 单声道 PCM16 WAV，并检查 DeepSeek ASR 的 8 MiB / 120 秒限制。
 * 结构不符抛 `asr_invalid_audio`；超过限制抛 `audio_too_long`（不提交请求）。
 */
export function validateAsrWav(wav: Uint8Array): AsrWavInfo {
  if (!(wav instanceof Uint8Array)) {
    throw new SpeechAdapterError('asr_invalid_audio', 'Audio must be a canonical 16 kHz mono PCM16 WAV recording', {
      operation: 'asr',
    })
  }
  const data = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength)
  const invalid = (reason: string): never => {
    throw new SpeechAdapterError(
      'asr_invalid_audio',
      `Audio must be a canonical 16 kHz mono PCM16 WAV recording (${reason})`,
      { operation: 'asr' },
    )
  }
  if (data.length < 46) invalid('recording is too short')
  if (data.toString('ascii', 0, 4) !== 'RIFF') invalid('missing RIFF header')
  if (data.toString('ascii', 8, 12) !== 'WAVE') invalid('missing WAVE marker')
  if (data.toString('ascii', 12, 16) !== 'fmt ') invalid('missing fmt chunk')
  if (data.readUInt32LE(16) !== 16) invalid('unexpected fmt chunk size')
  if (data.readUInt16LE(20) !== 1) invalid('audio format is not PCM')
  if (data.readUInt16LE(22) !== ASR_CHANNELS) invalid('audio is not mono')
  if (data.readUInt32LE(24) !== ASR_SAMPLE_RATE) invalid('sample rate is not 16000 Hz')
  if (data.readUInt32LE(28) !== ASR_SAMPLE_RATE * 2) invalid('byte rate is not 32000')
  if (data.readUInt16LE(32) !== 2) invalid('block align is not 2')
  if (data.readUInt16LE(34) !== ASR_BITS_PER_SAMPLE) invalid('bits per sample is not 16')
  if (data.toString('ascii', 36, 40) !== 'data') invalid('missing data chunk')
  if (data.readUInt32LE(4) !== data.length - 8) invalid('RIFF size does not match recording length')
  if (data.readUInt32LE(40) !== data.length - 44) invalid('data size does not match recording length')
  if ((data.length - 44) % 2 !== 0) invalid('PCM data length is odd')
  // 先查体积再查时长：>8 MiB 的规范 16 kHz WAV 必然也超过 120 秒，两条限制都要有可观察的触发路径。
  if (data.length > ASR_MAX_BYTES) {
    throw new SpeechAdapterError(
      'audio_too_long',
      `Recording is ${data.length} bytes; DeepSeek ASR accepts at most ${ASR_MAX_BYTES} bytes`,
      { operation: 'asr' },
    )
  }
  const durationSeconds = (data.length - 44) / (ASR_SAMPLE_RATE * ASR_CHANNELS * (ASR_BITS_PER_SAMPLE / 8))
  if (durationSeconds > ASR_MAX_DURATION_SECONDS) {
    throw new SpeechAdapterError(
      'audio_too_long',
      `Recording is ${durationSeconds.toFixed(2)} s; DeepSeek ASR accepts at most ${ASR_MAX_DURATION_SECONDS} s`,
      { operation: 'asr' },
    )
  }
  return { durationSeconds, byteLength: data.length }
}

/**
 * 按 Provider 的 `maxCharacters`（UTF-16 code units，与 DSH 约束一致）把文本切成不超过上限的段。
 * 保留原文（拼接结果与输入完全一致）；在可能时避免拆开代理对；空字符串返回空数组。
 */
export function splitTextByLimit(text: string, maxCharacters: number): string[] {
  if (typeof text !== 'string') throw new TypeError('text must be a string')
  if (!Number.isInteger(maxCharacters) || maxCharacters < 1) {
    throw new RangeError('maxCharacters must be a positive integer')
  }
  if (text.length === 0) return []
  if (text.length <= maxCharacters) return [text]
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + maxCharacters, text.length)
    // 末尾落在高代理项上 → 让出一个 code unit，避免把代理对拆到两段（maxCharacters=1 时无法避免）。
    if (end < text.length && end - start > 1) {
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

// ── Provider 可用性评估 ───────────────────────────────────────────────────────────────────

/** DSH `RECORDABLE` 口径：ready / standby / waking 可开始录音，其余阶段先报未就绪。 */
const ASR_RECORDABLE_PHASES = new Set(['ready', 'standby', 'waking'])

interface Readiness {
  readonly ready: boolean
  readonly phase: string
  readonly errorCode?: SpeechErrorCode
  readonly detail?: string
}

function assessAsrPreparation(preparation: SpeechPreparationStateLike | null | undefined): Readiness {
  if (preparation === undefined || preparation === null) return { ready: true, phase: 'ready' }
  const phase = optionalString(preparation.phase) ?? 'unknown'
  if (ASR_RECORDABLE_PHASES.has(phase)) return { ready: true, phase }
  if (phase === 'unavailable') {
    const reason = optionalString(preparation.reason)
    if (reason === 'sign-in-required') {
      return {
        ready: false,
        phase,
        errorCode: 'asr_sign_in_required',
        detail: 'DeepSeek ASR requires a DeepSeek account sign-in or API key',
      }
    }
    return {
      ready: false,
      phase,
      errorCode: 'asr_not_ready',
      detail: `DeepSeek ASR provider is unavailable${reason ? ` (${safeDetail(reason)})` : ''}`,
    }
  }
  if (phase === 'failed') {
    return {
      ready: false,
      phase,
      errorCode: 'asr_config_error',
      detail: `DeepSeek ASR configuration failed: ${safeDetail(preparation.message)}`,
    }
  }
  return {
    ready: false,
    phase,
    errorCode: 'asr_not_ready',
    detail: `DeepSeek ASR provider preparation is ${safeDetail(phase)}`,
  }
}

function assessTtsAvailability(availability: SynthesisAvailabilityLike | null | undefined): Readiness {
  if (availability === undefined || availability === null) return { ready: true, phase: 'ready' }
  const phase = optionalString(availability.phase) ?? 'unknown'
  if (phase === 'ready') return { ready: true, phase }
  if (phase === 'unavailable') {
    const reason = optionalString(availability.reason)
    if (reason === 'sign-in-required') {
      return {
        ready: false,
        phase,
        errorCode: 'tts_sign_in_required',
        detail: 'DeepSeek TTS requires a DeepSeek account sign-in or API key',
      }
    }
    return {
      ready: false,
      phase,
      errorCode: 'tts_not_ready',
      detail: `DeepSeek TTS provider is unavailable${reason ? ` (${safeDetail(reason)})` : ''}`,
    }
  }
  if (phase === 'failed') {
    return {
      ready: false,
      phase,
      errorCode: 'tts_config_error',
      detail: `DeepSeek TTS configuration failed: ${safeDetail(availability.message)}`,
    }
  }
  return {
    ready: false,
    phase,
    errorCode: 'tts_not_ready',
    detail: `DeepSeek TTS provider availability is ${safeDetail(phase)}`,
  }
}

interface TtsInfo {
  readonly sampleRate?: number
  readonly maxCharacters?: number
  readonly error?: string
}

/** 校验 TTS Provider 的音频格式与字符上限；缺失/非法即配置错误（不猜采样率）。 */
function inspectTtsProviderInfo(provider: TtsProviderViewLike): TtsInfo {
  const audio = provider.audio
  if (!isRecord(audio)) return { error: 'DeepSeek TTS provider does not advertise its audio format' }
  if (audio.encoding !== undefined && audio.encoding !== 'pcm-s16le') {
    return { error: `unsupported DeepSeek TTS audio encoding: ${safeDetail(audio.encoding)}` }
  }
  const sampleRate = optionalPositiveInteger(audio.sampleRate)
  if (sampleRate === undefined) return { error: 'DeepSeek TTS provider audio sampleRate is invalid' }
  const maxCharacters = optionalPositiveInteger(provider.maxCharacters)
  if (maxCharacters === undefined) return { error: 'DeepSeek TTS provider maxCharacters is invalid' }
  return { sampleRate, maxCharacters }
}

interface AsrEvaluation extends Readiness {
  readonly provider?: AsrProviderViewLike
}

function evaluateAsr(snapshot: SpeechSnapshotLike): AsrEvaluation {
  const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : []
  const provider = providers.find((item): item is AsrProviderViewLike => isRecord(item) && item.id === ASR_PROVIDER_ID)
  if (!provider) {
    return {
      ready: false,
      phase: 'unregistered',
      errorCode: 'asr_provider_missing',
      detail: `DeepSeek ASR provider "${ASR_PROVIDER_ID}" is not registered`,
    }
  }
  const preparation = assessAsrPreparation(provider.preparation)
  if (!preparation.ready) return { ...preparation, provider }
  if (Array.isArray(provider.languages) && !provider.languages.includes(ASR_LANGUAGE)) {
    return {
      ready: false,
      phase: 'invalid',
      errorCode: 'asr_config_error',
      detail: `DeepSeek ASR provider does not accept language "${ASR_LANGUAGE}"`,
      provider,
    }
  }
  return { ...preparation, provider }
}

interface TtsEvaluation extends Readiness {
  readonly provider?: TtsProviderViewLike
  readonly selected?: string
  readonly voice?: string
  readonly sampleRate?: number
  readonly maxCharacters?: number
}

function evaluateTts(snapshot: SynthesisSnapshotLike): TtsEvaluation {
  const selected = optionalString(snapshot?.selected)
  const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : []
  const provider = providers.find((item): item is TtsProviderViewLike => isRecord(item) && item.id === TTS_PROVIDER_ID)
  const voice = provider ? optionalString(provider.voice) : undefined
  if (selected !== TTS_PROVIDER_ID) {
    return {
      ready: false,
      phase: 'mismatch',
      selected,
      provider,
      voice,
      errorCode: 'tts_provider_mismatch',
      detail: `DSH selected TTS provider is "${safeDetail(selected ?? 'none')}", expected "${TTS_PROVIDER_ID}"`,
    }
  }
  if (!provider) {
    return {
      ready: false,
      phase: 'unregistered',
      selected,
      errorCode: 'tts_provider_missing',
      detail: `DeepSeek TTS provider "${TTS_PROVIDER_ID}" is not registered`,
    }
  }
  const availability = assessTtsAvailability(provider.availability)
  if (!availability.ready) {
    return {
      ...availability,
      selected,
      provider,
      voice,
      sampleRate: optionalPositiveInteger(provider.audio?.sampleRate),
      maxCharacters: optionalPositiveInteger(provider.maxCharacters),
    }
  }
  const info = inspectTtsProviderInfo(provider)
  if (info.error !== undefined) {
    return {
      ready: false,
      phase: 'invalid',
      selected,
      provider,
      voice,
      errorCode: 'tts_config_error',
      detail: `DeepSeek TTS configuration is invalid: ${info.error}`,
    }
  }
  return {
    ready: true,
    phase: availability.phase,
    selected,
    provider,
    voice,
    sampleRate: info.sampleRate,
    maxCharacters: info.maxCharacters,
  }
}

/**
 * 创建语音适配器。`ctx` 只需可选 `get`（Cordis Context 满足）；每次调用都会重新读取服务，
 * 因此 DSH bundle 热加载/卸载后状态即时反映。
 */
export function createSpeechAdapter(ctx: SpeechHostCtx | undefined): SpeechAdapter {
  const readService = (name: string): unknown => {
    try {
      return ctx?.get?.(name)
    } catch {
      return undefined
    }
  }

  const inspectAsr = (): { service?: SpeechToTextServiceLike; snapshot?: SpeechSnapshotLike; error?: SpeechAdapterError } => {
    const candidate = readService('speechToText')
    if (!hasMethods(candidate, ['snapshot', 'resolve', 'transcribe'])) {
      return { error: new SpeechAdapterError('asr_service_missing', ASR_SERVICE_MISSING_MESSAGE, { operation: 'asr' }) }
    }
    const service = candidate as SpeechToTextServiceLike
    try {
      return { service, snapshot: service.snapshot() }
    } catch (error) {
      return { service, error: toAsrError(error, undefined, 'execute') }
    }
  }

  const inspectTts = (): { service?: TextToSpeechServiceLike; snapshot?: SynthesisSnapshotLike; error?: SpeechAdapterError } => {
    const candidate = readService('textToSpeech')
    if (!hasMethods(candidate, ['snapshot', 'resolve', 'synthesize'])) {
      return { error: new SpeechAdapterError('tts_service_missing', TTS_SERVICE_MISSING_MESSAGE, { operation: 'tts' }) }
    }
    const service = candidate as TextToSpeechServiceLike
    try {
      return { service, snapshot: service.snapshot() }
    } catch (error) {
      return { service, error: toTtsError(error, undefined, 'execute') }
    }
  }

  const asrStatus = (): SpeechProviderStatus => {
    const inspected = inspectAsr()
    if (inspected.error !== undefined || inspected.service === undefined) {
      return {
        providerId: ASR_PROVIDER_ID,
        service: inspected.service !== undefined,
        registered: false,
        ready: false,
        phase: inspected.service === undefined ? 'missing' : 'error',
        errorCode: inspected.error?.code ?? 'asr_service_missing',
        detail: inspected.error?.message ?? ASR_SERVICE_MISSING_MESSAGE,
      }
    }
    const evaluation = evaluateAsr(inspected.snapshot ?? {})
    return {
      providerId: ASR_PROVIDER_ID,
      service: true,
      registered: evaluation.phase !== 'unregistered',
      ready: evaluation.ready,
      phase: evaluation.phase,
      errorCode: evaluation.errorCode,
      detail: evaluation.detail,
    }
  }

  const ttsStatus = (): SpeechProviderStatus => {
    const inspected = inspectTts()
    if (inspected.error !== undefined || inspected.service === undefined) {
      return {
        providerId: TTS_PROVIDER_ID,
        service: inspected.service !== undefined,
        registered: false,
        ready: false,
        phase: inspected.service === undefined ? 'missing' : 'error',
        errorCode: inspected.error?.code ?? 'tts_service_missing',
        detail: inspected.error?.message ?? TTS_SERVICE_MISSING_MESSAGE,
      }
    }
    const evaluation = evaluateTts(inspected.snapshot ?? {})
    // 未注册 / 选错 Provider 时也要如实给出 selected；registered 以 snapshot 里是否有目标 Provider 为准。
    const snapshotProviders = Array.isArray(inspected.snapshot?.providers) ? inspected.snapshot.providers : []
    const registered = snapshotProviders.some((item) => isRecord(item) && item.id === TTS_PROVIDER_ID)
    return {
      providerId: TTS_PROVIDER_ID,
      service: true,
      registered,
      ready: evaluation.ready,
      phase: evaluation.phase,
      selected: evaluation.selected,
      errorCode: evaluation.errorCode,
      detail: evaluation.detail,
      voice: evaluation.voice,
      sampleRate: evaluation.sampleRate,
      maxCharacters: evaluation.maxCharacters,
    }
  }

  const status = (): SpeechStatus => ({ asr: asrStatus(), tts: ttsStatus() })

  async function transcribe(wav: Uint8Array, signal?: AbortSignal): Promise<SpeechTranscript> {
    throwIfAborted(signal, 'asr')
    const inspected = inspectAsr()
    if (inspected.error !== undefined || inspected.service === undefined) {
      throw inspected.error ?? new SpeechAdapterError('asr_service_missing', ASR_SERVICE_MISSING_MESSAGE, { operation: 'asr' })
    }
    const evaluation = evaluateAsr(inspected.snapshot ?? {})
    if (!evaluation.ready) {
      throw new SpeechAdapterError(evaluation.errorCode ?? 'asr_not_ready', evaluation.detail ?? 'DeepSeek ASR provider is not ready', {
        operation: 'asr',
      })
    }
    // 本地先做规范 WAV 与 120 秒 / 8 MiB 检查：不满足就不提交（避免无效计费）。
    validateAsrWav(wav)
    throwIfAborted(signal, 'asr')
    const service = inspected.service
    const activeSignal = signal ?? new AbortController().signal
    let spec: SpeechSpecLike
    try {
      spec = service.resolve({ audio: wav, providerId: ASR_PROVIDER_ID, language: ASR_LANGUAGE })
    } catch (error) {
      throw toAsrError(error, signal, 'resolve')
    }
    // resolve 后复核：必须仍然是显式指定的 DeepSeek ASR，且语言提示没有被改成别的值。
    const resolvedId = spec?.provider?.info?.id
    if (resolvedId !== ASR_PROVIDER_ID) {
      throw new SpeechAdapterError(
        'asr_config_error',
        `Resolved ASR provider is "${safeDetail(resolvedId ?? 'none')}", expected "${ASR_PROVIDER_ID}"`,
        { operation: 'asr' },
      )
    }
    if (spec.language !== undefined && spec.language !== ASR_LANGUAGE) {
      throw new SpeechAdapterError(
        'asr_config_error',
        `Resolved ASR language is "${safeDetail(spec.language)}", expected "${ASR_LANGUAGE}"`,
        { operation: 'asr' },
      )
    }
    throwIfAborted(signal, 'asr')
    let transcript: TranscriptLike
    try {
      transcript = await service.transcribe(spec, activeSignal)
    } catch (error) {
      throw toAsrError(error, signal, 'execute')
    }
    // 取消与完成竞态：已取消的请求即使返回了结果也不交付。
    throwIfAborted(signal, 'asr')
    if (!isRecord(transcript) || typeof transcript.text !== 'string') {
      throw new SpeechAdapterError('asr_internal', 'DeepSeek ASR returned an invalid transcript', { operation: 'asr' })
    }
    const result: { text: string; audioSeconds?: number; inferenceSeconds?: number } = { text: transcript.text }
    if (typeof transcript.audioSeconds === 'number' && Number.isFinite(transcript.audioSeconds)) {
      result.audioSeconds = transcript.audioSeconds
    }
    if (typeof transcript.inferenceSeconds === 'number' && Number.isFinite(transcript.inferenceSeconds)) {
      result.inferenceSeconds = transcript.inferenceSeconds
    }
    return result
  }

  async function synthesize(text: string, signal?: AbortSignal): Promise<Buffer> {
    throwIfAborted(signal, 'tts')
    const inspected = inspectTts()
    if (inspected.error !== undefined || inspected.service === undefined) {
      throw inspected.error ?? new SpeechAdapterError('tts_service_missing', TTS_SERVICE_MISSING_MESSAGE, { operation: 'tts' })
    }
    const evaluation = evaluateTts(inspected.snapshot ?? {})
    if (!evaluation.ready || evaluation.maxCharacters === undefined || evaluation.sampleRate === undefined) {
      throw new SpeechAdapterError(evaluation.errorCode ?? 'tts_not_ready', evaluation.detail ?? 'DeepSeek TTS provider is not ready', {
        operation: 'tts',
      })
    }
    if (typeof text !== 'string') {
      throw new SpeechAdapterError('tts_internal', 'DeepSeek TTS text must be a string', { operation: 'tts' })
    }
    // 空文本不提交付费请求；TtsQueue 会把空 Buffer 当作「无内容」整句丢弃。
    if (text.trim().length === 0) return Buffer.alloc(0)
    const service = inspected.service
    const activeSignal = signal ?? new AbortController().signal
    const segments = splitTextByLimit(text, evaluation.maxCharacters)
    const chunks: Buffer[] = []
    let sampleRate: number | undefined
    for (const segment of segments) {
      throwIfAborted(signal, 'tts')
      let spec: SynthesisSpecLike
      try {
        // 不传 voice：音色跟随 DSH textToSpeech 的保存音色/Provider 默认。
        spec = service.resolve({ text: segment })
      } catch (error) {
        throw toTtsError(error, signal, 'resolve')
      }
      // resolve 后复核 Provider：selected 可能在两次调用之间被切走，不能把文本发给别的供应商。
      const specProvider = spec?.provider
      const specInfo = specProvider?.info
      const resolvedId = specInfo?.id
      if (resolvedId !== TTS_PROVIDER_ID) {
        throw new SpeechAdapterError(
          'tts_provider_mismatch',
          `Resolved TTS provider is "${safeDetail(resolvedId ?? 'none')}", expected "${TTS_PROVIDER_ID}"`,
          { operation: 'tts' },
        )
      }
      const resolvedAudio = specInfo?.audio
      if (isRecord(resolvedAudio) && resolvedAudio.encoding !== undefined && resolvedAudio.encoding !== 'pcm-s16le') {
        throw new SpeechAdapterError(
          'tts_config_error',
          `Unsupported DeepSeek TTS audio encoding: ${safeDetail(resolvedAudio.encoding)}`,
          { operation: 'tts' },
        )
      }
      const resolvedRate = optionalPositiveInteger(resolvedAudio?.sampleRate)
      if (resolvedRate !== undefined && sampleRate !== undefined && resolvedRate !== sampleRate) {
        throw new SpeechAdapterError(
          'tts_config_error',
          `DeepSeek TTS sample rate changed mid-synthesis (${sampleRate} -> ${resolvedRate})`,
          { operation: 'tts' },
        )
      }
      const resolvedMax = optionalPositiveInteger(specInfo?.maxCharacters)
      if (resolvedMax !== undefined && segment.length > resolvedMax) {
        throw new SpeechAdapterError(
          'tts_text_rejected',
          `DeepSeek TTS accepts at most ${resolvedMax} characters per request, got ${segment.length}`,
          { operation: 'tts' },
        )
      }
      throwIfAborted(signal, 'tts')
      try {
        const stream = service.synthesize(spec, activeSignal)
        for await (const chunk of stream) {
          throwIfAborted(signal, 'tts')
          if (chunk === undefined || chunk === null) continue
          if (!(chunk instanceof Uint8Array)) {
            throw new SpeechAdapterError('tts_internal', 'DeepSeek TTS returned a non-binary audio chunk', {
              operation: 'tts',
            })
          }
          if (chunk.byteLength === 0) continue
          // 流分块边界任意（可能奇数长度），先原样拼接，最后再检查 PCM16 总长度。
          chunks.push(Buffer.from(chunk))
        }
      } catch (error) {
        throw toTtsError(error, signal, 'execute')
      }
      throwIfAborted(signal, 'tts')
      sampleRate ??= resolvedRate ?? evaluation.sampleRate
    }
    if (sampleRate === undefined) sampleRate = evaluation.sampleRate
    if (chunks.length === 0) {
      throw new SpeechAdapterError('tts_service_error', 'DeepSeek TTS returned no audio', { operation: 'tts' })
    }
    const pcm = Buffer.concat(chunks)
    if (pcm.length === 0) {
      throw new SpeechAdapterError('tts_service_error', 'DeepSeek TTS returned no audio', { operation: 'tts' })
    }
    if (pcm.length % 2 !== 0) {
      throw new SpeechAdapterError(
        'tts_service_error',
        'DeepSeek TTS returned an odd number of PCM16 bytes',
        { operation: 'tts' },
      )
    }
    return encodePcm16Wav(pcm, sampleRate)
  }

  return { status, transcribe, synthesize }
}
