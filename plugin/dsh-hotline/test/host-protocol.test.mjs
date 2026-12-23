/**
 * Host 集成测试（真 apply + 真 listener/coordinator/outbound/wake-registry/工具；仅外部边界为假）：
 * 路由安全（回环/跨源/限流/体积）、SSE、设置与密钥、唤醒词、默认目标、音频/控制/回执、
 * hotline_register / hotline_speak、自动朗读与打断。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHost, tick } from './helpers/host-v2.mjs'

const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const wavPcm = (tag = 0) => {
  const b = Buffer.alloc(48)
  b.write('RIFF', 0)
  b.writeUInt32LE(40, 4)
  b.write('WAVE', 8)
  b.write('fmt ', 12)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(24000, 24)
  b.writeUInt32LE(48000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(4, 40)
  b.writeUInt16LE(tag, 44)
  return b
}

async function withHost(t, options) {
  const h = await createHost(options)
  t.after(() => h.close())
  return h
}
const isEvent = (events, type, pred = () => true) => events.some((e) => e.type === type && pred(e))
async function waitStreamEvent(h, stream, type, pred, timeout = 1500) {
  const start = Date.now()
  for (;;) {
    const hit = stream.events().find((e) => e.type === type && pred(e))
    if (hit) return hit
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for SSE ${type}`)
    await tick()
  }
}
async function attachTab(h, tab = 'tab-1', session = 's1', focused = true) {
  const stream = h.stream(tab)
  await tick()
  await h.call('/hotline/presence', { body: { tabId: tab, focused, visible: true, sessionId: session } })
  return stream
}

test('GET /config：回环返回完整新设置、状态与 buildTag；不泄漏密钥', async (t) => {
  const h = await withHost(t)
  const res = await h.call('/hotline/config')
  assert.equal(res.status, 200)
  const c = res.json
  assert.equal(c.ttsEngine, 'deepseek')
  assert.equal(c.readAloud, 'off')
  assert.equal(c.asrBackend, 'deepseek')
  assert.equal(c.allowLocalFallback, false)
  assert.equal(c.backgroundListening, false)
  assert.equal(c.followUpWindowMs, 10000)
  assert.equal(c.previewMs, 2000)
  assert.equal(c.interruptMode, 'open')
  assert.equal(c.runningMessageMode, 'steer')
  assert.deepEqual(c.wakeNames, [])
  assert.equal(c.defaultTargetSession, '')
  assert.equal(typeof c.buildTag, 'string')
  assert.equal(c.ttsStatus.ready, true)
  assert.equal(c.asrStatus.ready, true)
  assert.ok(c.kwsStatus.state)
  assert.equal('openaiApiKey' in c && c.openaiApiKey !== '', false)
})

test('网络与跨源防护：非回环/跨源/Sec-Fetch-Site:cross-site 被拒', async (t) => {
  const h = await withHost(t)
  const nonLoop = await h.call('/hotline/config', { remoteAddress: '192.168.1.20' })
  assert.equal(nonLoop.status, 403)
  assert.equal(nonLoop.json.code, 'forbidden')
  const sseNonLoop = await h.call('/hotline/stream?tabId=x', { method: 'GET', remoteAddress: '10.0.0.2' })
  assert.equal(sseNonLoop.status, 403)
  const badOrigin = await h.call('/hotline/toggle', { body: { on: false, sessionId: 's1', tabId: 'tab-1' }, headers: { origin: 'http://evil.example' } })
  assert.equal(badOrigin.status, 403)
  assert.equal(badOrigin.json.code, 'forbidden')
  const crossSite = await h.call('/hotline/audio?tabId=tab-1&captureId=x', { raw: true, body: Buffer.alloc(16), headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(crossSite.status, 403)
  const badOriginSettings = await h.call('/hotline/settings', { body: { readAloud: 'off' }, headers: { origin: 'http://evil.example' } })
  assert.equal(badOriginSettings.status, 403)
  const nonLoopSettings = await h.call('/hotline/settings', { body: { readAloud: 'off' }, remoteAddress: '10.0.0.9' })
  assert.equal(nonLoopSettings.status, 403)
})

test('设置读写：未知键/非法值 400；密钥只回布尔；更新即时反映到 /config；体积上限 413', async (t) => {
  const h = await withHost(t)
  const bad = await h.call('/hotline/settings', { body: { nope: 1 } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.code, 'bad_request')
  const invalid = await h.call('/hotline/settings', { body: { interruptMode: 'auto' } })
  assert.equal(invalid.status, 400)
  const ok = await h.call('/hotline/settings', { body: { readAloud: 'voice', previewMs: 500, openaiApiKey: 'sk-super-secret', defaultTargetSession: 's2' } })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.value.readAloud, 'voice')
  assert.equal(ok.json.value.previewMs, 500)
  assert.equal(ok.json.value.openaiApiKey, '', 'POST 响应不得回传密钥明文')
  assert.equal(JSON.stringify(ok.json).includes('sk-super-secret'), false)
  const get = await h.call('/hotline/settings')
  assert.equal(get.status, 200)
  assert.equal(get.json.value.readAloud, 'voice')
  assert.equal(get.json.value.openaiApiKey, '')
  assert.equal(JSON.stringify(get.json).includes('sk-super-secret'), false)
  const cfg = await h.call('/hotline/config')
  assert.equal(cfg.json.readAloud, 'voice')
  assert.equal(cfg.json.previewMs, 500)
  assert.equal(cfg.json.defaultTargetSession, 's2')
  assert.equal(JSON.stringify(cfg.json).includes('sk-super-secret'), false)
  // 超限请求体
  const huge = await h.call('/hotline/settings', { body: JSON.stringify({ voice: 'x'.repeat(200 * 1024) }) })
  assert.equal(huge.status, 413)
})

test('/toggle：参数/未知会话/限流与 SSE state/collector/display 广播', async (t) => {
  const h = await withHost(t)
  const stream = await attachTab(h, 'tab-1', 's1', true)
  const bad = await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1' } })
  assert.equal(bad.status, 400)
  assert.equal((await h.call('/hotline/toggle', { body: { on: true, sessionId: 'ghost', tabId: 'tab-1' } })).status, 403)
  const on = await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-1', lang: 'zh-CN' } })
  assert.equal(on.status, 200)
  assert.equal(on.json.active, 's1')
  assert.equal(on.json.state.voiceMode, true)
  await waitStreamEvent(h, stream, 'collector', (e) => e.active === true && e.tabId === 'tab-1')
  assert.ok(isEvent(stream.events(), 'state', (e) => e.voiceMode === true))
  assert.ok(isEvent(stream.events(), 'display'))
  // 默认目标切到当前会话
  const cfg = await h.call('/hotline/config')
  assert.equal(cfg.json.defaultTargetSession, 's1')
  // 退出
  const off = await h.call('/hotline/toggle', { body: { on: false, sessionId: 's1', tabId: 'tab-1' } })
  assert.equal(off.status, 200)
  assert.equal(off.json.active, null)

  // 限流：同一会话 2 秒内第 3 次进入 → 429
  const h2 = await withHost(t)
  await attachTab(h2, 'tab-2', 's1')
  assert.equal((await h2.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-2' } })).status, 200)
  assert.equal((await h2.call('/hotline/toggle', { body: { on: false, sessionId: 's1', tabId: 'tab-2' } })).status, 200)
  assert.equal((await h2.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-2' } })).status, 200)
  assert.equal((await h2.call('/hotline/toggle', { body: { on: false, sessionId: 's1', tabId: 'tab-2' } })).status, 200)
  const limited = await h2.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-2' } })
  assert.equal(limited.status, 429)
  assert.equal(limited.json.code, 'rate_limited')
})

test('按住说话端到端：/audio → /control ptt-start/end → sessionController.prompt（带 requestId/signal）', async (t) => {
  const h = await withHost(t, { config: { previewMs: 0 }, agentRunning: true })
  const stream = await attachTab(h, 'tab-1', 's1', true)
  const on = await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-1' } })
  assert.equal(on.status, 200)
  const collector = await waitStreamEvent(h, stream, 'collector', (e) => e.active === true)
  const cap = collector.captureId
  // 非收音页/旧 capture 拒绝
  const stale = await h.call(`/hotline/audio?tabId=tab-1&captureId=wrong`, { raw: true, body: Buffer.alloc(4096 * 4) })
  assert.equal(stale.status, 409)
  // 无效 PCM 长度
  const invalid = await h.call(`/hotline/audio?tabId=tab-1&captureId=${cap}`, { raw: true, body: Buffer.alloc(3) })
  assert.equal(invalid.status, 400)
  assert.equal((await h.call('/hotline/control', { body: { tabId: 'tab-1', action: 'ptt-start' } })).status, 200)
  // 4096 个 f32 样本（>0.2s 最短段）；幅度 0.05 大于 RMS 语音阈值
  const pcm = new Float32Array(4096).fill(0.05)
  const audio = await h.call(`/hotline/audio?tabId=tab-1&captureId=${cap}`, { raw: true, body: Buffer.from(pcm.buffer) })
  assert.equal(audio.status, 200)
  assert.equal(audio.json.isSpeech, true)
  const end = await h.call('/hotline/control', { body: { tabId: 'tab-1', action: 'ptt-end' } })
  assert.equal(end.status, 200)
  // 等待发送
  for (let i = 0; i < 200 && h.sessionCalls.filter((c) => c.kind === 'prompt').length === 0; i++) await tick()
  const prompt = h.sessionCalls.find((c) => c.kind === 'prompt')
  assert.ok(prompt, '应调用 sessionController.prompt')
  assert.equal(prompt.req.sessionId, 's1')
  assert.equal(prompt.req.mode, 'steer')
  assert.deepEqual(prompt.req.content, [{ type: 'text', text: '识别结果' }])
  assert.equal(typeof prompt.req.requestId, 'string')
  assert.ok(prompt.signal instanceof AbortSignal, '必须传 AbortSignal（真实 DSH 会 throwIfAborted）')
  assert.equal(prompt.signal.aborted, false)
})

test('默认目标与唤醒词：/target 持久化；/wake-words 校验/添加/更新/删除；无 tokens 明确报错', async (t) => {
  const h = await withHost(t)
  // 无 tokens：注册失败且不启动 KWS
  const noTokens = await h.call('/hotline/wake-words', { body: { action: 'add', name: '小爱同学', type: 'exclusive', sessions: ['s1'] } })
  assert.equal(noTokens.status, 502)
  assert.equal(noTokens.json.code, 'kws_tokens_unavailable')
  h.seedWakeTokens(['小爱同学', '周望军'])
  const added = await h.call('/hotline/wake-words', { body: { action: 'add', name: '小爱同学', type: 'group', sessions: ['s1', 's2'] } })
  assert.equal(added.status, 200)
  assert.equal(added.json.ok, true)
  assert.equal(added.json.names.length, 1)
  assert.deepEqual(added.json.names[0].sessions, ['s1', 's2'])
  assert.equal(added.json.names[0].bindingSource, 'user')
  // 非法（英文）/OOV token 拒绝
  const bad = await h.call('/hotline/wake-words', { body: { action: 'add', name: 'Alice', type: 'exclusive' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.code, 'non_chinese')
  // 更新类型/绑定
  const updated = await h.call('/hotline/wake-words', { body: { action: 'update', name: '小爱同学', type: 'exclusive', sessions: ['s2'] } })
  assert.equal(updated.status, 200)
  assert.equal(updated.json.names[0].type, 'exclusive')
  assert.deepEqual(updated.json.names[0].sessions, ['s2'])
  // 删除
  const removed = await h.call('/hotline/wake-words', { body: { action: 'delete', name: '小爱同学' } })
  assert.equal(removed.status, 200)
  assert.equal(removed.json.names.length, 0)
  // 默认目标：未知会话 400；合法写入并回显
  assert.equal((await h.call('/hotline/target', { body: { sessionId: 'ghost' } })).status, 400)
  const target = await h.call('/hotline/target', { body: { sessionId: 's2' } })
  assert.equal(target.status, 200)
  assert.equal((await h.call('/hotline/config')).json.defaultTargetSession, 's2')
  const list = await h.call('/hotline/wake-words', { method: 'GET' })
  assert.equal(list.status, 200)
  assert.equal(list.json.defaultTargetSession, 's2')
})

test('工具注册与调用：hotline_register 绑定当前 Agent 会话；hotline_speak 阻塞到 /playback 回执并返回完成文本', async (t) => {
  const h = await withHost(t)
  h.seedWakeTokens(['小爱同学', '周望军'])
  const stream = await attachTab(h, 'tab-1', 's1', true)
  const tools = h.toolsByName()
  const reg = tools.get('hotline_register')
  const out = await reg.execute({ name: '小爱同学', type: 'exclusive' }, { agent: { id: 's1' } })
  assert.match(out.text, /registered as exclusive/)
  const names = (await h.call('/hotline/wake-words', { method: 'GET' })).json.names
  assert.equal(names[0].name, '小爱同学')
  assert.deepEqual(names[0].sessions, ['s1'])
  // 同名从另一会话注册：独占自动解绑旧会话
  const out2 = await reg.execute({ name: '小爱同学', type: 'exclusive' }, { agent: { id: 's2' } })
  assert.match(out2.text, /sessions: s2/)
  const names2 = (await h.call('/hotline/wake-words', { method: 'GET' })).json.names
  assert.deepEqual(names2[0].sessions, ['s2'])

  // hotline_speak：不自动朗读关闭时也能播放
  const speak = tools.get('hotline_speak')
  const p = speak.execute({ text: '你好' }, { agent: { id: 's1' } })
  // 收集 audio 帧并回执
  let frames = []
  for (let i = 0; i < 400; i++) {
    frames = stream.events().filter((e) => e.type === 'audio')
    if (frames.some((f) => f.final)) break
    await tick()
  }
  const final = frames.find((f) => f.final)
  assert.ok(final, '应通过 SSE 下发 audio 帧')
  assert.equal(final.kind, 'tool')
  assert.equal(final.targetTabId, 'tab-1')
  assert.equal(final.text, '你好')
  assert.equal(typeof final.playbackId, 'string')
  const dataFrame = frames.find((f) => !f.final)
  assert.deepEqual(Buffer.from(dataFrame.audio, 'base64'), wavPcm(0), '应转发 TTS 引擎生成的 WAV 字节')
  // 回执前工具不得返回
  let settled = false
  p.then(() => { settled = true }, () => { settled = true })
  await tick()
  assert.equal(settled, false)
  const ack = await h.call('/hotline/playback', { body: { tabId: 'tab-1', playbackId: final.playbackId, sentenceId: final.sentenceId, event: 'done' } })
  assert.equal(ack.status, 200)
  assert.equal(ack.json.accepted, true)
  const result = await p
  assert.equal(result.text, 'Finished speaking 2 characters.')
  // 重复回执 / 错误 tab 不接受
  const again = await h.call('/hotline/playback', { body: { tabId: 'tab-1', playbackId: final.playbackId, sentenceId: final.sentenceId, event: 'done' } })
  assert.equal(again.json.accepted, false)
  assert.equal((await h.call('/hotline/playback', { body: { tabId: 'tab-1', playbackId: '', sentenceId: 1, event: 'done' } })).status, 400)
})

test('打断 hotline_speak：返回 interrupted 正常文本，并广播 audio-stop 清目标页', async (t) => {
  const h = await withHost(t)
  const stream = await attachTab(h, 'tab-1', 's1', true)
  const speak = h.toolsByName().get('hotline_speak')
  const p = speak.execute({ text: '第一句。第二句。' }, { agent: { id: 's1' } })
  for (let i = 0; i < 400 && !stream.events().some((e) => e.type === 'audio'); i++) await tick()
  assert.ok(stream.events().some((e) => e.type === 'audio'))
  const r = await h.call('/hotline/control', { body: { tabId: 'tab-1', action: 'interrupt' } })
  assert.equal(r.status, 200)
  const result = await p
  assert.match(result.text, /interrupted by the user/)
  assert.match(result.text, /Do not repeat/)
  await tick()
  assert.ok(stream.events().some((e) => e.type === 'audio-stop' && e.reason === 'interrupt'))
})

test('自动朗读：readAloud=off 时 llm/stream 不触发 TTS；voice 且为语音目标时朗读并下发 audio', async (t) => {
  const h = await withHost(t)
  const stream = await attachTab(h, 'tab-1', 's1', true)
  const tap = h.hooks.get('llm/stream')
  const chunks = async function* () {
    yield { type: 'text-delta', text: '你好。' }
  }
  for await (const _ of tap({ sessionId: 's1' }, () => chunks())) { /* consume */ }
  await tick()
  assert.equal(h.state.speech.ttsCalls.length, 0, '默认关闭自动朗读时不得合成')
  // 打开 readAloud=voice，并进入语音模式使 s1 成为语音目标
  await h.call('/hotline/settings', { body: { readAloud: 'voice' } })
  assert.equal((await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-1' } })).status, 200)
  for await (const _ of tap({ sessionId: 's1' }, () => chunks())) { /* consume */ }
  for (let i = 0; i < 400 && !stream.events().some((e) => e.type === 'audio'); i++) await tick()
  assert.ok(h.state.speech.ttsCalls.length > 0, '语音目标会话回复应触发自动朗读')
  assert.ok(stream.events().some((e) => e.type === 'audio' && e.kind === 'auto'))
})

