/**
 * 逐会话 TTS 队列：串行合成 + SSE 广播。
 *
 * 合成引擎抽象为 TtsEngine 接口——EdgeTtsEngine（微软云端 Edge TTS）与本地
 * VITS/Kokoro（tts-local.ts）都实现同一接口，队列/分句/打断/退避逻辑完全复用。
 *
 * 分块转发协议（P1-1，与 client 拼帧兼容）：引擎整句合成得到 Buffer 后，pump
 * 以「单个 chunk + final 帧」下发——Edge 与本地引擎统一走同一协议，客户端按句
 * 拼帧解码起播（本地 VITS/Kokoro 为单 chunk WAV，Edge 为单 chunk MP3）。
 *
 * 打断（Q2/Q8）：cancel() 提升会话 epoch——积压句子全弃，合成中句子在下一
 * chunk 到达时被丢弃，实现真正的静音。
 */
import { MsEdgeTTS, OUTPUT_FORMAT, type ProsodyOptions } from 'msedge-tts'
import { stripEmotionTags } from './emotion.ts'
import { redactSecrets } from './redact.ts'
import type { TtsEngineKind } from './engine-kind.ts'

/** 合成引擎统一接口（云端/本地实现互替）。 */
export interface TtsEngine {
  /** 产出音频的 MIME（audio/mpeg = Edge；audio/wav = 本地 VITS/Kokoro）。 */
  readonly mime: string
  /**
   * 是否允许自动重试「已提交但失败」的合成请求。缺省 true。
   *
   * 按字符计费的云端引擎（DeepSeek TTS）声明 false：一次提交失败即失败，
   * 不 sleep、不重试，避免重复计费。队列只认 `retryable === false` 这一明确声明；
   * 未声明或为 true 时沿用旧的最多 3 次重试与 400/800ms 退避。
   */
  readonly retryable?: boolean
  /**
   * 单句最大合成尝试次数（含首次提交）。可选；`retryable === false` 优先固定为 1，
   * 否则合法正整数覆盖默认值 3。仅供兼容只提供 maxAttempts 的引擎实现。
   */
  readonly maxAttempts?: number
  /** 热更新音色/语速（设置变更即时生效）。 */
  updateVoice(voice: string, rate?: number): void
  /** 合成一段文本为音频字节；失败抛错（上层退避重试）。 */
  synthesize(text: string, options?: { voice?: string; rate?: number }): Promise<Buffer>
  /**
   * 合成并同时返回该段音频的 MIME（可选；远程引擎按真实字节嗅探，并发下必须随结果返回）。
   * 未实现时调用方回落到 `synthesize` + `engine.mime`。
   */
  synthesizeWithMime?(
    text: string,
    options?: { voice?: string; rate?: number },
  ): Promise<{ buf: Buffer; mime: string }>
  /** 打断：立刻中止在途合成并释放计算资源（本地引擎杀子进程；下一句自动重建）。 */
  interrupt?(): void
  /** 释放引擎资源（插件卸载/热重载）。 */
  close(): Promise<void>
  /** 引擎/模型现状（设置面板状态区轮询；可选）。 */
  status?(): TtsEngineStatus
  /** 预热/下载本地模型并初始化（设置面板「下载」按钮；Edge 无操作，缺省不实现）。 */
  prepare?(): Promise<void>
}

/** 单个模型文件的存在状态（用于设置面板现状展示）。 */
export interface TtsFileStatus {
  name: string
  exists: boolean
  size: number
}

/** 本地引擎某模型的组状态（仓库内文件 + 就绪/加载/失败）。 */
export interface TtsModelGroup {
  repo: string
  /** 组内全部必需文件已就绪（校验通过）。 */
  ready: boolean
  /** 正在初始化/加载（下载/子进程 init）。 */
  loading: boolean
  /** 最近一次加载/下载错误（可读字符串）。 */
  error?: string
  files: TtsFileStatus[]
}

/** 引擎/模型现状（设置面板轮询）。 */
export interface TtsEngineStatus {
  /** 当前生效引擎。 */
  engine: TtsEngineKind
  /** 当前引擎是否就绪（本地：模型校验 + 子进程 init；edge：恒 true）。 */
  ready: boolean
  /** 当前引擎正在初始化/加载。 */
  loading: boolean
  /** 当前引擎最近一次错误。 */
  error?: string
  /** 最近一次错误的稳定错误码（可选；客户端据此翻译，无码则展示 error 原文）。 */
  errorCode?: string
  /** 云引擎是否需要鉴权 key（宿主按引擎/预设判定；本地/edge 不填）。 */
  keyRequired?: boolean
  /** 云引擎是否解析到非空 key（只回布尔，不含 key 本身；本地/edge 不填）。 */
  keyPresent?: boolean
  /** 当前模型下载进度（本地引擎下载时；edge 无）。 */
  progress?: { file: string; percent: number }
  /** 当前引擎的模型组（edge 无 local）。 */
  local?: TtsModelGroup
}

/** TTS 分块帧（P1-1）：单 chunk 合成场景下 chunkId 固定 0，final=true 帧携带字幕文本。 */
export interface TtsChunkFrame {
  sessionId: string
  /** 句序号（句级不变；客户端按句拼帧）。 */
  sentenceId: number
  /** utterance 标识（playbackId）：客户端播放回执按它 + sentenceId 关联工具调用。 */
  playbackId?: string
  /** 句在 utterance 内的序号（0 起；与全局单调的 sentenceId 不同）。 */
  sentenceIndex?: number
  /** utterance 总句数（客户端可据此判断回执是否收齐）。 */
  sentenceCount?: number
  /** 朗读来源：auto = 自动朗读，tool = hotline_speak 工具。 */
  kind?: 'auto' | 'tool'
  /** 播放目标页（由 host 决定，队列只透传）。 */
  targetTabId?: string
  /** chunk 序号（句内递增；单 chunk 场景恒为 0）。 */
  chunkId: number
  /** true = 本句最后一个 chunk，此后客户端拼帧完成可起播。 */
  final: boolean
  /** 句子文本（剥离 markdown 后；仅 final 帧携带）。 */
  text?: string
  /** base64 音频分片。 */
  audio: string
  /** 音频 MIME（client 据此构造 Blob 类型：audio/wav 或 audio/mpeg）。 */
  mime?: string
}

export type FrameListener = (frame: TtsChunkFrame) => void

/** enqueue 的可选元数据；缺省保持旧行为（帧不含扩展字段）。 */
export interface TtsEnqueueMeta {
  /** utterance 标识；同一 utterance 的句子共用。 */
  playbackId?: string
  /** 句在 utterance 内的序号（0 起）；登记过 utterance 且缺省时由队列按入队顺序补。 */
  sentenceIndex?: number
  /** utterance 总句数；缺省取登记值。 */
  sentenceCount?: number
  kind?: 'auto' | 'tool'
  targetTabId?: string
}

/** utterance 合成完成（全部句已下发或按空音频丢弃；不含播放回执）。 */
export interface UtteranceComplete {
  playbackId: string
  sessionId?: string
  sentenceCount: number
  /** 成功下发 final 帧的句数（客户端应会为这些句回执）。 */
  broadcast: number
  /** 空音频整句丢弃的句数（无帧、无需回执）。 */
  dropped: number
}

/** utterance 合成失败（首句重试耗尽/不可重试引擎一次失败）。 */
export interface UtteranceFailure {
  playbackId: string
  sessionId: string
  sentenceIndex?: number
  text: string
  /** 原始异常（引擎抛出的对象）。 */
  error: unknown
  /** 已脱敏的错误描述。 */
  message: string
  /** 引擎异常自带的稳定错误码（若存在字符串 `code`）。 */
  code?: string
  /** 实际尝试次数（不可重试引擎为 1）。 */
  attempts: number
}

/** utterance 被取消（stop/cancel/cancelPlayback/setEngine/close 等队列级取消）。 */
export interface UtteranceCancellation {
  playbackId: string
  sessionId: string
  reason: string
}

/** utterance 登记：总句数与完成/失败/取消回调。 */
export interface UtteranceRegistration {
  playbackId: string
  sentenceCount: number
  sessionId?: string
  kind?: 'auto' | 'tool'
  targetTabId?: string
  onComplete?: (result: UtteranceComplete) => void
  onFailed?: (failure: UtteranceFailure) => void
  onCancelled?: (info: UtteranceCancellation) => void
}

export interface TtsQueueOptions {
  engine: TtsEngine
  onError?: (sessionId: string) => void
  onSkip?: (sessionId: string, text: string, streak: number) => void
  onRetry?: (sessionId: string, attempt: number, maxAttempts: number) => void
  onIdle?: (sessionId: string) => void
  /** R15：置 true 后 onIdle 只在 host 确认回合结束（noteTurnEnd）后发出；synthBudgetMs 限制单句总重试耗时。 */
  awaitTurnEnd?: boolean
  synthBudgetMs?: number
  /**
   * 全局串行模式：所有会话的句子共用一个 FIFO 队列、一次只合成/下发一句；
   * 帧仍携带真实 sessionId。缺省 false = 旧行为（每会话独立队列，会话间可并发）。
   */
  global?: boolean
}

