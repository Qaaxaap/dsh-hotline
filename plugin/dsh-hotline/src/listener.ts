/**
 * Hotline 监听管线（host 侧）：收音页、唤醒词/VAD、分段、整段 ASR、预览、后续窗口、
 * 打断/停止与发送。浏览器只负责采集与播放；所有路由和发送都由这里决定。
 *
 * 该模块不直接读写设置或 HTTP：依赖通过 `ListenerDeps` 注入，便于用假服务测试。
 */
import { randomUUID } from 'node:crypto'
import type { KwsStatus } from './kws.ts'
import type { ListenerVad } from './vad.ts'
import type { SpeechAdapter } from './dsh-speech.ts'
import { encodeFloat32Wav, isSpeechAdapterError } from './dsh-speech.ts'
import type { Outbound, RunningMessageMode } from './outbound.ts'
import type { WakeRegistry } from './wake-registry.ts'
import type { SpeechCoordinator } from './speech-coordinator.ts'

export type ListenerBackend = 'deepseek' | 'local'
export type ListenerInterruptMode = 'open' | 'hold' | 'off'

export interface ListenerSettings {
  silenceMs: number
  followUpWindowMs: number
  previewMs: number
  interruptMode: ListenerInterruptMode
  runningMessageMode: RunningMessageMode
  backgroundListening: boolean
  asrBackend: ListenerBackend
  allowLocalFallback: boolean
  bargeInSalvage: boolean
  readAloud: 'voice' | 'always' | 'off'
}

export type ListenerPhase = 'off' | 'standby' | 'awake' | 'recording' | 'transcribing' | 'preview' | 'speaking'
export type TargetSource = 'none' | 'default' | 'wake' | 'speaking' | 'followup'

export interface ListenerState {
  voiceMode: boolean
  activeSessionId: string | null
  collectorTabId: string | null
  captureId: string | null
  phase: ListenerPhase
  awake: boolean
  awakeUntil: number | null
  currentTargets: string[]
  targetSource: TargetSource
  wakeName: string | null
  previewId: string | null
  speakingSessions: string[]
  kws: Pick<KwsStatus, 'state' | 'errorCode' | 'keywords' | 'progress' | 'downloading'>
}

export interface PresenceInfo {
  focused: boolean
  visible: boolean
  sessionId?: string | null
}

export interface ListenerDeps {
  settings: () => ListenerSettings
  speech: SpeechAdapter
  kws: { status(): KwsStatus; feed(samples: Float32Array): void; reset?: () => void }
  vad: ListenerVad
  registry: WakeRegistry
  outbound: Outbound
  tts: SpeechCoordinator
  /** 本地 ASR（asrBackend=local 或 DeepSeek 失败回退时使用）。 */
  localAsr: (samples: Float32Array) => Promise<string>
  replaceText: (text: string) => string
  correctText: (text: string) => Promise<string>
  broadcast: (event: string, payload: unknown) => void
  sendToTab: (tabId: string, event: string, payload: unknown) => void
  hasTab: (tabId: string) => boolean
  log?: (line: string) => void
  /** 停止/打断后，本回合剩余自动朗读不再入队；由 index 的 readMuted 机制承接。 */
  onMuteAutoRead?: (sessions: readonly string[]) => void
  /** 新语音消息发出时解除 mute（同一会话的新一轮）。 */
  onMessageSent?: (targets: readonly string[]) => void
  now?: () => number
}

export interface AudioResult {
  ok: boolean
  isSpeech: boolean
  code?: 'stale_capture' | 'not_collector'
}

export interface ControlResult {
  ok: boolean
  code?: string
}

interface PresenceEntry {
  focused: boolean
  visible: boolean
  sessionId: string | null
}

interface PreviewState {
  id: string
  text: string
  targets: string[]
  kind: 'command' | 'wake-only'
  wakeName: string | null
  previewMs: number
  expiresAt: number
  focusedTabId: string | null
  timer: ReturnType<typeof setTimeout> | null
  targetSource: TargetSource
}

interface Recording {
  kind: 'wake' | 'direct' | 'ptt' | 'interrupt'
  targets: string[]
  targetSource: TargetSource
  wakeName: string | null
  ptt: boolean
  speechSeen: boolean
  lastSpeechAt: number
  startedAt: number
  chunks: Float32Array[]
  totalSamples: number
}

const SAMPLE_RATE = 16_000
const MAX_SECONDS = 120
const MAX_SAMPLES = SAMPLE_RATE * MAX_SECONDS
const MIN_SAMPLES = Math.floor(SAMPLE_RATE * 0.2)
const PRE_ROLL_FRAMES = 32 // 32 × 64ms ≈ 2s
const WAKE_ONLY_TEMPLATE = (name: string): string =>
  `（用户只说了唤醒词“${name}”，没有说具体内容，可能希望你继续）`

