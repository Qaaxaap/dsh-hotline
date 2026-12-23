/**
 * hotline 设置面定义（从 index.ts 提取）。
 *
 * 包含设置值类型、平台默认值、schema 字段说明（DESC）、settings schema 工厂
 * 以及插件 Config 接口与 schema。宿主入口 index.ts 重新导出公开名称，保持
 * 既有导入方与 lib/index.d.ts 兼容。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { AsrReplacementSchema, type AsrReplacement } from './asr-replacements.ts'
import { TTS_ENGINE_KINDS, type TtsEngineKind } from './engine-kind.ts'
import { en } from './strings.ts'
import type { KokoroModel } from './tts-local.ts'

/**
 * 模型缓存目录平台默认值：Windows 用 LOCALAPPDATA，类 Unix 用 ~/.cache。
 * 跨平台一致约定（WINDOWS/macOS/Linux 均无需额外配置即可写入）。
 */
const defaultModelCacheDir = (): string =>
  process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'dsh-hotline', 'models')
    : join(homedir(), '.cache', 'dsh-hotline', 'models')

/** 识别后端：DeepSeek 云端（默认）或本地流式 ASR。 */
export type AsrBackend = 'deepseek' | 'local'
/** 打断方式：开口即打断（默认）、按住 Ctrl 才打断、关闭开口打断。 */
export type InterruptMode = 'open' | 'hold' | 'off'
/** Agent 运行中收到语音消息时的处理方式。 */
export type RunningMessageMode = 'steer' | 'queue' | 'cancel'
/** 唤醒词绑定类型：独占一个会话或群发到多个会话。 */
export type WakeNameType = 'exclusive' | 'group'

/**
 * 一个唤醒词条目。
 *
 * `typeSource` / `bindingSource` 记录当前类型和绑定由谁决定：用户设置优先，
 * Agent 注册不会覆盖来源为 user 的字段。
 */
export interface WakeNameEntry {
  name: string
  type: WakeNameType
  sessions: string[]
  typeSource: 'user' | 'agent'
  bindingSource: 'user' | 'agent'
}

/** 唤醒词条目 schema：供设置、持久化与 /hotline/wake-words 共用。 */
export const WakeNameEntrySchema: z<WakeNameEntry> = z.object({
  name: z.string().min(1).max(24).description('Chinese wake word; the name is also the keyword.'),
  type: z.union([z.const('exclusive'), z.const('group')]).default('exclusive'),
  sessions: z.array(z.string().min(1).max(128)).max(32).default([]),
  typeSource: z.union([z.const('user'), z.const('agent')]).default('agent'),
  bindingSource: z.union([z.const('user'), z.const('agent')]).default('agent'),
})

/**
 * Q15 设置命名空间：全部运行时旋钮（引擎/音色/预览/后续窗口/打断/静音/镜像/唤醒词等）。
 *
 * 官方分层（dsh-settings 契约）：resolve = schema(mergeLayers(base, 用户文档))——
 * schema 默认（平台常量）为最底、组合包 config 经 register 的 `base` 为第二顺位、
 * 设置面板（用户文档）最高。
 */