const MP3_MAGIC = 0xff

/** setMetadata 的统一选项：句子/词边界回调都不需要（帧内无字幕元数据）。 */
const TTS_METADATA = { wordBoundaryEnabled: false, sentenceBoundaryEnabled: false } as const

/** Edge 音色列表请求超时（ms）：库内 axios 无超时，调用侧 race 兜底（M4）。 */
const EDGE_VOICES_TIMEOUT_MS = 30000

function prosodyFromRate(rate?: number): ProsodyOptions | undefined {
  if (rate !== undefined && rate > 0 && rate !== 1) return { rate }
  return undefined
}

/** 合法 MP3 帧以同步字开头；空音频（如英文音色读不了中文）视同无效。 */
function isValidMp3(buf: Buffer): boolean {
  return buf.length > 0 && buf[0] === MP3_MAGIC
}

/**
 * XML 实体转义（& < > " '）。
 *
 * B-3 根因：msedge-tts 的 SSML 模板把文本**原样插值**（_SSMLTemplate 里直接
 * `${input}`），不做任何转义。文本含 & 或 < 时 SSML 非良构 → 上游
 * 「Stream closed before...」→ 队列重试 3 次耗尽 → tts-skip（用户听到「跳过一句」，
 * 连败时甚至「朗读服务不可用」——整句不读）。
 * 注：裸 > 是良构 XML，不属触发字符；此处仍按 XML 规范一并转义（对合成结果无影响）。
 */
function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * 空音频判定：0 字节，或 44 字节 RIFF/WAVE 且 data 块 size=0（旧形态的空 WAV）。
 * 命中 = 「合成成功但无内容」（Edge 遇到纯情绪标签句即返回 0 字节）——不该下发帧，
 * 也不该占掉全局句号或计失败（详见 pump 里的丢弃分支）。
 */
function isEmptyAudio(buf: Buffer): boolean {
  if (buf.length === 0) return true
  if (buf.length !== 44) return false
  if (buf.toString('latin1', 0, 4) !== 'RIFF') return false
  if (buf.toString('latin1', 8, 12) !== 'WAVE') return false
  if (buf.toString('latin1', 36, 40) !== 'data') return false
  return buf.readUInt32LE(40) === 0
}

/** Edge TTS 引擎（微软语音服务，云端；被朗读文本发送到微软）。 */
export class EdgeTtsEngine implements TtsEngine {
  private voice: string
  private rate?: number
  /** 在途连接→每调用独立中止态：并发试听与朗读不互相清零 aborted，interrupt/close 即时生效（I9）。 */
  private active = new Map<{ close: () => void | Promise<void> }, { aborted: boolean }>()
  /** 便于单测注入打桩（默认真实 msedge-tts）。 */
  private readonly createTts: () => MsEdgeTTS

  constructor(voice = 'zh-CN-XiaoxiaoNeural', rate?: number, createTts?: () => MsEdgeTTS) {
    this.voice = voice
    this.rate = rate
    this.createTts = createTts ?? (() => new MsEdgeTTS())
  }

  /**
   * 立刻中止在途合成：关闭底层连接并置位每调用中止标志 → audioStream 结束 → synthesize 必以错误返回。
   * 此前该引擎没有 interrupt，cancel 只能等库超时（连接 10s / 合成无活动 60s），
   * 「停止朗读」后最长 60s 仍在合成。
   */
  interrupt(): void {
    for (const [t, state] of this.active) {
      state.aborted = true
      try {
        void t.close()
      } catch {
        // ignore
      }
    }
    this.active.clear()
  }

  readonly mime = 'audio/mpeg'

  updateVoice(voice: string, rate?: number): void {
    this.voice = voice
    if (rate !== undefined && Number.isFinite(rate)) this.rate = rate
  }

  async synthesize(text: string, options: { voice?: string; rate?: number } = {}): Promise<Buffer> {
    // B-3：先剥情绪标签（Edge 不支持这些自定义标签；且标签里的 < 会让 SSML 非良构），
    // 再转义 XML 实体（& < > " '）——msedge-tts 的 SSML 模板原样插值文本，
    // 不转义则上游断流 → 队列重试耗尽 → tts-skip（整句不读）。
    const spoken = escapeXmlText(stripEmotionTags(text))
    // 纯标签句（如「<laugh>」）：剥完只剩空白 → 零网络合成（不建连接、不重试）；
    // 0 字节由队列层按空音频整句丢弃（不发帧、不占句号）。
    if (spoken.trim() === '') return Buffer.alloc(0)
    const tts = this.createTts()
    const state = { aborted: false }
    this.active.set(tts, state)
    try {
      await tts.setMetadata(
        options.voice ?? this.voice,
        OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
        TTS_METADATA,
      )
      if (state.aborted) throw new Error('tts interrupted')
      const { audioStream } = tts.toStream(spoken, prosodyFromRate(options.rate ?? this.rate))
      const chunks: Buffer[] = []
      for await (const chunk of audioStream) {
        if (state.aborted) throw new Error('tts interrupted')
        chunks.push(chunk as Buffer)
      }
      // I9：interrupt() 正常关流时循环直接结束而不进循环体，须在循环外复检，禁止把截断音频当成功返回。
      if (state.aborted) throw new Error('tts interrupted')
      const buf = Buffer.concat(chunks)
      if (!isValidMp3(buf)) throw new Error('empty or invalid audio')
      return buf
    } finally {
      this.active.delete(tts)
      try {
        await tts.close()
      } catch {
        // ignore
      }
    }
  }

  async close(): Promise<void> {
    // I9：关闭引擎时立刻中止所有在途 Edge 连接，避免卸载/切换后连接滞留至超时。
    this.interrupt()
  }
}

/** Edge 音色列表（重命名缓存；/hotline/voices 用；失败抛错由调用方处理）。 */
let edgeVoicesCache: Array<{ ShortName: string; Locale: string; Gender: string; FriendlyName: string }> | null = null
export async function listEdgeVoices(force = false): Promise<Array<{ ShortName: string; Locale: string; Gender: string; FriendlyName: string }>> {
  if (edgeVoicesCache && !force) return edgeVoicesCache
  const tts = new MsEdgeTTS()
  try {
    // M4（Issue #15 审查 Minor）：补超时。MsEdgeTTS.getVoices() 内部是无超时的
    // axios.get（msedge-tts 2.1.0 只给 WebSocket 连接/合成设了 deadline，音色列表
    // 这条 REST 不在其列）——上游挂住时 /voices 路由的 Promise 永不 settle，
    // 设置面板「选 Edge 音色」转圈到浏览器超时，且 tts 实例悬挂。库不暴露信号，
    // 故在调用侧用 Promise.race 兜底（库内超时只覆盖 WS，与 models.ts 同思路：
    // 只兜「上游不响应」，不限制正常往返）。
    // R2 验真轮：超时 timer 落定后也 clear（与 asr-host.ts senseP 的 M2 同一反模式：
    // 持句柄 + race 落定即 clear）。注意 impact 表述要如实——早年实现带了 `.unref()`，
    // **unref 的 timer 不阻挠进程自然退出**（实测仅挂一个 unref 30s timer 的进程 37ms
    // 即退出），所以这里不是「修退出阻塞」。clear 的价值有两条：
    //  1) 避免长会话累积悬挂句柄——/voices 每次调用留一个 30s timer，设置面板反复
    //     拉取音色（或 force 刷新）即累积，虽不阻退出但仍常驻 timer 堆；
    //  2) 与 asr-host senseP 修法统一——那一处的 timer **没有** unref（是 ref'd），
    //     不 clear 真的会拖住 host 退出，两处同一模式便于对照审查。
    // 已知测试局限：「只 unref 不 clear」这一中间态在外部不可观测
    // （getActiveResourcesInfo / _getActiveHandles 均不报 unref'd timer），故回归测试
    // 只能锁「clear 到位」，抓不住回退到 unref-only——已在 test/host-fixes.test.mjs 注明。
    let voicesTimer: ReturnType<typeof setTimeout> | null = null
    const voices = await Promise.race([
      tts.getVoices(),
      new Promise<never>((_, reject) => {
        voicesTimer = setTimeout(() => reject(new Error('edge voices request timed out')), EDGE_VOICES_TIMEOUT_MS)
      }),
    ]).finally(() => {
      if (voicesTimer) clearTimeout(voicesTimer)
    })
    edgeVoicesCache = voices.map((v) => ({
      ShortName: v.ShortName,
      Locale: v.Locale,
      Gender: v.Gender,
      FriendlyName: v.FriendlyName,
    }))
    return edgeVoicesCache
  } finally {
    try {
      await tts.close()
    } catch {
      // ignore
    }
  }
}

