/**
 * 小米 MiMo TTS 引擎：POST `{baseUrl}/chat/completions`（OpenAI Chat Completions 兼容形状）。
 *
 * 接口现状（一手文档，mimo.mi.com TTS API 参考 + 定价页 2026-10-21）：
 *  - TTS 现行是 v2.5 系列（mimo-v2.5-tts / voicedesign / voiceclone）；V2.6 系指 Pro/Flash 推理模型。
 *  - TTS 系列限时免费（以官方定价页为准）；文本发往 baseUrl（默认 api.xiaomimimo.com）。
 *  - 认证头是 `api-key`（**不是 Bearer**）；目标文本放 role=assistant 消息；user 消息放自然语言风格指令。
 *  - 语速/情绪/方言等走**自然语言风格指令**（官方“自然语言控制”），不是独立 speed 字段。
 *
 * A1 审计（2026-11-19）修复要点：
 *  - **独立密钥**：只读 config.mimoTts.apiKey，不再复用 openaiTts.apiKey（否则一键切引擎即把
 *    OpenAI/硅基流动的 key 交给小米，反向也会把 MiMo key 当 Bearer 发给 openai 端点）。
 *  - 情感标签剥离（与 tts-openai 同口径），避免 `<laugh>` 之类被当正文朗读或触发 400。
 *  - rate 以自然语言指令下发（MiMo 无 speed 字段），不再是“保存但无效”。
 *  - 只开放 wav/mp3：pcm/pcm16 是裸音频流，错标 audio/wav 会让客户端整句解码失败。
 *
 * 回退：服务不可达、超时或返回错误时本句改用本地引擎（fallback）合成，并在 cooldownMs 内
 * 直接走本地引擎，之后再试远程（每句最多一次远程尝试，不会因服务挂掉让每句都先等超时）。
 *
 * R4：复用 RemoteTtsEngineBase（tts-openai.ts）共享超时/中断/冷却/回退/状态/有界 JSON 读取与
 * 错误构造；base64 解码走 @voice-mode/core 的 decodeBase64Strict；预设/默认音色走 voice-catalog
 * （数据源 @voice-mode/core）。对外错误码（mimo_*）与既有 fallback/cooldown 语义保持不变。
 */
import type { TtsEngine } from './tts-queue.ts'
import { sniffAudioMime } from './audio-format.ts'
import { mimoSpeedInstruction } from './prompts.ts'
import { MAX_MIMO_JSON_BYTES, decodeBase64Strict } from '@voice-mode/core'
import { readBoundedStreamBytes } from '@voice-mode/core/http-stream'
import { resolveTtsEndpointUrl, RemoteTtsEngineBase, RemoteTtsError } from './tts-openai.ts'
import { MIMO_DEFAULT_BASE_URL, MIMO_DEFAULT_MODEL, MIMO_DEFAULT_VOICE } from './voice-catalog.ts'

export { MIMO_DEFAULT_BASE_URL, MIMO_DEFAULT_MODEL, MIMO_DEFAULT_VOICE } from './voice-catalog.ts'
export { sniffAudioMime } from './audio-format.ts'

/** 只接受容器格式：裸 PCM 无法以单个 MIME 交给客户端解码。 */
export type MimoResponseFormat = 'wav' | 'mp3'

export interface MimoTtsOptions {
  /** API 根地址（含 /v1 一类前缀），缺省 https://api.xiaomimimo.com/v1。 */
  baseUrl?: string
  /** MiMo 专属 api-key（host-only；绝不与其他厂商的 key 混用）。 */
  apiKey?: string
  /** 模型 ID，缺省 mimo-v2.5-tts（仅预置音色模型在本期支持）。 */
  model?: string
  /** 预置音色名；设置面板的音色字段优先（updateVoice）。缺省 mimo_default。 */
  voice?: string
  /** 风格指令（放进 role=user 的消息）。 */
  instructions?: string
  responseFormat?: MimoResponseFormat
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

const MIME: Record<MimoResponseFormat, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
}

export class MimoTtsError extends RemoteTtsError {
  constructor(code: string, message: string) {
    super('MimoTtsError', code, message)
  }
}

/** `{baseUrl}/chat/completions`，容忍末尾斜杠与已带后缀；只接受无凭据的 https 或回环 http。 */
export function mimoChatUrl(baseUrl: string): string {
  return resolveTtsEndpointUrl(baseUrl, '/chat/completions', (message) => new MimoTtsError('mimo_bad_url', message))
}

/** 从 chat-completions 响应取音频 base64（choices[0].message.audio.data）。 */
export function extractMimoAudio(body: unknown): string | null {
  const root = typeof body === 'object' && body !== null ? (body as { choices?: unknown }) : null
  if (!Array.isArray(root?.choices) || root.choices.length === 0) return null
  const first = root.choices[0] as { message?: { audio?: { data?: unknown } } } | null
  const data = first?.message?.audio?.data
  return typeof data === 'string' && data.trim().length > 0 ? data : null
}

