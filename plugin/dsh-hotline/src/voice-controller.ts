/**
 * Hotline 浏览器端语音控制器（不依赖 React）。
 *
 * 职责：SSE 状态与页面焦点上报、收音页认领、麦克风采集/回声处理、监听 PCM 上行、
 * Ctrl 按住说话、Esc 优先级、预览展示、TTS 播放与回执、字幕/提示状态、默认目标菜单。
 * 路由、ASR、预览计时与发送全部由 host 决定；这里只执行并展示。
 */
import { createAudioEngine, type AudioEngine, type PlayFrame } from './audio-engine.ts'
import { createMicCapture, type MicCapture } from './mic-capture.ts'
import { createEchoReference, type EchoReference } from './echo-reference.ts'
import { activeLocale } from './i18n.ts'
import { setRuntimeBoot } from './runtime-boot.ts'
import { isVersionMismatch } from './version-guard.ts'
import { clampMenuRect, isEditingShortcut, menuFocusIndex, pushCaptionHistory, takeToggleSlot } from './mic-gesture.ts'

export interface HotlineFrame {
  sessionId: string
  sentenceId: number
  playbackId?: string
  sentenceIndex?: number
  sentenceCount?: number
  kind?: 'auto' | 'tool'
  targetTabId?: string
  chunkId: number
  final: boolean
  text?: string
  audio: string
  mime?: string
}

export type ClientPhase = 'off' | 'standby' | 'awake' | 'recording' | 'transcribing' | 'preview' | 'speaking'

export interface ClientKwsStatus {
  state: 'idle' | 'loading' | 'ready' | 'error'
  errorCode: string | null
  keywords: string[]
  progress: number | null
  downloading: string | null
}

export interface ClientPreview {
  id: string
  text: string
  previewMs: number
  expiresAt: number
  kind: 'command' | 'wake-only'
  targetSessions: string[]
}

export interface ClientNotice {
  code: string
  scope: string
  level: 'info' | 'warn' | 'error'
  at: number
  errorCode?: string
}

export interface ClientBootConfig {
  ttsEngine: string
  readAloud: 'voice' | 'always' | 'off'
  showCaptions: boolean
  showStatusBar: boolean
  captionFontSize: 0 | 1 | 2 | 3
  captionMaxWidth: 0 | 1 | 2
  shortcut: string
  composerShortcut: string
  toolBeep: boolean
  interruptMode: 'open' | 'hold' | 'off'
  echoGateDb: number
  previewMs: number
  followUpWindowMs: number
  wakeNames: Array<{ name: string; type: 'exclusive' | 'group'; sessions: string[] }>
  defaultTargetSession: string
  backgroundListening: boolean
  bargeInSalvage: boolean
  asrBackend: 'deepseek' | 'local'
  allowLocalFallback: boolean
  ttsStatus?: { ready?: boolean; phase?: string }
  asrStatus?: { ready?: boolean; phase?: string; errorCode?: string }
  kwsStatus?: ClientKwsStatus
}

export interface ClientState {
  connected: boolean
  boot: ClientBootConfig
  voiceMode: boolean
  activeSessionId: string | null
  phase: ClientPhase
  awake: boolean
  awakeUntil: number | null
  currentTargets: string[]
  targetSource: 'none' | 'default' | 'wake' | 'speaking' | 'followup'
  wakeName: string | null
  speakingSessions: string[]
  kws: ClientKwsStatus
  collector: boolean
  captureStarting: boolean
  captureError: string | null
  preview: ClientPreview | null
  notice: ClientNotice | null
  levels: number[]
  playing: boolean
  playingCaption: string | null
  captionHistory: string[]
  captionLinger: boolean
  pttHeld: boolean
  ttsError: string | null
  sseDown: boolean
  versionMismatch: { client: string; host: string } | null
  aecOn: boolean | null
  replayLast: { sessionId: string; text: string; audio: Uint8Array; mime?: string } | null
}

export interface SessionSummary {
  id: string
  title: string
}

export interface VoiceController {
  getState(): ClientState
  subscribe(listener: () => void): () => void
  start(): void
  dispose(): void
  bindSession(owner: string, sessionId: string | undefined): void
  releaseSession(owner: string): void
  currentSessionId(): string | null
  refreshConfig(): Promise<void>
  toggleVoiceMode(): Promise<void>
  stopReading(): Promise<void>
  cancelPreview(): Promise<void>
  skipAudio(): void
  dismissCaption(): void
  holdCaptionLinger(on: boolean): void
  replayLast(): void
  patchSetting(patch: Record<string, unknown>): Promise<void>
  setDefaultTarget(sessionId: string): Promise<void>
  getSessions(): SessionSummary[]
  setSessionDirectory(fn: (() => SessionSummary[]) | null): void
  menuAction(action: 'readAloud' | 'showCaptions' | 'showStatusBar', value: unknown): Promise<void>
  playBeep(): void
  warmAudio(): void
  updateNotice(code: string | null): void
  menuFocusIndex: typeof menuFocusIndex
  clampMenuRect: typeof clampMenuRect
}

const DEFAULT_PREVIEW_MS = 2000
const CAPTION_LINGER_MS = 3500
const NOTICE_MS = 5000
const BAR_COUNT = 14

const DEFAULT_BOOT: ClientBootConfig = {
  ttsEngine: 'deepseek',
  readAloud: 'off',
  showCaptions: true,
  showStatusBar: true,
  captionFontSize: 0,
  captionMaxWidth: 1,
  shortcut: 'Ctrl+Shift+V',
  composerShortcut: 'Alt+Enter',
  toolBeep: false,
  interruptMode: 'open',
  echoGateDb: 6,
  previewMs: DEFAULT_PREVIEW_MS,
  followUpWindowMs: 10000,
  wakeNames: [],
  defaultTargetSession: '',
  backgroundListening: false,
  bargeInSalvage: true,
  asrBackend: 'deepseek',
  allowLocalFallback: false,
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '')