interface QueuedSentence {
  text: string
  epoch: number
  /** 真实会话 id（全局模式下同一队列混排多会话；默认模式恒等于队列键）。 */
  sessionId: string
  /** 解析后的 utterance 关联（入队时按 meta/登记计算；帧与回调共用）。 */
  playbackId?: string
  sentenceIndex?: number
  sentenceCount?: number
  kind?: 'auto' | 'tool'
  targetTabId?: string
  /** 单句级取消：只作废这一句（cancelPlayback / 全局模式按会话 cancel），不影响同队列其他句。 */
  cancelled?: boolean
}

interface SessionQueue {
  pending: QueuedSentence[]
  busy: boolean
  /** 当前在途句（合成中；供按会话/按 playbackId 取消时精确定位）。 */
  active?: QueuedSentence
  /** I8：退避冷却中的重启计时器（非 undefined 表示处于退避窗，新 enqueue 不得绕过立即起泵）。 */
  backoffTimer?: ReturnType<typeof setTimeout>
  /** cancel() 时提升；携带旧 epoch 的句子被丢弃。 */
  epoch: number
  /** TTS 不可达已通知过（去重，直到下一帧成功才复位）。 */
  errorNotified: boolean
  /** 连续被跳过的句数（任一句合成成功即清零）：区分「偶发抖动」与「云端整体不可用」。 */
  failStreak: number
  /** 错误退避毫秒（成功后清零）。 */
  backoff: number
}

/** 已登记 utterance 的进行中状态（完成/失败/取消各至多触发一次）。 */
interface UtteranceState {
  playbackId: string
  sessionId?: string
  sentenceCount: number
  kind?: 'auto' | 'tool'
  targetTabId?: string
  /** 下一条未指定 sentenceIndex 的句子自动分配的序号。 */
  nextIndex: number
  /** 已记账的句序号集合（广播成功或空音频丢弃）；防重复入账。 */
  done: Set<number>
  broadcast: number
  dropped: number
  onComplete?: (result: UtteranceComplete) => void
  onFailed?: (failure: UtteranceFailure) => void
  onCancelled?: (info: UtteranceCancellation) => void
}

/** 全局串行队列在 queues 表中的保留键（不会与会话 id 冲突）。 */
const GLOBAL_QUEUE_KEY = '\u0000global'
/** 旧默认重试次数（引擎未声明 retryable/maxAttempts 时）。 */
const DEFAULT_MAX_SYNTH_ATTEMPTS = 3

/** 解析引擎的单句最大尝试次数：`retryable === false` > `maxAttempts` > 旧默认 3。 */
function resolveMaxAttempts(engine: TtsEngine): number {
  if (engine.retryable === false) return 1
  const n = engine.maxAttempts
  if (typeof n === 'number' && Number.isFinite(n) && n >= 1) return Math.floor(n)
  return DEFAULT_MAX_SYNTH_ATTEMPTS
}

/** 从引擎异常里取稳定错误码（只认字符串 `code` 字段）。 */
function errorCodeOf(error: unknown): string | undefined {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code.length > 0) return code
  }
  return undefined
}

export class TtsQueue {
  /**
   * 各会话队列：只在**有活**时存在（见 pump finally 的退休处置），不再随历史会话数增长。
   *
   * R15（Issue #15 T-3）：本表原先每会话留一个空 SessionQueue 且永不回收，而所有对外
   * 清理入口都是 cancel()（index.ts:1007/1376/1390/1409/1665）——cancel 按设计必须保留
   * 队列对象，故 turn 退出路径下这张表只增不减（量级 = 历史会话数，非本次回归）。
   * 真正的回收点只能是「队列已排空、泵已收工」的那一刻。
   *
   * 【不变式：seq 单调】回收绝不能让某会话的 sentenceId 归零或回退——client 的
   * rejectSeqUpTo（client.tsx:1359/1385，`frame.sentenceId <= rejectLine` 即丢弃）记的是
   * 「本会话已见过的最大句号」，新句必须**大于**它，否则新回复前 N 句被静默丢弃（静音）。
   * 这正是 index.ts:1376/1409 与 setEngine B1 都写明「用 cancel 而非 prune 保 seq 连续」
   * 的同一条理由，也是不用 prune() 回收的直接原因。
   * 故 seq 已上移为本类的全局计数器（见下方 seq），会话维度不再持有任何 seq 状态——
   * 这样「回收」与「seq 不归零」不再互相排斥：会话回来时拿到的必然是一个比它历史上
   * 任何一句都大的句号（全局单调在会话上的投影必然严格递增）。
   */
  private readonly queues = new Map<string, SessionQueue>()
  /** 全局串行模式（缺省 false = 旧每会话独立队列）。 */
  private readonly global: boolean
  /** utterance 登记表（仅登记过的 utterance 触发完成/失败/取消回调）。 */
  private readonly utterances = new Map<string, UtteranceState>()
  /**
   * 句序号发号器（**全局**，非每会话）。
   *
   * 为什么不是每会话：每会话 seq 必须活到会话彻底消失，可任何「活到会话消失」的形态
   * （墓碑表、有界 LRU 淘汰）都只是把同一张永不回收的表换个名字——LRU 淘汰后该会话再回来
   * 仍会 seq 归零，仍撞 rejectSeqUpTo。全局计数器则让「会话维度 seq 状态」根本不存在，
   * 回收得以无条件成立。
   *
   * 只在成功广播时自增（pump 的 `const sentenceId = this.seq++` 位于成功分支内），
   * 与改动前逐字等价。client 只把 sentenceId 用于**比较**（`> rejectLine` 放行、
   * `!== curSentenceId` 重建拼帧缓冲），从不假设连续或小值——见 client.tsx:1354
   * 「host 的 sentenceId 跨回合单调递增，新回合必然 > 线」。
   */
  private seq = 0
  private readonly listeners = new Set<FrameListener>()
  private engine: TtsEngine
  /** TTS 全体不可达通知（每会话去重，成功后复位）。 */
  private readonly onError?: (sessionId: string) => void
  /** 单句合成重试耗尽被跳过通知；onRetry 为单句重试进度通知，synthBudgetMs 为单句重试总预算。 */
  private readonly onSkip?: (sessionId: string, text: string, streak: number) => void
  private readonly onRetry?: (sessionId: string, attempt: number, maxAttempts: number) => void
  private readonly synthBudgetMs: number
  /** 某会话队列跑空（无在途、无积压）：「说完就关」据此判定朗读真正结束；口径见 openTurns。 */
  private readonly onIdle?: (sessionId: string) => void
  /**
   * R15（Issue #15 Important-2）：回合闸门——「队列排空」≠「回合结束」。
   *
   * 缺陷（逐行核对 8c0368a）：onIdle 原义「排空一次即发」，无「回合是否真正结束」约束。
   * 而 host 在**每一条** llm/stream 的 finally 都把 turn 打回 listening（index.ts:1875，
   * 于是一条流结束 = 回合结束）。带工具调用的 agent 在第一轮流结束与第二轮开始之间存在
   * 秒级到分钟级的空档：第一段文本排空 → tts-idle → 客户端 ttsDrained=true；播完、playing
   * =false → mic-gesture.onceFinished（sawRun && !running && ttsDrained && !playing）成立
   * → 维持 ONCE_SETTLE_MS=1.2s 后 exitMode('manual') → /toggle off → queue.cancel；第二轮
   * llm/stream 因 activeVoiceSession 已空不再被 tap（index.ts:957）→ **后半段回复永不朗读**，
   * 麦克风在 AI 还在干活时熄灭。非工具场景的等价触发是句间停顿 >1.2s。
   *
   * 修法：onIdle 降级为「候选空闲」，真正的结束信号由 host 在**回合真正结束**时确认——
   * 即宿主 dsh 的 `agent/turn-stopping`（契约原文「the model owes no response: no live
   * tool calls, no fresh steering」，正是工具空档与真回合结束的判别式），在那儿调
   * noteTurnEnd(sessionId)。队列侧：enqueue 视为「新回合在途」标记，pump finally 的排空
   * 回调在该标记存在时**不发**（那只是句间空档）；回合结束标记被清且队列已排空时补发。
   *
   * awaitTurnEnd 缺省 false = 闸门关闭，保持原语义（排空即发），供尚未接回合结束钩子的
   * 宿主零行为变化地兼容；置 true 后本集合才被 enqueue 填充。
   */
  private readonly awaitTurnEnd: boolean
  /** awaitTurnEnd 开启时：某会话当前有一轮可能仍在进行（已入队过文本、回合尚未确认结束）。 */
  private readonly openTurns = new Set<string>()
  /**
   * M7②（Issue #15 R11）：退避重启计时器句柄集。
   *
   * 漏洞：pump 失败退避路径的 `setTimeout(() => void this.pump(...), delay)` 不持句柄，
   * close() 无从取消。close 后计时器仍触发 pump → 若该会话还有 pending，就会调
   * engine.synthesize → 本地引擎 ensureReady() **重新 fork 合成子进程**——插件已卸载、
   * 引擎已 close，却留下一个孤儿子进程（热重载每代泄漏一个，CPU/内存常驻）。
   * 修法：句柄入集，触发即自摘；close() 时全量 clearTimeout（与 asr-host senseP、
   * listEdgeVoices 的 timer 修法同构）。
   */
  private readonly backoffTimers = new Set<ReturnType<typeof setTimeout>>()
  /**
   * R13（Issue #15 Important-1）：重试 sleep 计时器句柄集。
   *
   * 与 backoffTimers 分开而非合并：语义不同（一个是「失败退避后重启泵」，一个是
   * 「单句合成重试间的 sleep」），且 sleep 由 retrySleep 统一创建、落定即自摘。
   * 不持句柄的后果：close 落进 400/800ms sleep 窗口时，该 timer 仍会走完——
   * 残留一个 ref'd Timeout 拖住事件循环 ≤800ms（同型反模式家族第 5 处，
   * 前三处：asr-host senseP、listEdgeVoices、warmupSense；第四处 backoffTimers）。
   */
  private readonly retryTimers = new Set<{ timer: ReturnType<typeof setTimeout>; resolve: () => void }>()

