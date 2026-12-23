/**
 * dsh-hotline host half.
 *
 * 语音管线以 host 为中心：浏览器只负责采集/回声处理、页面焦点与播放；host 负责
 * 唤醒词（KWS）、路由、整段 ASR、预览计时、发送策略、TTS 队列与播放回执。
 * 详见 docs/plan/2026-12-17-hotline-implementation.md。
 */
import type { Context } from '@deepseek-ai/cordis'

// 设置 schema 先于 @deepseek-ai/* 类型导入加载：保持既有 Schemastery 类型合并顺序。
import {
  VOICE_SETTINGS_DEFAULTS,
  createVoiceSettingsSchema,
  type Config,
  type VoiceSettingsValue,
} from './settings-schema.ts'
import { PREVIEW_ERROR_CODES, classifyPreviewError } from './preview-errors.ts'

const BUILD_TAG: string = (() => {
  const v = (globalThis as { __HOTLINE_BUILD_TAG__?: unknown }).__HOTLINE_BUILD_TAG__
  return typeof v === 'string' && v ? v : 'unknown'
})()

import type {} from '@deepseek-ai/dsh-host-webserver'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AssembleContext, AssembledSection, PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { createAsrRuntime } from './asr-host.ts'
import { createAsrReplacer, type AsrReplacement } from './asr-replacements.ts'
import { SentenceSegmenter } from './segmenter.ts'
import { EdgeTtsEngine, listEdgeVoices, type TtsEngine } from './tts-queue.ts'
import { redactSecrets } from './redact.ts'
import { createSherpaVitsEngine, createSherpaKokoroEngine, TTS_MODEL_REPO, kokoroModelDir, type KokoroModel } from './tts-local.ts'
import { HOST_PRIMARY, validateModelHost } from './models.ts'
import { isLoopbackRequest, sameOriginRequest, RateLimiter } from './security.ts'
import { correctText } from './llm-correct.ts'
import { OPENAI_PRESETS, OpenAiTtsEngine } from './tts-openai.ts'
import { resolveOnlineTts } from './online-tts.ts'
import { engineRebuildReason } from './engine-rebuild.ts'
import { applyClearSecrets, buildSettingsGetView, mergePresetApiKeys } from './settings-view.ts'
import { asTtsEngineKind, isLocalEngine, type TtsEngineKind } from './engine-kind.ts'
import { MimoTtsEngine } from './tts-mimo.ts'
import { normalizePromptLang, previewSample, spokenPrompt, wakePrompt, type PromptLang } from './prompts.ts'
import { pickKnownKeys, readOverrides, settingsFilePath, unknownKeys, writeOverrides } from './settings-store.ts'
import { createSpeechAdapter } from './dsh-speech.ts'
import { DeepSeekTtsEngine } from './tts-deepseek.ts'
import { ensureKwsTokens } from './kws-model.ts'
import { createKwsRuntime } from './kws.ts'
import { validateWakeName } from './wake-words.ts'
import { createWakeRegistry, type WakeRegistry } from './wake-registry.ts'
import { createOutbound } from './outbound.ts'
import { createSpeechCoordinator, type SpeechNotice } from './speech-coordinator.ts'
import { createListenerVad } from './vad.ts'
import { createListener, type Listener, type ListenerSettings } from './listener.ts'
import { createHotlineToolDefinitions, type RegisterWakeResult, type WakeToolType } from './tools.ts'

export {
  Config,
  MimoTtsConfig,
  OpenAiTtsConfig,
  VoiceSettingsSchema,
  createVoiceSettingsSchema,
} from './settings-schema.ts'
export type {
  AsrBackend,
  InterruptMode,
  RunningMessageMode,
  VoiceSettingsValue,
  WakeNameEntry,
  WakeNameType,
} from './settings-schema.ts'

export const name = 'hotline'
const BASE_PATH = '/hotline'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'agent/pre-step'(payload: { agent: { id: string }; turn: number; step: number }, next: () => Promise<unknown>): Promise<unknown>
  }
}

const respondJson = (res: ServerResponse, status: number, payload: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

type AgentCarriedContext = AssembleContext & { agent?: { id: string } }
export const inject = ['webServer', 'settings', 'sessions']

interface ReadMute {
  turn: number | null
  streams: number
}
interface TurnPos {
  turn: number
  step: number
}
const MUTED_STREAMS_WITHOUT_TURN = 4
const VOICE_SPOKEN_SECTION = 'hotline:spoken-format'
const VOICE_SPOKEN_SECTION_ORDER = 10300
const VOICE_WAKE_SECTION = 'hotline:voice-wake'
const VOICE_WAKE_SECTION_ORDER = 10301
const MAX_JSON_BODY = 16 * 1024
const MAX_AUDIO_BODY = 512 * 1024

/** f32le 16k 单声道 PCM → Float32Array（与旧 /asr 协议的载荷格式一致）。 */
function parsePcmF32(raw: Buffer): Float32Array | null {
  if (raw.length === 0) return new Float32Array(0)
  if (raw.length % 4 !== 0) return null
  const out = new Float32Array(raw.length / 4)
  for (let i = 0; i < out.length; i++) out[i] = raw.readFloatLE(i * 4)
  if (out.some((v) => !Number.isFinite(v))) return null
  return out
}

function displayOf(v: VoiceSettingsValue): Pick<VoiceSettingsValue, 'readAloud' | 'showCaptions' | 'showStatusBar' | 'captionFontSize' | 'captionMaxWidth'> {
  return {
    readAloud: v.readAloud,
    showCaptions: v.showCaptions,
    showStatusBar: v.showStatusBar,
    captionFontSize: v.captionFontSize,
    captionMaxWidth: v.captionMaxWidth,
  }
}

function voiceSettingsFromConfig(config: Config): VoiceSettingsValue {
  const {
    ttsEngine, kokoroModel, voice, rate, silenceMs,
    modelHost, readAloud, showCaptions, showStatusBar, echoGateDb,
    shortcut, composerShortcut, spokenFormat, senseVoice, toolBeep,
    senseITN, captionFontSize, captionMaxWidth, backchannelYield, yieldMs, bargeInSalvage, llmCorrect,
    asrReplacements, asrBackend, allowLocalFallback, backgroundListening, followUpWindowMs, previewMs,
    interruptMode, runningMessageMode, wakeNames, defaultTargetSession,
  } = config
  return {
    ttsEngine, kokoroModel, voice, rate, silenceMs, modelHost, readAloud, showCaptions, showStatusBar,
    echoGateDb, shortcut, composerShortcut, spokenFormat, senseVoice, toolBeep, senseITN,
    captionFontSize, captionMaxWidth, backchannelYield, yieldMs, bargeInSalvage, llmCorrect, asrReplacements,
    asrBackend, allowLocalFallback, backgroundListening, followUpWindowMs, previewMs, interruptMode,
    runningMessageMode, wakeNames: wakeNames ?? [], defaultTargetSession: defaultTargetSession ?? '',
    openaiPreset: '', openaiBaseUrl: '', openaiModel: '', openaiApiKey: '', openaiApiKeys: {}, mimoApiKey: '',
  }
}

/** 有界 JSON 请求体收集：超过 maxBytes 立即 413。 */
export function collectBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number,
  onBody: (body: string) => void | Promise<void>,
): void {
  const chunks: Buffer[] = []
  let received = 0
  let tooLarge = false
  req.on('data', (c: Buffer) => {
    if (tooLarge) return
    received += c.length
    if (received > maxBytes) {
      tooLarge = true
      respondJson(res, 413, { code: 'payload_too_large', error: 'request body too large' })
      req.pause()
      res.once('finish', () => req.destroy())
      return
    }
    chunks.push(c)
  })
  req.on('end', () => {
    if (tooLarge) return
    const body = Buffer.concat(chunks).toString('utf8')
    const fail = (error: unknown): void => {
      console.warn(`[dsh-hotline] request handler failed: ${redactSecrets(error)}`)
      if (!res.writableEnded && !res.destroyed) respondJson(res, 500, { code: 'internal', error: 'internal error' })
    }
    try {
      const r = onBody(body)
      if (r && typeof r.then === 'function') r.then(undefined, fail)
    } catch (error) {
      fail(error)
    }
  })
  req.on('error', () => {
    // client aborted; response not sent
  })
}

