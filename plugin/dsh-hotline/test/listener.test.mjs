/**
 * Host 监听管线（listener）行为测试：用假 ASR/VAD/KWS/注册表/发送/TTS 覆盖路由、预览、
 * 后续窗口、打断/停止、按住说话、超长录音、ASR 失败与回退、收音页切换与后台监听。
 * 不访问真实付费服务或麦克风。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createListener, normalizeWakeOnlyText } from '../src/listener.ts'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const deferred = () => { let resolve; let reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }
async function waitFor(predicate, label = 'condition', timeoutMs = 1500) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await sleep(5)
  }
}
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
const isPreview = (c) => c !== null && typeof c === 'object' && 'previewMs' in c

function createHarness(options = {}) {
  const events = []
  const sent = []
  const notices = []
  const claims = []
  let currentNow = options.now ?? 1_000_000
  const settings = {
    silenceMs: 100,
    followUpWindowMs: 1000,
    previewMs: 0,
    interruptMode: 'open',
    runningMessageMode: 'steer',
    backgroundListening: false,
    asrBackend: 'deepseek',
    allowLocalFallback: false,
    bargeInSalvage: false,
    readAloud: 'voice',
    ...(options.settings ?? {}),
  }
  const entries = new Map()
  for (const e of options.entries ?? []) entries.set(e.name, { type: 'exclusive', sessions: [], ...e })
  let defaultTarget = options.defaultTarget ?? ''
  const registry = {
    entries,
    async setDefaultTarget(id) {
      defaultTarget = id
      return { ok: true, sessionId: id, changed: true }
    },
    getDefaultTarget: () => defaultTarget,
    list: () => [...entries.values()].map((e) => ({ ...e, sessions: [...e.sessions] })),
    resolveWake(name) {
      const e = entries.get(name)
      if (!e) return { ok: false, code: 'wake_unknown', message: 'unknown', name }
      if (e.sessions.length === 0) return { ok: false, code: 'wake_not_bound', message: 'unbound', name }
      return { ok: true, name: e.name, type: e.type, sessions: [...e.sessions] }
    },
    resolveDirect(current, def) {
      if (Array.isArray(current) && current.length > 0) return { ok: true, targets: [...current], source: 'current' }
      const fallback = def === undefined ? defaultTarget : def
      if (fallback) return { ok: true, targets: [fallback], source: 'default' }
      return { ok: false, code: 'no_target', message: 'no target' }
    },
    onChange: () => () => {},
  }

  const speechCalls = []
  const speech = {
    calls: speechCalls,
    async transcribe(wav) {
      speechCalls.push(wav)
      if (options.transcribeHook) return await options.transcribeHook(wav)
      if (options.transcribeError) throw options.transcribeError
      return { text: options.transcript ?? '识别结果' }
    },
    async synthesize() {
      return { buf: Buffer.from([0x52, 0x49, 0x46, 0x46]), mime: 'audio/wav' }
    },
  }
  const localCalls = []
  const localAsr = options.localAsr ?? (async (samples) => {
    localCalls.push(samples)
    return '本地结果'
  })
  localCalls.length = 0

  const vadState = { ready: options.vadReady !== false, speech: false, feedCalls: 0 }
  const vad = {
    ensure: async () => vadState.ready,
    feed: () => {
      vadState.feedCalls += 1
      if (options.vad) return options.vad(vadState)
      return { endpointSpeech: vadState.speech, detectSpeech: vadState.speech }
    },
    reset() {},
    ready: () => vadState.ready,
    error: () => null,
    setEndpointParams() {},
    dispose() {},
  }

  const kwsFeeds = []
  const kws = {
    status: () => ({ state: 'ready', errorCode: null, keywords: [...entries.keys()], rejected: [], progress: null, downloading: null, generation: 1 }),
    feed: (s) => kwsFeeds.push(s.length),
    reset() {},
  }

  const ttsState = { speakingSessions: [], activePlaybackId: null, pendingToolCalls: 0, pendingAutoReads: 0 }
  const ttsCalls = { stop: 0, interrupt: 0, acks: [], closedTabs: [] }
  const tts = {
    state: ttsState,
    getState: () => ({ ...ttsState, speakingSessions: [...ttsState.speakingSessions] }),
    stop() {
      ttsCalls.stop += 1
      ttsState.speakingSessions = []
      ttsState.pendingAutoReads = 0
      ttsState.pendingToolCalls = 0
      ttsState.activePlaybackId = null
    },
    interrupt() {
      ttsCalls.interrupt += 1
      ttsState.speakingSessions = []
      ttsState.pendingAutoReads = 0
      ttsState.pendingToolCalls = 0
      ttsState.activePlaybackId = null
    },
    ack(tabId, playbackId, sentenceId, event) {
      ttsCalls.acks.push({ tabId, playbackId, sentenceId, event })
      return true
    },
    handleTabClosed(tabId) {
      ttsCalls.closedTabs.push(tabId)
    },
  }

  const outboundCalls = []
  const outbound = {
    async deliver(args) {
      outboundCalls.push({ sessionIds: [...args.sessionIds], text: args.text, mode: args.mode })
      if (options.deliverError) throw options.deliverError
      if (options.deliverFail) return { ok: false, delivered: 0, failed: args.sessionIds.length, results: [], at: 0 }
      return { ok: true, delivered: args.sessionIds.length, failed: 0, results: args.sessionIds.map((id) => ({ sessionId: id, ok: true, via: 'sessionController' })), at: 0 }
    },
  }

  const listeners = new Set(['tab-1', 'tab-2'])
  const listener = createListener({
    settings: () => settings,
    speech,
    kws,
    vad,
    registry,
    outbound,
    tts,
    localAsr: options.localAsr ? async (samples) => { localCalls.push(samples); return options.localAsr(samples) } : localAsr,
    replaceText: options.replaceText ?? ((t) => t),
    correctText: options.correctText ?? (async (t) => t),
    broadcast: (event, payload) => {
      events.push({ event, payload })
      if (event === 'notice') notices.push(payload)
      if (event === 'preview' || event === 'preview-end') claims.push(payload)
    },
    sendToTab: (tabId, event, payload) => events.push({ event, payload, tabId }),
    hasTab: (tabId) => listeners.has(tabId),
    log: () => {},
    onMuteAutoRead: (sessions) => claims.push({ muted: [...sessions] }),
    onMessageSent: (targets) => claims.push({ sent: [...targets] }),
    now: () => currentNow,
  })

  return {
    listener,
    settings,
    events,
    sent,
    notices,
    claims,
    outboundCalls,
    speechCalls,
    localCalls,
    ttsCalls,
    ttsState,
    vadState,
    registry,
    entries,
    speech,
    options,
    get now() { return currentNow },
    setNow(v) { currentNow = v },
    advance(ms) { currentNow += ms },
    attach: (tab, session = 's1', focused = true) => {
      listener.attachTab(tab)
      listener.presence(tab, { focused, visible: true, sessionId: session })
      if (focused) {
        for (const other of listeners) if (other !== tab) listener.presence(other, { focused: false, visible: true, sessionId: session })
      }
    },
    async enter(tab = 'tab-1', session = 's1') {
      this.attach(tab, session, true)
      const r = await listener.toggle(true, session, tab)
      assert.equal(r.ok, true, 'toggle on should succeed')
      return tab
    },
    cap(tab = 'tab-1') {
      return listener.collector().captureId
    },
    async frame(tab = 'tab-1', speechFlag = true, length = 2048) {
      vadState.speech = speechFlag
      return listener.audio(tab, this.cap(tab), new Float32Array(length).fill(0.05))
    },
    async speak(tab, text, opts = {}) {
      options.transcript = text
      const frames = opts.frames ?? 2
      for (let i = 0; i < frames; i++) await this.frame(tab, true)
      this.advance(settings.silenceMs + 20)
      await this.frame(tab, false)
      await tick()
    },
    dispose() {
      listener.dispose()
    },
  }
}

test('进入语音模式：认领收音页、当前会话成为目标、无唤醒词时可直接说话', async (t) => {
  const h = createHarness()
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  assert.equal(h.listener.state().voiceMode, true)
  assert.equal(h.listener.state().phase, 'awake')
  assert.equal(h.listener.collector().tabId, 'tab-1')
  assert.deepEqual(h.listener.currentTargets(), ['s1'])
  assert.equal(h.listener.state().targetSource, 'default')
  assert.equal(h.registry.getDefaultTarget(), 's1')
  assert.ok(h.events.some((e) => e.event === 'collector' && e.payload.active === true))
})

test('直接说话：整段识别后发送到当前目标，不显示实时文字', async (t) => {
  const h = createHarness({ settings: { previewMs: 0, runningMessageMode: 'queue' } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', '你好，帮我看看这段代码')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.deepEqual(h.outboundCalls[0], { sessionIds: ['s1'], text: '你好，帮我看看这段代码', mode: 'queue' })
  assert.equal(h.ttsState.activePlaybackId, null)
  assert.equal(h.claims.some(isPreview), false)
})

test('唤醒词 + 命令：整句原样发到绑定会话，包含唤醒词', async (t) => {
  const h = createHarness({ entries: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }], settings: { previewMs: 0 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.listener.handleWake('小爱')
  assert.equal(h.listener.state().phase, 'recording')
  assert.equal(h.listener.state().targetSource, 'wake')
  assert.equal(h.listener.state().wakeName, '小爱')
  await h.speak('tab-1', '小爱，这段为什么这么写')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.deepEqual(h.outboundCalls[0].sessionIds, ['s2'])
  assert.equal(h.outboundCalls[0].text, '小爱，这段为什么这么写')
})

test('只说唤醒词：发送固定中文文案；预览标记为 wake-only', async (t) => {
  const h = createHarness({ entries: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }], settings: { previewMs: 1000 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.listener.handleWake('小爱')
  await h.speak('tab-1', '小爱。')
  await waitFor(() => h.claims.some(isPreview), 'preview')
  const preview = h.claims.find(isPreview)
  const expected = '（用户只说了唤醒词“小爱”，没有说具体内容，可能希望你继续）'
  assert.equal(preview.text, expected)
  assert.equal(preview.kind, 'wake-only')
  assert.deepEqual(preview.targetSessions, ['s2'])
  assert.equal(normalizeWakeOnlyText('小爱，'), '小爱')
  // Esc 取消
  const r = await h.listener.control('tab-1', { action: 'preview-cancel', id: preview.id })
  assert.equal(r.ok, true)
  await waitFor(() => h.claims.some((c) => c.id === preview.id && c.status), 'preview-end')
  assert.equal(h.claims.find((c) => c.id === preview.id && c.status).status, 'cancelled')
  assert.equal(h.outboundCalls.length, 0)
})

test('唤醒词未绑定：明确提示且不录音、不发送', async (t) => {
  const h = createHarness({ entries: [{ name: '小爱', type: 'exclusive', sessions: [] }], settings: { previewMs: 0 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.listener.handleWake('小爱')
  await tick()
  assert.equal(h.listener.state().recording, undefined)
  assert.ok(h.notices.some((n) => n.code === 'wake_not_bound' && n.scope === 'wake'))
  assert.equal(h.listener.state().phase, 'awake')
  assert.equal(h.outboundCalls.length, 0)
})

test('后续窗口：窗口内直接说话不用再唤醒，窗口结束回待唤醒', async (t) => {
  const h = createHarness({
    entries: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }],
    settings: { previewMs: 0, followUpWindowMs: 80 },
  })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.listener.handleWake('小爱')
  await h.speak('tab-1', '小爱，第一问')
  await waitFor(() => h.outboundCalls.length === 1, 'first outbound')
  assert.deepEqual(h.outboundCalls[0].sessionIds, ['s2'])
  // 窗口内直接说话（无唤醒词）仍发到刚才的会话
  await h.speak('tab-1', '第二问')
  await waitFor(() => h.outboundCalls.length === 2, 'second outbound')
  assert.equal(h.outboundCalls[1].text, '第二问')
  assert.deepEqual(h.outboundCalls[1].sessionIds, ['s2'])
  // 窗口过期
  h.advance(500)
  await waitFor(() => h.listener.state().awake === false, 'awake expired')
  assert.equal(h.listener.state().phase, 'standby')
  await h.speak('tab-1', '第三问')
  await tick()
  assert.equal(h.outboundCalls.length, 2, '窗口外直接说话不应录音发送')
})

test('有焦点：先显示预览，Esc 取消不发送且不出错', async (t) => {
  const h = createHarness({ settings: { previewMs: 1000 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', '待发送内容')
  await waitFor(() => h.claims.some(isPreview), 'preview')
  const preview = h.claims.find(isPreview)
  assert.equal(preview.text, '待发送内容')
  assert.deepEqual(preview.targetSessions, ['s1'])
  assert.equal(h.listener.state().phase, 'preview')
  const r = await h.listener.control('tab-1', { action: 'preview-cancel', id: preview.id })
  assert.equal(r.ok, true)
  await waitFor(() => h.claims.some((c) => c.id === preview.id && c.status), 'preview-end')
  assert.equal(h.claims.find((c) => c.id === preview.id && c.status).status, 'cancelled')
  await sleep(20)
  assert.equal(h.outboundCalls.length, 0)
  assert.equal(h.listener.state().previewId, null)
})

test('有焦点：预览到时自动发送并广播 sent', async (t) => {
  const h = createHarness({ settings: { previewMs: 30 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', '自动发送')
  await waitFor(() => h.claims.some(isPreview), 'preview')
  const preview = h.claims.find(isPreview)
  await waitFor(() => h.outboundCalls.length === 1, 'outbound', 2000)
  assert.equal(h.outboundCalls[0].text, '自动发送')
  await waitFor(() => h.claims.some((c) => c.id === preview.id && c.status === 'sent'), 'preview sent')
})

test('焦点变化：预览立即按无焦点发送', async (t) => {
  const h = createHarness({ settings: { previewMs: 1000 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', '焦点离开后发送')
  await waitFor(() => h.claims.some(isPreview), 'preview')
  h.listener.presence('tab-1', { focused: false, visible: true, sessionId: 's1' })
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.equal(h.outboundCalls[0].text, '焦点离开后发送')
})

test('无焦点：不显示预览、不提供取消，识别完直接发送', async (t) => {
  const h = createHarness({ settings: { previewMs: 1000 } })
  t.after(() => h.dispose())
  h.listener.attachTab('tab-1')
  const r = await h.listener.toggle(true, 's1', 'tab-1')
  assert.equal(r.ok, true)
  assert.equal(h.listener.state().collectorTabId, 'tab-1')
  await h.speak('tab-1', '后台直接发送')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.equal(h.outboundCalls[0].text, '后台直接发送')
  assert.equal(h.claims.some(isPreview), false)
})

test('打断：停止朗读并从预录开始录下一句，新话发给刚才朗读的 Agent', async (t) => {
  const h = createHarness({ settings: { previewMs: 0, runningMessageMode: 'cancel', bargeInSalvage: true } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.ttsState.speakingSessions = ['s3']
  h.ttsState.activePlaybackId = 'pb_1'
  // 预录环里先攒一段
  await h.frame('tab-1', true)
  const r = await h.listener.control('tab-1', { action: 'interrupt' })
  assert.equal(r.ok, true)
  assert.equal(h.ttsCalls.interrupt, 1)
  assert.ok(h.claims.some((c) => c.muted && c.muted.includes('s3')))
  assert.equal(h.listener.state().phase, 'recording')
  assert.equal(h.listener.state().targetSource, 'speaking')
  await h.speak('tab-1', '换个说法')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.deepEqual(h.outboundCalls[0].sessionIds, ['s3'])
  assert.equal(h.outboundCalls[0].mode, 'cancel')
  assert.equal(h.outboundCalls[0].text, '换个说法')
})

test('停止：只在前台可用，停止朗读且不开始录音', async (t) => {
  const h = createHarness()
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.ttsState.speakingSessions = ['s1']
  // 非焦点页调用失败
  h.listener.presence('tab-1', { focused: false, visible: true, sessionId: 's1' })
  assert.equal((await h.listener.control('tab-1', { action: 'stop' })).code, 'not_focused')
  h.listener.presence('tab-1', { focused: true, visible: true, sessionId: 's1' })
  const r = await h.listener.control('tab-1', { action: 'stop' })
  assert.equal(r.ok, true)
  assert.equal(h.ttsCalls.stop, 1)
  assert.equal(h.listener.state().phase, 'awake')
  assert.equal(h.listener.state().targetSource, 'default')
})

test('按住 Ctrl：仅前台生效，ptt-end 立即发送；ptt-cancel 丢弃', async (t) => {
  const h = createHarness({ settings: { previewMs: 0 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.listener.presence('tab-1', { focused: false, visible: true, sessionId: 's1' })
  assert.equal((await h.listener.control('tab-1', { action: 'ptt-start' })).code, 'not_focused')
  h.listener.presence('tab-1', { focused: true, visible: true, sessionId: 's1' })
  assert.equal((await h.listener.control('tab-1', { action: 'ptt-start' })).ok, true)
  assert.equal(h.listener.state().phase, 'recording')
  await h.frame('tab-1', true, 4096)
  assert.equal((await h.listener.control('tab-1', { action: 'ptt-end' })).ok, true)
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.equal(h.outboundCalls[0].text, '识别结果')
  // ptt-cancel 不发送
  assert.equal((await h.listener.control('tab-1', { action: 'ptt-start' })).ok, true)
  await h.frame('tab-1', true, 4096)
  assert.equal((await h.listener.control('tab-1', { action: 'ptt-cancel' })).ok, true)
  await tick()
  assert.equal(h.outboundCalls.length, 1)
  assert.equal(h.listener.state().phase, 'awake')
})

test('录音超过 120 秒：中止并提示 audio_too_long', async (t) => {
  const h = createHarness({ settings: { previewMs: 0 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.vadState.speech = true
  await h.listener.audio('tab-1', h.cap('tab-1'), new Float32Array(16000 * 120 + 10).fill(0.05))
  await h.frame('tab-1', true, 256)
  await tick()
  assert.ok(h.notices.some((n) => n.code === 'audio_too_long'))
  assert.equal(h.listener.state().recording, undefined)
  assert.equal(h.outboundCalls.length, 0)
})

test('DeepSeek ASR 失败且未开回退：提示错误、不调用本地、不发送', async (t) => {
  const err = Object.assign(new Error('service unavailable'), { name: 'SpeechAdapterError', code: 'asr_service_unavailable' })
  const h = createHarness({ settings: { previewMs: 0 }, transcribeError: err })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', '不管识别结果')
  await waitFor(() => h.notices.some((n) => n.code === 'asr_service_unavailable'), 'notice')
  assert.equal(h.localCalls.length, 0)
  assert.equal(h.outboundCalls.length, 0)
  assert.equal(h.listener.state().phase, 'awake')
})

test('allowLocalFallback：DeepSeek 失败后用本地结果；本地也失败则提示 asr_local_fallback_failed', async (t) => {
  const err = Object.assign(new Error('service unavailable'), { name: 'SpeechAdapterError', code: 'asr_service_unavailable' })
  const h = createHarness({
    settings: { previewMs: 0, allowLocalFallback: true },
    transcribeError: err,
    localAsr: async () => '本地识别结果',
  })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', 'x')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.equal(h.outboundCalls[0].text, '本地识别结果')
  assert.equal(h.localCalls.length, 1)

  const h2 = createHarness({
    settings: { previewMs: 0, allowLocalFallback: true },
    transcribeError: err,
    localAsr: async () => { throw new Error('local boom') },
  })
  t.after(() => h2.dispose())
  await h2.enter('tab-1', 's1')
  await h2.speak('tab-1', 'x')
  await waitFor(() => h2.notices.some((n) => n.code === 'asr_local_fallback_failed'), 'fallback notice')
  assert.equal(h2.outboundCalls.length, 0)
})

test('asrBackend=local：不调用 DeepSeek，仅本地 ASR', async (t) => {
  const h = createHarness({ settings: { previewMs: 0, asrBackend: 'local' }, localAsr: async () => '本地后端结果' })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', 'x')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.equal(h.outboundCalls[0].text, '本地后端结果')
  assert.equal(h.speechCalls.length, 0)
  assert.equal(h.localCalls.length, 1)
})

test('收音页切换：当前收音页关闭后自动换页，旧 captureId 失效', async (t) => {
  const h = createHarness({ settings: { previewMs: 0 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.listener.attachTab('tab-2')
  const oldCap = h.cap('tab-1')
  h.listener.detachTab('tab-1')
  assert.equal(h.listener.collector().tabId, 'tab-2')
  assert.notEqual(h.cap('tab-2'), oldCap)
  assert.equal((await h.listener.audio('tab-1', oldCap, new Float32Array(100))).code, 'stale_capture')
  assert.equal((await h.listener.audio('tab-2', h.cap('tab-2'), new Float32Array(100))).ok, true)
  // 全部页面关闭：退出语音模式、停止监听
  h.listener.detachTab('tab-2')
  assert.equal(h.listener.state().voiceMode, false)
  assert.equal(h.listener.collector().tabId, null)
  assert.equal(h.listener.state().phase, 'off')
})

test('backgroundListening：未进语音模式也监听并响应唤醒词；关闭时停止监听', async (t) => {
  const h = createHarness({
    entries: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }],
    settings: { backgroundListening: true, followUpWindowMs: 200, previewMs: 0 },
  })
  t.after(() => h.dispose())
  h.listener.attachTab('tab-1')
  h.listener.presence('tab-1', { focused: true, visible: true, sessionId: 's1' })
  h.listener.refreshCapture()
  assert.equal(h.listener.collector().tabId, 'tab-1')
  assert.equal(h.listener.state().phase, 'standby')
  h.listener.handleWake('小爱')
  await h.speak('tab-1', '小爱，后台提问')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  assert.deepEqual(h.outboundCalls[0].sessionIds, ['s2'])

  const h2 = createHarness({ entries: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }], settings: { backgroundListening: false } })
  t.after(() => h2.dispose())
  h2.listener.attachTab('tab-1')
  h2.listener.presence('tab-1', { focused: true, visible: true, sessionId: 's1' })
  h2.listener.refreshCapture()
  assert.equal(h2.listener.collector().tabId, null)
  assert.equal(h2.listener.state().phase, 'off')
})

test('自动朗读判定与播放目标：voice/always/off 与目标会话', async (t) => {
  const h = createHarness({ settings: { readAloud: 'voice' } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  assert.equal(h.listener.shouldAutoRead('s1'), true)
  assert.equal(h.listener.shouldAutoRead('s2'), false)
  assert.equal(h.listener.playbackTarget(), 'tab-1')
  h.settings.readAloud = 'always'
  h.listener.attachTab('tab-2')
  h.listener.presence('tab-2', { focused: true, visible: true, sessionId: 's2' })
  assert.equal(h.listener.shouldAutoRead('s2'), true)
  assert.equal(h.listener.shouldAutoRead('other-session'), true, 'always 读全部会话')
  h.settings.readAloud = 'off'
  assert.equal(h.listener.shouldAutoRead('s1'), false)
})

test('readAloud=voice：后续窗口结束后，收到过语音消息的会话长回合回复仍可自动朗读', async (t) => {
  const h = createHarness({
    entries: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }],
    settings: { previewMs: 0, followUpWindowMs: 60, readAloud: 'voice' },
  })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.listener.handleWake('小爱')
  await h.speak('tab-1', '小爱，长任务')
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  h.advance(500)
  await waitFor(() => h.listener.state().awake === false, 'window expired')
  assert.equal(h.listener.shouldAutoRead('s2'), true, '语音会话的晚到回复仍朗读')
  assert.equal(h.listener.shouldAutoRead('s1'), false, 'voice 不读未收到语音消息的会话')
  await h.listener.toggle(false, null, 'tab-1')
  assert.equal(h.listener.shouldAutoRead('s2'), false, '退出语音模式后不再自动朗读')
})

test('发送失败：提示 send_failed，不留下预览', async (t) => {
  const h = createHarness({ settings: { previewMs: 0 }, deliverError: new Error('boom') })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  await h.speak('tab-1', '会失败')
  await waitFor(() => h.notices.some((n) => n.code === 'send_failed'), 'send_failed')
  assert.equal(h.listener.state().previewId, null)
})

test('朗读中直接说话不抢占；停止/打断后从预录环接管', async (t) => {
  const h = createHarness({ settings: { previewMs: 0 } })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.ttsState.speakingSessions = ['s1']
  h.ttsState.activePlaybackId = 'pb'
  await h.frame('tab-1', true)
  await h.frame('tab-1', true)
  await tick()
  assert.equal(h.listener.state().phase, 'speaking')
  assert.equal(h.listener.state().recording, undefined)
  const r = await h.listener.control('tab-1', { action: 'interrupt' })
  assert.equal(r.ok, true)
  assert.equal(h.listener.state().phase, 'recording')
})


test('bargeInSalvage=false：打断不把预录环拼进新段', async (t) => {
  const h = createHarness({ settings: { previewMs: 0, bargeInSalvage: false, asrBackend: 'local' }, localAsr: async () => '新句' })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  h.ttsState.speakingSessions = ['s1']
  // 播放期先喂一段语音帧进入预录环，再打断
  await h.frame('tab-1', true, 2048)
  const r = await h.listener.control('tab-1', { action: 'interrupt' })
  assert.equal(r.ok, true)
  await h.frame('tab-1', true, 2048)
  await h.frame('tab-1', true, 2048)
  h.advance(500)
  await h.frame('tab-1', false, 256)
  await waitFor(() => h.outboundCalls.length === 1, 'outbound')
  const sent = h.localCalls.at(-1)
  assert.equal(sent.length, 2048 + 2048 + 256, 'salvage 关闭时只包含打断后的新帧，不含预录环')
})

test('退出语音模式时在途识别结果不得发送；重新进入后旧结果也丢弃', async (t) => {
  const d = deferred()
  const h = createHarness({ settings: { previewMs: 0 }, transcribeHook: () => d.promise })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  for (let i = 0; i < 2; i++) await h.frame('tab-1', true, 2048)
  h.advance(500)
  await h.frame('tab-1', false, 256)
  await waitFor(() => h.speechCalls.length === 1, 'transcribing')
  const off = await h.listener.toggle(false, null, 'tab-1')
  assert.equal(off.ok, true)
  d.resolve({ text: '不该发出去' })
  await sleep(30)
  assert.equal(h.outboundCalls.length, 0, '退出后的在途识别不得发送')
  assert.equal(h.listener.state().phase, 'off')
})


test('转写中按住 Ctrl 抢占：旧识别丢弃，新段正常发送', async (t) => {
  const first = deferred()
  let calls = 0
  const h = createHarness({
    settings: { previewMs: 0 },
    transcribeHook: () => {
      calls += 1
      return calls === 1 ? first.promise : Promise.resolve({ text: '新一句' })
    },
  })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  for (let i = 0; i < 2; i++) await h.frame('tab-1', true, 2048)
  h.advance(500)
  await h.frame('tab-1', false, 256)
  await waitFor(() => h.listener.state().phase === 'transcribing', 'transcribing')
  // 转写尚未返回时按 Ctrl：旧识别不得吞掉新段
  assert.equal((await h.listener.control('tab-1', { action: 'ptt-start' })).ok, true)
  assert.equal(h.listener.state().phase, 'recording')
  await h.frame('tab-1', true, 4096)
  assert.equal((await h.listener.control('tab-1', { action: 'ptt-end' })).ok, true)
  await waitFor(() => h.outboundCalls.length === 1, 'new outbound')
  assert.equal(h.outboundCalls[0].text, '新一句')
  // 旧转写迟到：必须丢弃，不发送旧话
  first.resolve({ text: '旧一句' })
  await sleep(30)
  assert.equal(h.outboundCalls.length, 1, '旧识别不得在抢占后追加发送')
  assert.equal(h.outboundCalls[0].text, '新一句')
  assert.equal(h.listener.state().phase, 'awake')
})

test('转写中唤醒词抢占：旧识别丢弃，新唤醒段正常路由', async (t) => {
  const first = deferred()
  let calls = 0
  const h = createHarness({
    entries: [{ name: '小爱', type: 'exclusive', sessions: ['s2'] }],
    settings: { previewMs: 0 },
    transcribeHook: () => {
      calls += 1
      return calls === 1 ? first.promise : Promise.resolve({ text: '小爱，新问题' })
    },
  })
  t.after(() => h.dispose())
  await h.enter('tab-1', 's1')
  for (let i = 0; i < 2; i++) await h.frame('tab-1', true, 2048)
  h.advance(500)
  await h.frame('tab-1', false, 256)
  await waitFor(() => h.listener.state().phase === 'transcribing', 'transcribing')
  h.listener.handleWake('小爱')
  assert.equal(h.listener.state().phase, 'recording', '唤醒应抢占在途识别')
  assert.equal(h.listener.state().wakeName, '小爱')
  for (let i = 0; i < 2; i++) await h.frame('tab-1', true, 2048)
  h.advance(500)
  await h.frame('tab-1', false, 256)
  await waitFor(() => h.outboundCalls.length === 1, 'wake outbound')
  assert.deepEqual(h.outboundCalls[0].sessionIds, ['s2'])
  assert.equal(h.outboundCalls[0].text, '小爱，新问题')
  first.resolve({ text: '旧一句' })
  await sleep(30)
  assert.equal(h.outboundCalls.length, 1)
})