test('多标签页收音页：当前收音页关闭后自动切到另一个页面，SSE 断开清理', async (t) => {
  const h = await withHost(t)
  const s1 = await attachTab(h, 'tab-1', 's1', true)
  const s2 = await attachTab(h, 'tab-2', 's2', false)
  await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-1' } })
  const c1 = await waitStreamEvent(h, s1, 'collector', (e) => e.active === true)
  s1.close()
  const c2 = await waitStreamEvent(h, s2, 'collector', (e) => e.active === true && e.tabId === 'tab-2')
  assert.notEqual(c2.captureId, c1.captureId)
  s2.close()
  await tick()
  // 全部关闭后监听停止
  const st = await h.call('/hotline/config')
  assert.equal(st.status, 200)
})

test('不自动切换后端：DeepSeek TTS 不可用时报错且不调用本地/Edge 引擎', async (t) => {
  const h = await withHost(t)
  h.state.speech.ttsReady = false
  const stream = await attachTab(h, 'tab-1', 's1', true)
  const speak = h.toolsByName().get('hotline_speak')
  await assert.rejects(() => speak.execute({ text: '你好' }, { agent: { id: 's1' } }), /tts_unavailable|tts_not_ready|hotline_speak failed/)
  assert.equal(h.state.speech.ttsCalls.length, 0, '不可用时不得调用合成')
  assert.equal(stream.events().some((e) => e.type === 'audio'), false)
})

