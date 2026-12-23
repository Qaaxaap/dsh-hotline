/**
 * Host 侧语音协调器（Hotline v1）：全局串行 TTS 队列 + 播放回执 + 工具阻塞返回。
 *
 * 职责：
 *  · 自动朗读（enqueueAutoRead）与工具朗读（speakTool）共用同一个全局串行 TtsQueue，
 *    多个会话/多个工具调用一次只合成/下发一份，帧携带真实 sessionId；
 *  · 每个 utterance 生成 playbackId，帧携带 playbackId/sentenceIndex/sentenceCount/
 *    kind/targetTabId；工具调用阻塞到全部句子的播放回执（ack done）到齐；
 *  · stop()/interrupt()/cancel() 清空队列并令所有未完成工具调用以 interrupted 正常返回；
 *  · 合成失败/无页面/播放失败以带稳定 error.code 的 SpeechCoordinatorError 抛出；
 *    signal 中止只中止该调用并清理，返回 aborted（不是 interrupted 正常结果）；
 *  · 与 TtsQueue 的引擎/错误回调接线，向 host 暴露 onFrame/onState/onNotice/onAudioStop；
 *    不依赖 index.ts。
 *
 * 客户端接线约定（第二波）：
 *  · 播放帧（SSE audio）只发给 frame.targetTabId（host 的 onFrame 决定路由）；
 *  · 每句真实播完/失败时，用帧里的 playbackId 与 sentenceId 调 POST /hotline/playback，
 *    由 host 转调 coordinator.ack(tabId, playbackId, sentenceId, 'done'|'failed')；
 *  · 收到 audio-stop 时按 playbackId 清空对应播放缓冲（缺省 playbackId = 全部清空）；
 *  · hotline_speak 的帧 kind='tool'，客户端不应再因 readAloud=off 丢弃它。
 */
import { SentenceSegmenter } from './segmenter.ts'
import {
  TtsQueue,
  type TtsChunkFrame,
  type TtsEngine,
  type TtsEngineStatus,
  type TtsEnqueueMeta,
  type UtteranceComplete,
  type UtteranceFailure,
  type UtteranceCancellation,
} from './tts-queue.ts'

/** 稳定错误码（工具调用方据此分类，不解析 message）。 */
export type SpeechErrorCode =
  | 'empty_text'
  | 'no_page'
  | 'tts_unavailable'
  | 'tts_synthesis_failed'
  | 'playback_failed'
  | 'aborted'
  | 'disposed'

/** 打断原因：stop()='stop'，interrupt()='interrupt'，其余队列级取消='cancelled'。 */
export type SpeechInterruptReason = 'interrupt' | 'stop' | 'cancelled'

export type SpeechKind = 'auto' | 'tool'

export interface SpeechCoordinatorErrorOptions {
  cause?: unknown
  playbackId?: string
}

/** 协调器对外抛出的稳定错误（带 error.code）。aborted 时 name 为 AbortError。 */
export class SpeechCoordinatorError extends Error {
  readonly code: SpeechErrorCode
  readonly playbackId?: string

  constructor(code: SpeechErrorCode, message: string, options: SpeechCoordinatorErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = code === 'aborted' ? 'AbortError' : 'SpeechCoordinatorError'
    this.code = code
    if (options.playbackId !== undefined) this.playbackId = options.playbackId
  }
}

export type SpeakToolResult =
  | { status: 'completed'; playbackId: string; sentenceCount: number }
  | {
      status: 'interrupted'
      playbackId: string
      sentenceCount: number
      reason: SpeechInterruptReason
    }

export interface SpeakToolParams {
  sessionId: string
  text: string
  /** 工具回合取消信号：中止只中止本次调用并清理，返回 aborted（不是 interrupted）。 */
  signal?: AbortSignal
  /** 播放目标页；缺省用 resolveTargetTabId(sessionId) 解析，解析不到则抛 no_page。 */
  targetTabId?: string
}

export interface AutoReadOptions {
  targetTabId?: string
}

export interface AutoReadHandle {
  playbackId: string
  sentenceCount: number
  targetTabId?: string
}

/** 宿主可广播的提示（code 稳定，文案由宿主/词典翻译）。 */
export interface SpeechNotice {
  code: string
  level: 'info' | 'warn' | 'error'
  sessionId?: string
  playbackId?: string
  kind?: SpeechKind
  message?: string
  /** 引擎/可用性检查附带的原始错误码（若有）。 */
  errorCode?: string
}