const PUNCT = /[\s\u3000，。！？!?；;、,.\-—…"'“”‘’（）()【】\[\]《》<>:：]/g

/** 仅用于“只说了唤醒词”的判定：去掉空白与标点后比较。 */
export function normalizeWakeOnlyText(text: string): string {
  return String(text ?? '').replace(PUNCT, '')
}

function rmsOf(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 监听管线。方法由 HTTP/SSE 适配层调用；所有异步工作都在内部兜住，不向 HTTP 处理抛未捕获异常。
 */
export interface Listener {
  state(): ListenerState
  collector(): { tabId: string | null; active: boolean; captureId: string | null }
  attachTab(tabId: string): void
  detachTab(tabId: string): void
  presence(tabId: string, info: PresenceInfo): void
  toggle(on: boolean, sessionId: string | null, tabId: string): Promise<{ ok: true; state: ListenerState } | { ok: false; code: string }>
  audio(tabId: string, captureId: string | null, samples: Float32Array): Promise<AudioResult>
  control(tabId: string, payload: { action: string; id?: string; code?: string }): Promise<ControlResult>
  playback(tabId: string, playbackId: string, sentenceId: number, event: 'done' | 'failed'): boolean
  handleWake(name: string): void
  notifySpeechState(): void
  shouldAutoRead(sessionId: string): boolean
  playbackTarget(): string | null
  currentTargets(): string[]
  setDefaultTarget(sessionId: string): void
  refreshCapture(): void
  dispose(): void
}

export function createListener(deps: ListenerDeps): Listener {
  const now = deps.now ?? ((): number => Date.now())
  const attached = new Set<string>()
  const presence = new Map<string, PresenceEntry>()
  const failedTabs = new Set<string>()
  let focusedTabId: string | null = null
  let collectorTabId: string | null = null
  let captureId: string | null = null
  let voiceMode = false
  let activeSessionId: string | null = null
  let voiceTabId: string | null = null
  let currentTargetList: string[] = []
  let targetSource: TargetSource = 'none'
  let wakeName: string | null = null
  let awakeUntil: number | null = null
  let preview: PreviewState | null = null
  let recording: Recording | null = null
  /** 当前在途识别的会话代际（null = 无在途）；识别完成时按代际决定是否仍可发送。 */
  let activeTranscribeEpoch: number | null = null
  let preRoll: Float32Array[] = []
  let disposed = false
  let awakeTimer: ReturnType<typeof setTimeout> | null = null
  let lastTtsActive = false
  /** 会话代际：退出语音模式/全部页面关闭/重新进入后递增，在途识别/纠错结果不得再发送。 */
  let sessionEpoch = 0
  /** 收到过语音消息的会话集合（readAloud=voice 的朗读范围；不随后续窗口结束而清空）。 */
  const voiceSessionIds = new Set<string>()

  const log = (line: string): void => {
    deps.log?.(line)
  }

  const wakeNames = (): string[] => deps.registry.list().map((entry) => entry.name)
  const hasWakeNames = (): boolean => wakeNames().length > 0
  const captureNeeded = (): boolean => voiceMode || (deps.settings().backgroundListening && hasWakeNames())
  const ttsBusy = (): boolean => {
    const st = deps.tts.getState()
    return st.pendingAutoReads > 0 || st.pendingToolCalls > 0 || st.activePlaybackId !== null || st.speakingSessions.length > 0
  }

  const emitNotice = (code: string, scope: string, level: 'info' | 'warn' | 'error' = 'warn'): void => {
    deps.broadcast('notice', { code, scope, level })
  }

  const isAwake = (): boolean => {
    if (!collectorTabId) return false
    if (now() < (awakeUntil ?? 0)) return true
    if (!hasWakeNames()) return true
    return false
  }

  const phaseOf = (): ListenerPhase => {
    if (preview !== null) return 'preview'
    if (activeTranscribeEpoch !== null) return 'transcribing'
    if (recording !== null) return 'recording'
    if (ttsBusy()) return 'speaking'
    if (!collectorTabId) return 'off'
    return isAwake() ? 'awake' : 'standby'
  }

  const kwsState = (): ListenerState['kws'] => {
    try {
      const st = deps.kws.status()
      return { state: st.state, errorCode: st.errorCode, keywords: [...st.keywords], progress: st.progress, downloading: st.downloading }
    } catch {
      return { state: 'error', errorCode: 'worker_exited', keywords: [], progress: null, downloading: null }
    }
  }

  const state = (): ListenerState => ({
    voiceMode,
    activeSessionId,
    collectorTabId,
    captureId,
    phase: phaseOf(),
    awake: isAwake(),
    awakeUntil: collectorTabId && awakeUntil !== null && now() < awakeUntil && hasWakeNames() ? awakeUntil : null,
    currentTargets: [...currentTargetList],
    targetSource,
    wakeName,
    previewId: preview?.id ?? null,
    speakingSessions: deps.tts.getState().speakingSessions,
    kws: kwsState(),
  })

  const emitState = (): void => {
    if (!disposed) deps.broadcast('state', state())
  }

  const clearAwakeTimer = (): void => {
    if (awakeTimer !== null) {
      clearTimeout(awakeTimer)
      awakeTimer = null
    }
  }

  const scheduleAwakeExpiry = (): void => {
    clearAwakeTimer()
    if (awakeUntil === null || !collectorTabId) return
    if (!hasWakeNames()) return
    const delay = Math.max(0, awakeUntil - now()) + 10
    awakeTimer = setTimeout(() => {
      awakeTimer = null
      if (disposed) return
      // 窗口结束：有唤醒词时回到待唤醒；清掉上一轮的目标，直接说话/按键说话回到默认目标。
      if (now() >= (awakeUntil ?? 0) && recording === null && preview === null && activeTranscribeEpoch === null) {
        currentTargetList = []
        targetSource = 'none'
        wakeName = null
        emitState()
      } else {
        scheduleAwakeExpiry()
      }
    }, delay)
    awakeTimer.unref?.()
  }

  const extendAwake = (): void => {
    const windowMs = Math.max(0, deps.settings().followUpWindowMs)
    if (windowMs === 0) {
      awakeUntil = null
    } else {
      awakeUntil = now() + windowMs
    }
    scheduleAwakeExpiry()
  }

  const clearAwake = (): void => {
    awakeUntil = null
    clearAwakeTimer()
  }

  const collectorPayload = (): { tabId: string | null; active: boolean; captureId: string | null } => ({
    tabId: collectorTabId,
    active: collectorTabId !== null,
    captureId,
  })

  const pickCollector = (): string | null => {
    const eligible = [...attached].filter((id) => !failedTabs.has(id))
    if (eligible.length === 0) return null
    if (voiceMode && voiceTabId !== null && eligible.includes(voiceTabId)) return voiceTabId
    if (focusedTabId !== null && eligible.includes(focusedTabId)) return focusedTabId
    if (collectorTabId !== null && eligible.includes(collectorTabId)) return collectorTabId
    return eligible[0] ?? null
  }

  const resetCaptureBuffers = (): void => {
    preRoll = []
    recording = null
    try {
      deps.kws.reset?.()
    } catch {
      // ignore
    }
    deps.vad.reset()
  }

  const syncCollector = (): void => {
    const desired = captureNeeded() ? pickCollector() : null
    if (desired === collectorTabId) {
      emitState()
      return
    }
    const previous = collectorTabId
    collectorTabId = desired
    captureId = desired !== null ? randomUUID() : null
    resetCaptureBuffers()
    if (desired === null) failedTabs.clear()
    if (desired !== null) {
      deps.vad.setEndpointParams(0.5, Math.max(0.5, deps.settings().silenceMs / 1000))
      void deps.vad.ensure().catch(() => undefined)
    }
    deps.broadcast('collector', { tabId: collectorTabId, active: collectorTabId !== null, captureId })
    log(`collector ${previous ?? '-'} -> ${collectorTabId ?? '-'}`)
    emitState()
  }

  const cancelPreview = (status: 'cancelled' | 'sent' | 'error'): void => {
    const p = preview
    if (p === null) return
    preview = null
    if (p.timer !== null) clearTimeout(p.timer)
    deps.broadcast('preview-end', { id: p.id, status })
    emitState()
  }

  const deliver = async (
    targets: string[],
    text: string,
    mode: RunningMessageMode,
  ): Promise<boolean> => {
    try {
      const result = await deps.outbound.deliver({ sessionIds: targets, text, mode })
      if (!result.ok || result.failed > 0) {
        log(`deliver failed: delivered=${result.delivered} failed=${result.failed}`)
        emitNotice('send_failed', 'send', 'error')
        return result.delivered > 0
      }
      for (const sid of targets) voiceSessionIds.add(sid)
      deps.onMessageSent?.(targets)
      return true
    } catch (error) {
      log(`deliver threw: ${errorText(error)}`)
      emitNotice('send_failed', 'send', 'error')
      return false
    }
  }

  const sendPreview = (p: PreviewState, statusOnFail: 'error' | 'sent'): void => {
    if (preview !== p) return
    preview = null
    if (p.timer !== null) clearTimeout(p.timer)
    void (async () => {
      const ok = await deliver(p.targets, p.text, deps.settings().runningMessageMode)
      if (!ok) {
        deps.broadcast('preview-end', { id: p.id, status: 'error' })
        emitNotice('send_failed', 'send', 'error')
      } else {
        deps.broadcast('preview-end', { id: p.id, status: 'sent' })
      }
      extendAwake()
      emitState()
      void statusOnFail
    })()
  }

  const flushPreviewSend = (): void => {
    if (preview !== null) sendPreview(preview, 'sent')
  }

  const maybePreviewOrSend = (text: string, targets: string[], kind: 'command' | 'wake-only', wname: string | null, src: TargetSource): void => {
    const settings = deps.settings()
    const previewMs = Math.max(0, Math.floor(settings.previewMs))
    const focused = focusedTabId !== null && attached.has(focusedTabId)
    if (previewMs > 0 && focused) {
      if (preview !== null) sendPreview(preview, 'sent') // 前一条立即发出，避免丢句
      const id = randomUUID()
      const expiresAt = now() + previewMs
      const p: PreviewState = {
        id,
        text,
        targets: [...targets],
        kind,
        wakeName: wname,
        previewMs,
        expiresAt,
        focusedTabId,
        timer: null,
        targetSource: src,
      }
      p.timer = setTimeout(() => {
        if (preview === p && !disposed) sendPreview(p, 'sent')
      }, previewMs)
      p.timer.unref?.()
      preview = p
      deps.broadcast('preview', { id, text, targetSessions: [...targets], previewMs, expiresAt, kind })
      emitState()
      return
    }
    void (async () => {
      const ok = await deliver(targets, text, settings.runningMessageMode)
      if (!ok) emitNotice('send_failed', 'send', 'error')
      extendAwake()
      emitState()
    })()
  }

  const startRecording = (
    kind: Recording['kind'],
    targets: string[],
    src: TargetSource,
    wname: string | null,
    opts: { speechSeen: boolean; ptt: boolean; salvage: boolean; preRollFrames: number },
  ): void => {
    if (recording !== null) return
    let seed: Float32Array[] = []
    // 预录种子长度由调用方控制：打断时仅在 bargeInSalvage 打开时传 PRE_ROLL_FRAMES；
    // 唤醒/直接说话/按住说话保留少量起音预录（与打断抢救开关无关）。
    if (opts.preRollFrames > 0 && preRoll.length > 0) {
      seed = preRoll.slice(-opts.preRollFrames).map((c) => c.slice())
    }
    let total = 0
    for (const c of seed) total += c.length
    recording = {
      kind,
      targets: [...targets],
      targetSource: src,
      wakeName: wname,
      ptt: opts.ptt,
      speechSeen: opts.speechSeen,
      lastSpeechAt: now(),
      startedAt: now(),
      chunks: seed,
      totalSamples: total,
    }
    extendAwake()
    emitState()
  }

  const abortRecording = (code: string, scope = 'asr'): void => {
    recording = null
    emitNotice(code, scope, 'error')
    emitState()
  }

  const appendToRecording = (samples: Float32Array): void => {
    const rec = recording
    if (rec === null) return
    if (rec.totalSamples + samples.length > MAX_SAMPLES) {
      abortRecording('audio_too_long', 'asr')
      return
    }
    rec.chunks.push(samples.slice())
    rec.totalSamples += samples.length
  }

  const transcribeRecording = async (rec: Recording): Promise<string> => {
    const settings = deps.settings()
    if (rec.totalSamples < MIN_SAMPLES) return ''
    const samples = new Float32Array(rec.totalSamples)
    let off = 0
    for (const c of rec.chunks) {
      samples.set(c, off)
      off += c.length
    }
    const wav = encodeFloat32Wav(samples, SAMPLE_RATE)
    if (settings.asrBackend === 'local') {
      return await deps.localAsr(samples)
    }
    try {
      if (wav.length > 8 * 1024 * 1024 || samples.length > MAX_SAMPLES) {
        throw Object.assign(new Error('audio too long'), { name: 'SpeechAdapterError', code: 'audio_too_long' })
      }
      const result = await deps.speech.transcribe(wav)
      return result.text
    } catch (error) {
      if (settings.allowLocalFallback) {
        log(`deepseek asr failed (${errorText(error)}); trying local fallback`)
        try {
          return await deps.localAsr(samples)
        } catch (fallbackError) {
          log(`local asr fallback failed: ${errorText(fallbackError)}`)
          emitNotice('asr_local_fallback_failed', 'asr', 'error')
          throw error
        }
      }
      throw error
    }
  }

  const asrErrorCode = (error: unknown): string => {
    if (isSpeechAdapterError(error)) return error.code
    if (error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string') {
      return (error as { code: string }).code
    }
    return 'asr_service_error'
  }

  const finalizeRecording = async (): Promise<void> => {
    const rec = recording
    if (rec === null) return
    recording = null
    if (rec.totalSamples < MIN_SAMPLES) {
      emitState()
      return
    }
    const epoch = sessionEpoch
    activeTranscribeEpoch = epoch
    emitState()
    try {
      let text: string
      try {
        text = await transcribeRecording(rec)
      } catch (error) {
        const code = asrErrorCode(error)
        log(`asr failed: ${code}: ${errorText(error)}`)
        emitNotice(code === 'audio_too_long' ? 'audio_too_long' : code, 'asr', 'error')
        return
      }
      // 退出语音模式/关闭全部页面/重新进入后，在途识别结果必须丢弃，不得发给旧会话。
      if (epoch !== sessionEpoch || disposed) return
      try {
        text = deps.replaceText(text)
      } catch {
        // replacement must never break sending
      }
      // LLM 纠错由 index 的 correctText 决定是否真正调用（llmCorrect=false 时原样返回）。
      try {
        text = await deps.correctText(text)
      } catch {
        // 回退原文
      }
      if (epoch !== sessionEpoch || disposed) return
      const wname = rec.kind === 'wake' ? rec.wakeName : null
      const normalized = normalizeWakeOnlyText(text)
      let message: string
      let kind: 'command' | 'wake-only' = 'command'
      if (rec.kind === 'wake' && wname !== null && (normalized === '' || normalized === normalizeWakeOnlyText(wname))) {
        message = WAKE_ONLY_TEMPLATE(wname)
        kind = 'wake-only'
      } else {
        message = text.trim()
        if (message === '') {
          emitState()
          return
        }
      }
      let targets = [...rec.targets]
      let src: TargetSource = rec.targetSource
      if (targets.length === 0) {
        const resolved = deps.registry.resolveDirect(currentTargetList, deps.registry.getDefaultTarget())
        if (!resolved.ok) {
          emitNotice('no_target', 'route', 'error')
          return
        }
        targets = resolved.targets
        src = resolved.source === 'current' ? 'followup' : 'default'
      }
      currentTargetList = [...targets]
      targetSource = src
      wakeName = wname
      void kind
      maybePreviewOrSend(message, targets, kind, wname, src)
    } finally {
      // 被新语音抢占/退出后 activeTranscribeEpoch 已归新代际或清空；旧识别不得清掉新状态。
      if (activeTranscribeEpoch === epoch) {
        activeTranscribeEpoch = null
        emitState()
      }
    }
  }

  /** 新语音（按住 Ctrl/唤醒/打断）抢占在途识别：旧结果按 sessionEpoch 丢弃，允许立即开新段。 */
  const preemptTranscribing = (): void => {
    if (activeTranscribeEpoch === null) return
    sessionEpoch++
    activeTranscribeEpoch = null
    emitState()
  }

  const cancelPreviewForSpeech = (): void => {
    if (preview !== null) cancelPreview('cancelled')
  }

  const handleWakeHit = (name: string): void => {
    if (disposed || !collectorTabId) return
    if (recording?.ptt) return
    const resolved = deps.registry.resolveWake(name)
    if (!resolved.ok) {
      emitNotice(resolved.code === 'wake_not_bound' ? 'wake_not_bound' : 'wake_unknown', 'wake', 'warn')
      return
    }
    const targets = resolved.sessions.filter((id) => typeof id === 'string' && id.length > 0)
    if (targets.length === 0) {
      emitNotice('wake_not_bound', 'wake', 'warn')
      return
    }
    preemptTranscribing()
    cancelPreviewForSpeech()
    if (recording !== null) {
      // 已醒着直接说话时又说了另一个唤醒词：段落不重启，切到绑定目标；仍然按“唤醒段”处理便于识别仅唤醒词。
      recording.kind = 'wake'
      recording.wakeName = resolved.name
      recording.targets = [...targets]
      recording.targetSource = 'wake'
      currentTargetList = [...targets]
      targetSource = 'wake'
      wakeName = resolved.name
      extendAwake()
      emitState()
      deps.broadcast('wake', { name: resolved.name, targetSessions: [...targets] })
      return
    }
    const speaking = deps.tts.getState().speakingSessions
    const wasPlaying = ttsBusy()
    if (wasPlaying) {
      deps.onMuteAutoRead?.(speaking)
      deps.tts.interrupt()
    }
    currentTargetList = [...targets]
    targetSource = 'wake'
    wakeName = resolved.name
    startRecording('wake', targets, 'wake', resolved.name, {
      speechSeen: true,
      ptt: false,
      salvage: true,
      preRollFrames: PRE_ROLL_FRAMES,
    })
    deps.broadcast('wake', { name: resolved.name, targetSessions: [...targets] })
    emitState()
  }

  const doStop = (tabId: string): ControlResult => {
    if (focusedTabId !== tabId) return { ok: false, code: 'not_focused' }
    cancelPreviewForSpeech()
    const speaking = deps.tts.getState().speakingSessions
    if (speaking.length > 0) deps.onMuteAutoRead?.(speaking)
    deps.tts.stop()
    emitState()
    return { ok: true }
  }

  const doInterrupt = (): ControlResult => {
    preemptTranscribing()
    cancelPreviewForSpeech()
    const speaking = deps.tts.getState().speakingSessions
    if (speaking.length > 0) deps.onMuteAutoRead?.(speaking)
    deps.tts.interrupt()
    let targets = speaking.length > 0 ? [...speaking] : currentTargetList
    let src: TargetSource = speaking.length > 0 ? 'speaking' : targetSource
    if (targets.length === 0) {
      const resolved = deps.registry.resolveDirect([], deps.registry.getDefaultTarget())
      if (!resolved.ok) {
        emitNotice('no_target', 'route', 'error')
        return { ok: false, code: 'no_target' }
      }
      targets = resolved.targets
      src = 'default'
    }
    currentTargetList = [...targets]
    targetSource = src
    wakeName = null
    startRecording('interrupt', targets, src, null, {
      speechSeen: true,
      ptt: false,
      salvage: deps.settings().bargeInSalvage,
      preRollFrames: deps.settings().bargeInSalvage ? PRE_ROLL_FRAMES : 0,
    })
    return { ok: true }
  }

  const doPttStart = (tabId: string): ControlResult => {
    if (focusedTabId !== tabId) return { ok: false, code: 'not_focused' }
    if (collectorTabId === null) return { ok: false, code: 'not_listening' }
    preemptTranscribing()
    cancelPreviewForSpeech()
    if (recording !== null && !recording.ptt) {
      // 正在普通收音时按下 Ctrl：放弃旧段，开始明确的按住说话段。
      recording = null
    }
    if (recording?.ptt) return { ok: true }
    const speaking = deps.tts.getState().speakingSessions
    const wasPlaying = ttsBusy()
    if (wasPlaying) {
      deps.onMuteAutoRead?.(speaking)
      deps.tts.interrupt()
    }
    let targets = speaking.length > 0 ? [...speaking] : currentTargetList
    let src: TargetSource = speaking.length > 0 ? 'speaking' : targetSource
    if (targets.length === 0) {
      const resolved = deps.registry.resolveDirect([], deps.registry.getDefaultTarget())
      if (!resolved.ok) {
        emitNotice('no_target', 'route', 'error')
        return { ok: false, code: 'no_target' }
      }
      targets = resolved.targets
      src = 'default'
    }
    currentTargetList = [...targets]
    targetSource = src
    wakeName = null
    startRecording('ptt', targets, src, null, {
      speechSeen: true,
      ptt: true,
      salvage: false,
      preRollFrames: 2,
    })
    return { ok: true }
  }

  const doPttEnd = (): ControlResult => {
    if (recording?.kind === 'ptt') {
      void finalizeRecording()
    }
    return { ok: true }
  }

  const audio = async (tabId: string, capId: string | null, samples: Float32Array): Promise<AudioResult> => {
    if (disposed || collectorTabId === null || tabId !== collectorTabId || capId !== captureId) {
      return { ok: false, isSpeech: false, code: 'stale_capture' }
    }
    if (samples.length === 0) return { ok: true, isSpeech: false }
    const settings = deps.settings()
    deps.vad.setEndpointParams(0.5, Math.max(0.5, settings.silenceMs / 1000))
    let endpointSpeech = false
    let detectSpeech = false
    const vadReady = deps.vad.ready()
    if (vadReady) {
      const out = deps.vad.feed(samples)
      endpointSpeech = out.endpointSpeech
      detectSpeech = out.detectSpeech
    } else {
      // VAD 模型尚未就绪/下载失败时的粗粒度兜底：按键说话仍可用，开口打断退回旧 RMS 口径。
      const rms = rmsOf(samples)
      endpointSpeech = rms > 0.02
      detectSpeech = rms > 0.015
    }
    const isSpeech = endpointSpeech || detectSpeech
    const t = now()
    preRoll.push(samples.slice())
    while (preRoll.length > PRE_ROLL_FRAMES) preRoll.shift()

    try {
      deps.kws.feed(samples)
    } catch {
      // KWS 失败不应阻断录音/按键说话
    }

    if (recording !== null) {
      appendToRecording(samples)
      const rec = recording
      if (rec !== null) {
        if (endpointSpeech) {
          rec.speechSeen = true
          rec.lastSpeechAt = t
        }
        if (!rec.ptt && rec.speechSeen && t - rec.lastSpeechAt >= settings.silenceMs) {
          void finalizeRecording()
        }
      }
    } else if (activeTranscribeEpoch === null && preview === null && isAwake() && endpointSpeech && !ttsBusy()) {
      // 直接说话（进入语音模式后的窗口内/后续窗口内）：从预录环起点组段。
      const targets = currentTargetList.length > 0 ? [...currentTargetList] : []
      let src: TargetSource = targetSource
      if (targets.length === 0) {
        const resolved = deps.registry.resolveDirect([], deps.registry.getDefaultTarget())
        if (resolved.ok) {
          currentTargetList = [...resolved.targets]
          targets.push(...resolved.targets)
          src = resolved.source === 'current' ? 'followup' : 'default'
          targetSource = src
        }
      }
      if (targets.length > 0) {
        startRecording('direct', targets, src, null, {
          speechSeen: true,
          ptt: false,
          salvage: true,
          preRollFrames: 4,
        })
      }
    }
    return { ok: true, isSpeech }
  }

  const control = async (tabId: string, payload: { action: string; id?: string; code?: string }): Promise<ControlResult> => {
    switch (payload.action) {
      case 'ptt-start':
        return doPttStart(tabId)
      case 'ptt-end':
        return doPttEnd()
      case 'ptt-cancel':
        if (recording?.kind === 'ptt') {
          recording = null
          emitState()
        }
        return { ok: true }
      case 'stop':
        return doStop(tabId)
      case 'interrupt':
        return doInterrupt()
      case 'preview-cancel': {
        if (preview !== null && (payload.id === undefined || payload.id === preview.id)) {
          if (focusedTabId !== null && focusedTabId !== tabId) return { ok: false, code: 'not_focused' }
          cancelPreview('cancelled')
        }
        return { ok: true }
      }
      case 'capture-error': {
        if (tabId === collectorTabId) {
          failedTabs.add(tabId)
          emitNotice('mic_unavailable', 'capture', 'error')
          const previous = collectorTabId
          collectorTabId = null
          captureId = null
          resetCaptureBuffers()
          deps.broadcast('collector', { tabId: null, active: false, captureId: null })
          log(`collector ${previous} failed capture; reselecting`)
          syncCollector()
        }
        return { ok: true }
      }
      default:
        return { ok: false, code: 'bad_action' }
    }
  }

  const attachTab = (tabId: string): void => {
    attached.add(tabId)
    if (captureNeeded() && collectorTabId === null) syncCollector()
    else emitState()
  }

  const detachTab = (tabId: string): void => {
    attached.delete(tabId)
    presence.delete(tabId)
    failedTabs.delete(tabId)
    if (focusedTabId === tabId) {
      focusedTabId = null
    }
    if (preview !== null && preview.focusedTabId === tabId) flushPreviewSend()
    try {
      deps.tts.handleTabClosed(tabId)
    } catch {
      // ignore
    }
    if (collectorTabId === tabId) {
      collectorTabId = null
      captureId = null
      resetCaptureBuffers()
    }
    if (attached.size === 0) {
      // 全部页面关闭：停止监听；语音模式退出，预览按“无焦点”直接发送（已在上方 flush）。
      sessionEpoch++
      activeTranscribeEpoch = null
      voiceSessionIds.clear()
      if (voiceMode) {
        voiceMode = false
        activeSessionId = null
        voiceTabId = null
        deps.tts.stop()
      }
      currentTargetList = []
      targetSource = 'none'
      wakeName = null
      clearAwake()
      failedTabs.clear()
      deps.broadcast('collector', { tabId: null, active: false, captureId: null })
      emitState()
      return
    }
    syncCollector()
  }

  const presenceUpdate = (tabId: string, info: PresenceInfo): void => {
    if (!attached.has(tabId)) return
    const wasFocused = focusedTabId
    const entry: PresenceEntry = {
      focused: info.focused === true,
      visible: info.visible === true,
      sessionId: typeof info.sessionId === 'string' && info.sessionId.length > 0 ? info.sessionId : null,
    }
    presence.set(tabId, entry)
    if (entry.focused && entry.visible) {
      focusedTabId = tabId
    } else if (focusedTabId === tabId) {
      focusedTabId = null
    }
    if (focusedTabId === null) {
      // 若另有页面仍处于聚焦态，选最近上报的一个（保持确定性：按 attached 顺序的最后命中）。
      for (const id of attached) {
        const p = presence.get(id)
        if (p?.focused && p.visible) {
          focusedTabId = id
          break
        }
      }
    }
    if (preview !== null && focusedTabId !== preview.focusedTabId) {
      // 识别结果展示期间焦点变化：按“无焦点直接发送”处理，避免预览悬挂或发到错误页面。
      flushPreviewSend()
    }
    if (focusedTabId !== wasFocused) emitState()
  }

  const toggle = async (
    on: boolean,
    sessionId: string | null,
    tabId: string,
  ): Promise<{ ok: true; state: ListenerState } | { ok: false; code: string }> => {
    if (on) {
      if (sessionId === null || sessionId === '') return { ok: false, code: 'bad_request' }
      sessionEpoch++
      activeTranscribeEpoch = null
      voiceSessionIds.clear()
      if (!attached.has(tabId)) {
        // 已有其他页面连接时拒绝未知 tabId（防止同源请求把收音页指到不存在的页面卡死采集）；
        // 仅在完全没有页面时允许（测试/直接 API 的纯 listener 场景）。
        if (attached.size > 0) return { ok: false, code: 'unknown_tab' }
        attached.add(tabId)
      }
      voiceMode = true
      activeSessionId = sessionId
      voiceTabId = tabId
      failedTabs.clear()
      currentTargetList = [sessionId]
      targetSource = 'default'
      wakeName = null
      extendAwake()
      try {
        await deps.registry.setDefaultTarget(sessionId)
      } catch {
        // 默认目标持久化失败不影响本次会话
      }
      syncCollector()
      emitState()
      return { ok: true, state: state() }
    }
    sessionEpoch++
    activeTranscribeEpoch = null
    voiceSessionIds.clear()
    voiceMode = false
    activeSessionId = null
    voiceTabId = null
    cancelPreviewForSpeech()
    deps.tts.stop()
    currentTargetList = []
    targetSource = 'none'
    wakeName = null
    clearAwake()
    if (recording !== null) recording = null
    failedTabs.clear()
    syncCollector()
    emitState()
    return { ok: true, state: state() }
  }

  const notifySpeechState = (): void => {
    const st = deps.tts.getState()
    const active = st.pendingAutoReads > 0 || st.pendingToolCalls > 0 || st.activePlaybackId !== null || st.speakingSessions.length > 0
    if (active) {
      // 朗读中/排队时保持后续窗口，长回复期间用户仍可直接插话。
      extendAwake()
    } else if (lastTtsActive) {
      // 朗读结束后重新计时，让用户能接着追问。
      extendAwake()
    }
    lastTtsActive = active
    emitState()
  }

  const playback = (tabId: string, playbackId: string, sentenceId: number, event: 'done' | 'failed'): boolean => {
    try {
      return deps.tts.ack(tabId, playbackId, sentenceId, event)
    } catch {
      return false
    }
  }

  const shouldAutoRead = (sessionId: string): boolean => {
    const ra = deps.settings().readAloud
    if (ra === 'off') return false
    // always = 全部会话的模型回复（含非聚焦、非语音会话）；voice = 语音会话（当前目标或本次语音模式内
    // 收到过语音消息的会话，长回合回复晚于后续窗口也应朗读）。
    if (ra === 'always') return true
    return voiceSessionIds.has(sessionId) || currentTargetList.includes(sessionId)
  }

  const setDefaultTarget = (sessionId: string): void => {
    currentTargetList = sessionId ? [sessionId] : []
    targetSource = sessionId ? 'default' : 'none'
    wakeName = null
    emitState()
  }

  const refreshCapture = (): void => {
    syncCollector()
  }

  const playbackTarget = (): string | null => {
    if (collectorTabId !== null && attached.has(collectorTabId)) return collectorTabId
    if (focusedTabId !== null && attached.has(focusedTabId)) return focusedTabId
    return attached.values().next().value ?? null
  }

  const dispose = (): void => {
    disposed = true
    sessionEpoch++
    activeTranscribeEpoch = null
    clearAwakeTimer()
    if (preview?.timer !== null && preview?.timer !== undefined) clearTimeout(preview.timer)
    preview = null
    recording = null
    preRoll = []
  }

  return {
    state,
    collector: collectorPayload,
    attachTab,
    detachTab,
    presence: presenceUpdate,
    toggle,
    audio,
    control,
    playback,
    handleWake: handleWakeHit,
    notifySpeechState,
    shouldAutoRead,
    playbackTarget,
    currentTargets: () => [...currentTargetList],
    setDefaultTarget,
    refreshCapture,
    dispose,
  }
}
