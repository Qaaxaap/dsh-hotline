/**
 * OpenAI 兼容的远程 TTS 引擎：POST `{baseUrl}/audio/speech`（OpenAI Audio Speech API 形状）。
 *
 * 同一形状被许多服务实现：OpenAI 本身、OpenRouter（`https://openrouter.ai/api/v1`）、
 * 自建的 vLLM-Omni / Kokoro-FastAPI / LocalAI 等，所以只需 baseUrl + model + voice（+ 可选 key）。
 * 被朗读的文本会发到 baseUrl 指向的服务；指向自己机器时文本不出自己的网络。
 *
 * 整句请求、整句返回：队列本来就逐句流水线合成（第一句合成时 LLM 还在写后面），客户端按句
 * 拼帧解码起播，句内流式不会让第一句更早出声，所以这里不用 `stream`。
 *
 * 回退：服务不可达、超时或返回错误时，本句改用配置的本地引擎（fallback）合成，并在 cooldownMs
 * 内直接走本地引擎，之后再试远程（每句最多一次远程尝试，不会因服务挂掉让每句都先等超时）。
 *
 * R4：与 tts-mimo 共用 RemoteTtsEngineBase（超时/中断/冷却/回退/状态/有界读取/错误构造），
 * 并复用 @voice-mode/core 的 readBoundedStreamBytes / readRedactedHttpErrorMessage /
 * resolveSpeechEndpointUrl / validateEndpointUrl / sniffAudioMime（经 audio-format）/ 预设数据。
 * 对外错误码（openai_* / mimo_*）、fallback/cooldown 语义与既有测试保持一致。
 */
import type { TtsEngine, TtsEngineStatus } from './tts-queue.ts'
import { stripEmotionTags } from './emotion.ts'
import { redactSecrets } from './redact.ts'
import { sniffAudioMime } from './audio-format.ts'
// resolvePresetVoice 的语义已并入 online-tts 的解析（voice 优先级），此处不再单独使用。
import { resolveOnlineTts } from './online-tts.ts'
import { MAX_AUDIO_BYTES, MAX_TTS_ERROR_BYTES, resolveSpeechEndpointUrl, validateEndpointUrl } from '@voice-mode/core'
import { readBoundedStreamBytes, readRedactedHttpErrorMessage } from '@voice-mode/core/http-stream'
import { OPENAI_PRESETS, ttsPresetRequiresKey, type OpenAiPreset } from './voice-catalog.ts'

export type OpenAiResponseFormat = 'mp3' | 'wav'

export interface OpenAiTtsOptions {
  /** API 根地址（含 /v1 一类前缀），如 https://api.openai.com/v1、https://openrouter.ai/api/v1。 */
  baseUrl: string
  /** 可选 Bearer key；自建服务无鉴权时留空。 */
  apiKey?: string
  model: string
  /** 远程音色名；设置面板的音色字段优先（updateVoice）。 */
  voice: string
  /** 可选风格说明（OpenAI `instructions` 字段，部分模型支持）。 */
  instructions?: string
  responseFormat?: OpenAiResponseFormat
  /** 单句请求超时（ms）；超时视为不可用并回退。 */
  timeoutMs?: number
  /** 失败后多久内直接走本地回退引擎（ms）。 */
  cooldownMs?: number
  /** 本地回退引擎工厂（懒创建；未配置则失败照常抛给队列）。 */
  fallback?: () => TtsEngine
  /** 测试注入。 */
  fetchImpl?: typeof fetch
  now?: () => number
}

const MIME: Record<OpenAiResponseFormat, string> = { mp3: 'audio/mpeg', wav: 'audio/wav' }
const MAX_ERROR_MESSAGE_CHARS = 240

/** 远程 TTS 错误码后缀；具体引擎拼上 openai_ / mimo_ 前缀，保持对外错误码不变。 */
export type RemoteTtsErrorSuffix =
  | 'closed'
  | 'unreachable'
  | 'bad_url'
  | 'not_configured'
  | 'timeout'
  | 'http_error'
  | 'too_large'
  | 'bad_payload'
  | 'empty_audio'
  | 'bad_audio'

/** 远程 TTS 错误基类：OpenAI 与 MiMo 共用 code 形状；子类保留各自 instanceof 与 name。 */
export class RemoteTtsError extends Error {
  readonly code: string
  constructor(name: string, code: string, message: string) {
    super(message)
    this.name = name
    this.code = code
  }
}

export class OpenAiTtsError extends RemoteTtsError {
  constructor(code: string, message: string) {
    super('OpenAiTtsError', code, message)
  }
}