/** 协调器对外状态（供 host 广播 state.speakingSessions 等）。 */
export interface SpeechState {
  /** 当前有排队/播放中 utterance 的来源会话（按出现顺序去重）。 */
  speakingSessions: string[]
  /** 最可能正在出声的 playbackId（无则 null）。 */
  activePlaybackId: string | null
  pendingToolCalls: number
  pendingAutoReads: number
}

export interface SpeechAvailability {
  available: boolean
  code?: string
  message?: string
}

export interface SpeechCoordinatorOptions {
  engine: TtsEngine
  /**
   * 文本切句（缺省用 SentenceSegmenter：feed + flush，去空行/纯空白）。
   * speakTool 与 enqueueAutoRead 都用它决定 sentenceCount。
   */
  splitText?: (text: string) => string[]
  /** 调用方未传 targetTabId 时解析播放目标页；返回 null/undefined 表示无页面。 */
  resolveTargetTabId?: (sessionId: string) => string | null | undefined
  /** 目标页是否仍在线；缺省仅信任 targetTabId 非空。 */
  hasTargetTab?: (tabId: string) => boolean
  /**
   * TTS 可用性预检（如 DeepSeek 服务不可用）：不可用时 speakTool 抛 tts_unavailable，
   * enqueueAutoRead 发 onNotice 并返回 null。缺省不预检（交给引擎合成报错）。
   */
  checkAvailability?: () => boolean | SpeechAvailability
  /**
   * 音频帧出口（host 负责按 targetTabId 路由 SSE）。返回 false 表示投递失败
   * （目标页已不存在），协调器按 no_page 结算该 utterance。
   */
  onFrame?: (frame: TtsChunkFrame) => void | boolean
  onNotice?: (notice: SpeechNotice) => void
  onState?: (state: SpeechState) => void
  /** 播放缓冲清空通知（转成 SSE audio-stop）：带 playbackId 只清该 utterance，缺省清全部。 */
  onAudioStop?: (payload: { reason: SpeechInterruptReason; playbackId?: string; targetTabId?: string }) => void
  /** TtsQueue 既有回调透传（host 用于 tts-error/tts-skip/tts-retry/tts-idle 广播）。 */
  onError?: (sessionId: string) => void
  onSkip?: (sessionId: string, text: string, streak: number) => void
  onRetry?: (sessionId: string, attempt: number, maxAttempts: number) => void
  onIdle?: (sessionId: string) => void
  awaitTurnEnd?: boolean
  synthBudgetMs?: number
  /**
   * 工具朗读在全部句子已下发后等待播放回执的兜底超时（ms；默认 300000）。
   * 目标页保持 SSE 连接却不回执（崩溃未断连/丢帧）时，避免 hotline_speak 永久阻塞；
   * 超时按 playback_failed 结算并清理该 utterance。设 0 关闭兜底。
   */
  ackTimeoutMs?: number
}

interface ActiveUtterance {
  playbackId: string
  sessionId: string
  kind: SpeechKind
  targetTabId?: string
  sentenceCount: number
  /** TtsQueue 全局 sentenceId → utterance 内 sentenceIndex。 */
  broadcastSeqs: Map<number, number>
  /** 已收到 done 回执的 TtsQueue sentenceId。 */
  ackedSeqs: Set<number>
  /** 合成阶段全部句已记账（下发或空音频丢弃）；此前即使回执到齐也不结算。 */
  synthesisComplete: boolean
  settled: boolean
  /** 至少投递过一帧（signal 中止/失败时需要发 audio-stop 清客户端缓冲）。 */
  sawFrame: boolean
  resolve?: (value: SpeakToolResult) => void
  reject?: (error: Error) => void
  signal?: AbortSignal
  abortHandler?: () => void
  unregisterQueue: () => void
  /** 回执兜底超时计时器（全部句下发后启动；settle/retire 时清除）。 */
  ackTimer?: ReturnType<typeof setTimeout>
}

const DEFAULT_SPLIT = (text: string): string[] => {
  const segmenter = new SentenceSegmenter()
  const out = [...segmenter.feed(text), ...segmenter.flush()]
  return out.map((s) => s.trim()).filter((s) => s.length > 0)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return 'Unknown speech error'
}