/** 严格解码 MiMo 的 base64 音频（复用 core：URL-safe/无填充归一化与非法字符拒绝）。 */
function decodeMimoAudio(data: string): Buffer {
  try {
    return Buffer.from(decodeBase64Strict(data))
  } catch {
    // core 抛 TtsProviderError('bad_audio_payload', ...)；对外错误码保持 mimo_bad_audio。
    throw new MimoTtsError('mimo_bad_audio', 'audio payload is not valid base64')
  }
}

export class MimoTtsEngine extends RemoteTtsEngineBase {
  private readonly options: MimoTtsOptions

  constructor(options: MimoTtsOptions) {
    let url: string | null = null
    let configError: MimoTtsError | undefined
    try {
      // 未配置 MiMo 专属 key 即视为未就绪（不发起必 401 的合成，也不借用别家 key）。
      if (!options.apiKey?.trim()) {
        throw new MimoTtsError('mimo_not_configured', 'mimo apiKey is not configured')
      }
      url = mimoChatUrl(options.baseUrl?.trim() || MIMO_DEFAULT_BASE_URL)
    } catch (e) {
      configError = e instanceof MimoTtsError ? e : new MimoTtsError('mimo_bad_url', 'bad baseUrl')
      url = null
    }
    const format = options.responseFormat ?? 'wav'
    const defaultVoice = (options.voice ?? '').trim() || MIMO_DEFAULT_VOICE
    super({
      kind: 'mimo',
      url,
      configError,
      voice: defaultVoice,
      fallbackVoice: defaultVoice,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs ?? 8000,
      cooldownMs: options.cooldownMs ?? 30000,
      fallback: options.fallback,
      fetchImpl: options.fetchImpl ?? fetch,
      now: options.now ?? Date.now,
      initialMime: MIME[format],
      makeError: (suffix, message) => new MimoTtsError(`mimo_${suffix}`, message),
    })
    this.options = options
  }

  /** 自然语言风格指令：配置的 instructions + 语速（MiMo 无 speed 字段，语速走风格控制）。 */
  private styleInstruction(rate: number | undefined): string {
    const parts: string[] = []
    const base = (this.options.instructions ?? '').trim()
    if (base) parts.push(base)
    if (rate !== undefined && Number.isFinite(rate) && rate > 0 && rate !== 1) {
      // 文案在 prompts.ts（模型面固定文案归口，避免 UI/文案红线误伤引擎文件）。
      parts.push(mimoSpeedInstruction(rate))
    }
    return parts.join('; ')
  }

  protected buildRequest(
    input: string,
    options: { voice?: string; rate?: number },
  ): { headers: Record<string, string>; body: Record<string, unknown> } {
    const messages: Array<{ role: string; content: string }> = []
    const instruction = this.styleInstruction(this.resolveRate(options))
    if (instruction) messages.push({ role: 'user', content: instruction })
    messages.push({ role: 'assistant', content: input })
    const body: Record<string, unknown> = {
      model: (this.options.model ?? '').trim() || MIMO_DEFAULT_MODEL,
      messages,
      audio: { voice: this.resolveVoice(options), format: this.options.responseFormat ?? 'wav' },
      stream: false,
    }
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    // MiMo 用 api-key 头（非 Bearer）；发送前 trim，避免用户粘贴带空格导致 401。
    headers['api-key'] = (this.options.apiKey ?? '').trim()
    return { headers, body }
  }

  protected async parseResponse(res: Response, signal: AbortSignal): Promise<{ buf: Buffer; mime: string }> {
    const rawBytes = await readBoundedStreamBytes(res, MAX_MIMO_JSON_BYTES, signal, () =>
      this.makeError('too_large', `response exceeds ${MAX_MIMO_JSON_BYTES} bytes`),
    )
    const rawJson = Buffer.from(rawBytes).toString('utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(rawJson)
    } catch {
      throw this.makeError('bad_payload', 'non-JSON response from MiMo TTS')
    }
    const data = extractMimoAudio(parsed)
    if (!data) throw this.makeError('empty_audio', 'empty audio')
    const buf = decodeMimoAudio(data)
    if (buf.length === 0) throw this.makeError('empty_audio', 'empty audio')
    // 实测：请求 mp3 时服务端仍返回 WAV → MIME 以真实字节为准，不信配置。
    // 200 不等于音频：网关可能回 HTML/JSON。魔数未知且 content-type 非音频 → 判失败（A2 审计）。
    const ctype = (res.headers.get('content-type') ?? '').toLowerCase()
    const sniffed = sniffAudioMime(buf, '')
    let mime: string
    if (sniffed) mime = sniffed
    else if (ctype.startsWith('audio/')) mime = ctype.split(';')[0].trim()
    else throw this.makeError('bad_payload', `non-audio response (content-type: ${ctype || 'none'})`)
    this.lastMime = mime
    return { buf, mime }
  }
}
