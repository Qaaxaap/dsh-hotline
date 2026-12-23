/**
 * Host 语音协调器行为测试：全局串行、工具阻塞/打断、播放回执、错误与取消、目标页解析。
 * 使用假 TTS 引擎与假时钟队列；不访问真实服务。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSpeechCoordinator, SpeechCoordinatorError } from '../src/speech-coordinator.ts'

const tick = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}
async function waitFor(predicate, label = 'condition', maxTurns = 400) {
  for (let i = 0; i < maxTurns; i++) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 2))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function fakeEngine(overrides = {}) {
  const calls = []
  const engine = {
    mime: 'audio/wav',
    retryable: overrides.retryable ?? true,
    calls,
    updateVoice() {},
    async synthesize(text) {
      calls.push(text)
      if (overrides.synthesize) return overrides.synthesize(text)
      return Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0])
    },
    status() {
      return { engine: 'vits', ready: true, loading: false }
    },
    async prepare() {},
    async close() {},
  }
  return engine
}

function setup(overrides = {}) {
  const frames = []
  const notices = []
  const audioStops = []
  const states = []
  const tabs = overrides.tabs ?? new Map([['s1', 'tab-1'], ['s2', 'tab-2']])
  const engine = overrides.engine ?? fakeEngine(overrides.engineOverrides)
  const coord = createSpeechCoordinator({
    engine,
    splitText: overrides.splitText ?? ((text) => text.split('|').filter(Boolean)),
    resolveTargetTabId: (sid) => tabs.get(sid) ?? null,
    hasTargetTab: overrides.hasTargetTab ?? ((tab) => [...tabs.values()].includes(tab)),
    checkAvailability: overrides.checkAvailability,
    onFrame: (frame) => {
      frames.push(frame)
      return overrides.onFrame ? overrides.onFrame(frame) : true
    },
    onNotice: (n) => notices.push(n),
    onState: (s) => states.push(s),
    onAudioStop: (p) => audioStops.push(p),
    ...(overrides.ackTimeoutMs !== undefined ? { ackTimeoutMs: overrides.ackTimeoutMs } : {}),
  })
  return { coord, engine, frames, notices, audioStops, states }
}

test('speakTool：按句入队，帧带 playbackId/序号/总数/kind/targetTabId；收齐 done 回执才完成', async () => {
  const { coord, engine, frames, audioStops } = setup()
  const p = coord.speakTool({ sessionId: 's1', text: '甲|乙' })
  let settled = false
  void p.then(() => { settled = true })
  await waitFor(() => frames.filter((f) => f.final).length === 2, 'two final frames')
  await tick()
  assert.equal(settled, false, '未收到回执不得返回')
  const finals = frames.filter((f) => f.final)
  assert.deepEqual(engine.calls, ['甲', '乙'])
  assert.equal(finals[0].playbackId, finals[1].playbackId)
  assert.equal(finals[0].sentenceCount, 2)
  assert.equal(finals[0].sentenceIndex, 0)
  assert.equal(finals[1].sentenceIndex, 1)
  assert.equal(finals[0].kind, 'tool')
  assert.equal(finals[0].targetTabId, 'tab-1')
  assert.notEqual(finals[0].sentenceId, finals[1].sentenceId)
  // 错误 tab、未知 sentence、重复回执均不接受
  assert.equal(coord.ack('tab-2', finals[0].playbackId, finals[0].sentenceId, 'done'), false)
  assert.equal(coord.ack('tab-1', finals[0].playbackId, 999999, 'done'), false)
  assert.equal(coord.ack('tab-1', finals[0].playbackId, finals[0].sentenceId, 'done'), true)
  assert.equal(coord.ack('tab-1', finals[0].playbackId, finals[0].sentenceId, 'done'), false)
  assert.equal(coord.ack('tab-1', finals[1].playbackId, finals[1].sentenceId, 'done'), true)
  const result = await p
  assert.equal(result.status, 'completed')
  assert.equal(result.sentenceCount, 2)
  assert.equal(result.playbackId, finals[0].playbackId)
  assert.equal(audioStops.length, 0)
  await coord.dispose()
})

test('speakTool：用户打断 → 正常返回 interrupted，清空队列并通知 audio-stop', async () => {
  let call = 0
  let releaseSecond
  const secondGate = new Promise((resolve) => { releaseSecond = resolve })
  const engine = fakeEngine({
    synthesize: async () => {
      call += 1
      if (call === 2) await secondGate
      return Buffer.from([0x52, 0x49, 0x46, 0x46])
    },
  })
  const { coord, frames, audioStops } = setup({ engine, splitText: (t) => t.split('|').filter(Boolean) })
  const p = coord.speakTool({ sessionId: 's1', text: '甲|乙|丙' })
  await waitFor(() => frames.filter((f) => f.final).length >= 1, 'first frame')
  coord.interrupt()
  releaseSecond()
  const result = await p
  assert.equal(result.status, 'interrupted')
  assert.equal(result.reason, 'interrupt')
  assert.ok(audioStops.some((s) => s.reason === 'interrupt'))
  await tick()
  assert.equal(frames.filter((f) => f.final).length, 1, '打断后未合成的句子不再下发')
  await coord.dispose()
})

test('speakTool：stop() → interrupted/stop；queue 内后续工具调用也一起结算', async () => {
  const { coord, frames } = setup()
  const p1 = coord.speakTool({ sessionId: 's1', text: '甲' })
  const p2 = coord.speakTool({ sessionId: 's2', text: '乙' })
  await waitFor(() => frames.length >= 1, 'frame')
  coord.stop()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.status, 'interrupted')
  assert.equal(r1.reason, 'stop')
  assert.equal(r2.status, 'interrupted')
  assert.equal(r2.reason, 'stop')
  await coord.dispose()
})

test('speakTool：合成失败（不可重试引擎）只调用一次并抛 tts_synthesis_failed', async () => {
  const engine = fakeEngine({
    retryable: false,
    synthesize: async () => {
      throw Object.assign(new Error('deepseek TTS down'), { code: 'tts_service_unavailable' })
    },
  })
  const { coord, notices } = setup({ engine })
  await assert.rejects(
    () => coord.speakTool({ sessionId: 's1', text: '甲' }),
    (err) => err instanceof SpeechCoordinatorError && err.code === 'tts_synthesis_failed',
  )
  assert.equal(engine.calls.length, 1, '不可重试引擎不得重复提交付费请求')
  assert.ok(notices.some((n) => n.code === 'tts_synthesis_failed'))
  await coord.dispose()
})

test('speakTool：无页面/空文本/TTS 不可用/disposed 的稳定错误码', async () => {
  const { coord } = setup({ tabs: new Map() })
  await assert.rejects(
    () => coord.speakTool({ sessionId: 's1', text: '甲' }),
    (err) => err instanceof SpeechCoordinatorError && err.code === 'no_page',
  )
  await assert.rejects(
    () => coord.speakTool({ sessionId: 's1', text: '|' }),
    (err) => err instanceof SpeechCoordinatorError && err.code === 'empty_text',
  )
  await coord.dispose()
  await assert.rejects(
    () => coord.speakTool({ sessionId: 's1', text: '甲' }),
    (err) => err instanceof SpeechCoordinatorError && err.code === 'disposed',
  )
})

test('speakTool：checkAvailability=false → tts_unavailable；enqueueAutoRead 发 notice 返回 null', async () => {
  const { coord, notices } = setup({ checkAvailability: () => ({ available: false, code: 'tts_service_missing' }) })
  await assert.rejects(
    () => coord.speakTool({ sessionId: 's1', text: '甲' }),
    (err) => err instanceof SpeechCoordinatorError && err.code === 'tts_unavailable',
  )
  assert.equal(coord.enqueueAutoRead('s1', '你好'), null)
  assert.ok(notices.some((n) => n.code === 'tts_unavailable' && n.errorCode === 'tts_service_missing'))
  await coord.dispose()
})

test('speakTool：signal 中止 → AbortError/aborted，不当作 interrupted', async () => {
  const { coord, frames, audioStops } = setup()
  const ac = new AbortController()
  const p = coord.speakTool({ sessionId: 's1', text: '甲|乙', signal: ac.signal })
  await waitFor(() => frames.filter((f) => f.final).length >= 1, 'first frame')
  ac.abort()
  await assert.rejects(
    () => p,
    (err) => err instanceof SpeechCoordinatorError && err.code === 'aborted' && err.name === 'AbortError',
  )
  assert.ok(audioStops.some((s) => s.playbackId !== undefined), '中止后应清目标播放缓冲')
  assert.ok(audioStops.some((s) => s.targetTabId === 'tab-1'), 'audio-stop 应带目标页，便于 host 只通知该页')
  await coord.dispose()
})

test('播放回执 failed → 抛 playback_failed', async () => {
  const { coord, frames } = setup()
  const p = coord.speakTool({ sessionId: 's1', text: '甲' })
  await waitFor(() => frames.filter((f) => f.final).length === 1, 'frame')
  const f = frames.find((x) => x.final)
  assert.equal(coord.ack('tab-1', f.playbackId, f.sentenceId, 'failed'), true)
  await assert.rejects(
    () => p,
    (err) => err instanceof SpeechCoordinatorError && err.code === 'playback_failed',
  )
  await coord.dispose()
})

test('目标页关闭/帧投递失败 → speakTool 抛 no_page', async () => {
  const a = setup({ onFrame: () => false })
  await assert.rejects(
    () => a.coord.speakTool({ sessionId: 's1', text: '甲' }),
    (err) => err instanceof SpeechCoordinatorError && err.code === 'no_page',
  )
  await a.coord.dispose()

  const b = setup()
  const p = b.coord.speakTool({ sessionId: 's1', text: '甲|乙' })
  await waitFor(() => b.frames.length >= 1, 'frame')
  b.coord.handleTabClosed('tab-1')
  await assert.rejects(
    () => p,
    (err) => err instanceof SpeechCoordinatorError && err.code === 'no_page',
  )
  await b.coord.dispose()
})

test('enqueueAutoRead：不阻塞、帧 kind=auto、目标页正确；无页面返回 null 并通知', async () => {
  const { coord, frames, notices } = setup()
  const handle = coord.enqueueAutoRead('s2', '自动|朗读')
  assert.ok(handle)
  assert.equal(handle.sentenceCount, 2)
  assert.equal(handle.targetTabId, 'tab-2')
  await waitFor(() => frames.filter((f) => f.final).length === 2, 'auto frames')
  assert.ok(frames.every((f) => f.kind === 'auto' && f.targetTabId === 'tab-2' && f.playbackId === handle.playbackId))
  const missing = setup({ tabs: new Map() })
  assert.equal(missing.coord.enqueueAutoRead('s1', 'hi'), null)
  assert.ok(missing.notices.some((n) => n.code === 'no_page'))
  await coord.dispose()
  await missing.coord.dispose()
})

test('全局串行：两个会话同时朗读时引擎同一时刻只合成一句，顺序按入队', async () => {
  const gates = []
  const active = []
  let maxConcurrent = 0
  const engine = fakeEngine({
    synthesize: async (text) => {
      active.push(text)
      maxConcurrent = Math.max(maxConcurrent, active.length)
      await new Promise((resolve) => gates.push(resolve))
      active.pop()
      return Buffer.from([0x52, 0x49, 0x46, 0x46])
    },
  })
  const { coord, frames } = setup({ engine })
  const h1 = coord.enqueueAutoRead('s1', '一')
  const h2 = coord.enqueueAutoRead('s2', '二')
  await waitFor(() => gates.length === 1, 'first synth')
  assert.equal(maxConcurrent, 1, '全局队列不得并发合成')
  gates.shift()()
  await waitFor(() => gates.length === 1, 'second synth')
  assert.equal(maxConcurrent, 1, '第二句应等第一句完成')
  gates.shift()()
  await waitFor(() => frames.filter((f) => f.final).length === 2, 'both frames')
  assert.deepEqual(frames.filter((f) => f.final).map((f) => f.sessionId), ['s1', 's2'])
  assert.equal(h1.playbackId !== h2.playbackId, true)
  await coord.dispose()
})

test('dispose：未完成工具调用以 interrupted/cancelled 收尾，队列关闭', async () => {
  const { coord, frames } = setup()
  const p = coord.speakTool({ sessionId: 's1', text: '甲' })
  await waitFor(() => frames.length >= 1, 'frame')
  const [result] = await Promise.all([p, coord.dispose()])
  assert.equal(result.status, 'interrupted')
  assert.equal(result.reason, 'cancelled')
})


test('回执兜底超时：目标页不回执时 hotline_speak 不永久阻塞，按 playback_failed 结算', async () => {
  const { coord, frames, audioStops, notices } = setup({ ackTimeoutMs: 20 })
  const p = coord.speakTool({ sessionId: 's1', text: '甲' })
  let caught = null
  p.then(() => {}, (err) => { caught = err })
  await waitFor(() => frames.filter((f) => f.final).length === 1, 'frame')
  await waitFor(() => caught !== null, 'ack timeout')
  assert.equal(caught instanceof SpeechCoordinatorError, true)
  assert.equal(caught.code, 'playback_failed')
  assert.match(caught.message, /timed out/)
  assert.ok(notices.some((n) => n.code === 'playback_failed'))
  assert.ok(audioStops.some((s) => s.targetTabId === 'tab-1'), '超时后应通知目标页清缓冲')
  await coord.dispose()
})

test('超长文本队列溢出：结算后停止入队剩余句子，不继续为已作废 utterance 合成', async () => {
  const { coord, engine } = setup()
  const text = Array.from({ length: 502 }, (_, i) => `句${i}`).join('|')
  await assert.rejects(
    () => coord.speakTool({ sessionId: 's1', text }),
    (err) => err instanceof SpeechCoordinatorError && err.code === 'tts_synthesis_failed',
  )
  await tick()
  assert.equal(engine.calls.length, 1, `溢出结算后不得再合成剩余句子（实际 ${engine.calls.length} 次）`)
  await coord.dispose()
})

test('跨 utterance 取消：B 中止只清 B 的目标播放，A 的回执与完成不受影响', async () => {
  const { coord, frames, audioStops } = setup({ splitText: (t) => t.split('|').filter(Boolean) })
  const pA = coord.speakTool({ sessionId: 's1', text: '甲|乙' })
  const acB = new AbortController()
  const pB = coord.speakTool({ sessionId: 's2', text: '丙', signal: acB.signal })
  await waitFor(() => frames.filter((f) => f.final).length === 3, 'all frames')
  const finals = frames.filter((f) => f.final)
  const aFrames = finals.filter((f) => f.sessionId === 's1')
  const bFrame = finals.find((f) => f.sessionId === 's2')
  assert.equal(aFrames.length, 2)
  acB.abort()
  await assert.rejects(() => pB, (e) => e instanceof SpeechCoordinatorError && e.code === 'aborted')
  assert.ok(audioStops.some((s) => s.playbackId === bFrame.playbackId && s.targetTabId === 'tab-2'))
  assert.equal(audioStops.some((s) => s.playbackId === aFrames[0].playbackId || s.playbackId === undefined), false, 'B 的取消不得清 A 的播放')
  // A 的回执仍然有效并完成
  assert.equal(coord.ack('tab-1', aFrames[0].playbackId, aFrames[0].sentenceId, 'done'), true)
  assert.equal(coord.ack('tab-1', aFrames[0].playbackId, aFrames[1].sentenceId, 'done'), true)
  assert.equal((await pA).status, 'completed')
  await coord.dispose()
})