export interface VoiceSettingsValue {
  /** 朗读引擎：deepseek（默认，走 DSH textToSpeech）/ edge / vits / kokoro / openai / mimo。 */
  ttsEngine: TtsEngineKind
  /** Kokoro 模型精度（int8 默认 / fp32 音质更好；仅 kokoro 引擎生效，切换即时重建引擎）。 */
  kokoroModel: KokoroModel
  voice: string
  rate: number
  /** 静音停顿多少毫秒判定说完一句（默认 1500ms；端点由 host VAD 判定）。 */
  silenceMs: number
  /** 模型上游 host（空 = 默认源；国内网络可配 hf-mirror.com）。 */
  modelHost: string
  /** 自动朗读模型回复：off 从不朗读（默认，仅 hotline_speak）；voice 语音会话（收到语音消息）的回复；always 全部会话的模型回复。 */
  readAloud: 'voice' | 'always' | 'off'
  /** 字幕浮层（朗读时右下角显示当前句；默认开）。 */
  showCaptions: boolean
  /** 输入框上方状态条（默认开；关 = 状态全部收进麦克风按钮）。 */
  showStatusBar: boolean
  /** 回声门控阈值（dB）：开口打断要求残差高于回声地板此值。 */
  echoGateDb: number
  /** 进入/退出语音模式的快捷键（形如 Ctrl+Shift+V；留空则禁用快捷键）。 */
  shortcut: string
  /** 输入框有焦点时的切换快捷键（默认 Alt+Enter；留空则禁用）。 */
  composerShortcut: string
  /** 语音会话注入口语化提示词（默认开；仅当前语音目标的回复被注入）。 */
  spokenFormat: boolean
  /** 本地 ASR 的 SenseVoice 定稿重译（仅 asrBackend=local 时生效；默认关，需下载 228MB 模型）。 */
  senseVoice: boolean
  /** 工具调用提示音（默认关）：开启后 AI 调用工具时“滴”一声。 */
  toolBeep: boolean
  /** 本地 ASR 的 SenseVoice 逆文本归一化（数字/日期规范化，默认 true；仅 SenseVoice 生效）。 */
  senseITN: boolean
  /** 字幕字号档位 0=12px/1=14px/2=18px/3=24px（默认 0）。 */
  captionFontSize: 0 | 1 | 2 | 3
  /** 字幕宽度档位 0=50vw/1=70vw/2=90vw（默认 1）。 */
  captionMaxWidth: 0 | 1 | 2
  /** 让位语义 backchannel（默认 true）：朗读期用户说“嗯/对”等短应答时跳过当前句，不打断整段朗读。 */
  backchannelYield: boolean
  /** 打断语音抢救（默认 true）：打断时保留开口到打断生效之间的语音，并入新识别段。 */
  bargeInSalvage: boolean
  /** 用户纠错词表（默认空）：转写后替换 `[{from, to}]`，最终文本生效；设置卡片可视化管理。 */
  asrReplacements: AsrReplacement[]
  /** LLM 纠错（默认 false）：发送前对整条文本做一次“只改错别字/同音字/标点”的纠错；失败回退原文。 */
  llmCorrect: boolean
  /** E1 在线预设 id（'' = 手动沿用 Config 文件；已知 id 见 tts-openai.ts OPENAI_PRESETS；用户覆盖层专属，无 Config 基线）。 */
  openaiPreset: string
  /** 在线 TTS 端点覆盖（空 = 用预设/配置文件）。设置卡片可直接填，不必改 profile YAML。 */
  openaiBaseUrl: string
  /** 在线 TTS 模型覆盖（空 = 用预设/配置文件）。 */
  openaiModel: string
  /** 在线 TTS 的 key（空 = 用配置文件 apiKeys[预设]/apiKey）。仅主机侧持久化，不回传浏览器。 */
  openaiApiKey: string
  /** 按预设存的在线 TTS key 表（Q2 Key 跟预设走；键为预设 id，空条目 = 该预设未在面板配 key）。仅主机侧持久化。 */
  openaiApiKeys: Record<string, string>
  /** MiMo 的 key（空 = 用配置文件 mimoTts.apiKey）。同样只存主机侧、不回传。 */
  mimoApiKey: string
  /** 让位窗口时长（ms，500-3000，默认 1500）。 */
  yieldMs: number
  /** 识别后端：deepseek（默认，DSH speechToText 的 deepseek-asr）或 local（本地流式 ASR）。 */
  asrBackend: AsrBackend
  /** DeepSeek 识别失败时是否回退到本地 ASR（默认关；关时不下载本地 ASR 模型）。 */
  allowLocalFallback: boolean
  /** 始终待机监听（默认关）：未进入语音模式也保持监听，唤醒词可路由任意绑定会话。 */
  backgroundListening: boolean
  /** 后续追问窗口时长（ms，默认 10000）：唤醒或发送后窗口内直接说话，无需再唤醒。 */
  followUpWindowMs: number
  /** 识别完成后，有焦点页面显示最终文字的时长（ms，默认 2000；0 = 直接发送）。 */
  previewMs: number
  /** 打断方式：open 开口即打断（默认）/ hold 按住 Ctrl 才打断 / off 关闭开口打断。 */
  interruptMode: InterruptMode
  /** Agent 运行中收到语音消息时的处理方式：steer（默认）/ queue / cancel。 */
  runningMessageMode: RunningMessageMode
  /** 唤醒词列表（用户与 Agent 共用；用户设置优先）。 */
  wakeNames: WakeNameEntry[]
  /** 默认目标会话：没有命中唤醒词时的发送目标；进入语音模式时设为当前会话。 */
  defaultTargetSession: string
}