  private clearBackoff(q: SessionQueue): void {
    if (q.backoffTimer !== undefined) {
      clearTimeout(q.backoffTimer)
      this.backoffTimers.delete(q.backoffTimer)
      q.backoffTimer = undefined
    }
  }

  /** R13 + I8：可取消的重试 sleep——句柄入集供 close() 取消并立刻 resolve，防止 pump 永久挂死。 */
  private retrySleep(ms: number): Promise<void> {
    // R14（探针 A 竞态）：close 后不得再入集。pump 挂在 await synthesize 时 close，
    // 在途合成被 engine.close() 的 kill→rejectAll 打回，catch 在 close 的 clear
    // **之后**才跑——此处若仍建 timer 就违背 close() 自述的不变式「clear 之后不得再有
    // 新 timer 入集」，残留一个 ≤800ms 的 ref'd Timeout 拖住事件循环。直接 resolve，
    // 让上层重试循环顶部的 closed 判序立即 break（也不白等一轮 sleep）。
    if (this.closed) return Promise.resolve()
    return new Promise((resolve) => {
      const entry = {
        timer: setTimeout(() => {
          this.retryTimers.delete(entry)
          resolve()
        }, ms),
        resolve,
      }
      this.retryTimers.add(entry)
    })
  }

  constructor(options: TtsQueueOptions) {
    this.engine = options.engine
    this.onError = options.onError
    this.onSkip = options.onSkip; this.onRetry = options.onRetry; this.synthBudgetMs = options.synthBudgetMs ?? 6000
    this.onIdle = options.onIdle
    this.awaitTurnEnd = options.awaitTurnEnd === true
    this.global = options.global === true
  }

  /**
   * R15（Issue #15 Important-2）：host 确认该会话的一轮作答**真正结束**（不会再有新的
   * llm/stream）时调用，接线点为宿主 dsh 的 `agent/turn-stopping`。
   *
   * 置 awaitTurnEnd 后：关闭该会话的在途标记；若队列此刻已排空则立即补发一次 onIdle
   * ——回合结束时 pump 的 finally 可能早已过去（最后一句播完时就发过「候选空闲」被
   * 闸门拦下），此时没有后续回调可等，必须在此补发。
   * 幂等/重复调用无害：重复触发时消费侧有 `!ttsDrained` 去重护栏（client.tsx:1189）。
   */
  noteTurnEnd(sessionId: string): void {
    if (this.closed) return // I-1 同构：close 后不得再对外发信号
    this.openTurns.delete(sessionId)
    if (!this.global && this.isIdle(sessionId)) this.queues.delete(sessionId)
    if (this.global) this.retireGlobalIfIdle()
    if (!this.awaitTurnEnd || !this.isIdle(sessionId)) return // 仍有在途/积压：排空时由 pump finally 发
    try {
      this.onIdle?.(sessionId)
    } catch {
      // 回调错误不影响队列
    }
  }

  /** 该会话当前无在途合成、无积压（未建队列也算空闲）。 */
  isIdle(sessionId: string): boolean {
    if (this.global) return !this.hasWorkForSession(sessionId)
    const q = this.queues.get(sessionId)
    return !q || (!q.busy && q.pending.length === 0)
  }

  /** 全局模式下某会话是否仍有在途或积压句。 */
  private hasWorkForSession(sessionId: string): boolean {
    const q = this.queues.get(GLOBAL_QUEUE_KEY)
    if (!q) return false
    if (q.active && q.active.sessionId === sessionId && !q.active.cancelled && q.active.epoch === q.epoch) return true
    return q.pending.some((it) => it.sessionId === sessionId && !it.cancelled && it.epoch === q.epoch)
  }

  /** 全局队列空闲且无未结束回合时退休它（与旧每会话队列回收同口径）。 */
  private retireGlobalIfIdle(): void {
    if (!this.global) return
    const q = this.queues.get(GLOBAL_QUEUE_KEY)
    if (!q) return
    if (q.busy || q.pending.length > 0 || q.backoffTimer !== undefined || this.openTurns.size > 0) return
    this.queues.delete(GLOBAL_QUEUE_KEY)
  }

  /**
   * R15（Issue #15 T-4）：回合作废——本轮**不会再有任何后续文本**，但与「回合正常结束」
   * （noteTurnEnd）不同的一点是：**不补发 onIdle**。
   *
   * 为何队列侧无法自行判断 abort（宿主侧实测 + 本文件调用点实测）：
   *  · 回合 abort 时宿主是 `catch → 直接重抛`：不派发 `agent/turn-stopping`、不派发
   *    `agent/error`、不经本插件的任何入口——队列侧**收不到任何信号**，无法自愈；
   *  · 唯一在队列侧与 abort「沾边」的入口是 cancel()，但它是五处语义完全不同的出口的
   *    共同出口，对队列可见的输入**只有 sessionId 一个**：/cancel「停止朗读」与用户打断
   *    (index.ts:1665)、进模式 (:1376)、退模式 (:1409)、会话让出 (:1007/:1390)。
   *    在 cancel() 里清 openTurns，「停止朗读」后队列排空就会补发一条 tts-idle → 把
   *    R15 Important-1（回合间空档误发致 mode:once 提前退出、后半段永不朗读）**重新
   *    引进来**。故这里刻意不挂 cancel()，宁可把区分权交回 host。
   *
   * 语义（与 noteTurnEnd 唯一的差别就是不发 onIdle）：
   *  · 只合闸门（清 openTurns）：此后该会话若还有句子读尽，pump finally 会正常补发；
   *    下一回合的 enqueue 也照常重开闸门，语义与 noteTurnEnd 之后完全一致。
   *  · 不主动补发：abort 时队列可能已空，此时该不该让 mode:once 立即收尾取决于 host
   *    的上下文（用户是否马上又要开口），队列无从判断。若 host 判定「abort 前已读尽」，
   *    在其后紧接一次 noteTurnEnd(sessionId) 即可补发（两次调用对 openTurns 幂等）。
   *
   * 接线点：宿主侧在判定回合被 abort / blocked / 空首步时调用（这三类路径都不派发
   * agent/turn-stopping——error 半边已由 ctx.on('agent/error') 覆盖，见 index.ts:1112）。
   */
  abandonTurn(sessionId: string): void {
    // 刻意**不**加 closed 守卫（与相邻 noteTurnEnd 的不对称是有意的）：本方法不发任何
    // 对外信号，而 close() 已在最早期同步 openTurns.clear()，故 close 之后再调用它对
    // 集合的操作恒为无操作——守卫无可观测后果。noteTurnEnd 的同守卫则确有后果（它会
    // 发 onIdle）。本仓只保留能用复现证据论证的判序，故不加。
    this.openTurns.delete(sessionId)
    if (this.global) this.retireGlobalIfIdle()
    else if (this.isIdle(sessionId)) this.queues.delete(sessionId)
  }

  /** 当前引擎音频 MIME（/preview 的 Content-Type 也用它）。 */
  get mime(): string {
    return this.engine.mime
  }