function isSpeechInterruptReason(value: unknown): value is SpeechInterruptReason {
  return value === 'interrupt' || value === 'stop' || value === 'cancelled'
}

/**
 * 创建语音协调器。协调器拥有唯一的全局串行 TtsQueue（global: true），并把它经
 * `coordinator.queue` 暴露给 host 做引擎/设置/试听/回合闸门等既有操作。
 */
export function createSpeechCoordinator(options: SpeechCoordinatorOptions): SpeechCoordinator {
  return new SpeechCoordinator(options)
}

export class SpeechCoordinator {
  /** 全局串行队列（host 可直接用它做 setEngine/status/prepare/synthesizeWithMime 等）。 */
  readonly queue: TtsQueue
  private readonly opts: SpeechCoordinatorOptions
  private readonly utterances = new Map<string, ActiveUtterance>()
  /** 已结算 playbackId 的短名单：丢弃迟到的旧帧（有界，防长期增长）。 */
  private readonly retiredPlaybackIds = new Set<string>()
  private readonly splitText: (text: string) => string[]
  private readonly ackTimeoutMs: number
  private readonly idSalt = Math.random().toString(36).slice(2, 8)
  private playbackCounter = 0
  private disposed = false
  private readonly unsubscribeQueue: () => void

  constructor(options: SpeechCoordinatorOptions) {
    this.opts = options
    this.splitText = options.splitText ?? DEFAULT_SPLIT
    this.ackTimeoutMs = typeof options.ackTimeoutMs === 'number' && Number.isFinite(options.ackTimeoutMs) && options.ackTimeoutMs >= 0 ? options.ackTimeoutMs : 300_000
    this.queue = new TtsQueue({
      engine: options.engine,
      global: true,
      awaitTurnEnd: options.awaitTurnEnd,
      synthBudgetMs: options.synthBudgetMs,
      onError: options.onError,
      onSkip: options.onSkip,
      onRetry: options.onRetry,
      onIdle: options.onIdle,
    })
    this.unsubscribeQueue = this.queue.subscribe((frame) => this.handleFrame(frame))
  }

  /** 当前是否已释放。 */
  get isDisposed(): boolean {
    return this.disposed
  }

  /** 当前状态快照（与 onState 推送同口径）。 */
  getState(): SpeechState {
    const speakingSessions: string[] = []
    let activePlaybackId: string | null = null
    let firstPlaybackId: string | null = null
    let pendingToolCalls = 0
    let pendingAutoReads = 0
    for (const utt of this.utterances.values()) {
      if (!speakingSessions.includes(utt.sessionId)) speakingSessions.push(utt.sessionId)
      if (firstPlaybackId === null) firstPlaybackId = utt.playbackId
      if (activePlaybackId === null && utt.sawFrame) activePlaybackId = utt.playbackId
      if (utt.kind === 'tool') pendingToolCalls += 1
      else pendingAutoReads += 1
    }
    return {
      speakingSessions,
      activePlaybackId: activePlaybackId ?? firstPlaybackId,
      pendingToolCalls,
      pendingAutoReads,
    }
  }

  /**
   * 自动朗读：切句后按入队顺序进全局队列，不阻塞调用方，不要求播放回执；
   * 可被 stop()/interrupt()/cancel() 清空。无文本/无页面/TTS 不可用时返回 null
   * 并按需发 onNotice（不抛错）。
   */
  enqueueAutoRead(sessionId: string, text: string, autoOptions: AutoReadOptions = {}): AutoReadHandle | null {
    if (this.disposed) return null
    const sentences = this.split(text)
    if (sentences.length === 0) return null
    const availability = this.checkAvailability()
    if (!availability.available) {
      this.emitNotice({
        code: 'tts_unavailable',
        level: 'error',
        sessionId,
        kind: 'auto',
        message: availability.message ?? 'TTS service unavailable',
        errorCode: availability.code,
      })
      return null
    }
    const target = this.resolveTarget(sessionId, autoOptions.targetTabId)
    if (!target.ok) {
      this.emitNotice({
        code: 'no_page',
        level: 'warn',
        sessionId,
        kind: 'auto',
        message: 'No target page connected for playback',
      })
      return null
    }
    const playbackId = this.nextPlaybackId()
    const utt = this.createUtterance({
      playbackId,
      sessionId,
      kind: 'auto',
      targetTabId: target.tabId,
      sentenceCount: sentences.length,
    })
    this.utterances.set(playbackId, utt)
    this.emitState()
    this.enqueueSentences(utt, sentences)
    const handle: AutoReadHandle = { playbackId, sentenceCount: sentences.length }
    if (target.tabId !== undefined) handle.targetTabId = target.tabId
    return handle
  }