export function apply(ctx: Context, config: Config): void {
  // ---------- 设置加载（仅插件覆盖层；0.3.x 无旧 settings scope / 旧 settings.yaml 迁移） ----------
  const vsetDefaults = createVoiceSettingsSchema(voiceSettingsFromConfig(config))
  const SETTING_KEYS = Object.keys(VOICE_SETTINGS_DEFAULTS)
  const profileHome = ((): unknown => {
    try {
      return (ctx as unknown as { get?: (n: string) => { home?: unknown } | undefined }).get?.('profileContext')?.home
    } catch {
      return undefined
    }
  })()
  const settingsFile = settingsFilePath(profileHome)
  const resolveSettings = (o: Record<string, unknown>): VoiceSettingsValue =>
    (vsetDefaults as unknown as (data: unknown) => VoiceSettingsValue)(o)
  const loaded = readOverrides(settingsFile, SETTING_KEYS)
  if (loaded.warn) console.warn(`[dsh-hotline] ignoring settings overlay ${settingsFile}: ${redactSecrets(loaded.warn)}`)
  let overrides: Record<string, unknown> = {}
  const validOverrides: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(loaded.values)) {
    try {
      resolveSettings({ [k]: v })
      validOverrides[k] = v
    } catch (e) {
      console.warn(`[dsh-hotline] ignoring invalid settings override "${k}": ${redactSecrets(e).slice(0, 160)}`)
    }
  }
  overrides = validOverrides
  let vset: VoiceSettingsValue
  try {
    vset = resolveSettings(validOverrides)
  } catch (e) {
    console.warn(`[dsh-hotline] settings overlay failed validation as a whole; using defaults: ${redactSecrets(e)}`)
    vset = voiceSettingsFromConfig(config)
  }

  // ---------- 基础服务 / 安全 / SSE ----------
  const limiter = new RateLimiter()
  const limiterPrune = setInterval(() => limiter.prune(Date.now(), 60000), 60000)
  ctx.effect(() => () => clearInterval(limiterPrune))

  const normalizedModelHost = (): string =>
    validateModelHost(vset.modelHost, config.allowCustomModelHost) ?? HOST_PRIMARY

  const denyNonLoopback = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (!config.allowLan && !isLoopbackRequest(req)) {
      respondJson(res, 403, { code: 'forbidden', error: 'loopback only (allowLan=false)' })
      return true
    }
    return false
  }
  const denyCrossOrigin = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (!sameOriginRequest(req)) {
      respondJson(res, 403, { code: 'forbidden', error: 'cross-origin request denied' })
      return true
    }
    return false
  }
  const clientKey = (req: IncomingMessage): string => {
    if (isLoopbackRequest(req)) {
      const xff = req.headers['x-forwarded-for']
      const first = (typeof xff === 'string' ? xff : Array.isArray(xff) ? xff[0] : '').split(',')[0]?.trim()
      if (first) return first
    }
    return req.socket.remoteAddress ?? 'unknown'
  }

  type SseSink = (event: string, payload: unknown) => void
  type SseClient = { tabId: string | null; send: SseSink; end: () => void }
  const sseClients = new Set<SseClient>()
  const latestConnByTab = new Map<string, SseClient>()
  const SSE_MAX_BUFFERED = 4 * 1024 * 1024
  const broadcast = (event: string, payload: unknown): void => {
    for (const c of sseClients) {
      try {
        c.send(event, payload)
      } catch {
        // dead socket: close handler removes it
      }
    }
  }
  const sendToTab = (tabId: string, event: string, payload: unknown): boolean => {
    let delivered = false
    for (const c of sseClients) {
      if (c.tabId !== tabId) continue
      try {
        c.send(event, payload)
        delivered = true
      } catch {
        // ignore
      }
    }
    return delivered
  }
  const hasTab = (tabId: string): boolean => {
    for (const c of sseClients) if (c.tabId === tabId) return true
    return false
  }

  // ---------- 语音服务 / TTS 引擎 / ASR 运行时 ----------
  const speech = createSpeechAdapter(ctx as unknown as { get?(name: string): unknown })
  let engineKind: TtsEngineKind = asTtsEngineKind(vset.ttsEngine ?? config.ttsEngine)
  const currentEngine = (): TtsEngineKind => engineKind
  let activeKokoroModel: KokoroModel = vset.kokoroModel
  const makeEngine = (kind: TtsEngineKind): TtsEngine => {
    if (kind === 'deepseek') return new DeepSeekTtsEngine(speech)
    if (kind === 'edge') return new EdgeTtsEngine(vset.voice, vset.rate)
    if (kind === 'mimo') {
      const m = config.mimoTts
      const fb = m.fallback
      return new MimoTtsEngine({
        apiKey: (vset.mimoApiKey ?? '').trim() || m.apiKey,
        baseUrl: m.baseUrl,
        model: m.model,
        voice: m.voice,
        instructions: m.instructions,
        responseFormat: m.responseFormat,
        timeoutMs: m.timeoutMs,
        fallback: fb === 'none' ? undefined : () => {
          const engine = makeEngine(fb === 'vits' ? 'vits' : 'kokoro')
          if (m.fallbackVoice) engine.updateVoice(m.fallbackVoice, vset.rate)
          return engine
        },
      })
    }
    if (kind === 'openai') {
      const o = config.openaiTts
      const fallbackKind = o.fallback
      const resolved = resolveOnlineTts(
        {
          presetId: vset.openaiPreset ?? '', baseUrl: vset.openaiBaseUrl ?? '', model: vset.openaiModel ?? '',
          apiKey: vset.openaiApiKey ?? '', apiKeys: (vset.openaiApiKeys ?? {}) as Record<string, string>, voice: '',
        },
        { baseUrl: o.baseUrl, model: o.model, voice: o.voice, apiKey: o.apiKey, apiKeys: o.apiKeys },
      )
      return new OpenAiTtsEngine({
        baseUrl: resolved.baseUrl, apiKey: resolved.apiKey || undefined, model: resolved.model, voice: resolved.voice,
        instructions: o.instructions || undefined, responseFormat: o.responseFormat, timeoutMs: o.timeoutMs,
        fallback: fallbackKind === 'none' ? undefined : () => {
          const local = makeEngine(fallbackKind)
          if (o.fallbackVoice) local.updateVoice(o.fallbackVoice, vset.rate)
          return local
        },
      })
    }
    if (kind === 'kokoro') {
      return createSherpaKokoroEngine({
        cacheDir: config.cacheDir, modelHost: normalizedModelHost, allowCustomHost: config.allowCustomModelHost,
        model: vset.kokoroModel, broadcast,
      })
    }
    return createSherpaVitsEngine({
      cacheDir: config.cacheDir, modelHost: normalizedModelHost, allowCustomHost: config.allowCustomModelHost, broadcast,
    })
  }

  // 本地 ASR 运行时：只有 asrBackend=local 或 allowLocalFallback 打开时才会懒加载模型。
  const asr = createAsrRuntime({
    cacheDir: config.cacheDir,
    modelHost: () => vset.modelHost,
    senseVoice: () => vset.senseVoice,
    silenceMs: () => vset.silenceMs,
    senseITN: () => vset.senseITN,
    allowCustomHost: config.allowCustomModelHost,
    broadcast,
    bargeInMode: () => 'auto',
    replaceText: (text: string, isFinal?: boolean) => replacerBox.fn(text, isFinal !== false),
  })
  let localEpoch = 0
  const localAsr = async (samples: Float32Array): Promise<string> => {
    const epoch = ++localEpoch
    try {
      const out = await asr.feed('__hotline_local__', samples, true, 0, epoch, true)
      return out.text ?? ''
    } finally {
      asr.reset('__hotline_local__')
    }
  }
  const warmupAsrIfCached = (): void => {
    if (!config.enabled) return
    if (vset.asrBackend !== 'local' && !vset.allowLocalFallback) return
    const st = asr.modelStatus()
    if (!st.asr.ready || !st.vad.ready) return
    if (st.sense.enabled && !st.sense.ready) return
    asr.warmup()
  }

  // ---------- 替换表 ----------
  let replacementHits: number[] = []
  let replacementRuleCount = 0
  const replacerBox: { fn: (text: string, countHit?: boolean) => string } = { fn: (text: string) => text }
  const rebuildReplacer = (rules: readonly AsrReplacement[]): void => {
    replacementRuleCount = rules.length
    replacementHits = new Array<number>(rules.length).fill(0)
    replacerBox.fn = createAsrReplacer(rules, (i) => {
      replacementHits[i] = (replacementHits[i] ?? 0) + 1
    })
  }
  rebuildReplacer(vset.asrReplacements ?? [])

  // ---------- 语音协调器（全局 TTS 队列） ----------
  let listener: Listener | null = null
  let activeVoiceLang: PromptLang = 'zh'
  const speechNotice = (notice: SpeechNotice): void => {
    broadcast('notice', {
      code: notice.code,
      scope: 'tts',
      level: notice.level,
      ...(notice.errorCode !== undefined ? { errorCode: notice.errorCode } : {}),
      ...(notice.sessionId !== undefined ? { sessionId: notice.sessionId } : {}),
      ...(notice.playbackId !== undefined ? { playbackId: notice.playbackId } : {}),
    })
  }
  const coordinator = createSpeechCoordinator({
    engine: makeEngine(engineKind),
    resolveTargetTabId: () => listener?.playbackTarget() ?? null,
    hasTargetTab: (tabId) => hasTab(tabId),
    checkAvailability: () => {
      if (engineKind !== 'deepseek') return { available: true }
      const tts = speech.status().tts
      if (!tts.ready) return { available: false, code: tts.errorCode ?? 'tts_not_ready', message: tts.detail }
      return { available: true }
    },
    onFrame: (frame) => {
      const target = frame.targetTabId
      if (typeof target !== 'string' || target.length === 0) return false
      return sendToTab(target, 'audio', frame)
    },
    onAudioStop: (payload) => {
      // 带 playbackId 的取消只属于一个 utterance：只通知它的目标页，避免清掉其它标签页正在播的内容。
      if (payload.playbackId !== undefined && payload.targetTabId !== undefined && hasTab(payload.targetTabId)) {
        sendToTab(payload.targetTabId, 'audio-stop', payload)
      } else {
        broadcast('audio-stop', payload)
      }
    },
    onNotice: speechNotice,
    onState: () => {
      listener?.notifySpeechState()
    },
    onError: (sessionId) => broadcast('tts-error', { sessionId }),
    onSkip: (sessionId, text, streak) => broadcast('tts-skip', { sessionId, text: text.slice(0, 80), streak }),
    onRetry: (sessionId, attempt, maxAttempts) => broadcast('tts-retry', { sessionId, attempt, maxAttempts }),
    onIdle: (sessionId) => broadcast('tts-idle', { sessionId }),
  })
  coordinator.updateVoice(vset.voice, vset.rate)
  ctx.effect(() => () => void coordinator.dispose())

  // ---------- 唤醒词注册表 / KWS / VAD / 监听器 ----------
  let wakeTokens: ReadonlySet<string> | null = null
  const ensureWakeTokens = async (): Promise<ReadonlySet<string> | null> => {
    if (wakeTokens !== null) return wakeTokens
    const r = await ensureKwsTokens({ cacheDir: config.cacheDir, broadcast })
    if (r === null) return null
    wakeTokens = r.tokens
    return wakeTokens
  }
  const readMuted = new Map<string, ReadMute>()
  const turnOfSession = new Map<string, TurnPos>()
  let listenerRef: Listener | null = null
  const registry: WakeRegistry = createWakeRegistry({
    validateName: (name) => {
      if (wakeTokens === null) return { ok: false, code: 'tokens_unavailable' }
      const r = validateWakeName(name, wakeTokens)
      return r.ok ? { ok: true } : { ok: false, code: r.code }
    },
    load: () => vset.wakeNames ?? [],
    save: async (entries) => {
      await persistSettings({ wakeNames: entries })
    },
    initialDefaultTarget: vset.defaultTargetSession ?? '',
    saveDefaultTarget: async (sessionId) => {
      await persistSettings({ defaultTargetSession: sessionId })
    },
  })
  const kws = createKwsRuntime({
    cacheDir: config.cacheDir,
    getWakeNames: () => registry.list().map((e) => e.name),
    broadcast,
    onHit: (keyword) => listenerRef?.handleWake(keyword),
    onStatus: (status) => {
      broadcast('kws-status', status)
      if (listenerRef) broadcast('state', listenerRef.state())
    },
  })
  const vad = createListenerVad({
    cacheDir: config.cacheDir,
    modelHost: normalizedModelHost,
    allowCustomHost: config.allowCustomModelHost,
    broadcast,
  })
  const outbound = createOutbound(ctx as unknown as Parameters<typeof createOutbound>[0])
  const listenerSettings = (): ListenerSettings => ({
    silenceMs: vset.silenceMs,
    followUpWindowMs: vset.followUpWindowMs,
    previewMs: vset.previewMs,
    interruptMode: vset.interruptMode,
    runningMessageMode: vset.runningMessageMode,
    backgroundListening: vset.backgroundListening,
    asrBackend: vset.asrBackend,
    allowLocalFallback: vset.allowLocalFallback,
    bargeInSalvage: vset.bargeInSalvage,
    readAloud: vset.readAloud,
  })
  const listenerImpl = createListener({
    settings: listenerSettings,
    speech,
    kws,
    vad,
    registry,
    outbound,
    tts: coordinator,
    localAsr,
    replaceText: (text) => replacerBox.fn(text, true),
    correctText: async (text) => (vset.llmCorrect ? await correctText(ctx, text, activeVoiceLang) : text),
    broadcast,
    sendToTab,
    hasTab,
    log: (line) => {
      if (process.env.HOTLINE_LISTEN_DEBUG === '1') console.error(`[dsh-hotline] listener: ${line}`)
    },
    onMuteAutoRead: (sessions) => {
      for (const sid of sessions) readMuted.set(sid, { turn: turnOfSession.get(sid)?.turn ?? null, streams: 0 })
    },
    onMessageSent: (targets) => {
      for (const sid of targets) readMuted.delete(sid)
    },
  })
  listener = listenerImpl
  listenerRef = listenerImpl
  const refreshKws = async (): Promise<void> => {
    try {
      await kws.refresh(registry.list().map((e) => e.name))
    } catch (e) {
      console.warn(`[dsh-hotline] kws refresh failed: ${redactSecrets(e)}`)
    }
    if (listenerRef) broadcast('state', listenerRef.state())
  }
  registry.onChange(() => {
    listenerRef?.refreshCapture()
    void refreshKws()
  })
  ctx.effect(() => () => {
    listenerRef?.dispose()
    listenerRef = null
    void kws.dispose()
    vad.dispose()
    asr.dispose()
  })
  void refreshKws()
  warmupAsrIfCached()

  // ---------- 设置持久化 / 热生效 ----------
  let settingsWriteChain: Promise<unknown> = Promise.resolve()
  const persistSettings = (patch: Record<string, unknown>, clearAllPresetKeys = false): Promise<VoiceSettingsValue> => {
    const run = async (): Promise<VoiceSettingsValue> => {
      const candidate: Record<string, unknown> = { ...overrides, ...patch }
      if ('openaiApiKeys' in patch || clearAllPresetKeys) {
        candidate.openaiApiKeys = mergePresetApiKeys(overrides.openaiApiKeys, patch.openaiApiKeys, clearAllPresetKeys)
      }
      const next = resolveSettings(candidate)
      writeOverrides(settingsFile, candidate)
      overrides = candidate
      applyVset(next)
      return next
    }
    const result = settingsWriteChain.then(run, run)
    settingsWriteChain = result.catch(() => undefined)
    return result
  }
  const applyVset = (incoming: VoiceSettingsValue): void => {
    const prev = vset
    let next: VoiceSettingsValue
    try {
      next = resolveSettings(incoming as unknown as Record<string, unknown>)
    } catch (e) {
      console.warn(`[dsh-hotline] settings update rejected by schema; keeping previous values: ${redactSecrets(e)}`)
      return
    }
    vset = next
    broadcast('display', displayOf(next))
    // 通知所有已打开页面重拉 /config（boot 里的 interruptMode/快捷键/wakeNames/defaultTarget 等跨页同步）。
    broadcast('settings-changed', {})
    const reason = engineRebuildReason(prev, next, engineKind, activeKokoroModel)
    if (reason === 'engine-switch') {
      engineKind = next.ttsEngine as TtsEngineKind
      if (engineKind === 'kokoro') activeKokoroModel = next.kokoroModel
      coordinator.setEngine(makeEngine(engineKind))
    } else if (reason === 'mimo-key') {
      coordinator.setEngine(makeEngine('mimo'))
    } else if (reason === 'kokoro-model') {
      activeKokoroModel = next.kokoroModel
      coordinator.setEngine(makeEngine('kokoro'))
    } else if (reason === 'openai-config') {
      coordinator.setEngine(makeEngine('openai'))
    }
    coordinator.updateVoice(next.voice, next.rate)
    if (next.senseITN !== prev.senseITN || next.senseVoice !== prev.senseVoice) asr.markStale()
    if (JSON.stringify(next.asrReplacements ?? []) !== JSON.stringify(prev.asrReplacements ?? [])) {
      rebuildReplacer(next.asrReplacements ?? [])
    }
    // 监听器在语音模式/唤醒词变化时由各入口同步；设置变更后的状态广播让 UI 及时更新。
    if (listenerRef) {
      broadcast('state', listenerRef.state())
      if (next.backgroundListening !== prev.backgroundListening) {
        // 通过一次无副作用的 toggle 同步是否应采集：重新评估监听需求。
        listenerRef.refreshCapture()
      }
    }
    if (next.defaultTargetSession !== prev.defaultTargetSession) {
      listenerRef?.setDefaultTarget(next.defaultTargetSession ?? '')
    }
  }
  // ---------- 辅助：用户会话目录 ----------
  const sessionExists = (sessionId: string): boolean => {
    const sessions = ctx.get('sessions') as { get(id: string): unknown } | undefined
    return sessions ? Boolean(sessions.get(sessionId)) : true
  }
  // ---------- 工具 ----------
  const tools = ctx.get('tools') as { register?: (def: unknown) => () => void } | undefined
  const registerWakeForTool = async (name: string, type: WakeToolType, sessionId: string): Promise<RegisterWakeResult> => {
    try {
      const tokens = await ensureWakeTokens()
      if (tokens === null) {
        return { ok: false, code: 'kws_tokens_unavailable', message: 'Wake-word model tokens are unavailable' }
      }
      const result = await registry.registerByAgent(name, type, sessionId)
      if (!result.ok) return { ok: false, code: result.code, message: result.message }
      // 名字集合变化需要重建 KWS；后台刷新，避免工具调用卡在模型下载/worker 启动上。
      void refreshKws()
      const readyNow = kws.status().state === 'ready' && !result.kwsChanged
      return {
        ok: true, name: result.entry.name, type: result.entry.type, sessions: result.entry.sessions,
        created: result.created, overridden: result.overridden, kwsReady: readyNow,
      }
    } catch (e) {
      return { ok: false, code: 'wake_register_failed', message: redactSecrets(e) }
    }
  }
  if (tools?.register) {
    ctx.effect(() => {
      const defs = createHotlineToolDefinitions({
        registerWake: registerWakeForTool,
        speak: async (sessionId, text, signal) => {
          return await coordinator.speakTool({ sessionId, text, signal })
        },
        wakeRuntimeHint: () => {
          const st = kws.status()
          if (st.state === 'ready') return undefined
          if (st.state === 'loading') return 'The wake-word model is downloading; KWS will start when ready.'
          if (st.state === 'error') return 'The wake-word model is unavailable; check Hotline settings.'
          return undefined
        },
      })
      const disposers = defs.map((def) => tools.register!(def))
      return () => {
        for (const d of disposers) {
          try {
            d()
          } catch {
            // ignore
          }
        }
      }
    }, 'hotline: tools')
  }

  // ---------- HTTP 路由 ----------
  const base = BASE_PATH
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: base,
    handler: (req, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      respondJson(res, 200, { ok: true, name: 'dsh-hotline', enabled: config.enabled, state: listenerRef?.state() })
    },
  }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/presets`,
    handler: (req, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      respondJson(res, 200, { presets: OPENAI_PRESETS })
    },
  }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/config`,
    handler: (req, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      const speechStatus = speech.status()
      respondJson(res, 200, {
        basePath: base,
        rate: vset.rate,
        voice: vset.voice,
        silenceMs: vset.silenceMs,
        modelHost: vset.modelHost,
        readAloud: vset.readAloud,
        showCaptions: vset.showCaptions,
        showStatusBar: vset.showStatusBar,
        captionFontSize: vset.captionFontSize,
        captionMaxWidth: vset.captionMaxWidth,
        shortcut: vset.shortcut,
        composerShortcut: vset.composerShortcut,
        toolBeep: vset.toolBeep,
        wakeNames: vset.wakeNames,
        defaultTargetSession: vset.defaultTargetSession,
        asrBackend: vset.asrBackend,
        allowLocalFallback: vset.allowLocalFallback,
        backgroundListening: vset.backgroundListening,
        followUpWindowMs: vset.followUpWindowMs,
        previewMs: vset.previewMs,
        interruptMode: vset.interruptMode,
        runningMessageMode: vset.runningMessageMode,
        echoGateDb: vset.echoGateDb,
        yieldMs: vset.yieldMs,
        bargeInSalvage: vset.bargeInSalvage,
        backchannelYield: vset.backchannelYield,
        cacheDir: config.cacheDir,
        ttsEngine: engineKind,
        ttsStatus: speechStatus.tts,
        asrStatus: speechStatus.asr,
        kwsStatus: kws.status(),
        audioMime: coordinator.mime,
        allowLan: config.allowLan,
        buildTag: BUILD_TAG,
      })
    },
  }))

  // 试听（设置面板）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/preview`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyCrossOrigin(req, res)) return
      if (!config.enabled) {
        respondJson(res, 403, { code: 'voice_disabled', error: 'voice mode disabled' })
        return
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let voice = ''
        let rate: number | undefined
        try {
          const parsed = JSON.parse(body || '{}') as { voice?: unknown; rate?: unknown }
          voice = String(parsed.voice ?? '').trim()
          if (typeof parsed.rate === 'number' && Number.isFinite(parsed.rate)) rate = Math.min(2, Math.max(0.5, parsed.rate))
        } catch {
          // malformed → 400 below
        }
        if (voice.length > 128) {
          respondJson(res, 400, { code: 'bad_request', error: 'voice too long' })
          return
        }
        if (!voice && currentEngine() !== 'openai' && currentEngine() !== 'deepseek') {
          respondJson(res, 400, { code: 'bad_request', error: 'voice required' })
          return
        }
        if (!limiter.hit(`preview:${clientKey(req)}`, 20, 60000)) {
          respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
          return
        }
        const sample = previewSample(currentEngine(), voice)
        let buf: Buffer
        let mime = coordinator.mime
        try {
          const r = await coordinator.synthesizeWithMime(sample, { voice, rate })
          buf = r.buf
          mime = r.mime
        } catch (e) {
          const errMsg = e instanceof Error ? e.message : String(e)
          const category = classifyPreviewError(errMsg)
          console.warn(`[dsh-hotline] preview synthesis failed: category=${category} engine=${currentEngine()} err=${redactSecrets(errMsg)}`)
          respondJson(res, 502, { code: PREVIEW_ERROR_CODES[category], error: `preview failed (${category})` })
          return
        }
        res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' })
        res.end(buf)
      })
    },
  }))

  // LLM 纠错（保留路由；新客户端不调用，host 发送前会调用 correctText）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/correct`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST' && req.method !== 'GET') {
        respondJson(res, 405, { code: 'method_not_allowed', error: 'method not allowed' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let text = ''
        let lang: PromptLang = 'zh'
        try {
          const parsed = JSON.parse(body || '{}') as { text?: unknown; lang?: unknown }
          text = typeof parsed.text === 'string' ? parsed.text : ''
          lang = normalizePromptLang(parsed.lang)
        } catch {
          // ignore
        }
        const trimmed = text.trim()
        if (!trimmed) {
          respondJson(res, 200, { text })
          return
        }
        if (!config.enabled) {
          respondJson(res, 403, { code: 'voice_disabled', error: 'voice mode disabled', text: trimmed })
          return
        }
        if (!limiter.hit(`correct:${clientKey(req)}`, 10, 60000)) {
          respondJson(res, 429, { code: 'rate_limited', error: 'rate limited', text: trimmed })
          return
        }
        void correctText(ctx, trimmed, lang)
          .then((corrected) => respondJson(res, 200, { text: corrected }))
          .catch(() => respondJson(res, 200, { text: trimmed }))
      })
    },
  }))

  // 语音模式开关
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/toggle`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST' && req.method !== 'GET') {
        respondJson(res, 405, { code: 'method_not_allowed', error: 'method not allowed' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let sessionId: string | undefined
        let on: boolean | undefined
        let tabId: string | undefined
        let langRaw: unknown
        try {
          const parsed = JSON.parse(body || '{}') as { sessionId?: string; on?: boolean; tabId?: string; lang?: unknown }
          langRaw = parsed.lang
          sessionId = parsed.sessionId
          on = parsed.on
          tabId = typeof parsed.tabId === 'string' && parsed.tabId.length <= 64 ? parsed.tabId : undefined
        } catch {
          // ignore
        }
        if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 128) {
          respondJson(res, 400, { code: 'bad_request', error: 'sessionId required' })
          return
        }
        if (on === undefined) {
          respondJson(res, 400, { code: 'bad_request', error: 'on required' })
          return
        }
        if (typeof on !== 'boolean') {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid on' })
          return
        }
        if (tabId === undefined) {
          respondJson(res, 400, { code: 'bad_request', error: 'tabId required' })
          return
        }
        if (on === true) {
          if (!hasTab(tabId)) {
            respondJson(res, 400, { code: 'unknown_tab', error: 'tab is not connected' })
            return
          }
          if (!limiter.hit(`toggle:${sessionId}`, 2, 2000)) {
            respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
            return
          }
          if (!config.enabled) {
            respondJson(res, 403, { code: 'voice_disabled', error: 'voice mode disabled' })
            return
          }
          if (!sessionExists(sessionId)) {
            respondJson(res, 403, { code: 'unknown_session', error: 'unknown session' })
            return
          }
          activeVoiceLang = normalizePromptLang(langRaw)
          const result = await listenerRef!.toggle(true, sessionId, tabId)
          if (!result.ok) {
            respondJson(res, 400, { code: result.code, error: result.code })
            return
          }
          respondJson(res, 200, { ok: true, active: sessionId, state: result.state })
        } else {
          const result = await listenerRef!.toggle(false, null, tabId)
          respondJson(res, 200, { ok: true, active: null, ...(result.ok ? { state: result.state } : {}) })
        }
      })
    },
  }))

  // 页面焦点/可见性上报
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/presence`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let tabId = ''
        let focused = false
        let visible = false
        let sessionId: string | undefined
        try {
          const p = JSON.parse(body || '{}') as { tabId?: unknown; focused?: unknown; visible?: unknown; sessionId?: unknown }
          tabId = typeof p.tabId === 'string' ? p.tabId : ''
          focused = p.focused === true
          visible = p.visible === true
          sessionId = typeof p.sessionId === 'string' ? p.sessionId : undefined
        } catch {
          // ignore
        }
        if (!tabId) {
          respondJson(res, 400, { code: 'bad_request', error: 'tabId required' })
          return
        }
        listenerRef?.presence(tabId, { focused, visible, sessionId })
        respondJson(res, 200, { ok: true })
      })
    },
  }))

  // 采集 PCM（f32le 16k 单声道；只有收音页）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/audio`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      const url = (() => {
        try {
          return new URL(req.url ?? '/', 'http://localhost')
        } catch {
          return null
        }
      })()
      const tabId = url?.searchParams.get('tabId') ?? ''
      const captureId = url?.searchParams.get('captureId') ?? ''
      if (!tabId || !captureId) {
        respondJson(res, 400, { code: 'bad_request', error: 'tabId and captureId required' })
        return
      }
      const chunks: Buffer[] = []
      let received = 0
      let tooLarge = false
      req.on('data', (c: Buffer) => {
        if (tooLarge) return
        received += c.length
        if (received > MAX_AUDIO_BODY) {
          tooLarge = true
          respondJson(res, 413, { code: 'payload_too_large', error: 'audio chunk too large' })
          req.pause()
          res.once('finish', () => req.destroy())
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        if (tooLarge) return
        const raw = Buffer.concat(chunks)
        const samples = parsePcmF32(raw)
        if (samples === null) {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid pcm payload' })
          return
        }
        void listenerRef!.audio(tabId, captureId, samples).then((out) => {
          respondJson(res, out.ok ? 200 : 409, { ok: out.ok, isSpeech: out.isSpeech, ...(out.code ? { code: out.code } : {}) })
        }).catch((e) => {
          console.warn(`[dsh-hotline] audio handler failed: ${redactSecrets(e)}`)
          respondJson(res, 500, { code: 'internal', error: 'internal error' })
        })
      })
      req.on('error', () => {
        // ignore
      })
    },
  }))

  // 控制意图：PTT、打断、停止、取消预览、采集错误
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/control`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let tabId = ''
        let action = ''
        let id: string | undefined
        let code: string | undefined
        try {
          const p = JSON.parse(body || '{}') as { tabId?: unknown; action?: unknown; id?: unknown; code?: unknown }
          tabId = typeof p.tabId === 'string' ? p.tabId : ''
          action = typeof p.action === 'string' ? p.action : ''
          id = typeof p.id === 'string' ? p.id : undefined
          code = typeof p.code === 'string' ? p.code : undefined
        } catch {
          // ignore
        }
        if (!tabId || !action) {
          respondJson(res, 400, { code: 'bad_request', error: 'tabId and action required' })
          return
        }
        if (!limiter.hit(`control:${clientKey(req)}`, 60, 1000)) {
          respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
          return
        }
        void listenerRef!.control(tabId, { action, ...(id !== undefined ? { id } : {}), ...(code !== undefined ? { code } : {}) })
          .then((out) => respondJson(res, out.ok ? 200 : 403, { ok: out.ok, ...(out.code ? { code: out.code } : {}) }))
          .catch((e) => {
            console.warn(`[dsh-hotline] control failed: ${redactSecrets(e)}`)
            respondJson(res, 500, { code: 'internal', error: 'internal error' })
          })
      })
    },
  }))

  // 播放回执（hotline_speak 阻塞判定）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/playback`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let tabId = ''
        let playbackId = ''
        let sentenceId = NaN
        let event = ''
        try {
          const p = JSON.parse(body || '{}') as { tabId?: unknown; playbackId?: unknown; sentenceId?: unknown; event?: unknown }
          tabId = typeof p.tabId === 'string' ? p.tabId : ''
          playbackId = typeof p.playbackId === 'string' ? p.playbackId : ''
          sentenceId = typeof p.sentenceId === 'number' ? p.sentenceId : NaN
          event = typeof p.event === 'string' ? p.event : ''
        } catch {
          // ignore
        }
        if (!tabId || !playbackId || !Number.isFinite(sentenceId) || (event !== 'done' && event !== 'failed')) {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid playback ack' })
          return
        }
        const accepted = listenerRef!.playback(tabId, playbackId, Math.floor(sentenceId), event)
        respondJson(res, 200, { ok: true, accepted })
      })
    },
  }))

  // 唤醒词管理
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/wake-words`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      if (req.method === 'GET') {
        respondJson(res, 200, {
          names: registry.list(),
          defaultTargetSession: registry.getDefaultTarget(),
          kws: kws.status(),
          ready: kws.status().state === 'ready',
        })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'GET or POST required' })
        return
      }
      if (denyCrossOrigin(req, res)) return
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: 'forbidden', error: 'wake word writes are loopback-only' })
        return
      }
      if (!limiter.hit(`wake-words:${clientKey(req)}`, 30, 60000)) {
        respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
        return
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let action = ''
        let name = ''
        let originalName: string | undefined
        let type: WakeToolType | undefined
        let sessions: string[] | undefined
        try {
          const p = JSON.parse(body || '{}') as Record<string, unknown>
          action = typeof p.action === 'string' ? p.action : ''
          name = typeof p.name === 'string' ? p.name : ''
          originalName = typeof p.originalName === 'string' ? p.originalName : undefined
          type = p.type === 'exclusive' || p.type === 'group' ? p.type : undefined
          sessions = Array.isArray(p.sessions) ? (p.sessions as unknown[]).filter((s): s is string => typeof s === 'string') : undefined
        } catch {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid JSON' })
          return
        }
        if (action !== 'delete') {
          const tokens = await ensureWakeTokens()
          if (tokens === null) {
            respondJson(res, 502, { code: 'kws_tokens_unavailable', error: 'wake word model tokens unavailable' })
            return
          }
        }
        let result: { ok: boolean; code?: string; message?: string }
        try {
          if (action === 'add') {
            if (type === undefined) { respondJson(res, 400, { code: 'wake_type_invalid', error: 'type required' }); return }
            // 未提交 sessions 时不传（用户未指定绑定，Agent 后续可补绑）；显式 [] 才是用户选择不绑定。
            result = await registry.addByUser({ name, type, ...(sessions !== undefined ? { sessions } : {}) })
          } else if (action === 'update') {
            result = await registry.updateByUser({
              name, ...(originalName !== undefined ? { originalName } : {}),
              ...(type !== undefined ? { type } : {}), ...(sessions !== undefined ? { sessions } : {}),
            })
          } else if (action === 'delete') {
            result = await registry.deleteByUser(name)
          } else {
            respondJson(res, 400, { code: 'bad_request', error: 'action must be add, update or delete' })
            return
          }
        } catch (e) {
          console.warn(`[dsh-hotline] wake-words failed: ${redactSecrets(e)}`)
          respondJson(res, 500, { code: 'internal', error: 'internal error' })
          return
        }
        if (!result.ok) {
          respondJson(res, 400, { ok: false, code: result.code ?? 'wake_error', error: result.message ?? 'wake word operation failed' })
          return
        }
        void refreshKws()
        respondJson(res, 200, { ok: true, names: registry.list(), defaultTargetSession: registry.getDefaultTarget(), kws: kws.status() })
      })
    },
  }))

  // 默认目标
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/target`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: 'forbidden', error: 'target writes are loopback-only' })
        return
      }
      if (!limiter.hit(`target:${clientKey(req)}`, 30, 60000)) {
        respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
        return
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let sessionId = ''
        try {
          const p = JSON.parse(body || '{}') as { sessionId?: unknown }
          sessionId = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
        } catch {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid JSON' })
          return
        }
        if (sessionId !== '' && !sessionExists(sessionId)) {
          respondJson(res, 400, { code: 'unknown_session', error: 'unknown session' })
          return
        }
        const r = await registry.setDefaultTarget(sessionId)
        if (!r.ok) {
          respondJson(res, 400, { code: r.code, error: r.message })
          return
        }
        listenerRef?.setDefaultTarget(sessionId)
        respondJson(res, 200, { ok: true, defaultTargetSession: registry.getDefaultTarget() })
      })
    },
  }))

  // 模型状态 / 下载 / 清理 / 重试
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/models/status`,
    handler: (req, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      respondJson(res, 200, {
        ...asr.modelStatus(),
        tts: { ...coordinator.status() },
        speech: speech.status(),
        kws: { ...kws.status(), model: kwsStatusModel() },
        vad: { ready: vad.ready(), error: vad.error() },
        replacements: { rules: replacementRuleCount, hits: [...replacementHits] },
      })
    },
  }))
  const kwsStatusModel = (): { repo: string; ready: boolean } => {
    try {
      const st = kws.status()
      return { repo: 'pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20', ready: st.state === 'ready' }
    } catch {
      return { repo: 'pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20', ready: false }
    }
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/models/retry`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyCrossOrigin(req, res)) return
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: 'forbidden', error: 'model cache writes are loopback-only' })
        return
      }
      if (!limiter.hit(`models-retry:${clientKey(req)}`, 6, 60000)) {
        respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
        return
      }
      if (!config.enabled) {
        respondJson(res, 403, { code: 'voice_disabled', error: 'voice mode disabled' })
        return
      }
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let kind: 'asr' | 'vad' | 'sense' | 'kws' = 'asr'
        try {
          const p = JSON.parse(body || '{}') as { kind?: unknown }
          if (p.kind === undefined) {
            // default asr
          } else if (p.kind === 'vad' || p.kind === 'sense' || p.kind === 'asr' || p.kind === 'kws') kind = p.kind
          else {
            respondJson(res, 400, { code: 'bad_request', error: 'invalid kind' })
            return
          }
        } catch {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid json' })
          return
        }
        if (kind === 'kws') {
          void refreshKws().then(() => respondJson(res, 200, { ok: true, kind }))
          return
        }
        if (kind === 'vad') {
          void vad.retry().then((done) => respondJson(res, 200, { ok: done, kind })).catch((e) => {
            console.warn(`[dsh-hotline] vad retry failed: ${redactSecrets(e)}`)
            respondJson(res, 500, { code: 'internal', error: 'model retry failed' })
          })
          return
        }
        void asr.retryModel(kind).then((done) => respondJson(res, 200, { ok: done, kind })).catch((e) => {
          console.warn(`[dsh-hotline] model retry failed: ${redactSecrets(e)}`)
          respondJson(res, 500, { code: 'internal', error: 'model retry failed' })
        })
      })
    },
  }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/models/clean`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyCrossOrigin(req, res)) return
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: 'forbidden', error: 'model cache writes are loopback-only' })
        return
      }
      if (!limiter.hit(`models-clean:${clientKey(req)}`, 6, 60000)) {
        respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
        return
      }
      if (!config.enabled) {
        respondJson(res, 403, { code: 'voice_disabled', error: 'voice mode disabled' })
        return
      }
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let engine: 'vits' | 'kokoro' = 'vits'
        try {
          const p = JSON.parse(body || '{}') as { engine?: unknown }
          if (isLocalEngine(p.engine)) engine = p.engine as 'vits' | 'kokoro'
          else {
            respondJson(res, 400, { code: 'bad_request', error: 'invalid engine' })
            return
          }
        } catch {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid json' })
          return
        }
        const dirs = engine === 'kokoro'
          ? [kokoroModelDir('int8'), kokoroModelDir('fp32')].map((d) => join(config.cacheDir, d))
          : [join(config.cacheDir, TTS_MODEL_REPO)]
        void Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))).then(() => {
          if (engineKind === engine) {
            coordinator.setEngine(makeEngine(engine))
            coordinator.updateVoice(vset.voice, vset.rate)
          }
          respondJson(res, 200, { ok: true, engine })
        }).catch((e) => {
          console.warn(`[dsh-hotline] models/clean failed: ${redactSecrets(e)}`)
          respondJson(res, 500, { code: 'internal', error: 'internal error' })
        })
      })
    },
  }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/models/download`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'POST required' })
        return
      }
      if (denyCrossOrigin(req, res)) return
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: 'forbidden', error: 'model cache writes are loopback-only' })
        return
      }
      if (!limiter.hit(`models-download:${clientKey(req)}`, 6, 60000)) {
        respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
        return
      }
      if (!config.enabled) {
        respondJson(res, 403, { code: 'voice_disabled', error: 'voice mode disabled' })
        return
      }
      collectBody(req, res, MAX_JSON_BODY, (body) => {
        let engine: 'vits' | 'kokoro' = 'vits'
        try {
          const p = JSON.parse(body || '{}') as { engine?: unknown }
          if (isLocalEngine(p.engine)) engine = p.engine as 'vits' | 'kokoro'
          else {
            respondJson(res, 400, { code: 'bad_request', error: 'invalid engine' })
            return
          }
        } catch {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid json' })
          return
        }
        if (engineKind !== engine) {
          respondJson(res, 400, { code: 'engine_not_active', error: 'engine not active' })
          return
        }
        void coordinator.prepare().then(() => respondJson(res, 200, { ok: true, engine })).catch((e) => {
          console.warn(`[dsh-hotline] model download failed: ${redactSecrets(e)}`)
          respondJson(res, 502, { code: 'model_download_failed', error: 'model download failed' })
        })
      })
    },
  }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/voices`,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST' && req.method !== 'GET') {
        respondJson(res, 405, { code: 'method_not_allowed', error: 'method not allowed' })
        return
      }
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      if (!limiter.hit(`voices:${clientKey(req)}`, 10, 60000)) {
        respondJson(res, 429, { code: 'rate_limited', error: 'rate limited' })
        return
      }
      try {
        const voices = await listEdgeVoices()
        respondJson(res, 200, { voices })
      } catch (e) {
        console.warn(`[dsh-hotline] listing Edge voices failed: ${redactSecrets(e)}`)
        respondJson(res, 502, { code: 'internal', error: 'voice list unavailable' })
      }
    },
  }))

  // 设置读写
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/settings`,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      if (req.method === 'GET') {
        const view = buildSettingsGetView(vset, config)
        respondJson(res, 200, { managedBy: 'plugin', ...view })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'GET or POST required' })
        return
      }
      if (denyCrossOrigin(req, res)) return
      if (!isLoopbackRequest(req)) {
        respondJson(res, 403, { code: 'forbidden', error: 'settings writes are loopback-only' })
        return
      }
      if (!limiter.hit(`settings:${clientKey(req)}`, 30, 60000)) {
        respondJson(res, 429, { code: 'rate_limited', error: 'too many settings updates, retry in a minute' })
        return
      }
      collectBody(req, res, MAX_JSON_BODY, async (body) => {
        let patch: unknown
        try {
          patch = JSON.parse(body || '{}')
        } catch {
          respondJson(res, 400, { code: 'bad_request', error: 'invalid JSON' })
          return
        }
        if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
          respondJson(res, 400, { code: 'bad_request', error: 'body must be a JSON object' })
          return
        }
        const rawClear = (patch as { clearSecrets?: unknown }).clearSecrets
        let cleared: Record<string, unknown>
        try {
          cleared = applyClearSecrets(patch as Record<string, unknown>, rawClear)
        } catch (e) {
          respondJson(res, 400, { code: 'bad_request', error: String((e as Error).message).slice(0, 120) })
          return
        }
        const unknown = unknownKeys(cleared, SETTING_KEYS)
        if (unknown.length > 0) {
          respondJson(res, 400, { code: 'bad_request', error: `unknown settings: ${unknown.slice(0, 5).join(', ')}` })
          return
        }
        const rest = { ...(pickKnownKeys(cleared, SETTING_KEYS) as Record<string, unknown>) }
        // 唤醒词必须走 /hotline/wake-words：那里做 token/OOV 校验、用户/Agent 来源维护与失败回滚；
        // 经 /settings 直接写 wakeNames 会绕过校验并留下持久化与内存注册表不一致。
        if ('wakeNames' in rest) {
          respondJson(res, 400, { code: 'bad_request', error: 'wakeNames must be managed through /hotline/wake-words' })
          return
        }
        if (typeof rest.defaultTargetSession === 'string' && rest.defaultTargetSession !== '' && !sessionExists(rest.defaultTargetSession)) {
          respondJson(res, 400, { code: 'unknown_session', error: 'unknown default target session' })
          return
        }
        const clearAllMap = Array.isArray(rawClear) && rawClear.includes('openaiApiKeys')
        try {
          const next = await persistSettings(rest as Partial<VoiceSettingsValue>, clearAllMap)
          // 默认目标单独同步注册表；不触碰任何唤醒词条目的 typeSource/bindingSource。
          if ('defaultTargetSession' in rest) {
            const target = next.defaultTargetSession ?? ''
            if (registry.getDefaultTarget() !== target) await registry.setDefaultTarget(target)
          }
          const out = { ...next, openaiApiKey: '', mimoApiKey: '', openaiApiKeys: {} as Record<string, string> }
          respondJson(res, 200, { ok: true, managedBy: 'plugin', value: out })
        } catch (e) {
          const isValidation = e instanceof Error && e.name === 'ValidationError'
          console.warn(`[dsh-hotline] settings update failed: ${redactSecrets(e)}`)
          respondJson(res, isValidation ? 400 : 500, {
            code: isValidation ? 'bad_request' : 'internal',
            error: isValidation ? `invalid value: ${(e as Error).message.slice(0, 200)}` : 'settings update failed',
          })
        }
      })
    },
  }))

  // ---------- 自动朗读 tap 与回合位置 ----------
  const tapInFlight = new Set<string>()
  ctx.on('agent/pre-step', ({ agent, turn, step }, next) => {
    const sid = agent.id
    if (readMuted.has(sid) || listenerRef?.shouldAutoRead(sid) || sid === listenerRef?.state().activeSessionId) {
      turnOfSession.set(sid, { turn, step })
    }
    return next()
  })
  // 会话绑定的唤醒词（供 system prompt 说明“开头唤醒词只是呼叫口令”）。
  const wakeNamesForSession = (agentId: string): string[] => {
    const names = registry
      .list()
      .filter((entry) => entry.sessions.includes(agentId))
      .map((entry) => entry.name)
    const current = listenerRef?.state().wakeName
    if (current && listenerRef?.currentTargets().includes(agentId) && !names.includes(current)) names.push(current)
    return [...new Set(names)]
  }
  ctx.on('system-prompt/assemble', (assembly: PromptAssembly, context: AgentCarriedContext, next) => {
    if (!config.enabled) return next()
    const agentId = context.agent?.id
    if (agentId === undefined) return next()
    if (listenerRef?.currentTargets().includes(agentId) || agentId === listenerRef?.state().activeSessionId) {
      if (vset.spokenFormat) {
        const spokenSection: AssembledSection & { order: number } = {
          name: VOICE_SPOKEN_SECTION,
          text: spokenPrompt(activeVoiceLang),
          order: VOICE_SPOKEN_SECTION_ORDER,
        }
        assembly.sections.push(spokenSection)
      }
    }
    // 唤醒词上下文与 spokenFormat、后续窗口/多步状态独立：只要本会话绑定了唤醒词，
    // 每一步的 system prompt 都说明“开头唤醒词只是呼叫口令”（窗口过期后旧用户消息仍含唤醒词）。
    const wakeNames = wakeNamesForSession(agentId)
    if (wakeNames.length > 0) {
      const wakeSection: AssembledSection & { order: number } = {
        name: VOICE_WAKE_SECTION,
        text: wakePrompt(activeVoiceLang, wakeNames),
        order: VOICE_WAKE_SECTION_ORDER,
      }
      assembly.sections.push(wakeSection)
    }
    return next()
  })
  ctx.on('llm/stream', (options: GenerateOptions, next): AsyncIterable<StreamChunk> => {
    const rawSessionId = options.sessionId
    if (!config.enabled || rawSessionId === undefined || options.purpose !== undefined) return next()
    const sessionId: string = rawSessionId as string
    if (!listenerRef?.shouldAutoRead(sessionId)) return next()
    const mute = readMuted.get(sessionId)
    const pos = turnOfSession.get(sessionId)
    if (mute !== undefined) {
      const atTurnBoundary = pos !== undefined && (mute.turn === null ? pos.step === 1 : pos.turn !== mute.turn)
      if (atTurnBoundary) readMuted.delete(sessionId)
      else if (pos === undefined || mute.turn === null) {
        mute.streams += 1
        if (mute.streams > MUTED_STREAMS_WITHOUT_TURN) readMuted.delete(sessionId)
      }
    }
    tapInFlight.add(sessionId)
    return tapActiveStream(
      sessionId,
      next(),
      (sid, sentence) => {
        if (readMuted.has(sid) || tapInFlight.has(sid) === false) return
        coordinator.enqueueAutoRead(sid, sentence)
      },
      (state) => {
        if (state === 'listening') tapInFlight.delete(sessionId)
      },
      vset.readAloud !== 'off',
      () => readMuted.has(sessionId),
    )
  })

  // ---------- SSE ----------
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${base}/stream`,
    handler: (req, res: ServerResponse) => {
      if (denyNonLoopback(req, res)) return
      if (denyCrossOrigin(req, res)) return
      if (req.method && req.method !== 'GET') {
        res.setHeader('allow', 'GET')
        respondJson(res, 405, { code: 'method_not_allowed', error: 'GET required' })
        return
      }
      let tabId: string | null = null
      try {
        const u = new URL(req.url ?? '/', 'http://localhost')
        tabId = u.searchParams.get('tabId')
      } catch {
        // ignore
      }
      if (tabId !== null && (tabId.length === 0 || tabId.length > 64)) tabId = null
      if (tabId !== null) {
        for (const old of sseClients) {
          if (old.tabId !== tabId) continue
          sseClients.delete(old)
          try {
            old.send('replaced', {})
          } catch {
            // ignore
          }
          old.end()
        }
      }
      if (sseClients.size >= 8) {
        respondJson(res, 429, { code: 'too_many_streams', error: 'too many streams' })
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write('retry: 3000\n\n')
      const send: SseSink = (event, payload) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
        if (res.writableLength > SSE_MAX_BUFFERED) {
          console.warn(`[dsh-hotline] SSE client too slow (buffered ${res.writableLength}B); dropping connection`)
          res.destroy()
        }
      }
      let heartbeat: ReturnType<typeof setInterval> | null = null
      const client: SseClient = { tabId, send, end: () => {
        if (heartbeat) {
          clearInterval(heartbeat)
          heartbeat = null
        }
        sseClients.delete(client)
        try {
          res.end()
        } catch {
          // ignore
        }
      } }
      sseClients.add(client)
      if (tabId !== null) {
        latestConnByTab.set(tabId, client)
        listenerRef?.attachTab(tabId)
      }
      send('state', listenerRef?.state())
      send('collector', listenerRef?.collector())
      send('display', displayOf(vset))
      send('kws-status', kws.status())
      heartbeat = setInterval(() => {
        try {
          res.write(': hb\n')
        } catch {
          cleanup()
        }
      }, 25000)
      let cleaned = false
      const cleanup = (): void => {
        if (cleaned) return
        cleaned = true
        if (heartbeat) {
          clearInterval(heartbeat)
          heartbeat = null
        }
        sseClients.delete(client)
        if (tabId !== null && latestConnByTab.get(tabId) === client) {
          latestConnByTab.delete(tabId)
          listenerRef?.detachTab(tabId)
        }
      }
      req.on('close', cleanup)
      res.on('close', cleanup)
    },
  }))

  ctx.effect(() => () => {
    const live = [...sseClients]
    sseClients.clear()
    latestConnByTab.clear()
    for (const c of live) c.end()
  })
}

async function* tapActiveStream(
  sessionId: string,
  inner: AsyncIterable<StreamChunk>,
  enqueue: (sessionId: string, sentence: string) => void,
  onTurn: (state: 'listening' | 'agent-speaking') => void,
  speak = true,
  muted: () => boolean = () => false,
): AsyncIterable<StreamChunk> {
  const segmenter = new SentenceSegmenter()
  let flushed = false
  let finishReason: unknown = null
  const flushOnce = (): void => {
    if (flushed) return
    flushed = true
    for (const s of segmenter.flush()) {
      if (speak && !muted()) enqueue(sessionId, s)
    }
  }
  try {
    for await (const chunk of inner) {
      if (chunk.type === 'text-delta' && chunk.text) {
        onTurn('agent-speaking')
        for (const s of segmenter.feed(chunk.text)) {
          if (speak && !muted()) enqueue(sessionId, s)
        }
      }
      if (chunk.type === 'tool-call-delta' && chunk.name) {
        // tool beep comes from the client-side session event; keep chunk passthrough only
      }
      if (chunk.type === 'finish') finishReason = chunk.reason
      yield chunk
    }
  } finally {
    const aborted = finishReason !== null && typeof finishReason === 'object' && (finishReason as { kind?: unknown }).kind === 'aborted'
    if (!aborted) flushOnce()
    onTurn('listening')
  }
}