  /**
   * 运行时切换引擎（设置面板「朗读引擎」即时生效 / Kokoro 精度切换 / 清理模型缓存后重建）：
   * 关闭旧引擎、作废所有会话的在途与积压；新句子用新引擎合成。
   *
   * B1（Issue #15 审查 Blocker）：早年实现只 `this.queues.clear()`——不升各队列的
   * epoch，也不保留队列本身，两处都错：
   *  1) 孤儿泵不停播：在途 synthesize 完成后 `item.epoch === q.epoch` 恒真，旧引擎的
   *     帧继续下行，与新引擎的帧双轨广播（prune() 已修同一反模式，setEngine 漏修）；
   *  2) seq 归零撞拒绝线：删队列后重入的新 SessionQueue seq 从 0 起算，而 client 的
   *     sentenceId 拒绝线（rejectSeqUpTo）是「旧会话遗留的最大句号」，新回复前 N 句
   *     全部 ≤ 线被静默丢弃——正是 /toggle 用 cancel 而非 prune 保 seq 连续的同一条
   *     不变式（index.ts:1177 进模式 cancel / :1191 让出旧会话 cancel(previous) / :1210 退出 cancel）。
   * 故此处与 cancel() 同构：逐队列 epoch++ + 清积压，但保留 SessionQueue 对象本身。
   * R15 T-3 后这条顾虑的一半已由构造消除：seq 是**全局**发号器（不再随队列存亡），
   * 故即便队列对象事后被回收，重入的会话拿到的句号仍必然 > 旧线；但 epoch 仍必须
   * 逐队列提升才能压住孤儿泵，那部分保留原样。
   */
  setEngine(engine: TtsEngine): void {
    const old = this.engine
    this.engine = engine
    for (const q of this.queues.values()) {
      this.clearBackoff(q) // I8：切到新引擎立刻取消旧引擎的退避计时器并复位失败态
      q.epoch++ // 作废在途句：孤儿泵在下一句检查时 break，不再广播旧引擎帧
      for (const item of q.pending) {
        item.cancelled = true
      }
      if (q.active) {
        q.active.cancelled = true
      }
      q.pending.length = 0 // 弃掉积压（旧引擎的音色/语速已不适用）
      q.failStreak = 0
      q.errorNotified = false
      q.backoff = 0
    }
    // 切引擎会作废全部在途/积压：已登记的 utterance 一律按取消通知（tool 调用据此外置 interrupted）。
    this.cancelAllUtterances('engine-switched')
    void old.close().catch(() => {})
  }

  /** 动态更换音色/语速（设置即时生效；正在合成的句子不受影响）。 */
  updateVoice(voice: string, rate?: number): void {
    this.engine.updateVoice(voice, rate)
  }

  /** 当前引擎/模型现状（设置面板状态区轮询）。 */
  status(): TtsEngineStatus {
    const s = this.engine.status?.()
    if (s) return s
    // Edge 云端引擎：无本地模型，视为恒就绪。
    return { engine: 'edge', ready: true, loading: false }
  }

  /** 触发当前引擎预热/下载模型并初始化（设置面板「下载」按钮；Edge 为无操作）。 */
  async prepare(): Promise<void> {
    // Minor-8（Issue #15 R13，纵深防御）：close 后不得再触发引擎 prepare——
    // 否则会走到 ensureReady 重走模型校验 + fork（I-1 同一条后果链）。
    // 现实调用方（设置面板「下载」按钮）在插件卸载后不可达，故非现实缺陷；
    // 补早返使公开面自成闭环，不依赖调用方自觉。
    if (this.closed) return
    await this.engine.prepare?.()
  }

  /**
   * 一次性合成（设置卡「试听」用）：委托当前引擎；不干扰朗读队列的在途合成。
   * 失败（含非法音色）抛错。
   */
  async synthesize(text: string, options: { voice?: string; rate?: number } = {}): Promise<Buffer> {
    // Minor-8：同上——close 后 reject 而非触达已 close 的引擎（调用方本就在 await，
    // reject 与既有「失败抛错」语义一致，无需新错误码）。
    if (this.closed) throw new Error('tts queue closed')
    return this.engine.synthesize(text, options)
  }

  /**
   * 一次性合成并返回 MIME（试听/自测用）。
   * A2 审计 Important：不能 await 之后再读 engine.mime——引擎级「最近一次」状态在
   * 试听与朗读并发时会串味，客户端按错容器解码，整句无声。
   */
  async synthesizeWithMime(
    text: string,
    options: { voice?: string; rate?: number } = {},
  ): Promise<{ buf: Buffer; mime: string }> {
    if (this.closed) throw new Error('tts queue closed')
    const withMime = this.engine.synthesizeWithMime
    if (withMime) return withMime.call(this.engine, text, options)
    return { buf: await this.engine.synthesize(text, options), mime: this.engine.mime }
  }

  subscribe(listener: FrameListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * I-1（Issue #15 R12）：关闭闸门。close() 最早期置位，此后：
   *  · enqueue 不再入队/起泵；
   *  · pump 入口直接返回；
   *  · pump while 不再取新句（在途那句已发出的 synthesize 允许自然结束——无法取消，
   *    但其结果不再广播，因为客户端已断开、广播无接收方）；
   *  · finally 的 pending>0 分支不再重排（即时重启与 backoff timer 都不排）。
   * 缺此闸门时 close 后仍会触达 engine.synthesize，而 tts-local 的 close() 已把
   * child/childInit/ready 全置 null → ensureReady 首行守卫失效 → 重走模型校验 + fork
   * 新子进程（热重载每代泄漏一个孤儿子进程）。详见 close() 处注释。
   */
  private closed = false

  /**
   * 登记一个 utterance：总句数与完成/失败/取消回调。帧字段（playbackId/sentenceIndex/
   * sentenceCount）可由 enqueue 的 meta 提供；此处登记的可作为缺省来源，且便于
   * 调用方在全部句入队前就准备好回调。返回反登记函数（用于 signal 中止等清理）。
   *
   * 回调语义（各至多一次）：
   *  · onComplete：全部 sentenceCount 句都已成功下发 final 帧或按空音频丢弃；
   *  · onFailed：任一句合成失败（不可重试引擎首次失败即触发）；
   *  · onCancelled：stop/cancel/cancelPlayback/setEngine/prune/close 等队列级取消命中。
   */
  registerUtterance(reg: UtteranceRegistration): () => void {
    if (this.closed) return () => {}
    if (!reg.playbackId) return () => {}
    if (!Number.isFinite(reg.sentenceCount) || reg.sentenceCount < 1) return () => {}
    const state: UtteranceState = {
      playbackId: reg.playbackId,
      sessionId: reg.sessionId,
      sentenceCount: Math.floor(reg.sentenceCount),
      kind: reg.kind,
      targetTabId: reg.targetTabId,
      nextIndex: 0,
      done: new Set(),
      broadcast: 0,
      dropped: 0,
      onComplete: reg.onComplete,
      onFailed: reg.onFailed,
      onCancelled: reg.onCancelled,
    }
    this.utterances.set(reg.playbackId, state)
    return () => {
      if (this.utterances.get(reg.playbackId) === state) this.utterances.delete(reg.playbackId)
    }
  }

  /** 反登记 utterance（不触发回调）；用于调用方自行结算后的清理。 */
  unregisterUtterance(playbackId: string): void {
    this.utterances.delete(playbackId)
  }

  /**
   * 只取消某个 utterance（playbackId）尚未合成的句子，并作废其正在进行的合成；
   * 不影响同会话/其他会话的其他句子。返回是否命中了队列内容或登记。
   */
  cancelPlayback(playbackId: string, reason = 'cancelled'): boolean {
    if (this.closed) return false
    let touched = false
    const entries = [...this.queues.entries()]
    for (const [key, q] of entries) {
      if (q.pending.length > 0) {
        const kept: QueuedSentence[] = []
        for (const item of q.pending) {
          if (item.playbackId === playbackId) {
            item.cancelled = true
            touched = true
          } else kept.push(item)
        }
        if (kept.length !== q.pending.length) {
          q.pending = kept
          if (q.pending.length === 0) this.clearBackoff(q)
        }
      }
      if (q.pending.length === 0 && !q.busy && this.openTurns.size === 0) {
        if (this.global && key === GLOBAL_QUEUE_KEY) this.retireGlobalIfIdle()
        else if (!this.global && !q.backoffTimer) {
          // 默认模式下队列已空且泵未跑：与 cancel() 不同，此处可以安全回收空队列。
          this.queues.delete(key)
        }
      }
    }
    let matchingActive = false
    let otherActive = false
    for (const q of this.queues.values()) {
      if (q.active && !q.active.cancelled && q.active.epoch === q.epoch) {
        if (q.active.playbackId === playbackId) matchingActive = true
        else otherActive = true
      }
    }
    if (matchingActive) {
      for (const q of this.queues.values()) {
        if (q.active && q.active.playbackId === playbackId && !q.active.cancelled) {
          q.active.cancelled = true
          touched = true
        }
      }
      if (!otherActive) this.engine.interrupt?.()
    }
    if (this.utterances.has(playbackId)) {
      this.notifyUtteranceCancelled(playbackId, reason)
      touched = true
    }
    this.retireGlobalIfIdle()
    return touched
  }

  /**
   * 清空全部会话的积压并作废所有在途句（stop/interrupt 用）。已登记的 utterance
   * 全部按取消通知；被取消/停止的在途 synth 不再重试（与 cancel 同语义）。
   */
  cancelAll(reason = 'cancelled'): void {
    if (this.closed) return
    const affectedSessions = new Set<string>()
    const activeSessions = new Set<string>()
    let anyBusy = false
    for (const q of this.queues.values()) {
      this.clearBackoff(q)
      q.epoch++
      for (const item of q.pending) {
        item.cancelled = true
        affectedSessions.add(item.sessionId)
      }
      q.pending.length = 0
      if (q.active) {
        q.active.cancelled = true
        affectedSessions.add(q.active.sessionId)
        activeSessions.add(q.active.sessionId)
      }
      if (q.busy) anyBusy = true
    }
    if (anyBusy) this.engine.interrupt?.()
    this.cancelAllUtterances(reason)
    if (this.global) {
      this.retireGlobalIfIdle()
      for (const sid of affectedSessions) {
        if (activeSessions.has(sid)) continue // 在途会话由 pump 收尾时统一发 onIdle
        if (this.hasWorkForSession(sid)) continue
        this.emitIdleForSession(sid)
      }
    } else {
      for (const sid of affectedSessions) {
        if (activeSessions.has(sid)) continue
        if (this.isIdle(sid)) this.emitIdleForSession(sid)
      }
    }
  }

  /** 为某会话入队一句；若泵空闲则启动。meta 可选（旧调用保持原帧形状）。 */
  enqueue(sessionId: string, text: string, meta?: TtsEnqueueMeta): void {
    if (this.closed) return // I-1：关闭后不入队、不起泵（否则会以 closed 状态再调 synthesize）
    // R15：有文本到达 = 本轮仍在产出，旧的「回合已结束」标记作废。此后到 host 的
    // noteTurnEnd 之间，队列排空只是句间/轮次间的空档，不得据此判定朗读结束。
    if (this.awaitTurnEnd) this.openTurns.add(sessionId)
    const queueKey = this.global ? GLOBAL_QUEUE_KEY : sessionId
    let q = this.queues.get(queueKey)
    if (!q) {
      q = { pending: [], busy: false, epoch: 0, errorNotified: false, backoff: 0, failStreak: 0 }
      this.queues.set(queueKey, q)
    }
    const item = this.resolveQueuedItem(sessionId, text, meta, q.epoch)
    // 队列上限（防病理性积压失控）。20 → 500：长回复流式文本比 Edge 合成快时，
    // 积压超 20 就会静默丢最旧句子——「长话跳句」的另一来源。500 覆盖任意正常回复
    // 长度（每句仅几十字，内存无忧），仍留病理性护栏；超限告警而非静默。
    if (q.pending.length >= 500) {
      console.warn('[dsh-hotline] TTS queue overflow, dropping oldest sentence')
      const dropped = q.pending.shift()
      if (dropped) this.utteranceFailed(dropped, new Error('TTS queue overflow'), 0)
      // 溢出失败会结算并注销该 utterance；若新句所属 utterance 已被取消/失败，不得再入队
      // （否则队列仍会为已作废的句调用付费合成，帧到 coordinator 后才被丢弃）。
      if (item.playbackId && !this.utterances.has(item.playbackId)) return
    }
    q.pending.push(item)
    void this.pump(queueKey, q)
  }

  /**
   * 弃掉某会话的所有积压并作废正在合成的句子（打断）。之后入队的句子
   * 获得新 epoch 正常播放。同时立刻中止在途合成（本地引擎杀子进程释放 CPU）。
   *
   * 全局模式下只移除该会话的积压句、只作废属于该会话的在途句，不牵连同队列的
   * 其他会话；其他会话的句序与 epoch 保持不变。
   */
  cancel(sessionId: string): void {
    if (this.global) {
      this.cancelGlobalSession(sessionId)
      return
    }
    const q = this.queues.get(sessionId)
    const wasBusy = Boolean(q?.busy)
    const removedPlaybackIds = new Set<string>()
    if (q) {
      this.clearBackoff(q)
      q.epoch++
      for (const item of q.pending) {
        item.cancelled = true
        if (item.playbackId) removedPlaybackIds.add(item.playbackId)
      }
      if (q.active) {
        q.active.cancelled = true
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId)
      }
      q.pending.length = 0
    }
    // 立刻中止在途合成：本地引擎杀子进程释放 CPU（在途句已被作废；否则其
    // 满核合成会饿死主进程的 ASR 解码，打断后定稿等待可达分钟级——实测根因）。
    // 只有「本会话确实在合成」才转发 interrupt：
    // - 空闲 cancel（本会话没在合成）不该杀本地子进程，也不该误杀同引擎在途的 /preview；
    // - 他会话 busy 时要保护它们，同样不转发；
    // - 本会话在途时必须立刻中止（否则满核合成饿死 ASR 解码，打断后定稿等待可达分钟级）。
    const othersBusy = [...this.queues].some(([sid, other]) => sid !== sessionId && other.busy)
    if (wasBusy && !othersBusy) this.engine.interrupt?.()
    this.cancelUtterancesForSession(sessionId, 'cancelled', removedPlaybackIds)
  }