test('/models/status 与 /voices 不触发下载/外部网络；状态含 kws/vad/speech', async (t) => {
  const h = await withHost(t)
  const status = await h.call('/hotline/models/status')
  assert.equal(status.status, 200)
  assert.ok(status.json.tts)
  assert.ok(status.json.asr)
  assert.ok(status.json.kws)
  assert.ok(status.json.vad)
  assert.ok(status.json.speech)
  const voices = await h.call('/hotline/voices')
  assert.equal(voices.status, 200)
  assert.ok(Array.isArray(voices.json.voices) || typeof voices.json.voices === 'object')
})

test('/settings 默认目标更新不篡改 Agent 唤醒词来源；wakeNames 必须走 /wake-words；未知默认目标拒绝', async (t) => {
  const h = await withHost(t)
  h.seedWakeTokens(['小爱同学'])
  await attachTab(h, 'tab-1', 's1', true)
  const reg = await h.toolsByName().get('hotline_register').execute({ name: '小爱同学', type: 'exclusive' }, { agent: { id: 's1' } })
  assert.match(reg.text, /registered/)
  let names = (await h.call('/hotline/wake-words', { method: 'GET' })).json.names
  assert.equal(names[0].typeSource, 'agent')
  assert.equal(names[0].bindingSource, 'agent')
  // 仅改默认目标：不得把 Agent 条目改成用户来源
  const target = await h.call('/hotline/settings', { body: { defaultTargetSession: 's2' } })
  assert.equal(target.status, 200)
  names = (await h.call('/hotline/wake-words', { method: 'GET' })).json.names
  assert.equal(names[0].typeSource, 'agent', '仅改默认目标不应改变 typeSource')
  assert.equal(names[0].bindingSource, 'agent', '仅改默认目标不应改变 bindingSource')
  assert.deepEqual(names[0].sessions, ['s1'])
  assert.equal((await h.call('/hotline/wake-words', { method: 'GET' })).json.defaultTargetSession, 's2')
  // 经 /settings 写 wakeNames 必须拒绝（不能绕过 token/OOV 校验与来源维护）
  const bypass = await h.call('/hotline/settings', { body: { wakeNames: [{ name: '不存在的词', type: 'exclusive', sessions: [] }] } })
  assert.equal(bypass.status, 400)
  assert.equal(bypass.json.code, 'bad_request')
  names = (await h.call('/hotline/wake-words', { method: 'GET' })).json.names
  assert.equal(names.length, 1, '被拒的 wakeNames 不得落盘')
  assert.equal((await h.call('/hotline/settings', { body: { defaultTargetSession: 'ghost' } })).status, 400)
})

