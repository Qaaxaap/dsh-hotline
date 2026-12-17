/**
 * voice-mode 设置面定义（从 index.ts 提取）。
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
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'dsh-voice-mode', 'models')
    : join(homedir(), '.cache', 'dsh-voice-mode', 'models')

/**
 * Q15 设置命名空间：全部运行时旋钮（音色/语速/打断/静音/超时/镜像/自动发送/模式/口语化提示词）。
 *
 * 官方分层（dsh-settings 契约）：resolve = schema(mergeLayers(base, 用户文档))——
 * schema 默认（平台常量）为最底、组合包 config 经 register 的 `base` 为第二顺位、
 * 设置面板（用户文档）最高。因此：本文件 schema 默认全是平台常量；config 子集在
 * apply 期以 `{ base }` 传入。生效范围：voice/rate 即时（TTS 热切换）；spokenFormat 即时
 * （每次组装提示词时读取，对当前会话的后续回复生效）；其余下次进入生效。
 */
export interface VoiceSettingsValue {
  /** 朗读引擎：edge 微软云端（默认）/ vits 本地中文 / kokoro 本地中英；设置面板即时切换。 */
  ttsEngine: TtsEngineKind
  /** Kokoro 模型精度（int8 默认 / fp32 音质更好；仅 kokoro 引擎生效，切换即时重建引擎）。 */
  kokoroModel: KokoroModel
  voice: string
  rate: number
  interruptLevel: 0 | 1 | 2
  /** 静音停顿多少毫秒判定说完一句（Q5，默认 1500ms；端点优先由 host Silero VAD 判定）。 */
  silenceMs: number
  /** 空闲多少分钟自动退出语音模式（Q11，默认 5）。 */
  idleTimeoutMinutes: number
  /** 模型上游 host（空 = 默认源；国内网络可配 hf-mirror.com）。 */
  modelHost: string
  /** 定稿后是否自动发送（关 = 只进草稿，按住 Ctrl/松手仍可强制发送）。 */
  autoSend: boolean
  /** 切换回上次语音会话时自动恢复语音模式（默认关；省去每次切换会话后重新点麦克风）。 */
  autoResume: boolean
  /** 交互模式：toggle 持续聆听+自动端点断句；hold 按住说话、松手发送；once 说完一段、回复读完后自动退出。 */
  mode: 'toggle' | 'hold' | 'once'
  /** 朗读回复：voice 仅语音模式（默认）；always 当前可见会话的每条回复（含打字发送）；off 从不朗读。 */
  readAloud: 'voice' | 'always' | 'off'
  /** 字幕浮层（朗读时右下角显示当前句；默认开）。 */
  showCaptions: boolean
  /** 输入框上方状态条（默认开；关 = 状态全部收进麦克风按钮）。 */
  showStatusBar: boolean
  /** 打断方式：detect 自动探测本机回声消除状态（默认，未生效时切为长按打断）；auto 强制自动打断；manual 手动打断（外放推荐）。 */
  bargeInMode: 'auto' | 'manual' | 'detect'
  /** 回声门控阈值（dB）：自动打断要求残差高于回声地板此值（外放回声误打断调大、难打断调小）。 */
  echoGateDb: number
  /** 进入/退出语音模式的快捷键（形如 Ctrl+Shift+V；留空则禁用快捷键）。 */
  shortcut: string
  /** 输入框有焦点时的切换快捷键（默认 Alt+Enter；留空则禁用）。 */
  composerShortcut: string
  /**
   * 语音会话注入口语化提示词（默认开）：开启后，仅当前活跃语音会话的回复被注入
   * 「口语化短句、不用 Markdown 排版符号」提示词（assemble 时读取，实时生效；
   * 关掉即对后续回复失效；非语音会话不受影响）。
   */
  spokenFormat: boolean
  /** P4：SenseVoice 定稿重译（带标点 + ITN；默认开，关=只用流式 zipformer，省 228MB 模型）。 */
  senseVoice: boolean
  /** 唤醒词（空 = 关；如「你好小D」）：待机态说出后激活，避免误触。 */
  wakeWord: string
  /** 工具调用提示音（默认关）：开启后 AI 调用工具时"滴"一声。 */
  toolBeep: boolean
  /** 批 2：SenseVoice 逆文本归一化（数字/日期规范化，默认 true）。 */
  senseITN: boolean
  /** 批 3：字幕字号档位 0=小/1=标准/2=大/3=特大（默认 0 = 12px，I10 现状字节等价）。 */
  captionFontSize: 0 | 1 | 2 | 3
  /** 批 3：字幕宽度档位 0=50vw/1=70vw/2=90vw（默认 1 = 70vw）。 */
  captionMaxWidth: 0 | 1 | 2
  /** 批 5 / ADR-0008 Phase 1：让位语义 backchannel（默认 true = 朗读期用户说「嗯/对」自动跳过当前句）。
   *  关 = 不挂 onBackchannel 回调（行为等同改造前）。I10 豁免：默认开是产品决策，ADR-0008 已接受。 */
  backchannelYield: boolean
  /** Issue #15 批 1 / ADR-0012：打断语音抢救（默认 true = hardBreak 时把播放期预录环
   *  「语音起始-250ms」起的音频并入新识别段，修「打断吃句」）。关 = 回退丢句现状
   *  （外放+无原生 AEC 等回声劣化环境的逃生口）。I10 有意豁免见 ADR-0012。 */
  bargeInSalvage: boolean
  /** P1-3 用户纠错词表（默认空）：转写后替换 `[{from, to}]`，中间结果与定稿都生效；设置卡片可视化管理，命中计数见 /models/status。 */
  asrReplacements: AsrReplacement[]
  /** Issue #15 批 4：LLM 纠错（默认 false = 关）。开 = 发送前对整条草稿做一次
   *  「只改错别字/同音字/标点，保持原意」的纠错（复用宿主已配置模型，不引入新凭据）；
   *  失败/无模型/空结果一律回退原文。默认关 = 未申报的 I10 豁免+每条多一次 RTT/token。 */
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
  /** 批 G 任务 3：让位窗口时长（ms，500-3000，默认 1500）。
   *  onBackchannel 命中后 TTS 丢帧持续时间；hold 期内用户真要说则原 hardBreak 接管。 */
  yieldMs: number
}