  /**
   * 工具朗读：全局排队并阻塞到全部句子的播放回执完成 → completed；被用户打断/停止/
   * 队列级取消 → interrupted（正常结果，不抛错）；合成失败/无页面/播放失败 → 抛
   * SpeechCoordinatorError（稳定 code）；signal 中止 → 抛 aborted（只中止本次调用）。
   */
  speakTool(params: SpeakToolParams): Promise<SpeakToolResult> {
    if (this.disposed) {
      return Promise.reject(new SpeechCoordinatorError('disposed', 'Speech coordinator has been disposed'))
    }
    const { sessionId, text, signal } = params
    if (signal?.aborted) return Promise.reject(this.abortError(signal))
    const sentences = this.split(text)
    if (sentences.length === 0) {
      const error = new SpeechCoordinatorError('empty_text', 'Nothing to speak')
      this.emitNotice({ code: 'empty_text', level: 'warn', sessionId, kind: 'tool', message: error.message })
      return Promise.reject(error)
    }
    const availability = this.checkAvailability()
    if (!availability.available) {
      const error = new SpeechCoordinatorError('tts_unavailable', availability.message ?? 'TTS service unavailable')
      this.emitNotice({
        code: 'tts_unavailable',
        level: 'error',
        sessionId,
        kind: 'tool',
        message: error.message,
        errorCode: availability.code,
      })
      return Promise.reject(error)
    }
    const target = this.resolveTarget(sessionId, params.targetTabId)
    if (!target.ok) {
      const error = new SpeechCoordinatorError('no_page', 'No target page connected for playback')
      this.emitNotice({ code: 'no_page', level: 'warn', sessionId, kind: 'tool', message: error.message })
      return Promise.reject(error)
    }
    const playbackId = this.nextPlaybackId()
    return new Promise<SpeakToolResult>((resolve, reject) => {
      const utt = this.createUtterance({
        playbackId,
        sessionId,
        kind: 'tool',
        targetTabId: target.tabId,
        sentenceCount: sentences.length,
      })
      utt.resolve = resolve
      utt.reject = reject
      if (signal) {
        utt.signal = signal
        const onAbort = (): void => this.handleAbort(utt, signal)
        utt.abortHandler = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
      }
      this.utterances.set(playbackId, utt)
      this.emitState()
      this.enqueueSentences(utt, sentences)
    })
  }

  /**
   * 播放回执入口：host 收到 POST /hotline/playback 后调用。
   * sentenceId 是 host 音频帧里的 TtsQueue 全局句号（frame.sentenceId），不是 sentenceIndex。
   * 返回是否被接受（未知 playbackId/错误 tab/未知句号/重复回执均返回 false 并忽略）。
   */
  ack(tabId: string, playbackId: string, sentenceId: number, event: 'done' | 'failed'): boolean {
    if (this.disposed) return false
    const utt = this.utterances.get(playbackId)
    if (!utt || utt.settled) return false
    if (utt.targetTabId !== undefined && tabId !== utt.targetTabId) return false
    if (event !== 'done' && event !== 'failed') return false
    if (!utt.broadcastSeqs.has(sentenceId)) return false
    if (event === 'failed') {
      const error = new SpeechCoordinatorError('playback_failed', `Playback failed for sentence ${sentenceId}`, {
        playbackId,
      })
      this.emitNotice({
        code: 'playback_failed',
        level: 'error',
        sessionId: utt.sessionId,
        playbackId,
        kind: utt.kind,
        message: error.message,
      })
      if (utt.kind === 'tool') {
        this.rejectUtterance(utt, error, { audioStop: true })
      } else {
        this.dropUtterance(utt, { audioStop: true })
      }
      return true
    }
    if (utt.ackedSeqs.has(sentenceId)) return false
    utt.ackedSeqs.add(sentenceId)
    if (utt.kind === 'tool') this.maybeCompleteTool(utt)
    else this.maybeCompleteAuto(utt)
    return true
  }