test('/toggle 拒绝未连接 tabId：不得把收音页指到不存在的页面', async (t) => {
  const h = await withHost(t)
  const stream = await attachTab(h, 'tab-1', 's1', true)
  const bad = await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'ghost' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.code, 'unknown_tab')
  assert.equal(stream.events().some((e) => e.type === 'collector' && e.active === true), false)
  const ok = await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-1' } })
  assert.equal(ok.status, 200)
  const collector = await waitStreamEvent(h, stream, 'collector', (e) => e.active === true)
  assert.equal(collector.tabId, 'tab-1')
})

test('设置变更向所有已打开页面广播 settings-changed（跨页同步 boot）', async (t) => {
  const h = await withHost(t)
  const s1 = await attachTab(h, 'tab-1', 's1', true)
  const s2 = await attachTab(h, 'tab-2', 's2', false)
  await tick()
  assert.equal((await h.call('/hotline/settings', { body: { interruptMode: 'hold', previewMs: 500 } })).status, 200)
  for (let i = 0; i < 200 && !s2.events().some((e) => e.type === 'settings-changed'); i++) await tick()
  assert.ok(s2.events().some((e) => e.type === 'settings-changed'), '第二页应收到 settings-changed')
  assert.ok(s1.events().some((e) => e.type === 'settings-changed'), '第一页也应收到 settings-changed')
})