  /** 全局模式：只取消某会话的句（含在途句），不牵连同队列其他会话。 */
  private cancelGlobalSession(sessionId: string): void {
    const q = this.queues.get(GLOBAL_QUEUE_KEY)
    const removedPlaybackIds = new Set<string>()
    let activeCancelled = false
    if (q) {
      const kept: QueuedSentence[] = []
      for (const item of q.pending) {
        if (item.sessionId === sessionId) {
          item.cancelled = true
          if (item.playbackId) removedPlaybackIds.add(item.playbackId)
        } else kept.push(item)
      }
      q.pending = kept
      if (q.active && q.active.sessionId === sessionId) {
        q.active.cancelled = true
        activeCancelled = true
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId)
        this.engine.interrupt?.()
      }
      if (q.pending.length === 0) this.clearBackoff(q)
    }
    this.cancelUtterancesForSession(sessionId, 'cancelled', removedPlaybackIds)
    if (q && !activeCancelled && !this.hasWorkForSession(sessionId)) this.emitIdleForSession(sessionId)
    this.retireGlobalIfIdle()
  }

  /** 会话退出/被抢占时彻底清理其队列（防止 Map 长期累积）。 */
  prune(sessionId: string): void {
    if (this.global) {
      this.pruneGlobalSession(sessionId)
      return
    }
    const q = this.queues.get(sessionId)
    const removedPlaybackIds = new Set<string>()
    if (q) {
      // 双重奏根治：孤儿泵不死——prune 只 delete queue 不提升 epoch 时，旧 q 的 pump
      // 继续合成并广播旧回合句子（item.epoch === q.epoch 对旧 q 永真），与新泵并行 →
      // 客户端同时收到旧/新两套句子（双重奏）。提升 epoch 让孤儿泵在下一句检查时
      // break，停止广播。
      // R15 T-3 注：本方法全仓零调用点（正是「用 cancel 而非 prune」那条不变式的代价）。
      // 它当年之所以不能用于常规回收，是因为重入的新队列 seq 从 0 起算会撞 client 的
      // rejectSeqUpTo；seq 上移为全局发号器后该顾虑已消失，但**常规回收仍不该走它**：
      // prune 连 errorNotified 一起去重载体也丢掉，且不判「是否仍有在途泵」。日常回收
      // 由 pump finally 的排空退休承担，此方法保留为显式清理口，行为不变。
      this.clearBackoff(q)
      q.epoch++
      for (const item of q.pending) {
        item.cancelled = true
        if (item.playbackId) removedPlaybackIds.add(item.playbackId)
      }
      if (q.active) {
        q.active.cancelled = true
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId)
      }
      q.pending.length = 0
    }
    this.openTurns.delete(sessionId) // R15：随队列一并回收，防 openTurns 随会话数增长
    this.queues.delete(sessionId)
    this.cancelUtterancesForSession(sessionId, 'pruned', removedPlaybackIds)
  }

  /** 全局模式：只清理某会话的句与回合标记，不删共享队列。 */
  private pruneGlobalSession(sessionId: string): void {
    const q = this.queues.get(GLOBAL_QUEUE_KEY)
    const removedPlaybackIds = new Set<string>()
    if (q) {
      const kept: QueuedSentence[] = []
      for (const item of q.pending) {
        if (item.sessionId === sessionId) {
          item.cancelled = true
          if (item.playbackId) removedPlaybackIds.add(item.playbackId)
        } else kept.push(item)
      }
      q.pending = kept
      if (q.active && q.active.sessionId === sessionId) {
        q.active.cancelled = true
        if (q.active.playbackId) removedPlaybackIds.add(q.active.playbackId)
      }
      if (q.pending.length === 0) this.clearBackoff(q)
    }
    this.openTurns.delete(sessionId)
    this.cancelUtterancesForSession(sessionId, 'pruned', removedPlaybackIds)
    this.retireGlobalIfIdle()
  }

  /** 计算入队句的 utterance 关联（meta 优先；登记表补缺省并自动分配句序号）。 */
  private resolveQueuedItem(
    sessionId: string,
    text: string,
    meta: TtsEnqueueMeta | undefined,
    epoch: number,
  ): QueuedSentence {
    const item: QueuedSentence = { text, epoch, sessionId }
    const utt = meta?.playbackId ? this.utterances.get(meta.playbackId) : undefined
    const playbackId = meta?.playbackId ?? utt?.playbackId
    if (playbackId !== undefined) item.playbackId = playbackId
    let sentenceIndex = meta?.sentenceIndex
    if (utt) {
      if (utt.sessionId === undefined) utt.sessionId = sessionId
      if (sentenceIndex === undefined) sentenceIndex = utt.nextIndex
      utt.nextIndex = Math.max(utt.nextIndex, (sentenceIndex ?? 0) + 1)
      if (utt.kind === undefined && meta?.kind !== undefined) utt.kind = meta.kind
      if (utt.targetTabId === undefined && meta?.targetTabId !== undefined) utt.targetTabId = meta.targetTabId
    }
    if (sentenceIndex !== undefined) item.sentenceIndex = sentenceIndex
    const sentenceCount = meta?.sentenceCount ?? utt?.sentenceCount
    if (sentenceCount !== undefined) item.sentenceCount = sentenceCount
    const kind = meta?.kind ?? utt?.kind
    if (kind !== undefined) item.kind = kind
    const targetTabId = meta?.targetTabId ?? utt?.targetTabId
    if (targetTabId !== undefined) item.targetTabId = targetTabId
    return item
  }

  /** utterance 记账：一句成功下发或按空音频丢弃；全部句到齐后触发 onComplete。 */
  private utteranceDone(item: QueuedSentence, outcome: 'broadcast' | 'dropped'): void {
    const playbackId = item.playbackId
    if (!playbackId) return
    const utt = this.utterances.get(playbackId)
    if (!utt) return
    const index = item.sentenceIndex ?? utt.nextIndex++
    utt.nextIndex = Math.max(utt.nextIndex, index + 1)
    if (!utt.done.has(index)) {
      utt.done.add(index)
      if (outcome === 'broadcast') utt.broadcast += 1
      else utt.dropped += 1
    }
    if (utt.done.size < utt.sentenceCount) return
    this.utterances.delete(playbackId)
    const result: UtteranceComplete = {
      playbackId,
      sessionId: utt.sessionId ?? item.sessionId,
      sentenceCount: utt.sentenceCount,
      broadcast: utt.broadcast,
      dropped: utt.dropped,
    }
    try {
      utt.onComplete?.(result)
    } catch {
      // 回调错误不得杀死泵
    }
  }

  /** utterance 失败：删除登记并触发一次 onFailed。 */
  private utteranceFailed(item: QueuedSentence, error: unknown, attempts: number): void {
    const playbackId = item.playbackId
    if (!playbackId) return
    const utt = this.utterances.get(playbackId)
    if (!utt) return
    this.utterances.delete(playbackId)
    const failure: UtteranceFailure = {
      playbackId,
      sessionId: utt.sessionId ?? item.sessionId,
      sentenceIndex: item.sentenceIndex,
      text: item.text,
      error,
      message: redactSecrets(error),
      code: errorCodeOf(error),
      attempts,
    }
    try {
      utt.onFailed?.(failure)
    } catch {
      // 回调错误不得杀死泵
    }
  }

  private notifyUtteranceCancelled(playbackId: string, reason: string): void {
    const utt = this.utterances.get(playbackId)
    if (!utt) return
    this.utterances.delete(playbackId)
    try {
      utt.onCancelled?.({ playbackId, sessionId: utt.sessionId ?? '', reason })
    } catch {
      // 回调错误不得杀死泵
    }
  }

  private cancelAllUtterances(reason: string): void {
    for (const [playbackId, utt] of [...this.utterances]) {
      this.utterances.delete(playbackId)
      try {
        utt.onCancelled?.({ playbackId, sessionId: utt.sessionId ?? '', reason })
      } catch {
        // 回调错误不得杀死泵
      }
    }
  }

  private cancelUtterancesForSession(sessionId: string, reason: string, playbackIds?: Set<string>): void {
    for (const [playbackId, utt] of [...this.utterances]) {
      if (utt.sessionId !== sessionId && !(playbackIds?.has(playbackId) ?? false)) continue
      this.utterances.delete(playbackId)
      try {
        utt.onCancelled?.({ playbackId, sessionId: utt.sessionId ?? sessionId, reason })
      } catch {
        // 回调错误不得杀死泵
      }
    }
  }

  /** 句子被取消/作废时补发 utterance 取消通知（登记已被队列级取消删掉时为 no-op）。 */
  private utteranceCancelledFromItem(item: QueuedSentence, reason: string): void {
    if (item.playbackId) this.notifyUtteranceCancelled(item.playbackId, reason)
  }

  private emitIdleForSession(sessionId: string): void {
    if (this.closed) return
    if (this.openTurns.has(sessionId)) return
    try {
      this.onIdle?.(sessionId)
    } catch {
      // 回调错误不影响队列
    }
  }

  /** 单句是否已作废：关闭、单句取消、或所属队列 epoch 已变。 */
  private isItemDead(item: QueuedSentence, q: SessionQueue): boolean {
    return this.closed || item.cancelled === true || item.epoch !== q.epoch
  }

  /**
   * 单句合成（含重试策略）：引擎声明 retryable=false 时最多 1 次（不 sleep、不 onRetry）；
   * 否则 maxAttempts（缺省 3）+ 400/800ms 退避 + synthBudgetMs 预算。取消/关闭立即返回 dead。
   */
  private async synthItem(
    sessionId: string,
    item: QueuedSentence,
    q: SessionQueue,
  ): Promise<
    | { status: 'ok'; buf: Buffer; mime: string | null }
    | { status: 'failed'; error: unknown; attempts: number }
    | { status: 'dead' }
  > {
    const maxAttempts = resolveMaxAttempts(this.engine)
    const startedAt = Date.now()
    let lastError: unknown = null
    let attempts = 0
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (this.isItemDead(item, q)) return { status: 'dead' }
      attempts = attempt + 1
      try {
        const withMime = this.engine.synthesizeWithMime
        if (withMime) {
          const r = await withMime.call(this.engine, item.text)
          if (this.isItemDead(item, q)) return { status: 'dead' }
          return { status: 'ok', buf: r.buf, mime: r.mime }
        }
        const buf = await this.engine.synthesize(item.text)
        if (this.isItemDead(item, q)) return { status: 'dead' }
        return { status: 'ok', buf, mime: null }
      } catch (e) {
        lastError = e
        console.warn(`[dsh-hotline] synthesis failed (${attempt + 1}/${maxAttempts}): ${redactSecrets(e)}`)
        if (this.isItemDead(item, q)) return { status: 'dead' }
        if (attempt >= maxAttempts - 1) break
        const sleepMs = 400 * (attempt + 1)
        if (Date.now() - startedAt + sleepMs < this.synthBudgetMs) {
          try {
            this.onRetry?.(sessionId, attempt + 2, maxAttempts)
          } catch {
            // listener errors must not kill pump
          }
          await this.retrySleep(sleepMs)
          if (this.isItemDead(item, q)) return { status: 'dead' }
        } else {
          break
        }
      }
    }
    return { status: 'failed', error: lastError, attempts }
  }

  /** 下发一句的 data + final 帧（帧字段由 item 的 utterance 关联决定；旧调用不带扩展字段）。 */
  private emitSentence(item: QueuedSentence, sentenceId: number, buf: Buffer, mime: string): void {
    const extras: Partial<TtsChunkFrame> = {}
    if (item.playbackId !== undefined) extras.playbackId = item.playbackId
    if (item.sentenceIndex !== undefined) extras.sentenceIndex = item.sentenceIndex
    if (item.sentenceCount !== undefined) extras.sentenceCount = item.sentenceCount
    if (item.kind !== undefined) extras.kind = item.kind
    if (item.targetTabId !== undefined) extras.targetTabId = item.targetTabId
    const dataFrame: TtsChunkFrame = {
      sessionId: item.sessionId,
      sentenceId,
      ...extras,
      chunkId: 0,
      final: false,
      audio: buf.toString('base64'),
      mime,
    }
    for (const fn of this.listeners) {
      try {
        fn(dataFrame)
      } catch {
        // listener 错误不得杀死泵
      }
    }
    const finalFrame: TtsChunkFrame = {
      sessionId: item.sessionId,
      sentenceId,
      ...extras,
      chunkId: 1,
      final: true,
      text: item.text,
      audio: '',
      mime,
    }
    for (const fn of this.listeners) {
      try {
        fn(finalFrame)
      } catch {
        // listener 错误不得杀死泵
      }
    }
  }

  private async pump(queueKey: string, q: SessionQueue): Promise<void> {
    if (this.closed || q.busy || q.backoffTimer !== undefined) return // I-1 + I8：关闭/在途/退避窗内不起泵
    q.busy = true
    const idled = new Set<string>()
    const touchedSessions = new Set<string>()
    let currentSessionId = this.global ? '' : queueKey
    const emitIdleIfDone = (sessionId: string): void => {
      if (!this.global || idled.has(sessionId)) return
      if (this.openTurns.has(sessionId)) return
      if (this.hasWorkForSession(sessionId)) return
      idled.add(sessionId)
      try {
        this.onIdle?.(sessionId)
      } catch {
        // 回调错误不影响队列
      }
    }
    try {
      while (q.pending.length > 0) {
        if (this.closed) break // I-1：关闭后不再取新句（防 close 后继续 synthesize）
        const item = q.pending.shift()!
        q.active = item
        const sessionId = item.sessionId
        currentSessionId = sessionId
        touchedSessions.add(sessionId)
        const res = await this.synthItem(sessionId, item, q)
        // I-1：关闭后不广播——在途那句的 synthesize 允许自然结束（无法取消），但其
        // 结果已无接收方（客户端 SSE 已断），继续广播只会往断开的连接写帧。
        if (this.closed) {
          if (q.active === item) q.active = undefined
          break
        }
        if (res.status === 'dead' || item.cancelled || item.epoch !== q.epoch) {
          if (q.active === item) q.active = undefined
          this.utteranceCancelledFromItem(item, 'cancelled')
          emitIdleIfDone(sessionId)
          continue
        }
        if (res.status === 'failed') {
          if (q.active === item) q.active = undefined
          // 重试耗尽（或不可重试引擎首次失败）：跳过该句（不阻塞队列），但**显式通知**调用方——
          // 静默丢句在真机上表现为「AI 回复偶尔整条/某句不朗读」，用户无从判断是网络还是功能坏了。
          q.failStreak++
          this.utteranceFailed(item, res.error, res.attempts)
          this.onSkip?.(sessionId, item.text, q.failStreak)
          // A2 审计 Important：errorNotified 只在外层 catch 置位（注释自述近乎不可达），
          // 于是恒失败时 while 继续空转、1s→8s 退避永不生效（实测 3 句恒失败 = 9 次调用、0 个≥1s 定时器）。
          // 连败 2 句即视为「引擎整体不可用」：置位并 break，交给 finally 的统一退避。
          if (q.failStreak >= 2) {
            q.errorNotified = true
            break
          }
          emitIdleIfDone(sessionId)
          continue
        }
        const buf = res.buf
        if (isEmptyAudio(buf)) {
          // B-3：空音频（0 字节 / 44 字节空 WAV）整句丢弃——不发帧、不占句号、
          // 不计失败、不 onSkip。它是「合成成功但无内容」（如 Edge 遇到纯情绪标签句），
          // 既不是失败（不该走 onSkip 提示），也不该占掉全局句号（seq 是全局发号器，
          // 占掉即在句号序列里留空洞）；更不能清零 failStreak（那会洗掉真实的连败）。
          if (q.active === item) q.active = undefined
          this.utteranceDone(item, 'dropped')
          emitIdleIfDone(sessionId)
          continue
        }
        q.errorNotified = false // 有帧成功：复位不可达提示
        q.failStreak = 0
        q.backoff = 0 // 成功后退避清零，防下次失败时退避窗口无限递增
        // R15 T-3：发号器是全局的（会话维度不再持有 seq），故本会话的句号必然大于它
        // 历史上的任何一句——即使中间的队列对象已被回收，见 queues 声明处的 seq 单调不变式。
        const sentenceId = this.seq++
        const mime = res.mime ?? this.engine.mime
        this.emitSentence(item, sentenceId, buf, mime)
        this.utteranceDone(item, 'broadcast')
        if (q.active === item) q.active = undefined
        emitIdleIfDone(sessionId)
      }
    } catch (e) {
      // M6（Issue #15 R11）：注释改如实。早年写「把句子推回以便重试」——**无对应代码**：
      // item 在 while 顶部已 shift() 出 q.pending，失败后并不回队，该句就此丢弃。
      // 本 catch 实际只做两件事：打一行带 sessionId 的诊断日志 + 每会话首次置
      // errorNotified 并回调 onError。且它近乎不可达——内层 for 循环已对每次
      // synthesize 做了 try/catch + 3 次重试，能逃到这里的只有监听器之外的非预期抛错。
      const sid = q.active?.sessionId ?? currentSessionId
      console.warn(`[dsh-hotline] TTS unavailable: sid=${sid} err=${redactSecrets(e)}`)
      if (!q.errorNotified) {
        q.errorNotified = true
        this.onError?.(sid)
      }
    } finally {
      q.busy = false
      // 防御：prune 后同会话立即重入时，孤儿泵不得带着残余 pending 重启
      // （否则与新的 SessionQueue 双泵并行合成）。
      if (this.queues.get(queueKey) !== q) return
      // I-1：关闭后不重排——即时重启与 backoff timer 都不排（close 的 clear 之后
      // 不得再有新 timer 入集，否则又是同一条泄漏链）。
      if (this.closed) return
      if (q.pending.length === 0) {
        // R15（Issue #15 Important-2）：回合仍在进行时，本次排空只是轮次间的空档
        // （工具执行 / 长思考），不是「朗读结束」——此时不发 onIdle，否则 mode:once
        // 会在空档里提前 exitMode，后半段回复永不朗读。等 host 的 noteTurnEnd 确认。
        if (this.global) {
          for (const sid of touchedSessions) emitIdleIfDone(sid)
          this.retireGlobalIfIdle()
        } else {
          if (!this.openTurns.has(queueKey)) {
            try {
              this.onIdle?.(queueKey)
            } catch {
              // 回调错误不影响队列
            }
          }
          // R15（Issue #15 T-3）：排空即退休本队列——SessionQueue 只在有活时存在。
          // 安全性（三条都必要）：1) 只在 pending===0 分支（不排 timer/不重启泵）；
          // 2) finally 内同步无 await 交错；3) 已排除 prune 后重入与 closed 两条路。
          // 回合仍在进行（openTurns）时保留队列以跨流式句子累积 failStreak，回合结束时由
          // noteTurnEnd/abandonTurn 回收。
          if (!this.openTurns.has(queueKey)) this.queues.delete(queueKey)
        }
      } else {
        // 失败退避：1s 指数递增至多 8s；成功/无错误即时。
        // 首档退避至少 1s（此前 backoff 初值 0 会先立即重试一次，等于退避没生效）。
        const delay = q.errorNotified ? Math.max(1000, q.backoff) : 0
        q.backoff = Math.min(8000, delay + 1000)
        if (delay > 0) {
          // M7② + I8：持句柄绑定到 q.backoffTimer，退避窗内新 enqueue 不会绕过立即起泵；触发即自摘。
          const timer = setTimeout(() => {
            this.backoffTimers.delete(timer)
            if (q.backoffTimer === timer) q.backoffTimer = undefined
            void this.pump(queueKey, q)
          }, delay)
          q.backoffTimer = timer
          this.backoffTimers.add(timer)
        } else void this.pump(queueKey, q)
      }
    }
  }

  async close(): Promise<void> {
    // I-1（Issue #15 R12）：closed 闸门必须最早期置位——早于清 timer 与关引擎。
    // M7② 只清了 backoff timer，但 close 后仍有三条路能触达 synthesize：
    //  1) enqueue 无守卫直接 void this.pump()（实测 close 后 enqueue 会以 closed=true
    //     再调一次 synthesize）；
    //  2) pump 的 while 在 await synthesize 期间不判 close，放行后继续取下一句；
    //  3) finally 的 pending>0 分支既走即时重启也走新排 backoff timer（close 的 clear
    //     之后再入集）。
    // 后果链：tts-local 的 close() 把 child/childInit/ready 全置 null → ensureReady 首行
    // `if (ready && child) return ready` 守卫失效 → 完整重走模型校验 + fork 新子进程——
    // 插件已卸载却留下孤儿子进程（热重载常态路径，非异常路径）。dispose 路径只
    // void queue.close() 不 cancel 不 prune，故闸门必须自成闭环。
    this.closed = true
    this.openTurns.clear() // R15：回合标记一并清空（close 后不得再有回合结束信号）
    // 已登记 utterance 一并按取消通知（tool 调用等不得因关闭而永久挂起）。
    this.cancelAllUtterances('closed')
    // M7②：先取消所有待触发的退避重启，再关引擎——否则计时器会在 close 后触发 pump，
    // 让本地引擎 ensureReady() 重新 fork 出一个孤儿子进程（热重载泄漏）。
    for (const q of this.queues.values()) q.backoffTimer = undefined
    for (const timer of this.backoffTimers) clearTimeout(timer)
    this.backoffTimers.clear()
    // R13 + I8：取消重试 sleep 计时器并立即 resolve，让挂起的 pump 立即退出、释放 q.busy 与闭包。
    for (const entry of this.retryTimers) {
      clearTimeout(entry.timer)
      entry.resolve()
    }
    this.retryTimers.clear()
    await this.engine.close()
  }
}