  /** 停止朗读并清空队列（不录音）：未完成工具调用返回 interrupted（reason='stop'）。 */
  stop(): void {
    this.cancelAll('stop')
  }

  /** 用户打断：停止当前朗读并清空队列；未完成工具调用返回 interrupted（reason='interrupt'）。 */
  interrupt(): void {
    this.cancelAll('interrupt')
  }

  /** 通用取消（reason 缺省 'cancelled'）：同 stop/interrupt，但可带自定义原因。 */
  cancel(reason: SpeechInterruptReason = 'cancelled'): void {
    this.cancelAll(reason)
  }

  /**
   * 目标标签页关闭：该页上的未完成工具调用以 no_page 结算，自动朗读清理。
   * 由 host 在 SSE 连接断开时调用（配合 onFrame 返回 false 的兜底）。
   */
  handleTabClosed(tabId: string): void {
    if (this.disposed) return
    const affected = [...this.utterances.values()].filter((utt) => utt.targetTabId === tabId)
    if (affected.length === 0) return
    for (const utt of affected) {
      if (utt.kind === 'tool') {
        const error = new SpeechCoordinatorError('no_page', 'Target page closed during playback', {
          playbackId: utt.playbackId,
        })
        this.emitNotice({
          code: 'no_page',
          level: 'warn',
          sessionId: utt.sessionId,
          playbackId: utt.playbackId,
          kind: 'tool',
          message: error.message,
        })
        this.rejectUtterance(utt, error, { audioStop: false })
      } else {
        this.dropUtterance(utt, { audioStop: false })
      }
    }
    this.emitState()
  }

  /** 释放：未完成工具调用以 interrupted（reason='cancelled'）收尾，关闭队列与引擎；之后新调用抛 disposed。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.drainAll('cancelled')
    this.unsubscribeQueue()
    await this.queue.close()
  }

  // ---- TtsQueue 引擎/设置便捷委托（host 也可直接用 coordinator.queue） ----

  /** 当前引擎音频 MIME。 */
  get mime(): string {
    return this.queue.mime
  }

  setEngine(engine: TtsEngine): void {
    this.queue.setEngine(engine)
  }

  updateVoice(voice: string, rate?: number): void {
    this.queue.updateVoice(voice, rate)
  }

  status(): TtsEngineStatus {
    return this.queue.status()
  }

  prepare(): Promise<void> {
    return this.queue.prepare()
  }

  synthesizeWithMime(text: string, synthOptions: { voice?: string; rate?: number } = {}): Promise<{ buf: Buffer; mime: string }> {
    return this.queue.synthesizeWithMime(text, synthOptions)
  }

  noteTurnEnd(sessionId: string): void {
    this.queue.noteTurnEnd(sessionId)
  }

  abandonTurn(sessionId: string): void {
    this.queue.abandonTurn(sessionId)
  }

  isIdle(sessionId: string): boolean {
    return this.queue.isIdle(sessionId)
  }

  // ---- 内部实现 ----

  private nextPlaybackId(): string {
    this.playbackCounter += 1
    return `pb_${this.idSalt}_${this.playbackCounter}`
  }

  private split(text: string): string[] {
    try {
      return this.splitText(typeof text === 'string' ? text : '')
    } catch {
      return []
    }
  }

  private checkAvailability(): SpeechAvailability {
    if (!this.opts.checkAvailability) return { available: true }
    try {
      const result = this.opts.checkAvailability()
      if (typeof result === 'boolean') return { available: result }
      if (result && typeof result === 'object') {
        const out: SpeechAvailability = { available: result.available !== false }
        if (result.code !== undefined) out.code = result.code
        if (result.message !== undefined) out.message = result.message
        return out
      }
      return { available: true }
    } catch (error) {
      return { available: false, code: 'availability_check_failed', message: errorMessage(error) }
    }
  }

  private resolveTarget(sessionId: string, explicit?: string): { ok: boolean; tabId?: string } {
    let tabId: string | undefined = typeof explicit === 'string' && explicit.length > 0 ? explicit : undefined
    if (tabId === undefined) {
      try {
        const resolved = this.opts.resolveTargetTabId?.(sessionId)
        if (typeof resolved === 'string' && resolved.length > 0) tabId = resolved
      } catch {
        tabId = undefined
      }
    }
    if (tabId === undefined) return { ok: false }
    if (this.opts.hasTargetTab) {
      let alive = false
      try {
        alive = this.opts.hasTargetTab(tabId) === true
      } catch {
        alive = false
      }
      if (!alive) return { ok: false }
    }
    return { ok: true, tabId }
  }