/** 平台常量默认（最底层；config base 与用户设置逐层覆盖）。 */
export const VOICE_SETTINGS_DEFAULTS: VoiceSettingsValue = {
  ttsEngine: 'edge',
  kokoroModel: 'int8',
  voice: 'zh-CN-XiaoxiaoNeural',
  rate: 1.1,
  interruptLevel: 0,
  silenceMs: 1500,
  idleTimeoutMinutes: 5,
  modelHost: '',
  autoSend: true,
  autoResume: false,
  mode: 'toggle',
  readAloud: 'voice',
  showCaptions: true,
  showStatusBar: true,
  // 批 7O（ADR-0006）：bargeInMode 默认 'auto' → 'detect'（I10 豁免：ADR-0006 已 accepted 拍板，
  // 老用户显式 auto 不受影响，新用户/未调过的用户开箱即对）。
  bargeInMode: 'detect',
  echoGateDb: 6,
  shortcut: 'Ctrl+Shift+V',
  composerShortcut: 'Alt+Enter',
  spokenFormat: true,
  senseVoice: true,
  wakeWord: '',
  toolBeep: false,
  senseITN: true,
  // 批 3：captionFontSize 默认 0（12px），与现状 client.tsx 外层 fontSize:12 视觉零变化；
  //   captionMaxWidth 默认 1（70vw）：视口 <686px 时窄于现状 480px；≈686px 时接近；>686px 时宽于 480px（取舍见 schema description）。
  captionFontSize: 0,
  captionMaxWidth: 1,
  // 批 5：backchannel 默认 true（产品决策；关 = 不挂 onBackchannel 回调，行为等同改造前）。
  backchannelYield: true,
  // Issue #15 批 1 / ADR-0012：打断抢救默认开（I10 有意豁免：默认体验破损=本 issue 存在原因）。
  bargeInSalvage: true,
  // Issue #15 批 4：LLM 纠错默认关（默认开=未申报的 I10 豁免+每条多一次 RTT/token）。
  llmCorrect: false,
  // E1：在线预设默认空 = 手动（沿用 Config 文件值，零行为变化）。
  openaiPreset: '',
  openaiBaseUrl: '',
  openaiModel: '',
  openaiApiKey: '',
  // Q2 Key 跟预设走：面板按预设存的 key 表（空对象 = 全未配）。
  openaiApiKeys: {},
  mimoApiKey: '',
  // P1-3：纠错词表默认空（与 Config 层 asrReplacements 默认 [] 对齐）。
  asrReplacements: [],
  // 批 G 任务 3：让位窗口默认 1500ms（与改造前批 5 行为字节等价；用户可调 500-3000ms）。
  yieldMs: 1500,
}