/** 平台常量默认（最底层；config base 与用户设置逐层覆盖）。 */
export const VOICE_SETTINGS_DEFAULTS: VoiceSettingsValue = {
  ttsEngine: 'deepseek',
  kokoroModel: 'int8',
  voice: 'zh-CN-XiaoxiaoNeural',
  rate: 1.1,
  silenceMs: 1500,
  modelHost: '',
  readAloud: 'off',
  showCaptions: true,
  showStatusBar: true,
  echoGateDb: 6,
  shortcut: 'Ctrl+Shift+V',
  composerShortcut: 'Alt+Enter',
  spokenFormat: true,
  senseVoice: false,
  toolBeep: false,
  senseITN: true,
  captionFontSize: 0,
  captionMaxWidth: 1,
  backchannelYield: true,
  bargeInSalvage: true,
  llmCorrect: false,
  openaiPreset: '',
  openaiBaseUrl: '',
  openaiModel: '',
  openaiApiKey: '',
  openaiApiKeys: {},
  mimoApiKey: '',
  asrReplacements: [],
  yieldMs: 1500,
  asrBackend: 'deepseek',
  allowLocalFallback: false,
  backgroundListening: false,
  followUpWindowMs: 10000,
  previewMs: 2000,
  interruptMode: 'open',
  runningMessageMode: 'steer',
  wakeNames: [],
  defaultTargetSession: '',
}

/**
 * schema 字段说明：取自词典英文版（单一来源，不再在此处另抄一份中文）。schema 属于机器可读面，以英文为国际默认；
 * 面向用户的字段说明由客户端设置卡片按界面语言经词典给出。
 */
const DESC = {
  ttsEngine: en.descTtsEngine,
  kokoroModel: en.descKokoroModel,
  voice: en.descVoice,
  rate: en.descRate,
  silenceMs: en.descSilence,
  modelHost: en.descModelHost,
  readAloud: en.descReadAloud,
  showCaptions: en.descShowCaptions,
  showStatusBar: en.descShowStatusBar,
  composerShortcut: en.descComposerShortcut,
  echoGateDb: en.descEchoGate,
  shortcut: en.descShortcut,
  spokenFormat: en.descSpokenFormat,
  senseVoice: en.descSenseVoice,
  toolBeep: en.descToolBeep,
  senseITN: en.descSenseITN,
  captionFontSize: en.descCaptionFontSize,
  captionMaxWidth: en.descCaptionMaxWidth,
  backchannelYield: en.descBackchannelYield,
  bargeInSalvage: en.descBargeInSalvage,
  llmCorrect: en.descLlmCorrect,
  openaiPreset: en.descOpenaiPreset,
  openaiBaseUrl: en.descOpenaiBaseUrl,
  openaiModel: en.descOpenaiModel,
  openaiApiKey: en.descOpenaiApiKey,
  openaiApiKeys: en.descOpenaiApiKeys,
  mimoApiKey: en.descMimoApiKey,
  asrReplacements: en.descAsrReplacements,
  yieldMs: en.descYieldMs,
  asrBackend: en.descAsrBackend,
  allowLocalFallback: en.descAllowLocalFallback,
  backgroundListening: en.descBackgroundListening,
  followUpWindowMs: en.descFollowUpWindow,
  previewMs: en.descPreviewMs,
  interruptMode: en.descInterruptMode,
  runningMessageMode: en.descRunningMessageMode,
  wakeNames: en.descWakeNames,
  defaultTargetSession: en.descDefaultTargetSession,
} as const