  private createUtterance(input: {
    playbackId: string
    sessionId: string
    kind: SpeechKind
    targetTabId?: string
    sentenceCount: number
  }): ActiveUtterance {
    const utt: ActiveUtterance = {
      playbackId: input.playbackId,
      sessionId: input.sessionId,
      kind: input.kind,
      targetTabId: input.targetTabId,
      sentenceCount: input.sentenceCount,
      broadcastSeqs: new Map(),
      ackedSeqs: new Set(),
      synthesisComplete: false,
      settled: false,
      sawFrame: false,
      unregisterQueue: () => {},
    }
    utt.unregisterQueue = this.queue.registerUtterance({
      playbackId: input.playbackId,
      sessionId: input.sessionId,
      sentenceCount: input.sentenceCount,
      kind: input.kind,
      targetTabId: input.targetTabId,
      onComplete: (result) => this.handleQueueComplete(utt, result),
      onFailed: (failure) => this.handleQueueFailed(utt, failure),
      onCancelled: (info) => this.handleQueueCancelled(utt, info),
    })
    return utt
  }

  private enqueueSentences(utt: ActiveUtterance, sentences: string[]): void {
    for (let index = 0; index < sentences.length; index++) {
      // 队列溢出/失败/取消会把该 utterance 结算并移除；settled 后不得继续入队剩余句子
      // （否则 DeepSeek 仍会为已作废的帧付费合成）。
      if (utt.settled || this.utterances.get(utt.playbackId) !== utt) break
      const meta: TtsEnqueueMeta = {
        playbackId: utt.playbackId,
        sentenceIndex: index,
        sentenceCount: utt.sentenceCount,
        kind: utt.kind,
      }
      if (utt.targetTabId !== undefined) meta.targetTabId = utt.targetTabId
      this.queue.enqueue(utt.sessionId, sentences[index]!, meta)
    }
  }

  private handleFrame(frame: TtsChunkFrame): void {
    const playbackId = frame.playbackId
    if (playbackId !== undefined) {
      const utt = this.utterances.get(playbackId)
      if (!utt) {
        // 已结算 utterance 的迟到帧直接丢弃；未知 playbackId（外部直接入队）照常透传。
        if (this.retiredPlaybackIds.has(playbackId)) return
      } else {
        utt.sawFrame = true
        if (frame.final) {
          const index = frame.sentenceIndex ?? utt.broadcastSeqs.size
          utt.broadcastSeqs.set(frame.sentenceId, index)
        }
      }
    }
    let delivered: boolean | void = true
    if (this.opts.onFrame) {
      try {
        delivered = this.opts.onFrame(frame)
      } catch {
        delivered = false
      }
    } else {
      delivered = false
    }
    if (delivered === false && playbackId !== undefined) {
      const utt = this.utterances.get(playbackId)
      if (utt && !utt.settled) this.failDelivery(utt)
    }
  }

  private failDelivery(utt: ActiveUtterance): void {
    const error = new SpeechCoordinatorError('no_page', 'Audio frame could not be delivered to a page', {
      playbackId: utt.playbackId,
    })
    this.emitNotice({
      code: 'no_page',
      level: 'warn',
      sessionId: utt.sessionId,
      playbackId: utt.playbackId,
      kind: utt.kind,
      message: error.message,
    })
    if (utt.kind === 'tool') {
      this.rejectUtterance(utt, error, { audioStop: true })
    } else {
      this.dropUtterance(utt, { audioStop: false })
    }
  }

  private handleQueueComplete(utt: ActiveUtterance, result: UtteranceComplete): void {
    if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return
    utt.synthesisComplete = true
    utt.sentenceCount = result.sentenceCount
    this.armAckTimeout(utt)
    if (utt.kind === 'tool') this.maybeCompleteTool(utt)
    else this.maybeCompleteAuto(utt)
  }