/**
 * schema 字段说明：取自词典英文版（单一来源，不再在此处另抄一份中文）。schema 属于机器可读面（settings.describe /
 * 配置文档），以英文为国际默认；面向用户的字段说明由客户端设置卡片按界面语言经词典给出。
 */
const DESC = {
  ttsEngine: en.descTtsEngine,
  kokoroModel: en.descKokoroModel,
  voice: en.descVoice,
  rate: en.descRate,
  interruptLevel: en.descInterrupt,
  silenceMs: en.descSilence,
  idleTimeoutMinutes: en.descIdle,
  modelHost: en.descModelHost,
  autoSend: en.descAutoSend,
  autoResume: en.descAutoResume,
  mode: en.descMode,
  readAloud: en.descReadAloud,
  showCaptions: en.descShowCaptions,
  showStatusBar: en.descShowStatusBar,
  composerShortcut: en.descComposerShortcut,
  bargeInMode: en.descBargeIn,
  echoGateDb: en.descEchoGate,
  shortcut: en.descShortcut,
  spokenFormat: en.descSpokenFormat,
  senseVoice: en.descSenseVoice,
  wakeWord: en.descWakeWord,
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
} as const

/** 以平台常量默认构造设置 schema。 */
export function createVoiceSettingsSchema(defs?: Partial<VoiceSettingsValue>): z<VoiceSettingsValue> {
  const d = { ...VOICE_SETTINGS_DEFAULTS, ...defs }
  return z.object({
    ttsEngine: z
      // 由 TTS_ENGINE_KINDS 派生：加新引擎只改 engine-kind.ts（Standards ⑤）。
      .union(TTS_ENGINE_KINDS.map((k) => z.const(k)) as [z<TtsEngineKind>, ...Array<z<TtsEngineKind>>])
      .default(d.ttsEngine)
      .description(
        DESC.ttsEngine,
      ),
    kokoroModel: z
      .union([z.const('int8'), z.const('fp32')])
      .default(d.kokoroModel)
      .description(
        DESC.kokoroModel,
      ),
    voice: z
      .string()
      .default(d.voice)
      .description(
        DESC.voice,
      ),
    rate: z.number().min(0.5).max(2).default(d.rate).description(DESC.rate),
    interruptLevel: z
      .union([z.const(0), z.const(1), z.const(2)])
      .default(d.interruptLevel)
      .description(
        DESC.interruptLevel,
      ),
    silenceMs: z.number().min(500).max(30000).default(d.silenceMs).description(DESC.silenceMs),
    idleTimeoutMinutes: z.number().min(1).max(120).default(d.idleTimeoutMinutes).description(DESC.idleTimeoutMinutes),
    modelHost: z.string().default(d.modelHost).description(DESC.modelHost),
    autoSend: z.boolean().default(d.autoSend).description(DESC.autoSend),
    // 批 7N 重做 5/5：与 strings.ts descAutoResume 同步——明确「下次进入语音会话即生效」。
    autoResume: z.boolean().default(d.autoResume).description(DESC.autoResume),
    mode: z
      .union([z.const('toggle'), z.const('hold'), z.const('once')])
      .default(d.mode)
      .description(DESC.mode),
    readAloud: z
      .union([z.const('voice'), z.const('always'), z.const('off')])
      .default(d.readAloud)
      .description(DESC.readAloud),
    showCaptions: z.boolean().default(d.showCaptions).description(DESC.showCaptions),
    showStatusBar: z.boolean().default(d.showStatusBar).description(DESC.showStatusBar),
    composerShortcut: z.string().default(d.composerShortcut).description(DESC.composerShortcut),
    bargeInMode: z
      .union([z.const('auto'), z.const('manual'), z.const('detect')])
      .default(d.bargeInMode)
      .description(DESC.bargeInMode),
    echoGateDb: z
      .number()
      .min(3)
      .max(12)
      .default(d.echoGateDb)
      .description(
        DESC.echoGateDb,
      ),
    shortcut: z
      .string()
      .default(d.shortcut)
      .description(DESC.shortcut),
    spokenFormat: z
      .boolean()
      .default(d.spokenFormat)
      .description(DESC.spokenFormat),
    senseVoice: z
      .boolean()
      .default(d.senseVoice)
      .description(DESC.senseVoice),
    wakeWord: z.string().default(d.wakeWord).description(DESC.wakeWord),
    toolBeep: z
      .boolean()
      .default(d.toolBeep)
      .description(DESC.toolBeep),
    senseITN: z
      .boolean()
      .default(d.senseITN)
      .description(DESC.senseITN),
    captionFontSize: z
      .union([z.const(0), z.const(1), z.const(2), z.const(3)])
      .default(d.captionFontSize)
      .description(
        DESC.captionFontSize,
      ),
    captionMaxWidth: z
      .union([z.const(0), z.const(1), z.const(2)])
      .default(d.captionMaxWidth)
      .description(
        DESC.captionMaxWidth,
      ),
    backchannelYield: z
      .boolean()
      .default(d.backchannelYield)
      .description(
        DESC.backchannelYield,
      ),
    // Issue #15 批 1 / ADR-0012：打断语音抢救（默认 true，I10 有意豁免）。
    bargeInSalvage: z
      .boolean()
      .default(d.bargeInSalvage)
      .description(
        DESC.bargeInSalvage,
      ),
    // Issue #15 批 4：LLM 纠错（默认 false）。
    llmCorrect: z
      .boolean()
      .default(d.llmCorrect)
      .description(
        DESC.llmCorrect,
      ),
    // E1：在线预设 id（'' = 手动沿用 Config 文件；已知 id 见 tts-openai.ts OPENAI_PRESETS）。
    openaiPreset: z
      .string()
      .default(d.openaiPreset)
      .description(
        DESC.openaiPreset,
      ),
    // 2026-11-19：在线 TTS 的 URL/模型/key 允许在设置卡片里填（不必改 profile YAML）。
    openaiBaseUrl: z.string().default(d.openaiBaseUrl).description(DESC.openaiBaseUrl),
    openaiModel: z.string().default(d.openaiModel).description(DESC.openaiModel),
    // secret：GET /settings 会把它抹成空串，只回 hasOpenaiApiKey 布尔；POST 可写。
    openaiApiKey: z.string().role('secret').default(d.openaiApiKey).description(DESC.openaiApiKey),
    // Q2 Key 跟预设走：面板按预设存的 key 表（值须为字符串；非字符串由 zod 拒收回 400）。
    openaiApiKeys: z.dict(z.string()).default(d.openaiApiKeys ?? {}).description(DESC.openaiApiKeys),
    mimoApiKey: z.string().role('secret').default(d.mimoApiKey).description(DESC.mimoApiKey),
    // P1-3：用户纠错词表（默认空；非法条目由 zod 整表拒绝，POST 回 400；上限 200 条与设置卡片一致，防超大覆盖层）。
    asrReplacements: z
      .array(AsrReplacementSchema)
      .max(200)
      .default(d.asrReplacements)
      .description(
        DESC.asrReplacements,
      ),
    yieldMs: z
      .number()
      .min(500)
      .max(3000)
      .default(d.yieldMs)
      .description(
        DESC.yieldMs,
      ),
  })
}