/** 以平台常量默认构造设置 schema。 */
export function createVoiceSettingsSchema(defs?: Partial<VoiceSettingsValue>): z<VoiceSettingsValue> {
  const d = { ...VOICE_SETTINGS_DEFAULTS, ...defs }
  return z.object({
    ttsEngine: z
      // 由 TTS_ENGINE_KINDS 派生：加新引擎只改 engine-kind.ts。
      .union(TTS_ENGINE_KINDS.map((k) => z.const(k)) as [z<TtsEngineKind>, ...Array<z<TtsEngineKind>>])
      .default(d.ttsEngine)
      .description(DESC.ttsEngine),
    kokoroModel: z.union([z.const('int8'), z.const('fp32')]).default(d.kokoroModel).description(DESC.kokoroModel),
    voice: z.string().default(d.voice).description(DESC.voice),
    rate: z.number().min(0.5).max(2).default(d.rate).description(DESC.rate),
    silenceMs: z.number().min(500).max(30000).default(d.silenceMs).description(DESC.silenceMs),
    modelHost: z.string().default(d.modelHost).description(DESC.modelHost),
    readAloud: z
      .union([z.const('voice'), z.const('always'), z.const('off')])
      .default(d.readAloud)
      .description(DESC.readAloud),
    showCaptions: z.boolean().default(d.showCaptions).description(DESC.showCaptions),
    showStatusBar: z.boolean().default(d.showStatusBar).description(DESC.showStatusBar),
    composerShortcut: z.string().default(d.composerShortcut).description(DESC.composerShortcut),
    echoGateDb: z.number().min(3).max(12).default(d.echoGateDb).description(DESC.echoGateDb),
    shortcut: z.string().default(d.shortcut).description(DESC.shortcut),
    spokenFormat: z.boolean().default(d.spokenFormat).description(DESC.spokenFormat),
    senseVoice: z.boolean().default(d.senseVoice).description(DESC.senseVoice),
    toolBeep: z.boolean().default(d.toolBeep).description(DESC.toolBeep),
    senseITN: z.boolean().default(d.senseITN).description(DESC.senseITN),
    captionFontSize: z
      .union([z.const(0), z.const(1), z.const(2), z.const(3)])
      .default(d.captionFontSize)
      .description(DESC.captionFontSize),
    captionMaxWidth: z
      .union([z.const(0), z.const(1), z.const(2)])
      .default(d.captionMaxWidth)
      .description(DESC.captionMaxWidth),
    backchannelYield: z.boolean().default(d.backchannelYield).description(DESC.backchannelYield),
    bargeInSalvage: z.boolean().default(d.bargeInSalvage).description(DESC.bargeInSalvage),
    llmCorrect: z.boolean().default(d.llmCorrect).description(DESC.llmCorrect),
    openaiPreset: z.string().default(d.openaiPreset).description(DESC.openaiPreset),
    openaiBaseUrl: z.string().default(d.openaiBaseUrl).description(DESC.openaiBaseUrl),
    openaiModel: z.string().default(d.openaiModel).description(DESC.openaiModel),
    openaiApiKey: z.string().role('secret').default(d.openaiApiKey).description(DESC.openaiApiKey),
    openaiApiKeys: z.dict(z.string()).default(d.openaiApiKeys ?? {}).description(DESC.openaiApiKeys),
    mimoApiKey: z.string().role('secret').default(d.mimoApiKey).description(DESC.mimoApiKey),
    asrReplacements: z.array(AsrReplacementSchema).max(200).default(d.asrReplacements).description(DESC.asrReplacements),
    yieldMs: z.number().min(500).max(3000).default(d.yieldMs).description(DESC.yieldMs),
    asrBackend: z
      .union([z.const('deepseek'), z.const('local')])
      .default(d.asrBackend)
      .description(DESC.asrBackend),
    allowLocalFallback: z.boolean().default(d.allowLocalFallback).description(DESC.allowLocalFallback),
    backgroundListening: z.boolean().default(d.backgroundListening).description(DESC.backgroundListening),
    followUpWindowMs: z.number().min(1000).max(60000).default(d.followUpWindowMs).description(DESC.followUpWindowMs),
    previewMs: z.number().min(0).max(10000).default(d.previewMs).description(DESC.previewMs),
    interruptMode: z
      .union([z.const('open'), z.const('hold'), z.const('off')])
      .default(d.interruptMode)
      .description(DESC.interruptMode),
    runningMessageMode: z
      .union([z.const('steer'), z.const('queue'), z.const('cancel')])
      .default(d.runningMessageMode)
      .description(DESC.runningMessageMode),
    wakeNames: z.array(WakeNameEntrySchema).max(50).default(d.wakeNames).description(DESC.wakeNames),
    defaultTargetSession: z.string().default(d.defaultTargetSession).description(DESC.defaultTargetSession),
  })
}