/**
 * 规范化 `{baseUrl}{suffix}`：复用 core 的端点校验策略（仅 https 或回环 http、禁止内嵌凭据），
 * 且容忍末尾斜杠与已带后缀。suffix 为 /audio/speech 时直接走 core 的 resolveSpeechEndpointUrl。
 */
export function resolveTtsEndpointUrl(
  baseUrl: string,
  suffix: '/audio/speech' | '/chat/completions',
  makeError: (message: string) => Error,
): string {
  try {
    if (suffix === '/audio/speech') return resolveSpeechEndpointUrl(baseUrl)
    const url = validateEndpointUrl(baseUrl)
    const noSlash = url.pathname.replace(/\/+$/, '')
    const base = noSlash.endsWith(suffix) ? noSlash.slice(0, -suffix.length) : noSlash
    url.pathname = `${base}${suffix}`
    return url.toString()
  } catch (e) {
    throw makeError(e instanceof Error ? e.message : String(e))
  }
}

/** `{baseUrl}/audio/speech`，容忍末尾斜杠与已带后缀；只接受无凭据的 https 或回环 http。 */
export function speechUrl(baseUrl: string): string {
  return resolveTtsEndpointUrl(baseUrl, '/audio/speech', (message) => new OpenAiTtsError('openai_bad_url', message))
}

function abortError(): Error {
  const err = new Error('aborted')
  err.name = 'AbortError'
  return err
}

interface RemoteTtsBaseInit {
  kind: 'openai' | 'mimo'
  url: string | null
  configError?: RemoteTtsError
  voice: string
  /** updateVoice('') / 清空设置时回落的默认音色。 */
  fallbackVoice: string
  apiKey?: string
  timeoutMs: number
  cooldownMs: number
  fallback?: () => TtsEngine
  fetchImpl: typeof fetch
  now: () => number
  initialMime: string
  makeError: (suffix: RemoteTtsErrorSuffix, message: string) => RemoteTtsError
}

/**
 * 远程 HTTP TTS 引擎共用骨架：单句请求超时、在途中断、失败冷却 + 本地回退、状态汇总、
 * 有界响应读取与错误构造。子类只提供请求形状（buildRequest）与响应解析（parseResponse）。
 */
export abstract class RemoteTtsEngineBase implements TtsEngine {
  protected readonly kind: 'openai' | 'mimo'
  protected readonly url: string | null
  protected readonly configError?: RemoteTtsError
  protected readonly apiKey: string
  protected readonly timeoutMs: number
  protected readonly cooldownMs: number
  protected readonly fetchImpl: typeof fetch
  protected readonly now: () => number
  protected readonly fallbackVoice: string
  protected readonly makeError: (suffix: RemoteTtsErrorSuffix, message: string) => RemoteTtsError
  protected voice: string
  protected rate?: number
  protected lastMime: string
  private readonly fallbackFactory?: () => TtsEngine
  private fallbackEngine: TtsEngine | null = null
  private readonly inflight = new Set<AbortController>()
  private closed = false
  private downUntil = 0
  private lastError?: RemoteTtsError

  constructor(init: RemoteTtsBaseInit) {
    this.kind = init.kind
    this.url = init.url
    this.configError = init.configError
    this.apiKey = init.apiKey ?? ''
    this.timeoutMs = init.timeoutMs
    this.cooldownMs = init.cooldownMs
    this.fetchImpl = init.fetchImpl
    this.now = init.now
    this.fallbackFactory = init.fallback
    this.fallbackVoice = init.fallbackVoice
    this.makeError = init.makeError
    this.voice = init.voice
    this.lastMime = init.initialMime
    this.lastError = init.configError
  }

  /** 最近一次成功合成所用格式（远程或回退引擎的 MIME 可能不同；并发请用 synthesizeWithMime）。 */
  get mime(): string {
    return this.lastMime
  }

  updateVoice(voice: string, rate?: number): void {
    // 空串/纯空白 = 回落到配置值（设置面板清空音色时，须用回配置而非残留旧音色）。
    this.voice = voice.trim() || this.fallbackVoice
    if (rate !== undefined && Number.isFinite(rate)) this.rate = rate
  }

  protected resolveVoice(options: { voice?: string }): string {
    return (options.voice || this.voice || '').trim()
  }

  protected resolveRate(options: { rate?: number }): number | undefined {
    return options.rate ?? this.rate
  }

  protected abstract buildRequest(
    input: string,
    options: { voice?: string; rate?: number },
  ): { headers: Record<string, string>; body: Record<string, unknown> }