/** 兼容导出：平台常量默认 schema（供外部引用/自检）。 */
export const VoiceSettingsSchema: z<VoiceSettingsValue> = createVoiceSettingsSchema()

/** 插件配置（cordis.patch.yml / 设置面板可覆盖；默认值面向对话场景）。 */
export interface Config {
  /** 总开关；关闭时拒绝进入语音模式（toggle 返回 403）。 */
  enabled: boolean
  /** 模型缓存目录。 */
  cacheDir: string
  /** 模型上游 host；huggingface.co / hf-mirror.com 均可达（§4 已验证）。 */
  modelHost: string
  /** 朗读引擎：edge（微软云端，默认）/ vits（本地中文）/ kokoro（本地中英，回复文本不出本机）。 */
  ttsEngine: TtsEngineKind
  /** Kokoro 模型精度（int8 默认 / fp32 音质更好）。 */
  kokoroModel: KokoroModel
  /** ttsEngine=openai 时的远程服务（host-only；key 不下发到客户端）。 */
  openaiTts: OpenAiTtsConfig
  /** ttsEngine=mimo 时的远程服务（host-only；**独立 key**，不与 openaiTts 共用）。 */
  mimoTts: MimoTtsConfig
  /** 允许局域网访问 /voice-mode/*（默认仅回环；开启后建议前置认证门）。 */
  allowLan: boolean
  asrReplacements: AsrReplacement[] // 转写后替换表（人名/英文词听错时改写，中间结果与定稿都生效）
  /** 允许白名单之外的模型下载源（默认关；仅 https）。 */
  allowCustomModelHost: boolean
  /** 朗读音色（按 ttsEngine 取值：vits 说话人名 / kokoro sid / edge ShortName）。 */
  voice: string
  /** 朗读语速倍率（Q15 设置可改）。 */
  rate: number
  /** 打断灵敏度档位：0 高门槛（默认）/ 1 中 / 2 低（Q10）。 */
  interruptLevel: 0 | 1 | 2
  /** 静音停顿多少毫秒判定为说完一句（Q5，默认 1500ms）。 */
  silenceMs: number
  /** 空闲多少分钟自动退出语音模式（Q11，默认 5）。 */
  idleTimeoutMinutes: number
  // —— 以下 15 项为设置面板字段：0.1.7 起宿主把设置表单改由插件自身 Config
  //    派生（ctx.settings.register 已移除），故须与 VoiceSettingsValue 一一对应。 ——
  /** 定稿后是否自动发送（关 = 只进草稿，按住 Ctrl/松手仍可强制发送）。 */
  autoSend: boolean
  /** 切换回上次语音会话时自动恢复语音模式（默认关）。 */
  autoResume: boolean
  /** 交互模式：toggle 持续聆听+自动端点断句；hold 按住说话、松手发送；once 说完一段、回复读完后自动退出。 */
  mode: 'toggle' | 'hold' | 'once'
  /** 朗读回复：voice 仅语音模式（默认）；always 当前可见会话的每条回复（含打字发送）；off 从不朗读。 */
  readAloud: 'voice' | 'always' | 'off'
  /** 字幕浮层（朗读时右下角显示当前句；默认开）。 */
  showCaptions: boolean
  /** 输入框上方状态条（默认开；关 = 状态全部收进麦克风按钮）。 */
  showStatusBar: boolean
  /** 打断方式：detect 自动探测本机回声消除状态（默认）/ auto 强制自动 / manual 手动（外放推荐）。 */
  bargeInMode: 'auto' | 'manual' | 'detect'
  /** 回声门控阈值（dB）：自动打断要求残差高于回声地板此值。 */
  echoGateDb: number
  /** 进入/退出语音模式的快捷键（形如 Ctrl+Shift+V；留空禁用）。 */
  shortcut: string
  /** 输入框有焦点时的切换快捷键（默认 Alt+Enter；留空禁用）。 */
  composerShortcut: string
  /** 语音会话注入口语化提示词（默认开；仅活跃语音会话生效）。 */
  spokenFormat: boolean
  /** P4：SenseVoice 定稿重译（带标点 + ITN；默认开）。 */
  senseVoice: boolean
  /** 唤醒词（空 = 关；如「你好小D」）。 */
  wakeWord: string
  /** 工具调用提示音（默认关）。 */
  toolBeep: boolean
  /** 批 2：SenseVoice 逆文本归一化（默认 true）。 */
  senseITN: boolean
  /** 批 3：字幕字号档位 0=12px/1=14px/2=18px/3=24px（默认 0）。 */
  captionFontSize: 0 | 1 | 2 | 3
  /** 批 3：字幕宽度档位 0=50vw/1=70vw/2=90vw（默认 1）。 */
  captionMaxWidth: 0 | 1 | 2
  /** 批 5 / ADR-0008：让位语义 backchannel（默认 true）。 */
  backchannelYield: boolean
  /** Issue #15 批 1 / ADR-0012：打断语音抢救（默认 true；透传 asr.ts AsrConfig.bargeInSalvage）。 */
  bargeInSalvage: boolean
  /** Issue #15 批 4：LLM 纠错（默认 false = 关；透传 client.tsx 发送前纠错预步）。 */
  llmCorrect: boolean
  /** 批 G：让位窗口时长（ms，500-3000，默认 1500）。 */
  yieldMs: number
}