/** 兼容导出：平台常量默认 schema（供外部引用/自检）。 */
export const VoiceSettingsSchema: z<VoiceSettingsValue> = createVoiceSettingsSchema()

/** 插件配置（cordis.patch.yml / 设置面板可覆盖；默认值面向对话场景）。 */
export interface Config {
  /** 总开关；关闭时拒绝进入语音模式。 */
  enabled: boolean
  /** 模型缓存目录。 */
  cacheDir: string
  /** 模型上游 host；huggingface.co / hf-mirror.com 均可达。 */
  modelHost: string
  /** 朗读引擎：deepseek（DSH textToSpeech，默认）/ edge / vits / kokoro / openai / mimo。 */
  ttsEngine: TtsEngineKind
  /** Kokoro 模型精度（int8 默认 / fp32 音质更好）。 */
  kokoroModel: KokoroModel
  /** ttsEngine=openai 时的远程服务（host-only；key 不下发到客户端）。 */
  openaiTts: OpenAiTtsConfig
  /** ttsEngine=mimo 时的远程服务（host-only；**独立 key**，不与 openaiTts 共用）。 */
  mimoTts: MimoTtsConfig
  /** 允许局域网访问 /hotline/*（默认仅回环；开启后建议前置认证门）。 */
  allowLan: boolean
  asrReplacements: AsrReplacement[]
  /** 允许白名单之外的模型下载源（默认关；仅 https）。 */
  allowCustomModelHost: boolean
  /** 朗读音色（按 ttsEngine 取值；deepseek 跟随 DSH textToSpeech）。 */
  voice: string
  /** 朗读语速倍率。 */
  rate: number
  /** 静音停顿多少毫秒判定为说完一句。 */
  silenceMs: number
  // —— 以下为设置面板字段：0.1.7 起宿主把设置表单改由插件自身 Config 派生。 ——
  /** 自动朗读回复：off 从不朗读（默认）/ voice / always。 */
  readAloud: 'voice' | 'always' | 'off'
  /** 字幕浮层（朗读时右下角显示当前句；默认开）。 */
  showCaptions: boolean
  /** 输入框上方状态条（默认开；关 = 状态全部收进麦克风按钮）。 */
  showStatusBar: boolean
  /** 回声门控阈值（dB）：开口打断要求残差高于回声地板此值。 */
  echoGateDb: number
  /** 进入/退出语音模式的快捷键（形如 Ctrl+Shift+V；留空禁用）。 */
  shortcut: string
  /** 输入框有焦点时的切换快捷键（默认 Alt+Enter；留空禁用）。 */
  composerShortcut: string
  /** 语音会话注入口语化提示词（默认开；仅当前语音目标生效）。 */
  spokenFormat: boolean
  /** 本地 ASR 的 SenseVoice 定稿重译（默认关；仅 asrBackend=local 时生效）。 */
  senseVoice: boolean
  /** 工具调用提示音（默认关）。 */
  toolBeep: boolean
  /** 本地 ASR 的 SenseVoice 逆文本归一化（默认 true）。 */
  senseITN: boolean
  /** 字幕字号档位（0=12px/1=14px/2=18px/3=24px；默认 0）。 */
  captionFontSize: 0 | 1 | 2 | 3
  /** 字幕宽度档位（0=50vw/1=70vw/2=90vw；默认 1）。 */
  captionMaxWidth: 0 | 1 | 2
  /** 让位语义 backchannel（默认 true）。 */
  backchannelYield: boolean
  /** 打断语音抢救（默认 true；透传采集/切段逻辑）。 */
  bargeInSalvage: boolean
  /** LLM 纠错（默认 false）。 */
  llmCorrect: boolean
  /** 让位窗口时长（ms，500-3000，默认 1500）。 */
  yieldMs: number
  /** 识别后端：deepseek（默认）或 local。 */
  asrBackend: AsrBackend
  /** DeepSeek 识别失败时是否回退本地 ASR（默认 false）。 */
  allowLocalFallback: boolean
  /** 始终待机监听（默认 false）。 */
  backgroundListening: boolean
  /** 后续追问窗口（ms，默认 10000）。 */
  followUpWindowMs: number
  /** 识别完成后的预览时长（ms，默认 2000）。 */
  previewMs: number
  /** 打断方式（默认 open）。 */
  interruptMode: InterruptMode
  /** Agent 运行中收到语音消息的处理方式（默认 steer）。 */
  runningMessageMode: RunningMessageMode
  /** 唤醒词列表（默认空，不预置）。 */
  wakeNames: WakeNameEntry[]
  /** 默认目标会话（空 = 未设置）。 */
  defaultTargetSession: string
}