  /** 全部句已下发后启动回执兜底：目标页仍在线但不回执时，避免 hotline_speak 永久挂起。 */
  private armAckTimeout(utt: ActiveUtterance): void {
    if (utt.settled || utt.ackTimer !== undefined || this.ackTimeoutMs <= 0) return
    utt.ackTimer = setTimeout(() => {
      utt.ackTimer = undefined
      if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return
      if (utt.kind === 'tool') {
        const error = new SpeechCoordinatorError('playback_failed', 'Playback acknowledgement timed out', {
          playbackId: utt.playbackId,
        })
        this.emitNotice({
          code: 'playback_failed',
          level: 'error',
          sessionId: utt.sessionId,
          playbackId: utt.playbackId,
          kind: 'tool',
          message: error.message,
        })
        this.rejectUtterance(utt, error, { audioStop: true })
      } else {
        this.dropUtterance(utt, { audioStop: utt.sawFrame })
      }
    }, this.ackTimeoutMs)
    utt.ackTimer.unref?.()
  }

  private handleQueueFailed(utt: ActiveUtterance, failure: UtteranceFailure): void {
    if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return
    const error = new SpeechCoordinatorError('tts_synthesis_failed', failure.message || 'TTS synthesis failed', {
      cause: failure.error,
      playbackId: utt.playbackId,
    })
    this.emitNotice({
      code: 'tts_synthesis_failed',
      level: 'error',
      sessionId: utt.sessionId,
      playbackId: utt.playbackId,
      kind: utt.kind,
      message: failure.message,
      errorCode: failure.code,
    })
    if (utt.kind === 'tool') {
      this.rejectUtterance(utt, error, { audioStop: true })
    } else {
      // 自动朗读：失败即报错提示，并弃掉该 utterance 剩余未提交句（避免服务不可用时反复计费）。
      this.dropUtterance(utt, { audioStop: true })
    }
  }

  private handleQueueCancelled(utt: ActiveUtterance, info: UtteranceCancellation): void {
    if (utt.settled || this.utterances.get(utt.playbackId) !== utt) return
    // 队列级取消（host 直接 queue.cancel/cancelAll/setEngine/prune/close）：工具调用按
    // interrupted 正常返回（reason 映射为 cancelled），自动朗读清理并停播。
    if (utt.kind === 'tool') {
      const reason: SpeechInterruptReason = isSpeechInterruptReason(info.reason) ? info.reason : 'cancelled'
      utt.settled = true
      this.retireUtterance(utt)
      utt.resolve?.({
        status: 'interrupted',
        playbackId: utt.playbackId,
        sentenceCount: utt.sentenceCount,
        reason,
      })
      if (utt.sawFrame) this.emitAudioStop({ reason: 'cancelled', playbackId: utt.playbackId, ...(utt.targetTabId !== undefined ? { targetTabId: utt.targetTabId } : {}) })
      this.emitState()
    } else {
      this.dropUtterance(utt, { audioStop: utt.sawFrame })
    }
  }

  private maybeCompleteTool(utt: ActiveUtterance): void {
    if (utt.settled || utt.kind !== 'tool' || !utt.synthesisComplete) return
    for (const seq of utt.broadcastSeqs.keys()) {
      if (!utt.ackedSeqs.has(seq)) return
    }
    utt.settled = true
    this.retireUtterance(utt)
    utt.resolve?.({
      status: 'completed',
      playbackId: utt.playbackId,
      sentenceCount: utt.sentenceCount,
    })
    this.emitState()
  }

  private maybeCompleteAuto(utt: ActiveUtterance): void {
    if (utt.settled || utt.kind !== 'auto' || !utt.synthesisComplete) return
    for (const seq of utt.broadcastSeqs.keys()) {
      if (!utt.ackedSeqs.has(seq)) return
    }
    // 自动朗读不要求回执：若客户端不发回执，条目保留到 stop()/interrupt()/dispose()
    // （仅影响 speakingSessions 与内存；若客户端为 auto 帧也回执，则在此及时清理）。
    utt.settled = true
    this.retireUtterance(utt)
    this.emitState()
  }

  private rejectUtterance(
    utt: ActiveUtterance,
    error: SpeechCoordinatorError,
    options: { audioStop: boolean },
  ): void {
    if (utt.settled) return
    utt.settled = true
    // 弃掉该 utterance 尚未提交/在途的句，不影响其他 utterance 与同会话其他朗读。
    this.queue.cancelPlayback(utt.playbackId, 'failed')
    this.retireUtterance(utt)
    if (options.audioStop && utt.sawFrame) this.emitAudioStop({ reason: 'cancelled', playbackId: utt.playbackId, ...(utt.targetTabId !== undefined ? { targetTabId: utt.targetTabId } : {}) })
    utt.reject?.(error)
    this.emitState()
  }