/** OpenAI 兼容远程 TTS（ttsEngine=openai）：任何实现 POST {baseUrl}/audio/speech 的服务。 */
export interface OpenAiTtsConfig {
  baseUrl: string
  apiKey: string
  /**
   * 按预设 id 覆盖的 key（可选）。一个 key 字段无法服务多家服务商：
   * 硅基流动/OpenRouter/OpenAI/自建各需自己的 key，切换预设时不换 key 必然 401（本轮实测痛点）。
   * 优先级：apiKeys[预设 id] > apiKey。两者都 host-only，绝不下发浏览器。
   */
  apiKeys: Record<string, string>
  model: string
  voice: string
  instructions: string
  responseFormat: 'mp3' | 'wav'
  timeoutMs: number
  /** 远程不可达/超时/报错时改用的本地引擎；none = 不回退（失败照常重试后跳过该句）。 */
  fallback: 'none' | 'vits' | 'kokoro'
  /** 回退引擎的音色（空 = 该引擎默认音色）。 */
  fallbackVoice: string
}

export const OpenAiTtsConfig: z<OpenAiTtsConfig> = z.object({
  baseUrl: z.string().default('').description('API base URL, e.g. https://api.openai.com/v1, https://openrouter.ai/api/v1 or a self-hosted server.'),
  apiKey: z.string().role('secret').default('').description('Bearer key; leave empty for servers without auth.'),
  apiKeys: z.dict(z.string().role('secret')).role('secret').default({}).description('Per-preset key override keyed by preset id (apiKeys[id] wins over apiKey). Keeps one credential per provider without editing the single key on every switch.'),
  model: z.string().default('').description('Model name sent to the server.'),
  voice: z.string().default('').description('Default voice name on the server (the voice setting overrides it).'),
  instructions: z.string().default('').description('Optional style instructions for models that accept them.'),
  responseFormat: z.union([z.const('mp3'), z.const('wav')]).default('mp3'),
  timeoutMs: z.number().min(1000).max(60000).default(8000).description('Per-sentence timeout; slower counts as unavailable.'),
  fallback: z.union([z.const('none'), z.const('vits'), z.const('kokoro')]).default('none').description('Local engine used while the server is unreachable or slow.'),
  fallbackVoice: z.string().default('').description('Voice for the fallback engine (empty = its default).'),
})