/** OpenAI 兼容远程 TTS（ttsEngine=openai）：任何实现 POST {baseUrl}/audio/speech 的服务。 */
export interface OpenAiTtsConfig {
  baseUrl: string
  apiKey: string
  /** 按预设 id 覆盖的 key（可选）。 */
  apiKeys: Record<string, string>
  model: string
  voice: string
  instructions: string
  responseFormat: 'mp3' | 'wav'
  timeoutMs: number
  /** 远程不可达/超时/报错时改用的本地引擎；none = 不回退。 */
  fallback: 'none' | 'vits' | 'kokoro'
  /** 回退引擎的音色（空 = 该引擎默认音色）。 */
  fallbackVoice: string
}

export const OpenAiTtsConfig: z<OpenAiTtsConfig> = z.object({
  baseUrl: z.string().default('').description('API base URL, e.g. https://api.openai.com/v1, https://openrouter.ai/api/v1 or a self-hosted server.'),
  apiKey: z.string().role('secret').default('').description('Bearer key; leave empty for servers without auth.'),
  apiKeys: z.dict(z.string().role('secret')).role('secret').default({}).description('Per-preset key override keyed by preset id (apiKeys[id] wins over apiKey).'),
  model: z.string().default('').description('Model name sent to the server.'),
  voice: z.string().default('').description('Default voice name on the server (the voice setting overrides it).'),
  instructions: z.string().default('').description('Optional style instructions for models that accept them.'),
  responseFormat: z.union([z.const('mp3'), z.const('wav')]).default('mp3'),
  timeoutMs: z.number().min(1000).max(60000).default(8000).description('Per-sentence timeout; slower counts as unavailable.'),
  fallback: z.union([z.const('none'), z.const('vits'), z.const('kokoro')]).default('none').description('Local engine used while the server is unreachable or slow.'),
  fallbackVoice: z.string().default('').description('Voice for the fallback engine (empty = its default).'),
})

/**
 * 小米 MiMo TTS 专属配置（**绝不复用 openaiTts.apiKey**）。
 * MiMo 用 `api-key` 头而非 Bearer，且端点属不同厂商。
 */
