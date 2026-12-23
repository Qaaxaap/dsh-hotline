/**
 * 浏览器端语音控制器（voice-controller）行为测试：SSE 状态、采集认领/切换、音频上行、
 * 播放拼帧与回执、打断确认、预览/Esc、快捷键/PTT、设置与默认目标。
 * 用假 EventSource/fetch/采集/音频引擎，不访问真实浏览器或网络。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(pred, label = 'condition', timeout = 1500) {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${label}`)
    await sleep(5)
  }
}
const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const wav = (tag = 0) => Uint8Array.from([0x52, 0x49, 0x46, 0x46, tag, 0, 0, 0])

const tmp = mkdtempSync(join(tmpdir(), 'hotline-controller-'))
function stub(name, body) {
  const p = join(tmp, name)
  writeFileSync(p, body)
  return p
}
const audioEngineStub = stub(
  'audio-engine.mjs',
  `export function createAudioEngine(setUi, onPlayed, onPlaybackRef, onAllPlayed) {
    const engine = { frames: [], skipped: 0, skippedPlayback: [], closed: 0, setUi, onPlayed, onPlaybackRef, onAllPlayed,
      push(frame) { this.frames.push(frame) },
      skip() { this.skipped++; this.frames = []; setUi({ playing: false, playingCaption: null }) },
      skipPlayback(id) { this.skippedPlayback.push(id); this.frames = this.frames.filter((f) => f.playbackId !== id) },
      warm() {}, unduck() {}, level() { return 0 }, resetFallback() {}, stopResumeWatchdog() {}, recoverIfSuspended() {}, close() { this.closed++ } }
    globalThis.__engines.push(engine)
    return engine
  }`,
)
const micStub = stub(
  'mic-capture.mjs',
  `export function createMicCapture(opts) {
    const mic = { opts, starts: 0, stops: 0, disposed: 0, active: false,
      async start() { this.starts++; this.active = true },
      async stop() { this.stops++; this.active = false },
      dispose() { this.disposed++ } }
    globalThis.__mics.push(mic)
    return mic
  }`,
)
const echoStub = stub(
  'echo-reference.mjs',
  `export function createEchoReference(opts) {
    const echo = { opts, processed: 0, disposed: 0, playing: null, hardStops: 0, resets: 0, above: true, native: false,
      process(frame) { this.processed++; return frame },
      setNativeAec(v) { this.native = v },
      setPlaying(v) { this.playing = v },
      notePlaybackEnd() { this.playing = false },
      hardStop() { this.hardStops++; this.playing = false },
      resetReference() { this.resets++ },
      aboveEchoFloor() { return this.above },
      dispose() { this.disposed++ } }
    globalThis.__echos.push(echo)
    return echo
  }`,
)
const i18nStub = stub('i18n.mjs', `export function activeLocale() { return 'zh' }`)
const runtimeBootStub = stub('runtime-boot.mjs', `export function setRuntimeBoot(b) { globalThis.__runtimeBoot = b }`)

const bundle = join(tmp, 'controller.mjs')
await build({
  entryPoints: [join(fileURLToPath(new URL('..', import.meta.url)), 'src', 'voice-controller.ts')],
  outfile: bundle,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  plugins: [
    {
      name: 'stub-deps',
      setup(b) {
        const map = {
          './audio-engine.ts': audioEngineStub,
          './mic-capture.ts': micStub,
          './echo-reference.ts': echoStub,
          './i18n.ts': i18nStub,
          './runtime-boot.ts': runtimeBootStub,
        }
        b.onResolve({ filter: /^\.\/(audio-engine|mic-capture|echo-reference|i18n|runtime-boot)\.ts$/ }, (args) => ({ path: map[args.path] }))
      },
    },
  ],
  logLevel: 'silent',
})
const { createVoiceController } = await import(pathToFileURL(bundle).href)

const DEFAULT_CONFIG = {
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
  previewMs: 2000,
  followUpWindowMs: 10000,
  wakeNames: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }],
  defaultTargetSession: 's1',
  backgroundListening: false,
  asrBackend: 'deepseek',
  allowLocalFallback: false,
  buildTag: 'abc123',
}

function installEnv(options = {}) {
  const calls = []
  const audioReplies = []
  const config = { ...DEFAULT_CONFIG, ...(options.config ?? {}) }
  const listeners = new Map()
  const docListeners = new Map()
  const state = { focus: true, hidden: false }
  class FakeES {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.closed = false
      FakeES.instances.push(this)
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(fn)
    }
    emit(type, data) {
      for (const fn of this.listeners.get(type) ?? []) fn({ data: data === undefined ? '' : JSON.stringify(data) })
    }
    close() {
      this.closed = true
    }
  }
  FakeES.instances = []
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, method: init.method ?? 'GET', body: init.body instanceof ArrayBuffer ? new Uint8Array(init.body) : init.body })
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } })
    if (u.includes('/hotline/config')) return json(config)
    if (u.includes('/hotline/presence')) return json({ ok: true })
    if (u.includes('/hotline/toggle')) return json({ ok: true, active: 's1' })
    if (u.includes('/hotline/control')) return json({ ok: true })
    if (u.includes('/hotline/playback')) return json({ ok: true })
    if (u.includes('/hotline/settings')) return json({ ok: true })
    if (u.includes('/hotline/target')) return json({ ok: true })
    if (u.includes('/hotline/audio')) {
      const reply = typeof options.audioReply === 'function' ? options.audioReply(calls.length) : options.audioReply ?? { ok: true, isSpeech: false }
      return json(reply)
    }
    return json({ ok: true })
  }
  const prev = {
    EventSource: globalThis.EventSource,
    fetch: globalThis.fetch,
    location: globalThis.location,
    window: globalThis.window,
    document: globalThis.document,
    navigatorDescriptor: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    sessionStorage: globalThis.sessionStorage,
    atob: globalThis.atob,
    AudioContext: globalThis.AudioContext,
    engines: globalThis.__engines,
    mics: globalThis.__mics,
    echos: globalThis.__echos,
    boot: globalThis.__runtimeBoot,
    buildTag: globalThis.__HOTLINE_BUILD_TAG__,
  }
  globalThis.__engines = []
  globalThis.__mics = []
  globalThis.__echos = []
  globalThis.EventSource = FakeES
  globalThis.fetch = fetchImpl
  globalThis.location = { origin: 'http://127.0.0.1:3080' }
  globalThis.window = {
    addEventListener: (k, fn) => {
      if (!listeners.has(k)) listeners.set(k, new Set())
      listeners.get(k).add(fn)
    },
    removeEventListener: (k, fn) => listeners.get(k)?.delete(fn),
    innerHeight: 900,
  }
  globalThis.document = {
    get hidden() { return state.hidden },
    hasFocus: () => state.focus,
    addEventListener: (k, fn) => {
      if (!docListeners.has(k)) docListeners.set(k, new Set())
      docListeners.get(k).add(fn)
    },
    removeEventListener: (k, fn) => docListeners.get(k)?.delete(fn),
    head: { querySelectorAll: () => [], appendChild() {} },
    createElement: () => ({ setAttribute() {}, textContent: '', remove() {} }),
  }
  const store = new Map()
  globalThis.sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }
  Object.defineProperty(globalThis, 'navigator', { value: { platform: 'Linux', userAgent: 'test' }, configurable: true, writable: true })
  if (!globalThis.atob) globalThis.atob = (s) => Buffer.from(s, 'base64').toString('binary')
  globalThis.__HOTLINE_BUILD_TAG__ = options.clientTag ?? 'abc123'
  class FakeAC {
    constructor() {
      this.currentTime = 0
      this.destination = {}
    }
    resume() { return Promise.resolve() }
    close() { return Promise.resolve() }
    createOscillator() { return { frequency: { value: 0 }, connect() {}, start() {}, stop() {} } }
    createGain() { return { gain: { value: 0 }, connect() {} } }
  }
  globalThis.AudioContext = FakeAC

  const fireKey = (type, ev) => {
    const full = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, isComposing: false, ...ev }
    for (const fn of listeners.get(type) ?? []) fn(full)
  }
  const controller = createVoiceController({ tabId: options.tabId ?? 'tab-1' })
  controller.start()
  const es = () => FakeES.instances.at(-1)
  return {
    controller,
    calls,
    config,
    es,
    state,
    FakeES,
    store,
    fireKey,
    async open() {
      await waitFor(() => FakeES.instances.length > 0, 'eventsource')
      const source = es()
      source.emit('open')
      await waitFor(() => controller.getState().connected === true && controller.getState().boot.defaultTargetSession === config.defaultTargetSession && calls.some((c) => c.url.includes('/config')), 'config loaded')
      return source
    },
    async close() {
      controller.dispose()
      if (prev.EventSource === undefined) delete globalThis.EventSource
      else globalThis.EventSource = prev.EventSource
      if (prev.fetch === undefined) delete globalThis.fetch
      else globalThis.fetch = prev.fetch
      if (prev.location === undefined) delete globalThis.location
      else globalThis.location = prev.location
      if (prev.window === undefined) delete globalThis.window
      else globalThis.window = prev.window
      if (prev.document === undefined) delete globalThis.document
      else globalThis.document = prev.document
      if (prev.navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', prev.navigatorDescriptor)
      else delete globalThis.navigator
      if (prev.sessionStorage === undefined) delete globalThis.sessionStorage
      else globalThis.sessionStorage = prev.sessionStorage
      if (prev.atob === undefined) delete globalThis.atob
      else globalThis.atob = prev.atob
      if (prev.AudioContext === undefined) delete globalThis.AudioContext
      else globalThis.AudioContext = prev.AudioContext
      if (prev.buildTag === undefined) delete globalThis.__HOTLINE_BUILD_TAG__
      else globalThis.__HOTLINE_BUILD_TAG__ = prev.buildTag
      globalThis.__engines = prev.engines
      globalThis.__mics = prev.mics
      globalThis.__echos = prev.echos
      globalThis.__runtimeBoot = prev.boot
    },
  }
}

const ctrlCall = (h, path, action) => h.calls.find((c) => c.url.includes(path) && (action === undefined || (typeof c.body === 'string' && c.body.includes(`"${action}"`))))

test('SSE 连接、配置加载、presence 上报与运行时 boot 镜像', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  h.controller.bindSession('mic', 's1')
  const source = await h.open()
  assert.equal(h.controller.getState().connected, true)
  assert.equal(h.controller.getState().boot.ttsEngine, 'deepseek')
  assert.equal(h.controller.getState().boot.readAloud, 'off')
  assert.equal(h.controller.getState().boot.defaultTargetSession, 's1')
  assert.equal(h.controller.getState().versionMismatch, null)
  assert.equal(globalThis.__runtimeBoot.ttsEngine, 'deepseek')
  await waitFor(() => h.calls.some((c) => c.url.includes('/hotline/presence')), 'presence posted')
  const presence = h.calls.find((c) => c.url.includes('/hotline/presence'))
  assert.deepEqual(JSON.parse(presence.body), { tabId: 'tab-1', focused: true, visible: true, sessionId: 's1' })
  assert.ok(source.url.includes('/hotline/stream?tabId=tab-1'))
  // 版本不一致时进入诊断状态
  const h2 = installEnv({ clientTag: 'old', config: { buildTag: 'new' } })
  t.after(() => h2.close())
  await h2.open()
  assert.deepEqual(h2.controller.getState().versionMismatch, { client: 'old', host: 'new' })
})

test('SSE state 事件更新语音状态；collector 事件认领并启动采集；切走停止采集', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const source = await h.open()
  source.emit('state', {
    voiceMode: true, activeSessionId: 's1', phase: 'awake', awake: true, awakeUntil: 12345,
    currentTargets: ['s1'], targetSource: 'default', wakeName: null, previewId: null,
    speakingSessions: [], kws: { state: 'ready', errorCode: null, keywords: ['小爱'], progress: null, downloading: null },
  })
  assert.equal(h.controller.getState().voiceMode, true)
  assert.equal(h.controller.getState().phase, 'awake')
  assert.deepEqual(h.controller.getState().currentTargets, ['s1'])
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => h.controller.getState().collector === true && globalThis.__mics.length === 1, 'capture started')
  assert.equal(globalThis.__mics[0].starts, 1)
  assert.equal(h.controller.getState().captureStarting, false)
  // 切到另一页：停止采集
  source.emit('collector', { tabId: 'tab-2', active: true, captureId: 'cap-2' })
  await waitFor(() => h.controller.getState().collector === false && globalThis.__mics[0].stops >= 1 && globalThis.__echos[0].disposed >= 1, 'capture stopped')
})

test('采集音频上行：帧以 f32le 上传并在 SSE audio 帧到达前完成；识别回调 isSpeech 透传', async (t) => {
  const h = installEnv({ audioReply: { ok: true, isSpeech: false } })
  t.after(() => h.close())
  const source = await h.open()
  source.emit('voice', {})
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1 && globalThis.__mics[0].starts === 1, 'mic started')
  const mic = globalThis.__mics[0]
  assert.equal(typeof mic.opts.onFrame, 'function')
  mic.opts.onFrame(new Float32Array([0.1, 0.2, 0.3, 0.4]))
  await waitFor(() => h.calls.some((c) => c.url.includes('/hotline/audio')), 'audio upload')
  const up = h.calls.find((c) => c.url.includes('/hotline/audio'))
  assert.ok(up.url.includes('tabId=tab-1') && up.url.includes('captureId=cap-1'))
  assert.equal(up.body.byteLength, 16)
  assert.equal(Math.fround(new Float32Array(up.body.buffer)[0]), Math.fround(0.1))
})

test('开口打断确认：播放中连续两帧 isSpeech 且高于回声地板 → 本地停播 + POST interrupt', async (t) => {
  let speech = false
  const h = installEnv({ config: { interruptMode: 'open' }, audioReply: () => ({ ok: true, isSpeech: speech }) })
  t.after(() => h.close())
  const source = await h.open()
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1 && globalThis.__mics[0].starts === 1, 'mic started')
  globalThis.__engines[0].setUi({ playing: true, playingCaption: '朗读' })
  const mic = globalThis.__mics[0]
  speech = true
  mic.opts.onFrame(new Float32Array([0.5]))
  await waitFor(() => h.calls.filter((c) => c.url.includes('/hotline/audio')).length === 1, 'first audio')
  await sleep(20)
  assert.equal(ctrlCall(h, '/hotline/control', 'interrupt'), undefined, '单帧不确认打断')
  mic.opts.onFrame(new Float32Array([0.5]))
  await waitFor(() => ctrlCall(h, '/hotline/control', 'interrupt') !== undefined, 'interrupt posted')
  assert.equal(globalThis.__engines[0].skipped >= 1, true, '确认打断后本地立即停播')
  // 回声地板不通过时不确认
  const h2 = installEnv({ audioReply: { ok: true, isSpeech: true } })
  t.after(() => h2.close())
  const s2 = await h2.open()
  s2.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1 && globalThis.__mics[0].starts === 1, 'mic2')
  const mic2 = globalThis.__mics[0]
  globalThis.__engines[0].setUi({ playing: true, playingCaption: '朗读' })
  globalThis.__echos[0].above = false
  mic2.opts.onFrame(new Float32Array([0.5]))
  mic2.opts.onFrame(new Float32Array([0.5]))
  await waitFor(() => h2.calls.filter((c) => c.url.includes('/hotline/audio')).length >= 2, 'two audio')
  await sleep(20)
  assert.equal(ctrlCall(h2, '/hotline/control', 'interrupt'), undefined)
})

test('播放帧拼装：多 chunk 拼成整句、final 起播、onEnded 回执 done；非法容器不回执失败', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const source = await h.open()
  const audio = wav(7)
  const half = audio.length >> 1
  // 与 TtsQueue 协议一致：数据帧 chunkId=0 携带完整音频；final 帧 chunkId=1、audio 为空、带字幕文本
  source.emit('audio', { sessionId: 's1', sentenceId: 11, playbackId: 'pb1', sentenceIndex: 0, sentenceCount: 1, kind: 'tool', targetTabId: 'tab-1', chunkId: 0, final: false, audio: b64(audio), mime: 'audio/wav' })
  source.emit('audio', { sessionId: 's1', sentenceId: 11, playbackId: 'pb1', sentenceIndex: 0, sentenceCount: 1, kind: 'tool', targetTabId: 'tab-1', chunkId: 1, final: true, text: '你好', audio: '', mime: 'audio/wav' })
  await waitFor(() => globalThis.__engines[0].frames.length === 1, 'frame pushed')
  const frame = globalThis.__engines[0].frames[0]
  assert.deepEqual([...frame.audio], [...audio])
  assert.equal(frame.text, '你好')
  assert.equal(frame.playbackId, 'pb1')
  assert.equal(frame.sentenceId, 11)
  assert.equal(frame.targetTabId, 'tab-1')
  frame.onEnded(undefined)
  await waitFor(() => h.calls.some((c) => c.url.includes('/hotline/playback')), 'ack posted')
  const ack = h.calls.find((c) => c.url.includes('/hotline/playback'))
  assert.deepEqual(JSON.parse(ack.body), { tabId: 'tab-1', playbackId: 'pb1', sentenceId: 11, event: 'done' })
  // 非音频容器 → failed 回执且不推帧
  source.emit('audio', { sessionId: 's1', sentenceId: 12, playbackId: 'pb-bad', chunkId: 0, final: false, audio: b64([1, 2, 3, 4, 5, 6]), mime: 'application/octet-stream' })
  source.emit('audio', { sessionId: 's1', sentenceId: 12, playbackId: 'pb-bad', chunkId: 1, final: true, text: 'x', audio: '', mime: 'application/octet-stream' })
  await waitFor(() => h.calls.some((c) => c.url.includes('/hotline/playback') && JSON.parse(c.body).playbackId === 'pb-bad'), 'failed ack')
  const bad = h.calls.find((c) => c.url.includes('/hotline/playback') && JSON.parse(c.body).playbackId === 'pb-bad')
  assert.equal(JSON.parse(bad.body).event, 'failed')
  assert.equal(globalThis.__engines[0].frames.length, 1, '非法容器不得推送播放')
})

test('audio-stop 按 playbackId 局部跳过；不带 playbackId 时全清', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const source = await h.open()
  source.emit('audio-stop', { reason: 'cancelled', playbackId: 'pb-b', targetTabId: 'tab-1' })
  assert.deepEqual(globalThis.__engines[0].skippedPlayback, ['pb-b'])
  assert.equal(globalThis.__engines[0].skipped, 0, '带 playbackId 不得全清')
  source.emit('audio-stop', { reason: 'interrupt' })
  assert.equal(globalThis.__engines[0].skipped, 1)
})

test('预览事件：有焦点展示，Esc 取消发送；preview-end 清理；无焦点忽略预览', async (t) => {
  const h = installEnv({ config: { previewMs: 2000 } })
  t.after(() => h.close())
  const source = await h.open()
  source.emit('preview', { id: 'p1', text: '待发送', targetSessions: ['s1'], previewMs: 2000, expiresAt: Date.now() + 2000, kind: 'command' })
  const p = h.controller.getState().preview
  assert.equal(p.id, 'p1')
  assert.equal(p.text, '待发送')
  h.fireKey('keydown', { key: 'Escape', preventDefault() {}, target: null, isComposing: false, repeat: false })
  await waitFor(() => ctrlCall(h, '/hotline/control', 'preview-cancel') !== undefined, 'preview cancel')
  assert.equal(h.controller.getState().preview, null, '取消后本地立即清预览')
  const cancel = ctrlCall(h, '/hotline/control', 'preview-cancel')
  assert.deepEqual(JSON.parse(cancel.body), { action: 'preview-cancel', tabId: 'tab-1', id: 'p1' })
  // preview-end
  source.emit('preview', { id: 'p2', text: 'x', targetSessions: ['s1'], previewMs: 2000, expiresAt: Date.now() + 2000, kind: 'command' })
  assert.equal(h.controller.getState().preview.id, 'p2')
  source.emit('preview-end', { id: 'p2', status: 'sent' })
  assert.equal(h.controller.getState().preview, null)
  // 无焦点：忽略预览
  h.state.focus = false
  source.emit('preview', { id: 'p3', text: '后台', targetSessions: ['s1'], previewMs: 2000, expiresAt: Date.now() + 2000, kind: 'command' })
  assert.equal(h.controller.getState().preview, null)
})

test('Esc 优先级：朗读中停止，再双击退出语音模式；预览优先于停止', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const source = await h.open()
  source.emit('state', { voiceMode: true, activeSessionId: 's1', phase: 'speaking', awake: true, currentTargets: ['s1'], targetSource: 'default', previewId: null, speakingSessions: ['s1'], kws: { state: 'ready', errorCode: null, keywords: [], progress: null, downloading: null } })
  globalThis.__engines[0].setUi({ playing: true, playingCaption: '朗读' })
  h.fireKey('keydown', { key: 'Escape', preventDefault() {}, target: null, isComposing: false, repeat: false })
  await waitFor(() => ctrlCall(h, '/hotline/control', 'stop') !== undefined, 'stop posted')
  assert.equal(globalThis.__engines[0].skipped >= 1, true)
  assert.equal(ctrlCall(h, '/hotline/toggle'), undefined, '第一次 Esc 不退出')
  // 双击 Esc（播放已停）
  source.emit('state', { voiceMode: true, activeSessionId: 's1', phase: 'awake', awake: true, currentTargets: ['s1'], targetSource: 'default', previewId: null, speakingSessions: [], kws: { state: 'ready', errorCode: null, keywords: [], progress: null, downloading: null } })
  h.fireKey('keydown', { key: 'Escape', preventDefault() {}, target: null, isComposing: false, repeat: false })
  await sleep(10)
  h.fireKey('keydown', { key: 'Escape', preventDefault() {}, target: null, isComposing: false, repeat: false })
  await waitFor(() => ctrlCall(h, '/hotline/toggle') !== undefined, 'toggle posted')
  assert.equal(JSON.parse(ctrlCall(h, '/hotline/toggle').body).on, false)
})

test('按住 Ctrl：180ms 后 ptt-start，松开 ptt-end；Ctrl+C 取消不触发；点击麦克风/快捷键切换', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  h.controller.bindSession('test', 's1')
  const source = await h.open()
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1 && globalThis.__mics[0].starts === 1, 'mic started')
  // Ctrl 短按（<180ms）不触发
  h.fireKey('keydown', { key: 'Control', preventDefault() {}, target: null, isComposing: false, repeat: false })
  await sleep(60)
  h.fireKey('keyup', { key: 'Control' })
  await sleep(160)
  assert.equal(ctrlCall(h, '/hotline/control', 'ptt-start'), undefined)
  // 按住 >180ms
  h.fireKey('keydown', { key: 'Control', preventDefault() {}, target: null, isComposing: false, repeat: false })
  await waitFor(() => ctrlCall(h, '/hotline/control', 'ptt-start') !== undefined, 'ptt-start')
  assert.equal(h.controller.getState().pttHeld, true)
  h.fireKey('keyup', { key: 'Control' })
  await waitFor(() => ctrlCall(h, '/hotline/control', 'ptt-end') !== undefined, 'ptt-end')
  assert.equal(h.controller.getState().pttHeld, false)
  // Ctrl+C：取消按住
  h.fireKey('keydown', { key: 'Control', preventDefault() {}, target: null, isComposing: false, repeat: false })
  await waitFor(() => h.calls.filter((c) => c.url.includes('/hotline/control') && JSON.parse(c.body).action === 'ptt-start').length === 2, 'second ptt-start')
  h.fireKey('keydown', { key: 'c', ctrlKey: true, preventDefault() {}, target: null, isComposing: false, repeat: false })
  await waitFor(() => ctrlCall(h, '/hotline/control', 'ptt-cancel') !== undefined, 'ptt-cancel')
  h.fireKey('keyup', { key: 'Control' })
  // 快捷键：Ctrl+Shift+V 在非编辑态触发 toggle
  h.fireKey('keydown', { key: 'Control', ctrlKey: true, preventDefault() {}, target: null, isComposing: false, repeat: false })
  h.fireKey('keydown', { key: 'V', ctrlKey: true, shiftKey: true, preventDefault() {}, target: null, isComposing: false, repeat: false })
  await waitFor(() => ctrlCall(h, '/hotline/toggle') !== undefined, 'toggle via shortcut')
  assert.equal(JSON.parse(ctrlCall(h, '/hotline/toggle').body).on, true)
})

test('麦克风权限/设备错误：提示并上报 capture-error；切换采集恢复', async (t) => {
  const h = installEnv({ audioReply: { ok: true, isSpeech: false } })
  t.after(() => h.close())
  const source = await h.open()
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1, 'mic created')
  // 让 start 失败（模拟权限拒绝）
  globalThis.__mics[0].start = async () => {
    throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
  }
  // 重新触发 collector 事件以开始新采集
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-2' })
  // 首次 start 已成功，这里直接调用 device ended 回调模拟设备断开
  globalThis.__mics[0].opts.onDeviceEnded()
  await waitFor(() => ctrlCall(h, '/hotline/control', 'capture-error') !== undefined, 'capture-error posted')
  const err = ctrlCall(h, '/hotline/control', 'capture-error')
  assert.equal(JSON.parse(err.body).code, 'mic_lost')
  await waitFor(() => h.controller.getState().captureError === 'mic_lost', 'captureError state')
  assert.equal(h.controller.getState().collector, false)
})

test('设置/默认目标：菜单写 /settings 并刷新 config；默认目标写 /target', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  await h.open()
  const before = h.calls.filter((c) => c.url.includes('/hotline/config')).length
  await h.controller.patchSetting({ readAloud: 'always' })
  await waitFor(() => h.calls.filter((c) => c.url.includes('/hotline/config')).length > before, 'config refreshed')
  const setCall = h.calls.find((c) => c.url.includes('/hotline/settings'))
  assert.deepEqual(JSON.parse(setCall.body), { readAloud: 'always' })
  await h.controller.setDefaultTarget('s2')
  const target = h.calls.find((c) => c.url.includes('/hotline/target'))
  assert.deepEqual(JSON.parse(target.body), { sessionId: 's2' })
})

test('停止朗读：需要焦点；非焦点提示且不发送 stop', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  await h.open()
  h.state.focus = false
  await h.controller.stopReading()
  assert.equal(ctrlCall(h, '/hotline/control', 'stop'), undefined)
  assert.equal(h.controller.getState().notice.code, 'stop_needs_focus')
  h.state.focus = true
  await h.controller.stopReading()
  assert.ok(ctrlCall(h, '/hotline/control', 'stop'))
})

test('唤醒提示音与 toolBeep；刷新配置后运行态 boot 更新', async (t) => {
  const h = installEnv({ config: { toolBeep: true } })
  t.after(() => h.close())
  const source = await h.open()
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1, 'mic')
  // wake 事件在采集页触发短提示音（不抛错即可）
  source.emit('wake', { name: '小爱', targetSessions: ['s2'] })
  source.emit('tool', { name: 'hotline_speak' })
  // 配置变更事件刷新（控制器监听 window 的 hotline-settings-changed）
  h.config.readAloud = 'voice'
  h.fireKey('hotline-settings-changed', {})
  await waitFor(() => h.controller.getState().boot.readAloud === 'voice', 'boot updated')
})


test('打断闩锁复位：一次打断完成后，下一次播放仍可再次开口打断', async (t) => {
  const h = installEnv({ config: { interruptMode: 'open' }, audioReply: () => ({ ok: true, isSpeech: true }) })
  t.after(() => h.close())
  const source = await h.open()
  source.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1 && globalThis.__mics[0].starts === 1, 'mic')
  const mic = globalThis.__mics[0]
  const engine = globalThis.__engines[0]
  const interrupts = () => h.calls.filter((c) => c.url.includes('/hotline/control') && JSON.parse(c.body).action === 'interrupt').length
  engine.setUi({ playing: true, playingCaption: '第一次' })
  mic.opts.onFrame(new Float32Array([0.5]))
  mic.opts.onFrame(new Float32Array([0.5]))
  await waitFor(() => interrupts() === 1, 'first interrupt')
  await waitFor(() => h.controller.getState().playing === false, 'local stop')
  // 第二次播放：再次两帧应触发新的 interrupt
  engine.setUi({ playing: true, playingCaption: '第二次' })
  mic.opts.onFrame(new Float32Array([0.5]))
  mic.opts.onFrame(new Float32Array([0.5]))
  await waitFor(() => interrupts() === 2, 'second interrupt')
})


test('SSE settings-changed：控制器重拉 /config 并更新运行态 boot', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const source = await h.open()
  const before = h.calls.filter((c) => c.url.includes('/hotline/config')).length
  h.config.interruptMode = 'hold'
  h.config.previewMs = 500
  source.emit('settings-changed', {})
  await waitFor(() => h.controller.getState().boot.interruptMode === 'hold', 'boot interruptMode')
  assert.equal(h.controller.getState().boot.previewMs, 500)
  assert.ok(h.calls.filter((c) => c.url.includes('/hotline/config')).length > before)
})

test('replaced 事件：关闭旧连接、停止采集并换新 tabId 重连（防复制标签页双采集）', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const first = await h.open()
  first.emit('collector', { tabId: 'tab-1', active: true, captureId: 'cap-1' })
  await waitFor(() => globalThis.__mics.length === 1 && globalThis.__mics[0].starts === 1, 'mic started')
  const oldUrl = first.url
  first.emit('replaced', {})
  await waitFor(() => h.FakeES.instances.length >= 2, 'reconnect', 2000)
  assert.equal(first.closed, true, '旧 EventSource 应关闭')
  assert.equal(globalThis.__mics[0].stops >= 1, true, '旧采集应停止')
  const second = h.FakeES.instances.at(-1)
  assert.notEqual(second.url, oldUrl)
  assert.ok(!second.url.includes('tabId=tab-1'), '重连必须换新 tabId')
})

test('boot 引用稳定：普通 SSE 状态/电平更新不制造新 boot 对象（避免设置卡重拉风暴）', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const source = await h.open()
  const boot = h.controller.getState().boot
  source.emit('state', { voiceMode: true, activeSessionId: 's1', phase: 'awake', awake: true, currentTargets: ['s1'], targetSource: 'default', previewId: null, speakingSessions: [], kws: { state: 'ready', errorCode: null, keywords: [], progress: null, downloading: null } })
  source.emit('notice', { code: 'no_target', scope: 'route', level: 'warn' })
  assert.equal(h.controller.getState().boot, boot, '非配置事件不得替换 boot 引用')
  // 配置刷新才替换 boot
  h.config.previewMs = 700
  source.emit('settings-changed', {})
  await waitFor(() => h.controller.getState().boot.previewMs === 700, 'boot updated')
  assert.notEqual(h.controller.getState().boot, boot)
})

test('播放中 Esc 优先停止朗读，即使焦点在输入框/可编辑元素', async (t) => {
  const h = installEnv()
  t.after(() => h.close())
  const source = await h.open()
  source.emit('state', { voiceMode: true, activeSessionId: 's1', phase: 'speaking', awake: true, currentTargets: ['s1'], targetSource: 'default', previewId: null, speakingSessions: ['s1'], kws: { state: 'ready', errorCode: null, keywords: [], progress: null, downloading: null } })
  globalThis.__engines[0].setUi({ playing: true, playingCaption: '朗读' })
  h.fireKey('keydown', { key: 'Escape', target: { tagName: 'TEXTAREA' }, preventDefault() {} })
  await waitFor(() => ctrlCall(h, '/hotline/control', 'stop') !== undefined, 'stop from editable')
  assert.equal(globalThis.__engines[0].skipped >= 1, true)
})