/**
 * 小米 MiMo TTS 专属配置（A1 审计 Blocker：**绝不复用 openaiTts.apiKey**）。
 * MiMo 用 `api-key` 头而非 Bearer，且端点属不同厂商——共用一份 key 等于一键切引擎就把
 * 一家厂商的密钥交给另一家。用户需显式填写自己的 MiMo key。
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
  ttsEngine: z.union(TTS_ENGINE_KINDS.map((k) => z.const(k)) as [z<TtsEngineKind>, ...Array<z<TtsEngineKind>>]).default('edge'),
  openaiTts: OpenAiTtsConfig,
  mimoTts: MimoTtsConfig,
  kokoroModel: z.union([z.const('int8'), z.const('fp32')]).default('int8'),
  allowLan: z.boolean().default(false),
  asrReplacements: z.array(AsrReplacementSchema).default([]),
  allowCustomModelHost: z.boolean().default(false),
  voice: z.string().default('zh-CN-XiaoxiaoNeural'),
  // I3（Issue #15 审查 Important）：数值旋钮补 min/max，与 VoiceSettingsValue schema
  // （createVoiceSettingsSchema）逐字段一致。早年 Config 层是裸 z.number()——cordis.patch.yml
  // 手滑写 rate:5 会得到五倍速朗读、silenceMs:10 会把每句话按音节碎切，且没有任何一层会拦。
  // 两层同界：Config 是 baseline、settings schema 是覆盖层，任一层失守都让非法值直达运行时。
  rate: z.number().min(0.5).max(2).default(1.1),
  interruptLevel: z.union([z.const(0), z.const(1), z.const(2)]).default(0),
  silenceMs: z.number().min(500).max(30000).default(1500),
  idleTimeoutMinutes: z.number().min(1).max(120).default(5),
  // 设置面板字段（与 VoiceSettingsValue 一一对应；0.1.7+ 由插件自身 Config 派生读取）。
  // 注意：刻意不标 .volatile() —— schemastery 3.18.4 的 volatile 会破坏 schema 函数
  // 调用形态（sv({}) → {field:{}}），而 0.1.5-rc.3 起的设置分层会调用插件 Config 做
  // merge，{} 透过 mergeLayers 污染并触发 ValidationError（2026-09-23 实测）。
  // 0.1.7 功能读取走 config 直接读，不依赖 volatile（仅官方 UI 自动投影受影响，
  // 本插件自带 settings-form 设置面板 + /voice-mode/config，不受影响）。
  autoSend: z.boolean().default(true),
  autoResume: z.boolean().default(false),
  mode: z.union([z.const('toggle'), z.const('hold'), z.const('once')]).default('toggle'),
  readAloud: z.union([z.const('voice'), z.const('always'), z.const('off')]).default('voice'),
  showCaptions: z.boolean().default(true),
  showStatusBar: z.boolean().default(true),
  bargeInMode: z.union([z.const('auto'), z.const('manual'), z.const('detect')]).default('detect'),
  // I3 + M7（zod 界）：echoGateDb / yieldMs 与 settings schema 同界（3-12 dB / 500-3000ms）。
  // client 与 NumberField 虽会 clamp，但那只是 UI 兜底——Config 层无界时 YAML 手滑
  // 仍可把回声门阈设成 0（句句误打断）或让位窗口设成 60000（让位后一分钟不说话）。
  echoGateDb: z.number().min(3).max(12).default(6),
  shortcut: z.string().default('Ctrl+Shift+V'),
  composerShortcut: z.string().default('Alt+Enter'),
  spokenFormat: z.boolean().default(true),
  senseVoice: z.boolean().default(true),
  wakeWord: z.string().default(''),
  toolBeep: z.boolean().default(false),
  senseITN: z.boolean().default(true),
  captionFontSize: z.union([z.const(0), z.const(1), z.const(2), z.const(3)]).default(0),
  captionMaxWidth: z.union([z.const(0), z.const(1), z.const(2)]).default(1),
  backchannelYield: z.boolean().default(true),
  // Issue #15 批 4：LLM 纠错默认关。
  llmCorrect: z.boolean().default(false),
  // Issue #15 批 1 / ADR-0012：打断语音抢救（默认 true，I10 有意豁免）。
  bargeInSalvage: z.boolean().default(true),
  // I3 + M7（zod 界）：500-3000ms，与 settings schema 一致。
  yieldMs: z.number().min(500).max(3000).default(1500),
})