function parseShortcut(s: string): { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean; key: string } | null {
  const parts = (s || '').split('+')
  const mods = { ctrl: false, shift: false, alt: false, meta: false }
  let key = ''
  for (const raw of parts) {
    const t = raw.trim().toLowerCase()
    if (t === 'ctrl' || t === 'control') mods.ctrl = true
    else if (t === 'shift') mods.shift = true
    else if (t === 'alt' || t === 'option') mods.alt = true
    else if (t === 'meta' || t === 'cmd' || t === 'command') mods.meta = true
    else if (t.length === 1 && /^[a-z0-9]$/.test(t)) {
      if (key) return null
      key = t
    } else if (t === 'enter' || t === 'space' || t === 'tab') {
      if (key) return null
      key = t
    } else return null
  }
  if (!key) return null
  if (!mods.ctrl && !mods.shift && !mods.alt && !mods.meta) return null
  return { ...mods, key }
}

function getTabId(): string {
  try {
    const existing = sessionStorage.getItem('hotline.tabId')
    if (existing) return existing
    const fresh = `tab-${Math.random().toString(36).slice(2, 10)}`
    sessionStorage.setItem('hotline.tabId', fresh)
    return fresh
  } catch {
    return `tab-${Math.random().toString(36).slice(2, 10)}`
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.tagName !== 'string') return false
  return el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable === true
}

function visibleState(): { focused: boolean; visible: boolean } {
  const doc = typeof document !== 'undefined' ? document : undefined
  const visible = doc ? doc.hidden !== true : true
  const focused = doc && typeof doc.hasFocus === 'function' ? doc.hasFocus() : visible
  return { focused: Boolean(focused && visible), visible }
}

function errorOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function bytesFromBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function isAudioContainer(bytes: Uint8Array, mime?: string): boolean {
  if (bytes.length === 0) return false
  if (bytes[0] === 0xff || (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)) return true
  if (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return true
  if (bytes.length >= 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return true
  if (bytes.length >= 4 && bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) return true
  return typeof mime === 'string' && mime.toLowerCase().startsWith('audio/')
}

export function createVoiceController(options: { basePath?: string; tabId?: string } = {}): VoiceController {
  const basePath = (options.basePath ?? '/hotline').replace(/\/+$/, '')
  let tabId = options.tabId ?? getTabId()
  const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost'
  const listeners = new Set<() => void>()
  const sessionOwners = new Map<string, string>()
  let sessionDir: (() => SessionSummary[]) | null = null
  let started = false
  let disposed = false
  let source: EventSource | null = null
  let capture: MicCapture | null = null
  let echo: EchoReference | null = null
  let engine: AudioEngine | null = null
  let captureId: string | null = null
  let captureGen = 0
  let captureRunning = false
  let audioQueue: Float32Array[] = []
  let audioSending = false
  let audioFailStreak = 0
  let interruptSent = false
  let confirmCount = 0
  let pttActive = false
  let ctrlTimer: ReturnType<typeof setTimeout> | null = null
  let ctrlOtherKey = false
  let ctrlDown = false
  let escAt = 0
  let noticeTimer: ReturnType<typeof setTimeout> | null = null
  let captionLingerTimer: ReturnType<typeof setTimeout> | null = null
  let toggleHistory: number[] = []
  let curSentenceId: number | null = null
  let curChunks: Uint8Array[] = []
  let curBytes = 0
  let curChunkCount = 0
  let curMeta: { playbackId?: string; text?: string; mime?: string } = {}
  let lastReplay: ClientState['replayLast'] = null
  let lastPresenceKey = ''
  let beepCtx: AudioContext | null = null

  const state: ClientState = {
    connected: false,
    boot: { ...DEFAULT_BOOT },
    voiceMode: false,
    activeSessionId: null,
    phase: 'off',
    awake: false,
    awakeUntil: null,
    currentTargets: [],
    targetSource: 'none',
    wakeName: null,
    speakingSessions: [],
    kws: { state: 'idle', errorCode: null, keywords: [], progress: null, downloading: null },
    collector: false,
    captureStarting: false,
    captureError: null,
    preview: null,
    notice: null,
    levels: [],
    playing: false,
    playingCaption: null,
    captionHistory: [],
    captionLinger: false,
    pttHeld: false,
    ttsError: null,
    sseDown: false,
    versionMismatch: null,
    aecOn: null,
    replayLast: null,
  }

  let snapshot: ClientState = { ...state }
  const emit = (patch: Partial<ClientState> = {}): void => {
    Object.assign(state, patch)
    // boot 保持引用稳定：只有 refreshConfig 会整对象替换 state.boot；其它 emit 不得制造新引用，
    // 否则 client 的 syncBoot 会把每次电平/状态更新都当成配置变化并触发设置卡重拉。
    snapshot = { ...state, boot: state.boot, levels: [...state.levels], captionHistory: [...state.captionHistory] }
    if (disposed) return
    for (const fn of listeners) {
      try {
        fn()
      } catch {
        // listener errors must not break controller
      }
    }
  }
  const getState = (): ClientState => snapshot

  const postJson = async (path: string, body: unknown): Promise<{ status: number; data: any }> => {
    try {
      const res = await fetch(`${origin}${basePath}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      })
      let data: any = null
      try {
        data = await res.json()
      } catch {
        // ignore non-json
      }
      return { status: res.status, data }
    } catch {
      return { status: 0, data: null }
    }
  }

  const showNotice = (code: string, scope = 'client', level: ClientNotice['level'] = 'warn', errorCode?: string): void => {
    if (noticeTimer !== null) clearTimeout(noticeTimer)
    emit({ notice: { code, scope, level, at: Date.now(), ...(errorCode !== undefined ? { errorCode } : {}) } })
    noticeTimer = setTimeout(() => {
      noticeTimer = null
      if (state.notice?.code === code) emit({ notice: null })
    }, NOTICE_MS)
    noticeTimer.unref?.()
  }

  const currentSession = (): string | null => {
    let last: string | null = null
    for (const sid of sessionOwners.values()) last = sid
    return last
  }
  const currentSessionId = (): string | null => currentSession()

  const postPresence = (): void => {
    if (disposed) return
    const { focused, visible } = visibleState()
    const sessionId = currentSession()
    const key = `${focused}:${visible}:${sessionId ?? ''}`
    if (key === lastPresenceKey && state.connected) return
    lastPresenceKey = key
    void postJson('/presence', { tabId, focused, visible, sessionId })
  }

  const applyState = (ev: any, eventName: string): void => {
    if (eventName === 'state' && ev && typeof ev === 'object') {
      emit({
        voiceMode: ev.voiceMode === true,
        activeSessionId: typeof ev.activeSessionId === 'string' ? ev.activeSessionId : null,
        phase: (['off', 'standby', 'awake', 'recording', 'transcribing', 'preview', 'speaking'] as const).includes(ev.phase) ? ev.phase : 'off',
        awake: ev.awake === true,
        awakeUntil: typeof ev.awakeUntil === 'number' ? ev.awakeUntil : null,
        currentTargets: Array.isArray(ev.currentTargets) ? ev.currentTargets.filter((s: unknown): s is string => typeof s === 'string') : [],
        targetSource: typeof ev.targetSource === 'string' ? ev.targetSource : 'none',
        wakeName: typeof ev.wakeName === 'string' ? ev.wakeName : null,
        speakingSessions: Array.isArray(ev.speakingSessions) ? ev.speakingSessions.filter((s: unknown): s is string => typeof s === 'string') : [],
        kws: ev.kws && typeof ev.kws === 'object' ? {
          state: ['idle', 'loading', 'ready', 'error'].includes(ev.kws.state) ? ev.kws.state : 'idle',
          errorCode: typeof ev.kws.errorCode === 'string' ? ev.kws.errorCode : null,
          keywords: Array.isArray(ev.kws.keywords) ? ev.kws.keywords : [],
          progress: typeof ev.kws.progress === 'number' ? ev.kws.progress : null,
          downloading: typeof ev.kws.downloading === 'string' ? ev.kws.downloading : null,
        } : state.kws,
      })
      // state.previewId 为空表示 host 侧已无待发送预览（取消/发送/超时）；preview 事件负责进入。
      if (typeof ev.previewId !== 'string' && state.preview) emit({ preview: null })
      return
    }
    if (eventName === 'collector' && ev && typeof ev === 'object') {
      const mine = ev.active === true && ev.tabId === tabId && typeof ev.captureId === 'string'
      if (mine && ev.captureId !== captureId) {
        captureId = ev.captureId
        void startCapture()
      } else if (!mine && captureId !== null) {
        captureId = null
        void stopCapture()
      }
      emit({ collector: mine })
      return
    }
    if (eventName === 'preview' && ev && typeof ev === 'object') {
      if (!visibleState().focused) return
      emit({
        preview: {
          id: String(ev.id ?? ''),
          text: typeof ev.text === 'string' ? ev.text : '',
          previewMs: typeof ev.previewMs === 'number' ? ev.previewMs : state.boot.previewMs,
          expiresAt: typeof ev.expiresAt === 'number' ? ev.expiresAt : Date.now() + state.boot.previewMs,
          kind: ev.kind === 'wake-only' ? 'wake-only' : 'command',
          targetSessions: Array.isArray(ev.targetSessions) ? ev.targetSessions.filter((s: unknown): s is string => typeof s === 'string') : [],
        },
      })
      return
    }
    if (eventName === 'preview-end' && ev && typeof ev === 'object') {
      if (state.preview && state.preview.id === ev.id) emit({ preview: null })
      return
    }
    if (eventName === 'notice' && ev && typeof ev === 'object') {
      const code = typeof ev.code === 'string' ? ev.code : 'unknown'
      showNotice(code, typeof ev.scope === 'string' ? ev.scope : 'host', ev.level === 'error' ? 'error' : ev.level === 'info' ? 'info' : 'warn', typeof ev.errorCode === 'string' ? ev.errorCode : undefined)
      return
    }
    if (eventName === 'display' && ev && typeof ev === 'object') {
      emit({
        boot: {
          ...state.boot,
          readAloud: ev.readAloud === 'always' || ev.readAloud === 'voice' ? ev.readAloud : 'off',
          showCaptions: ev.showCaptions !== false,
          showStatusBar: ev.showStatusBar !== false,
          captionFontSize: [0, 1, 2, 3].includes(ev.captionFontSize) ? ev.captionFontSize : state.boot.captionFontSize,
          captionMaxWidth: [0, 1, 2].includes(ev.captionMaxWidth) ? ev.captionMaxWidth : state.boot.captionMaxWidth,
        },
      })
      return
    }
    if (eventName === 'wake' && ev && typeof ev === 'object') {
      if (state.collector) playBeep()
      return
    }
    if (eventName === 'kws-status' && ev && typeof ev === 'object') {
      emit({
        kws: {
          state: ['idle', 'loading', 'ready', 'error'].includes(ev.state) ? ev.state : state.kws.state,
          errorCode: typeof ev.errorCode === 'string' ? ev.errorCode : null,
          keywords: Array.isArray(ev.keywords) ? ev.keywords : [],
          progress: typeof ev.progress === 'number' ? ev.progress : null,
          downloading: typeof ev.downloading === 'string' ? ev.downloading : null,
        },
      })
      return
    }
    if (eventName === 'settings-changed') {
      void refreshConfig()
      return
    }
    if (eventName === 'audio' && ev && typeof ev === 'object') {
      processAudioFrame(ev as HotlineFrame)
      return
    }
    if (eventName === 'audio-stop') {
      const pid = ev && typeof ev === 'object' && typeof (ev as { playbackId?: unknown }).playbackId === 'string'
        ? (ev as { playbackId: string }).playbackId
        : undefined
      skipAudio(pid)
      return
    }
    if (eventName === 'tool' && ev && typeof ev === 'object') {
      if (state.boot.toolBeep) playBeep(660, 0.06)
      return
    }
    if (eventName === 'tts-error') {
      emit({ ttsError: 'tts' })
      return
    }
    if (eventName === 'tts-skip') {
      emit({ ttsError: 'tts-skip' })
      return
    }
    if (eventName === 'tts-retry') {
      emit({ ttsError: 'tts-retry' })
      return
    }
    if (eventName === 'tts-idle') return
  }

  // ---------- 音频播放 ----------
  const setUi = (patch: { playing?: boolean; playingCaption?: string | null; ttsNotice?: string | null }): void => {
    if (patch.playing !== undefined && patch.playing !== state.playing) {
      emit({ playing: patch.playing })
      echo?.setPlaying(patch.playing)
      if (!patch.playing) echo?.notePlaybackEnd()
    }
    if (patch.playingCaption !== undefined) {
      if (typeof patch.playingCaption === 'string' && patch.playingCaption.trim()) {
        emit({
          playingCaption: patch.playingCaption,
          captionHistory: pushCaptionHistory(state.captionHistory, patch.playingCaption, 8),
          captionLinger: false,
        })
      } else {
        emit({ playingCaption: patch.playingCaption })
      }
    }
  }

  const engineSetUi = (patch: { playing?: boolean; playingCaption?: string | null; ttsNotice?: string | null }): void => setUi(patch)

  const onPlayed = (): void => {
    // 首帧起播：仅作 UI/参考边沿
  }
  const onPlaybackRef = (pcm: Float32Array, rate: number, startWall: number): void => {
    echo?.pushRef(pcm, rate, startWall)
  }
  const onAllPlayed = (): void => {
    echo?.resetReference()
    if (state.captionLinger) return // 展开的历史由用户关闭
    if (captionLingerTimer !== null) clearTimeout(captionLingerTimer)
    emit({ captionLinger: true })
    captionLingerTimer = setTimeout(() => {
      captionLingerTimer = null
      if (state.playing) return
      emit({ captionLinger: false, playingCaption: null })
    }, CAPTION_LINGER_MS)
    captionLingerTimer.unref?.()
  }

  const postPlayback = (frame: HotlineFrame, event: 'done' | 'failed'): void => {
    if (!frame.playbackId) return
    // 回执失败只影响工具阻塞的兜底超时，不影响播放；静默处理。
    void postJson('/playback', { tabId, playbackId: frame.playbackId, sentenceId: frame.sentenceId, event })
  }

  const processAudioFrame = (frame: HotlineFrame): void => {
    if (!frame || typeof frame !== 'object') return
    if (frame.sentenceId !== curSentenceId) {
      curSentenceId = frame.sentenceId
      curChunks = []
      curBytes = 0
      curChunkCount = 0
      curMeta = {}
    }
    if (frame.final) {
      if (frame.chunkId !== curChunkCount) {
        curSentenceId = null
        curChunks = []
        curBytes = 0
        curChunkCount = 0
        return
      }
      const buf = new Uint8Array(curBytes)
      let off = 0
      for (const c of curChunks) {
        buf.set(c, off)
        off += c.length
      }
      const text = frame.text ?? curMeta.text ?? ''
      const mime = frame.mime ?? curMeta.mime
      const playbackId = frame.playbackId ?? curMeta.playbackId
      curSentenceId = null
      curChunks = []
      curBytes = 0
      curChunkCount = 0
      curMeta = {}
      if (!isAudioContainer(buf, mime)) {
        if (frame.playbackId) postPlayback({ ...frame, playbackId }, 'failed')
        return
      }
      if (text) lastReplay = { sessionId: frame.sessionId, text, audio: buf, ...(mime !== undefined ? { mime } : {}) }
      const playFrame: PlayFrame = {
        sessionId: frame.sessionId,
        seq: frame.sentenceId,
        text,
        audio: buf as Uint8Array<ArrayBuffer>,
        ...(mime !== undefined ? { mime } : {}),
        ...(playbackId !== undefined ? { playbackId } : {}),
        sentenceId: frame.sentenceId,
        ...(frame.sentenceIndex !== undefined ? { sentenceIndex: frame.sentenceIndex } : {}),
        ...(frame.sentenceCount !== undefined ? { sentenceCount: frame.sentenceCount } : {}),
        ...(frame.kind !== undefined ? { kind: frame.kind } : {}),
        ...(frame.targetTabId !== undefined ? { targetTabId: frame.targetTabId } : {}),
        onEnded: (err?: Error) => {
          if (playbackId) postPlayback({ ...frame, playbackId }, err ? 'failed' : 'done')
        },
      }
      engine?.push(playFrame)
      emit({ replayLast: lastReplay })
      return
    }
    const bytes = bytesFromBase64(frame.audio)
    curChunks.push(bytes)
    curBytes += bytes.length
    curChunkCount += 1
    curMeta = {
      ...(frame.playbackId !== undefined ? { playbackId: frame.playbackId } : curMeta.playbackId !== undefined ? { playbackId: curMeta.playbackId } : {}),
      ...(frame.text !== undefined ? { text: frame.text } : curMeta.text !== undefined ? { text: curMeta.text } : {}),
      ...(frame.mime !== undefined ? { mime: frame.mime } : curMeta.mime !== undefined ? { mime: curMeta.mime } : {}),
    }
  }

  const skipAudio = (playbackId?: string): void => {
    if (playbackId !== undefined && playbackId.length > 0) {
      // 只取消该 utterance 的缓冲/播放；其它 utterance（或上一段）继续播放。
      if (curMeta.playbackId === playbackId) {
        curSentenceId = null
        curChunks = []
        curBytes = 0
        curChunkCount = 0
        curMeta = {}
      }
      engine?.skipPlayback(playbackId)
      return
    }
    curSentenceId = null
    curChunks = []
    curBytes = 0
    curChunkCount = 0
    curMeta = {}
    if (captionLingerTimer !== null) {
      clearTimeout(captionLingerTimer)
      captionLingerTimer = null
    }
    echo?.hardStop?.()
    echo?.resetReference()
    engine?.skip()
    emit({ playing: false, captionLinger: false, playingCaption: null })
  }

  const dismissCaption = (): void => {
    if (captionLingerTimer !== null) {
      clearTimeout(captionLingerTimer)
      captionLingerTimer = null
    }
    emit({ captionLinger: false, playingCaption: null, captionHistory: [] })
  }
  const holdCaptionLinger = (on: boolean): void => {
    if (captionLingerTimer !== null) {
      clearTimeout(captionLingerTimer)
      captionLingerTimer = null
    }
    emit({ captionLinger: on })
  }

  const replayLast = (): void => {
    if (!lastReplay || !engine) return
    const item = lastReplay
    const seq = 9_000_000 + Math.floor(Math.random() * 100000)
    engine.push({
      sessionId: item.sessionId,
      seq,
      text: item.text,
      audio: item.audio as Uint8Array<ArrayBuffer>,
      ...(item.mime !== undefined ? { mime: item.mime } : {}),
    })
  }

  // ---------- 提示音 ----------
  const playBeep = (freq = 880, seconds = 0.09): void => {
    try {
      const AC: typeof AudioContext | undefined =
        typeof window !== 'undefined'
          ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
          : undefined
      if (!AC) return
      beepCtx ??= new AC()
      void beepCtx.resume?.()
      const osc = beepCtx.createOscillator()
      const gain = beepCtx.createGain()
      osc.frequency.value = freq
      gain.gain.value = 0.08
      osc.connect(gain)
      gain.connect(beepCtx.destination)
      const now = beepCtx.currentTime
      osc.start(now)
      osc.stop(now + seconds)
    } catch {
      // 提示音失败不影响唤醒
    }
  }

  // ---------- 麦克风采集 ----------
  const classifyCaptureError = (e: unknown): string => {
    const name = (e as { name?: unknown })?.name
    if (name === 'NotAllowedError') return 'mic_permission'
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'mic_missing'
    if (name === 'NotReadableError') return 'mic_busy'
    return 'mic_error'
  }

  const startCapture = async (): Promise<void> => {
    if (disposed || captureRunning || capture !== null || captureId === null) return
    const gen = ++captureGen
    emit({ captureStarting: true, captureError: null })
    try {
      const echoRef = createEchoReference({
        bargeInSalvage: state.boot.bargeInSalvage !== false,
        isHolding: () => pttActive,
      })
      echo = echoRef
      const mic = createMicCapture({
        processFrame: (frame) => echoRef.process(frame),
        onLevel: (level) => {
          const next = [...state.levels.slice(-(BAR_COUNT - 1)), level]
          emit({ levels: next })
        },
        onAecState: (on) => {
          echoRef.setNativeAec(on)
          emit({ aecOn: on })
        },
        onFrame: (frame) => {
          if (gen !== captureGen) return
          audioQueue.push(frame)
          if (audioQueue.length > 20) audioQueue.shift()
          void pumpAudio()
        },
        onDeviceEnded: () => {
          if (gen !== captureGen) return
          void captureFailed('mic_lost')
        },
      })
      capture = mic
      await mic.start()
      if (gen !== captureGen || disposed) {
        await mic.stop().catch(() => undefined)
        if (capture === mic) capture = null
        return
      }
      captureRunning = true
      emit({ collector: true, captureStarting: false, captureError: null })
    } catch (e) {
      if (capture) {
        await capture.stop().catch(() => undefined)
        capture = null
      }
      if (gen !== captureGen) return
      const code = classifyCaptureError(e)
      emit({ captureStarting: false, captureError: code, collector: false })
      void postJson('/control', { action: 'capture-error', tabId, code })
      showNotice(code, 'capture', 'error')
    }
  }

  const captureFailed = async (code: string): Promise<void> => {
    captureGen++
    captureRunning = false
    audioQueue = []
    audioSending = false
    captureId = null
    const mic = capture
    capture = null
    if (mic) await mic.stop().catch(() => undefined)
    echo?.dispose()
    echo = null
    emit({ collector: false, captureStarting: false, captureError: code, pttHeld: false })
    void postJson('/control', { action: 'capture-error', tabId, code })
    showNotice(code, 'capture', 'error')
  }

  const stopCapture = async (): Promise<void> => {
    captureGen++
    captureRunning = false
    audioQueue = []
    audioSending = false
    const mic = capture
    capture = null
    if (mic) await mic.stop().catch(() => undefined)
    echo?.dispose()
    echo = null
    emit({ collector: false, captureStarting: false, levels: [], pttHeld: false })
  }

  const pumpAudio = async (): Promise<void> => {
    if (audioSending) return
    audioSending = true
    try {
      while (audioQueue.length > 0 && captureRunning && captureId !== null && !disposed) {
        const frame = audioQueue.shift()!
        const body = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength)
        let res: Response
        try {
          res = await fetch(`${origin}${basePath}/audio?tabId=${encodeURIComponent(tabId)}&captureId=${encodeURIComponent(captureId)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream' },
            body: body as ArrayBuffer,
            signal: AbortSignal.timeout(5000),
          })
        } catch {
          audioFailStreak++
          if (audioFailStreak === 3) showNotice('audio_upload_failed', 'capture', 'warn')
          continue
        }
        if (res.status === 409 || res.status === 410) {
          // 采集已被 host 放弃（换收音页/退出语音模式）；等 collector 事件或自行停止。
          await stopCapture()
          return
        }
        audioFailStreak = 0
        let out: { isSpeech?: unknown } | null = null
        try {
          out = (await res.json()) as { isSpeech?: unknown }
        } catch {
          out = null
        }
        handleSpeechResponse(out?.isSpeech === true, frame)
      }
    } finally {
      audioSending = false
      if (audioQueue.length > 0 && captureRunning && captureId !== null && !disposed) void pumpAudio()
    }
  }

  const handleSpeechResponse = (isSpeech: boolean, _frame: Float32Array): void => {
    const mode = state.boot.interruptMode
    if (mode !== 'open' || !state.playing || pttActive || interruptSent) {
      confirmCount = 0
      return
    }
    if (!isSpeech) {
      confirmCount = 0
      return
    }
    if (echo && !echo.aboveEchoFloor(state.boot.echoGateDb)) {
      confirmCount = 0
      return
    }
    confirmCount++
    if (confirmCount < 2) return
    confirmCount = 0
    interruptSent = true
    // 本地立刻停播，随后通知 host：停止朗读、清空队列、从预录环开始录下一句。
    skipAudio()
    void postJson('/control', { action: 'interrupt', tabId }).then((r) => {
      // 请求结束后解除闩锁：下一次朗读仍可再次开口打断（失败时提示重试）。
      interruptSent = false
      if (r.status !== 200) showNotice('interrupt_failed', 'capture', 'warn')
    })
  }

  // ---------- 预览/停止 ----------
  const cancelPreview = async (): Promise<void> => {
    const p = state.preview
    if (!p) return
    emit({ preview: null })
    await postJson('/control', { action: 'preview-cancel', tabId, id: p.id })
  }

  const stopReading = async (): Promise<void> => {
    const { focused } = visibleState()
    if (!focused) {
      showNotice('stop_needs_focus', 'playback', 'warn')
      return
    }
    skipAudio()
    await postJson('/control', { action: 'stop', tabId })
  }

  const toggleVoiceMode = async (): Promise<void> => {
    const now = Date.now()
    if (!takeToggleSlot(toggleHistory, now)) return
    const sid = currentSession()
    if (state.voiceMode) {
      const r = await postJson('/toggle', { on: false, sessionId: state.activeSessionId ?? sid ?? '', tabId })
      if (r.status !== 200) showNotice(typeof r.data?.code === 'string' ? r.data.code : 'toggle_failed', 'mode', 'error')
      return
    }
    if (!sid) {
      showNotice('no_session', 'mode', 'warn')
      return
    }
    const r = await postJson('/toggle', { on: true, sessionId: sid, tabId, lang: activeLocale() })
    if (r.status !== 200) showNotice(typeof r.data?.code === 'string' ? r.data.code : 'enter_failed', 'mode', 'error')
  }

  const pttStart = async (): Promise<void> => {
    if (pttActive) return
    if (!state.collector) {
      showNotice('not_listening', 'capture', 'warn')
      return
    }
    pttActive = true
    emit({ pttHeld: true })
    if (state.playing) skipAudio()
    const r = await postJson('/control', { action: 'ptt-start', tabId })
    if (r.status !== 200) {
      pttActive = false
      emit({ pttHeld: false })
      showNotice(typeof r.data?.code === 'string' ? r.data.code : 'ptt_failed', 'capture', 'warn')
    }
  }

  const pttEnd = async (): Promise<void> => {
    if (!pttActive) return
    pttActive = false
    emit({ pttHeld: false })
    await postJson('/control', { action: 'ptt-end', tabId })
  }

  const pttCancel = async (): Promise<void> => {
    if (!pttActive) return
    pttActive = false
    emit({ pttHeld: false })
    await postJson('/control', { action: 'ptt-cancel', tabId })
  }

  // ---------- 配置/设置 ----------
  const refreshConfig = async (): Promise<void> => {
    try {
      const res = await fetch(`${origin}${basePath}/config`, { signal: AbortSignal.timeout(5000) })
      if (!res.ok) return
      const raw = (await res.json()) as Record<string, any>
      const clientTag = String((globalThis as { __HOTLINE_BUILD_TAG__?: unknown }).__HOTLINE_BUILD_TAG__ ?? 'unknown')
      const hostTag = typeof raw.buildTag === 'string' ? raw.buildTag : 'unknown'
      const mismatch = isVersionMismatch(clientTag, hostTag) ? { client: clientTag, host: hostTag } : null
      if (mismatch) console.warn('[dsh-hotline] version-mismatch', mismatch)
      const boot: ClientBootConfig = {
        ...state.boot,
        ttsEngine: typeof raw.ttsEngine === 'string' ? raw.ttsEngine : state.boot.ttsEngine,
        readAloud: raw.readAloud === 'always' || raw.readAloud === 'voice' ? raw.readAloud : 'off',
        showCaptions: raw.showCaptions !== false,
        showStatusBar: raw.showStatusBar !== false,
        captionFontSize: [0, 1, 2, 3].includes(raw.captionFontSize) ? raw.captionFontSize : state.boot.captionFontSize,
        captionMaxWidth: [0, 1, 2].includes(raw.captionMaxWidth) ? raw.captionMaxWidth : state.boot.captionMaxWidth,
        shortcut: typeof raw.shortcut === 'string' ? raw.shortcut : state.boot.shortcut,
        composerShortcut: typeof raw.composerShortcut === 'string' ? raw.composerShortcut : state.boot.composerShortcut,
        toolBeep: raw.toolBeep === true,
        interruptMode: raw.interruptMode === 'hold' || raw.interruptMode === 'off' ? raw.interruptMode : 'open',
        echoGateDb: typeof raw.echoGateDb === 'number' ? raw.echoGateDb : state.boot.echoGateDb,
        previewMs: typeof raw.previewMs === 'number' ? raw.previewMs : state.boot.previewMs,
        followUpWindowMs: typeof raw.followUpWindowMs === 'number' ? raw.followUpWindowMs : state.boot.followUpWindowMs,
        wakeNames: Array.isArray(raw.wakeNames) ? raw.wakeNames.filter((n: any) => n && typeof n.name === 'string').map((n: any) => ({ name: n.name, type: n.type === 'group' ? 'group' : 'exclusive', sessions: Array.isArray(n.sessions) ? n.sessions : [] })) : [],
        defaultTargetSession: typeof raw.defaultTargetSession === 'string' ? raw.defaultTargetSession : '',
        backgroundListening: raw.backgroundListening === true,
        bargeInSalvage: raw.bargeInSalvage !== false,
        asrBackend: raw.asrBackend === 'local' ? 'local' : 'deepseek',
        allowLocalFallback: raw.allowLocalFallback === true,
        ttsStatus: raw.ttsStatus && typeof raw.ttsStatus === 'object' ? raw.ttsStatus : undefined,
        asrStatus: raw.asrStatus && typeof raw.asrStatus === 'object' ? raw.asrStatus : undefined,
        kwsStatus: raw.kwsStatus && typeof raw.kwsStatus === 'object' ? raw.kwsStatus : undefined,
      }
      emit({ boot, versionMismatch: mismatch, kws: boot.kwsStatus ? { ...state.kws, ...boot.kwsStatus } : state.kws, replayLast: state.replayLast })
      setRuntimeBoot({ ...boot } as unknown as Record<string, unknown>)
    } catch {
      // config 获取失败不致命；继续使用旧值
    }
  }

  const patchSetting = async (patch: Record<string, unknown>): Promise<void> => {
    const r = await postJson('/settings', patch)
    if (r.status !== 200) {
      showNotice(typeof r.data?.code === 'string' ? r.data.code : 'settings_failed', 'settings', 'error')
      return
    }
    await refreshConfig()
  }

  const setDefaultTarget = async (sessionId: string): Promise<void> => {
    const r = await postJson('/target', { sessionId })
    if (r.status !== 200) {
      showNotice(typeof r.data?.code === 'string' ? r.data.code : 'target_failed', 'route', 'error')
      return
    }
    await refreshConfig()
  }

  // ---------- 键盘 ----------
  const shortcutMatches = (combo: ReturnType<typeof parseShortcut>, e: KeyboardEvent): boolean => {
    if (!combo) return false
    const codeKey = e.code?.replace('Key', '').replace('Digit', '').toLowerCase?.() ?? ''
    const key = (e.key || '').toLowerCase()
    if (!(key === combo.key || codeKey === combo.key)) return false
    return e.ctrlKey === combo.ctrl && e.shiftKey === combo.shift && e.altKey === combo.alt && e.metaKey === combo.meta
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (disposed) return
    const combo = parseShortcut(state.boot.shortcut)
    const editable = isEditableTarget(e.target)
    if (!e.repeat && shortcutMatches(combo, e)) {
      if (!e.isComposing && !(editable && isEditingShortcut(combo!, IS_MAC))) {
        e.preventDefault()
        clearCtrl()
        void toggleVoiceMode()
      }
      return
    }
    const composer = parseShortcut(state.boot.composerShortcut)
    if (editable && !e.repeat && shortcutMatches(composer, e)) {
      if (!e.isComposing) {
        e.preventDefault()
        clearCtrl()
        void toggleVoiceMode()
      }
      return
    }
    if (e.key === 'Escape') {
      if (state.preview) {
        e.preventDefault()
        void cancelPreview()
        escAt = 0
        return
      }
      if (state.playing) {
        // 播放中 Esc 停止朗读优先于编辑态放行（需求：Esc 优先取消预览，其次停止朗读）。
        e.preventDefault()
        escAt = Date.now()
        void stopReading()
        return
      }
      if (editable) return
      if (state.voiceMode) {
        const now = Date.now()
        if (now - escAt < 600) {
          escAt = 0
          e.preventDefault()
          void toggleVoiceMode()
        } else {
          escAt = now
        }
      }
      return
    }
    // 单独 Ctrl：短延迟后开始按住说话，避免 Ctrl+C/V 等组合误触发；按住期间按其它键则取消。
    if (e.key === 'Control' && !e.shiftKey && !e.altKey && !e.metaKey && !e.repeat) {
      ctrlDown = true
      ctrlOtherKey = false
      if (ctrlTimer !== null) clearTimeout(ctrlTimer)
      ctrlTimer = setTimeout(() => {
        ctrlTimer = null
        if (ctrlDown && !ctrlOtherKey) void pttStart()
      }, 180)
      return
    }
    if (ctrlDown && e.key !== 'Control') {
      ctrlOtherKey = true
      if (ctrlTimer !== null) {
        clearTimeout(ctrlTimer)
        ctrlTimer = null
      }
      if (pttActive) void pttCancel()
    }
  }

  const clearCtrl = (): void => {
    if (ctrlTimer !== null) {
      clearTimeout(ctrlTimer)
      ctrlTimer = null
    }
    ctrlDown = false
    ctrlOtherKey = false
  }

  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key !== 'Control') return
    const wasDown = ctrlDown
    clearCtrl()
    if (wasDown && pttActive) void pttEnd()
  }

  const onBlur = (): void => {
    clearCtrl()
    if (pttActive) void pttCancel()
    postPresence()
  }
  const onFocus = (): void => {
    postPresence()
  }
  const onVisibility = (): void => {
    postPresence()
  }
  const onSettingsChanged = (): void => {
    void refreshConfig()
  }

  // ---------- SSE ----------
  const connect = (): void => {
    if (disposed || source) return
    try {
      const es = new EventSource(`${origin}${basePath}/stream?tabId=${encodeURIComponent(tabId)}`)
      source = es
      es.addEventListener('open', () => {
        emit({ connected: true, sseDown: false })
        lastPresenceKey = ''
        postPresence()
        void refreshConfig()
      })
      es.addEventListener('error', () => {
        emit({ connected: false, sseDown: true })
      })
      es.addEventListener('replaced', () => {
        // 同一 tabId 被新连接替换（如复制标签页共享 sessionStorage）：关闭旧连接、停采并换新
        // tabId 重连，避免旧连接 3s 自动重连形成替换乒乓与双采集。
        emit({ connected: false, sseDown: true })
        try {
          es.close()
        } catch {
          // ignore
        }
        if (source === es) source = null
        void stopCapture()
        tabId = `tab-${Math.random().toString(36).slice(2, 10)}`
        try {
          sessionStorage.setItem('hotline.tabId', tabId)
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (!disposed) connect()
        }, 300).unref?.()
      })
      for (const name of ['state', 'collector', 'display', 'settings-changed', 'wake', 'preview', 'preview-end', 'notice', 'audio', 'audio-stop', 'kws-status', 'kws-progress', 'kws-ready', 'kws-error', 'tool', 'tts-error', 'tts-skip', 'tts-retry', 'tts-idle']) {
        es.addEventListener(name, (e: MessageEvent<string>) => {
          try {
            const data = e.data ? JSON.parse(e.data) : null
            applyState(data, name)
          } catch {
            // malformed frame: ignore
          }
        })
      }
    } catch {
      emit({ connected: false, sseDown: true })
    }
  }

  // ---------- 生命周期 ----------
  const start = (): void => {
    if (started || disposed) return
    started = true
    engine = createAudioEngine(engineSetUi, onPlayed, onPlaybackRef, onAllPlayed, () => undefined)
    connect()
    void refreshConfig()
    try {
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('keyup', onKeyUp)
      window.addEventListener('blur', onBlur)
      window.addEventListener('focus', onFocus)
      window.addEventListener('hotline-settings-changed', onSettingsChanged)
      document.addEventListener('visibilitychange', onVisibility)
    } catch {
      // non-browser test environment may not have all APIs
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    clearCtrl()
    if (noticeTimer !== null) clearTimeout(noticeTimer)
    if (captionLingerTimer !== null) clearTimeout(captionLingerTimer)
    try {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('hotline-settings-changed', onSettingsChanged)
      document.removeEventListener('visibilitychange', onVisibility)
    } catch {
      // ignore
    }
    source?.close()
    source = null
    void stopCapture()
    engine?.close()
    engine = null
    echo?.dispose()
    echo = null
    try {
      void beepCtx?.close?.()
    } catch {
      // ignore
    }
    beepCtx = null
    listeners.clear()
  }

  return {
    getState,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start,
    dispose,
    bindSession(owner, sessionId) {
      if (typeof sessionId === 'string' && sessionId) sessionOwners.set(owner, sessionId)
      else sessionOwners.delete(owner)
      lastPresenceKey = ''
      postPresence()
    },
    releaseSession(owner) {
      if (sessionOwners.delete(owner)) {
        lastPresenceKey = ''
        postPresence()
      }
    },
    currentSessionId,
    refreshConfig,
    toggleVoiceMode,
    stopReading,
    cancelPreview,
    skipAudio,
    dismissCaption,
    holdCaptionLinger,
    replayLast,
    patchSetting,
    setDefaultTarget,
    getSessions: () => {
      try {
        return sessionDir?.() ?? []
      } catch {
        return []
      }
    },
    setSessionDirectory(fn) {
      sessionDir = fn
    },
    menuAction(action, value) {
      return patchSetting({ [action]: value })
    },
    playBeep,
    warmAudio() {
      try {
        engine?.warm()
      } catch {
        // ignore
      }
    },
    updateNotice(code) {
      if (code === null) {
        emit({ notice: null })
      } else {
        showNotice(code)
      }
    },
    menuFocusIndex,
    clampMenuRect,
  }
}

/** 让 Electron/旧浏览器在无 AbortSignal.timeout 时仍可工作。 */
if (typeof AbortSignal !== 'undefined' && typeof (AbortSignal as unknown as { timeout?: unknown }).timeout !== 'function') {
  ;(AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout = (ms: number): AbortSignal => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(new Error('timeout')), ms).unref?.()
    return ac.signal
  }
}

export { errorOf }