  protected abstract parseResponse(res: Response, signal: AbortSignal): Promise<{ buf: Buffer; mime: string }>

  async synthesize(text: string, options: { voice?: string; rate?: number } = {}): Promise<Buffer> {
    return (await this.synthesizeWithMime(text, options)).buf
  }

  /** 合成并**随结果返回**本句专属 MIME（B6：不从共享 this.lastMime 事后回读，并发异构容器不串味）。 */
  async synthesizeWithMime(
    text: string,
    options: { voice?: string; rate?: number } = {},
  ): Promise<{ buf: Buffer; mime: string }> {
    if (this.closed) throw this.makeError('closed', 'remote TTS engine closed')
    const input = stripEmotionTags(text).replace(/\s+/g, ' ').trim()
    if (input === '') return { buf: Buffer.alloc(0), mime: this.lastMime }
    if (this.now() >= this.downUntil) {
      try {
        const res = await this.remote(input, options)
        this.lastError = undefined
        return res
      } catch (e) {
        if (this.closed) throw this.makeError('closed', 'remote TTS engine closed')
        if ((e as Error).name === 'AbortError' && !(e instanceof RemoteTtsError)) throw e
        const err = e instanceof RemoteTtsError ? e : this.makeError('unreachable', String(e))
        this.lastError = err
        this.downUntil = this.now() + this.cooldownMs
        if (!this.fallbackFactory) throw err
        console.warn(`[dsh-voice-mode] remote TTS failed, using the local fallback for ${this.cooldownMs} ms: ${redactSecrets(err)}`)
      }
    }
    if (this.closed) throw this.makeError('closed', 'remote TTS engine closed')
    return this.viaFallback(text, options)
  }

  private async remote(
    input: string,
    options: { voice?: string; rate?: number },
  ): Promise<{ buf: Buffer; mime: string }> {
    if (this.url === null) throw this.configError ?? this.makeError('bad_url', 'remote TTS endpoint is not configured')
    const { headers, body } = this.buildRequest(input, options)
    const ac = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ac.abort()
    }, this.timeoutMs)
    this.inflight.add(ac)
    try {
      // B5：禁止自动跟随重定向，避免 307/308 把 Authorization 头与朗读正文转发给第三方域。
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ac.signal,
        redirect: 'error',
      })
      if (!res.ok) {
        // R5 复核：401 时厂商可能回显 key 片段，而这条消息会进日志 → 限流读取并先脱敏再拼（ADR-0013）。
        const detail = await readRedactedHttpErrorMessage(res, MAX_TTS_ERROR_BYTES, MAX_ERROR_MESSAGE_CHARS, ac.signal)
        throw this.makeError('http_error', detail)
      }
      const out = await this.parseResponse(res, ac.signal)
      this.lastMime = out.mime
      return out
    } catch (e) {
      if (timedOut) throw this.makeError('timeout', `no audio within ${this.timeoutMs} ms`)
      // 打断（interrupt/close）可能落在 fetch 或响应体读取任意阶段：统一归成 AbortError，
      // 让 synthesizeWithMime 不计为故障、不触发 fallback/冷却（与旧实现 fetch 抛 AbortError 同语义）。
      if (ac.signal.aborted) throw abortError()
      throw e
    } finally {
      clearTimeout(timer)
      this.inflight.delete(ac)
    }
  }

  private async viaFallback(
    text: string,
    options: { voice?: string; rate?: number },
  ): Promise<{ buf: Buffer; mime: string }> {
    if (this.closed) throw this.makeError('closed', 'remote TTS engine closed')
    if (!this.fallbackFactory) {
      throw this.lastError ?? this.makeError('unreachable', 'remote TTS unavailable')
    }
    this.fallbackEngine ??= this.fallbackFactory()
    // 回退引擎用它自己的音色（远程音色名对本地引擎无意义），只沿用语速。
    const fb = this.fallbackEngine
    const rateOpt = { rate: options.rate ?? this.rate }
    const res = fb.synthesizeWithMime
      ? await fb.synthesizeWithMime(text, rateOpt)
      : { buf: await fb.synthesize(text, rateOpt), mime: fb.mime }
    this.lastMime = res.mime
    return res
  }

  interrupt(): void {
    for (const ac of this.inflight) ac.abort()
    this.inflight.clear()
    this.fallbackEngine?.interrupt?.()
  }

  status(): TtsEngineStatus {
    const fallingBack = this.now() < this.downUntil
    const err = this.lastError ?? this.configError
    return {
      engine: this.kind,
      // 未配置（baseUrl/model/key 缺失）即非就绪：ready 与 error 必须一致，
      // 不得出现 ready=true 却带 *_not_configured 的矛盾态。
      ready: !fallingBack && !this.configError,
      loading: false,
      error: err?.message,
      errorCode: err?.code,
      // 2026-11-20 UX：只回布尔——状态卡据此提示「缺 API Key」，绝不回传 key。
      keyPresent: Boolean(this.apiKey && this.apiKey.trim().length > 0),
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.interrupt()
    const fb = this.fallbackEngine
    this.fallbackEngine = null
    await fb?.close()
  }
}