  private dropUtterance(utt: ActiveUtterance, options: { audioStop: boolean }): void {
    if (utt.settled) return
    utt.settled = true
    this.queue.cancelPlayback(utt.playbackId, 'dismissed')
    this.retireUtterance(utt)
    if (options.audioStop && utt.sawFrame) this.emitAudioStop({ reason: 'cancelled', playbackId: utt.playbackId, ...(utt.targetTabId !== undefined ? { targetTabId: utt.targetTabId } : {}) })
    this.emitState()
  }

  private handleAbort(utt: ActiveUtterance, signal: AbortSignal): void {
    if (utt.settled) return
    const error = this.abortError(signal)
    const sawFrame = utt.sawFrame
    utt.settled = true
    // 只取消该调用对应的 utterance，其他排队调用继续。
    this.queue.cancelPlayback(utt.playbackId, 'aborted')
    this.retireUtterance(utt)
    if (sawFrame) this.emitAudioStop({ reason: 'cancelled', playbackId: utt.playbackId, ...(utt.targetTabId !== undefined ? { targetTabId: utt.targetTabId } : {}) })
    utt.reject?.(error)
    this.emitState()
  }

  private cancelAll(reason: SpeechInterruptReason): void {
    if (this.disposed) return
    this.drainAll(reason)
  }

  /**
   * 清空全部并结算未完成调用。先移除/清理登记再 queue.cancelAll（避免 TtsQueue 取消回调
   * 二次结算），并在 resolve interrupted 之前完成取消（resolve 回调里可以安全发起新调用）。
   */
  private drainAll(reason: SpeechInterruptReason): void {
    const active = [...this.utterances.values()]
    for (const utt of active) {
      utt.settled = true
      this.retireUtterance(utt)
    }
    this.queue.cancelAll(reason)
    this.emitAudioStop({ reason })
    for (const utt of active) {
      if (utt.kind === 'tool') {
        utt.resolve?.({
          status: 'interrupted',
          playbackId: utt.playbackId,
          sentenceCount: utt.sentenceCount,
          reason,
        })
      }
    }
    this.emitState()
  }

  private retireUtterance(utt: ActiveUtterance): void {
    if (utt.ackTimer !== undefined) {
      clearTimeout(utt.ackTimer)
      utt.ackTimer = undefined
    }
    if (this.utterances.get(utt.playbackId) === utt) this.utterances.delete(utt.playbackId)
    try {
      utt.unregisterQueue()
    } catch {
      // ignore
    }
    if (utt.signal && utt.abortHandler) {
      try {
        utt.signal.removeEventListener('abort', utt.abortHandler)
      } catch {
        // ignore
      }
    }
    utt.abortHandler = undefined
    this.retiredPlaybackIds.add(utt.playbackId)
    if (this.retiredPlaybackIds.size > 500) {
      const oldest = this.retiredPlaybackIds.values().next().value
      if (typeof oldest === 'string') this.retiredPlaybackIds.delete(oldest)
    }
  }

  private abortError(signal?: AbortSignal): SpeechCoordinatorError {
    const reason = signal?.reason
    const message = reason instanceof Error && reason.message ? reason.message : 'Speech tool call aborted'
    return new SpeechCoordinatorError('aborted', message, reason !== undefined ? { cause: reason } : {})
  }

  private emitNotice(notice: SpeechNotice): void {
    try {
      this.opts.onNotice?.(notice)
    } catch {
      // 通知回调错误不得影响协调器
    }
  }

  private emitAudioStop(payload: { reason: SpeechInterruptReason; playbackId?: string; targetTabId?: string }): void {
    try {
      this.opts.onAudioStop?.(payload)
    } catch {
      // 通知回调错误不得影响协调器
    }
  }

  private emitState(): void {
    let state: SpeechState
    try {
      state = this.getState()
    } catch {
      return
    }
    try {
      this.opts.onState?.(state)
    } catch {
      // 通知回调错误不得影响协调器
    }
  }
}