export interface MimoTtsConfig {
  apiKey: string
  baseUrl: string
  model: string
  voice: string
  instructions: string
  responseFormat: 'wav' | 'mp3'
  timeoutMs: number
  fallback: 'none' | 'vits' | 'kokoro'
  fallbackVoice: string
}

export const MimoTtsConfig: z<MimoTtsConfig> = z.object({
  apiKey: z.string().role('secret').default('').description('MiMo API key (sent as the api-key header; never reuse another vendor key here).'),
  baseUrl: z.string().default('https://api.xiaomimimo.com/v1').description('MiMo API base URL; defaults to the official endpoint.'),
  model: z.string().default('mimo-v2.5-tts').description('Model id: mimo-v2.5-tts / mimo-v2.5-tts-voicedesign / mimo-v2.5-tts-voiceclone.'),
  voice: z.string().default('mimo_default').description('Preset voice id (the voice setting overrides it).'),
  instructions: z.string().default('').description('Natural-language style instruction (emotion, dialect, pace).'),
  responseFormat: z.union([z.const('wav'), z.const('mp3')]).default('wav').description('Container format; raw pcm is not supported because it cannot be labelled with a decodable MIME.'),
  timeoutMs: z.number().min(1000).max(60000).default(8000).description('Per-sentence timeout; slower counts as unavailable.'),
  fallback: z.union([z.const('none'), z.const('vits'), z.const('kokoro')]).default('none').description('Local engine used while the server is unreachable or slow.'),
  fallbackVoice: z.string().default('').description('Voice for the fallback engine (empty = its default).'),
})

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  cacheDir: z.string().default(defaultModelCacheDir()),
  modelHost: z.string().default('https://huggingface.co'),
  ttsEngine: z.union(TTS_ENGINE_KINDS.map((k) => z.const(k)) as [z<TtsEngineKind>, ...Array<z<TtsEngineKind>>]).default('deepseek'),
  openaiTts: OpenAiTtsConfig,
  mimoTts: MimoTtsConfig,
  kokoroModel: z.union([z.const('int8'), z.const('fp32')]).default('int8'),
  allowLan: z.boolean().default(false),
  asrReplacements: z.array(AsrReplacementSchema).default([]),
  allowCustomModelHost: z.boolean().default(false),
  voice: z.string().default('zh-CN-XiaoxiaoNeural'),
  rate: z.number().min(0.5).max(2).default(1.1),
  silenceMs: z.number().min(500).max(30000).default(1500),
  readAloud: z.union([z.const('voice'), z.const('always'), z.const('off')]).default('off'),
  showCaptions: z.boolean().default(true),
  showStatusBar: z.boolean().default(true),
  echoGateDb: z.number().min(3).max(12).default(6),
  shortcut: z.string().default('Ctrl+Shift+V'),
  composerShortcut: z.string().default('Alt+Enter'),
  spokenFormat: z.boolean().default(true),
  senseVoice: z.boolean().default(false),
  toolBeep: z.boolean().default(false),
  senseITN: z.boolean().default(true),
  captionFontSize: z.union([z.const(0), z.const(1), z.const(2), z.const(3)]).default(0),
  captionMaxWidth: z.union([z.const(0), z.const(1), z.const(2)]).default(1),
  backchannelYield: z.boolean().default(true),
  llmCorrect: z.boolean().default(false),
  bargeInSalvage: z.boolean().default(true),
  yieldMs: z.number().min(500).max(3000).default(1500),
  asrBackend: z.union([z.const('deepseek'), z.const('local')]).default('deepseek'),
  allowLocalFallback: z.boolean().default(false),
  backgroundListening: z.boolean().default(false),
  followUpWindowMs: z.number().min(1000).max(60000).default(10000),
  previewMs: z.number().min(0).max(10000).default(2000),
  interruptMode: z.union([z.const('open'), z.const('hold'), z.const('off')]).default('open'),
  runningMessageMode: z.union([z.const('steer'), z.const('queue'), z.const('cancel')]).default('steer'),
  wakeNames: z.array(WakeNameEntrySchema).default([]),
  defaultTargetSession: z.string().default(''),
})