export class OpenAiTtsEngine extends RemoteTtsEngineBase {
  private readonly options: OpenAiTtsOptions

  constructor(options: OpenAiTtsOptions) {
    // 配置缺失不抛（插件 apply 不能因此失败）：每句按不可用处理，有回退就走回退。
    let url: string | null = null
    let configError: OpenAiTtsError | undefined
    try {
      if (!options.baseUrl.trim() || !options.model.trim()) throw new OpenAiTtsError('openai_not_configured', 'openaiTts.baseUrl and openaiTts.model are required')
      url = speechUrl(options.baseUrl)
    } catch (e) {
      configError = e instanceof OpenAiTtsError ? e : new OpenAiTtsError('openai_bad_url', String(e))
    }
    const format = options.responseFormat ?? 'mp3'
    super({
      kind: 'openai',
      url,
      configError,
      voice: options.voice,
      fallbackVoice: options.voice,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs ?? 8000,
      cooldownMs: options.cooldownMs ?? 30000,
      fallback: options.fallback,
      fetchImpl: options.fetchImpl ?? fetch,
      now: options.now ?? Date.now,
      initialMime: MIME[format],
      makeError: (suffix, message) => new OpenAiTtsError(`openai_${suffix}`, message),
    })
    this.options = options
  }

  protected buildRequest(
    input: string,
    options: { voice?: string; rate?: number },
  ): { headers: Record<string, string>; body: Record<string, unknown> } {
    const body: Record<string, unknown> = {
      model: this.options.model,
      input,
      response_format: this.options.responseFormat ?? 'mp3',
    }
    // 音色为空时**不发该字段**：部分服务端把 voice:'' 当非法参数（400），而不发则用其默认音色。
    // 设置面板里「自定义」场景常见「地址/模型填了、音色没填」，这里避免把可恢复配置变成 400。
    const voice = this.resolveVoice(options)
    if (voice) body.voice = voice
    const rate = this.resolveRate(options)
    if (rate !== undefined && rate > 0 && rate !== 1) body.speed = rate
    if (this.options.instructions) body.instructions = this.options.instructions
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`
    return { headers, body }
  }

  protected async parseResponse(res: Response, signal: AbortSignal): Promise<{ buf: Buffer; mime: string }> {
    const ctype = (res.headers.get('content-type') ?? '').toLowerCase()
    const buf = Buffer.from(
      await readBoundedStreamBytes(res, MAX_AUDIO_BYTES, signal, () =>
        this.makeError('too_large', `audio response exceeds ${MAX_AUDIO_BYTES} bytes`),
      ),
    )
    if (buf.length === 0) throw this.makeError('empty_audio', 'empty audio')
    // 以真实字节为准：自建/代理常忽略 response_format（MiMo 实测过 mp3 请求返回 WAV）。
    // 且 200 不等于音频：反代/网关可能回登录页 HTML——魔数未知且 content-type 非音频时必须判失败，
    // 否则会被 sniff 兜底标成 audio/mpeg 照发，客户端解码出无声（A2 审计 Important）。
    const sniffed = sniffAudioMime(buf, '')
    let mime: string
    if (sniffed) {
      mime = sniffed
    } else if (ctype.startsWith('audio/')) {
      // 反代/网关可能用 audio/* 声称成功却回 HTML/JSON（200 不等于音频）：正文像文本即拒。
      const head = buf.subarray(0, 64).toString('utf8').trimStart()
      if (head.startsWith('<') || head.startsWith('{') || head.startsWith('[')) {
        throw this.makeError('bad_payload', 'audio content-type but textual body')
      }
      mime = ctype.split(';')[0].trim()
    } else {
      throw this.makeError('bad_payload', `non-audio response (content-type: ${ctype || 'none'})`)
    }
    this.lastMime = mime
    return { buf, mime }
  }
}

/**
 * E1 在线预设（一手文档核实，2026-11-18；单价为时点价，下单前重查）。
 * key 永不进预设表：各家 key 一律走 Config 文件 openaiTts.apiKey（host-only，不经过浏览器）。
 * 数据由 @voice-mode/core 的 TTS_OPENAI_PRESETS 统一维护，voice-catalog 投影成 DSH 四字段形状
 * （baseUrl/model/voice/voices），不把 core 的 requiresKey 等元数据下发到浏览器。
 */
export { OPENAI_PRESETS, type OpenAiPreset } from './voice-catalog.ts'
export { TTS_OPENAI_PRESETS } from './voice-catalog.ts'

/** 预设是否属于「必须带鉴权 key」的托管服务（走 core 的显式 requiresKey 元数据，不按 id 前缀猜）。 */
export function presetRequiresKey(presetId: string | null | undefined): boolean {
  return ttsPresetRequiresKey(presetId)
}

/**
 * 按预设解析远端地址与模型：未知/空预设返回 null（调用方回落 Config 文件值）。
 * 纯函数（便于单测；网络形状见 docs/plan/tts-expansion-2026-11-18.md 一手表）。
 */
/**
 * 解析该预设应使用的 key：`apiKeys[presetId]` 优先，其次 `apiKey`。
 *
 * 为什么需要：一个 key 字段无法服务多家服务商（硅基流动 / OpenRouter / OpenAI / 自建各需自己的 key），
 * 切换预设不换 key 必然 401，而用户很难把 401 与「忘了换 key」联系起来。多 key 让切换预设真正一键可用。
 * 安全边界（ADR-0013）：key 只在宿主侧读取，不进 `/presets`、不进 `/config`、不下发浏览器、不写日志。
 */
export function resolveOpenAiApiKey(
  presetId: string,
  config: { apiKey?: string; apiKeys?: Record<string, string> },
): string {
  // 2026-11-20 A2 审计 Important：解析逻辑必须只有一份。本函数此前是第二份实现
  //（优先级「预设 key > 单 key」，不含设置层），与 resolveOnlineTts 并存且注释互称单一真源；
  // 现改为委托——语义 = 设置层为空时的那份结果，行为与线上 makeEngine 完全一致。
  return resolveOnlineTts(
    { presetId, baseUrl: '', model: '', apiKey: '', voice: '' },
    { baseUrl: '', model: '', voice: '', apiKey: config.apiKey ?? '', apiKeys: config.apiKeys },
  ).apiKey
}

/** 按预设 id 取预设（空/未知/原型键 → null，调用方回落 Config 文件值）。 */
export function resolveOpenAiEndpoint(preset: string): OpenAiPreset | null {
  return Object.hasOwn(OPENAI_PRESETS, preset) ? OPENAI_PRESETS[preset]! : null
}

/** 引擎实际采用的 baseUrl/model/voice（由「预设 + 设置值 + Config」三方合成）。 */
export interface ResolvedOpenAiSpeech {
  baseUrl: string
  model: string
  voice: string
  /** 命中的预设 id（空串 = 手动配置）；仅用于日志/排障。 */
  presetId: string
}

/**
 * 合成「OpenAI 兼容引擎」的最终请求参数（**单一真源**，宿主 makeEngine 只消费本函数）。
 *
 * 优先级：
 * - baseUrl/model：命中预设 → 用预设（用户选预设就是要"一键可用"）；未命中/空 → 用 Config。
 * - voice：设置值 → 预设音色 → Config 音色（口径见 voice-resolution.ts）。
 *
 * 单独抽出的原因（T6 审查）：此前这段逻辑内联在宿主工厂里，**全仓零测试覆盖**，
 * 「未知预设 id 回落 Config」「空音色用预设音色」「切回手动不残留旧预设」这三条只能靠人读代码。
 */
export function resolveOpenAiSpeech(params: {
  presetId: string
  settingVoice: unknown
  config: { baseUrl?: string; model?: string; voice?: string }
}): ResolvedOpenAiSpeech {
  const { presetId, settingVoice, config } = params
  // 同上：委托 resolveOnlineTts（设置层按空处理 = 旧调用方的口径），只保留本函数对外形状。
  const r = resolveOnlineTts(
    { presetId, baseUrl: '', model: '', apiKey: '', voice: typeof settingVoice === 'string' ? settingVoice : '' },
    { baseUrl: config.baseUrl ?? '', model: config.model ?? '', voice: config.voice ?? '', apiKey: '' },
  )
  // 保持旧契约：未知/空预设 → presetId ''（仅用于日志/排障）。
  return { baseUrl: r.baseUrl, model: r.model, voice: r.voice, presetId: resolveOpenAiEndpoint(presetId) ? r.presetId : '' }
}