test('system prompt：为本会话绑定的唤醒词注入呼叫口令说明，关闭口语化提示时仍注入', async (t) => {
  const h = await withHost(t)
  h.seedWakeTokens(['小爱同学', '小鲸鱼', '大鲸鱼'])
  await attachTab(h, 'tab-1', 's1', true)
  const reg = await h.toolsByName().get('hotline_register').execute({ name: '小爱同学', type: 'exclusive' }, { agent: { id: 's1' } })
  assert.match(reg.text, /registered/)
  const toggle = await h.call('/hotline/toggle', { body: { on: true, sessionId: 's1', tabId: 'tab-1' } })
  assert.equal(toggle.status, 200)
  const hook = h.hooks.get('system-prompt/assemble')
  assert.equal(typeof hook, 'function')
  const assemble = async (agentId) => {
    const assembly = { sections: [] }
    await hook(assembly, { agent: { id: agentId } }, () => {})
    return assembly.sections
  }
  // 默认口语化提示开启：同时注入口语化与唤醒词两节
  const sections = await assemble('s1')
  const spoken = sections.find((x) => x.name === 'hotline:spoken-format')
  const wake = sections.find((x) => x.name === 'hotline:voice-wake')
  assert.ok(spoken && wake)
  assert.match(wake.text, /小爱同学/)
  assert.match(wake.text, /忽略开头/)
  // 未绑定唤醒词的会话不注入唤醒词节
  assert.equal((await assemble('s2')).some((x) => x.name === 'hotline:voice-wake'), false)
  // 关闭口语化提示：唤醒词说明仍需注入（模型仍要知道开头的唤醒词不是请求内容）
  assert.equal((await h.call('/hotline/settings', { body: { spokenFormat: false } })).status, 200)
  const sections2 = await assemble('s1')
  assert.equal(sections2.some((x) => x.name === 'hotline:spoken-format'), false)
  const wake2 = sections2.find((x) => x.name === 'hotline:voice-wake')
  assert.ok(wake2 && wake2.text.includes('小爱同学'))
  // 后续窗口结束/退出语音模式后（currentTargets 清空），多步 agent 仍需看到唤醒词说明
  assert.equal((await h.call('/hotline/toggle', { body: { on: false, sessionId: 's1', tabId: 'tab-1' } })).status, 200)
  const afterWindow = await assemble('s1')
  assert.equal(afterWindow.some((x) => x.name === 'hotline:spoken-format'), false)
  assert.ok(afterWindow.find((x) => x.name === 'hotline:voice-wake')?.text.includes('小爱同学'))
  // 会话隔离：s2 只看到自己绑定的唤醒词，不串 s1 的词
  const reg2 = await h.toolsByName().get('hotline_register').execute({ name: '小鲸鱼', type: 'exclusive' }, { agent: { id: 's2' } })
  assert.match(reg2.text, /registered/)
  const s1Wake = (await assemble('s1')).find((x) => x.name === 'hotline:voice-wake')
  const s2Wake = (await assemble('s2')).find((x) => x.name === 'hotline:voice-wake')
  assert.ok(s1Wake && s2Wake)
  assert.ok(s1Wake.text.includes('小爱同学') && !s1Wake.text.includes('小鲸鱼'))
  assert.ok(s2Wake.text.includes('小鲸鱼') && !s2Wake.text.includes('小爱同学'))
  // 群发词对每个绑定会话可见
  const group = await h.call('/hotline/wake-words', { body: { action: 'add', name: '大鲸鱼', type: 'group', sessions: ['s1', 's2'] } })
  assert.equal(group.status, 200)
  for (const sid of ['s1', 's2']) {
    const w = (await assemble(sid)).find((x) => x.name === 'hotline:voice-wake')
    assert.ok(w && w.text.includes('大鲸鱼'), `${sid} 应看到群发唤醒词`)
  }
})
