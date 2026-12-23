/**
 * 发送策略（outbound）行为测试：sessionController 优先、agents 回退、三种运行策略、群发与错误映射。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOutbound } from '../src/outbound.ts'

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

function fakeSessionController(overrides = {}) {
  const calls = { prompt: [], cancel: [], resolve: [] }
  const agent = overrides.agent ?? { status: 'idle', followup: async () => {}, steer: async () => {}, cancel: async () => {} }
  return {
    calls,
    async prompt(req, signal) {
      // 与 DSH 0.3 真实契约一致：signal 必填且入口立刻 throwIfAborted。
      signal.throwIfAborted()
      calls.prompt.push({ req, signal })
      return overrides.prompt ? overrides.prompt(req, signal) : { accepted: true }
    },
    async resolveAgent(id) {
      calls.resolve.push(id)
      if (overrides.resolveAgent) return overrides.resolveAgent(id)
      return { agent }
    },
    async cancel(req) {
      calls.cancel.push(req)
      if (overrides.cancel) return overrides.cancel(req)
    },
  }
}

function fakeAgents(agents) {
  const calls = { get: [], steer: [], followup: [], cancel: [] }
  return {
    calls,
    get(id) {
      calls.get.push(id)
      return agents[id]
    },
  }
}
function agent(status, calls, impl = {}) {
  return {
    status,
    steer: impl.steer ?? (async (msg) => calls.steer.push(msg)),
    followup: impl.followup ?? (async (msg) => calls.followup.push(msg)),
    cancel: impl.cancel ?? (async (cause, options) => calls.cancel.push({ cause, options })),
  }
}

test('调用级校验：空文本/空目标/非法模式不接触任何传输', async () => {
  const sc = fakeSessionController()
  const out = createOutbound({ sessionController: sc, agents: fakeAgents({}) })
  assert.equal((await out.deliver({ sessionIds: ['s1'], text: '  ' })).code, 'empty_text')
  assert.equal((await out.deliver({ sessionIds: [], text: 'hi' })).code, 'no_targets')
  assert.equal((await out.deliver({ sessionIds: ['s1'], text: 'hi', mode: 'drop' })).code, 'invalid_mode')
  assert.equal(sc.calls.prompt.length + sc.calls.resolve.length, 0)
})

test('sessionController：运行中 steer → prompt mode steer；缺省也传可用 AbortSignal', async () => {
  const sc = fakeSessionController({ agent: { status: 'running' } })
  const out = createOutbound({ sessionController: sc, now: () => 123 })
  const res = await out.deliver(['s1'], '你好', 'steer')
  assert.equal(res.ok, true)
  assert.equal(res.at, 123)
  assert.equal(res.results[0].via, 'sessionController')
  assert.equal(res.results[0].promptMode, 'steer')
  assert.ok(res.results[0].requestId)
  const { req, signal } = sc.calls.prompt[0]
  assert.equal(req.sessionId, 's1')
  assert.equal(req.mode, 'steer')
  assert.deepEqual(req.content, [{ type: 'text', text: '你好' }])
  assert.ok(signal instanceof AbortSignal, 'prompt 必须收到 AbortSignal（DSH 入口会调用 throwIfAborted）')
  assert.equal(signal.aborted, false)
})

test('sessionController：空闲/冷会话 steer 回落 queue', async () => {
  const sc = fakeSessionController({ agent: { status: 'idle' } })
  const out = createOutbound({ sessionController: sc })
  const res = await out.deliver({ sessionIds: ['s1'], text: 'hi' })
  assert.equal(res.results[0].promptMode, 'queue')
})

test('sessionController：queue 模式不探测运行状态', async () => {
  const sc = fakeSessionController()
  const out = createOutbound({ sessionController: sc })
  const res = await out.deliver({ sessionIds: ['s1'], text: 'hi', mode: 'queue' })
  assert.equal(res.results[0].promptMode, 'queue')
  assert.equal(sc.calls.resolve.length, 0)
  assert.equal(sc.calls.cancel.length, 0)
})

test('sessionController：cancel 模式先取消运行中的 agent，再 queue 投递', async () => {
  const order = []
  const ag = { status: 'running', cancel: async (cause, options) => { order.push('agent.cancel'); assert.deepEqual(cause, { kind: 'user' }); assert.deepEqual(options, { keepInbox: true }) } }
  const sc = fakeSessionController({ agent: ag, prompt: async () => { order.push('prompt'); return { accepted: true } } })
  const out = createOutbound({ sessionController: sc })
  const res = await out.deliver({ sessionIds: ['s1'], text: 'hi', mode: 'cancel' })
  assert.equal(res.results[0].ok, true)
  assert.equal(res.results[0].cancelAttempted, true)
  assert.equal(res.results[0].promptMode, 'queue')
  assert.deepEqual(order, ['agent.cancel', 'prompt'])
})

test('sessionController：cancel 失败不丢消息，cancelError 随结果返回', async () => {
  const ag = { status: 'running', cancel: async () => { throw Object.assign(new Error('nope'), { code: 'session/writer-held' }) } }
  const sc = fakeSessionController({ agent: ag })
  const out = createOutbound({ sessionController: sc })
  const res = await out.deliver({ sessionIds: ['s1'], text: 'hi', mode: 'cancel' })
  assert.equal(res.results[0].ok, true)
  assert.equal(res.results[0].cancelError.code, 'writer_held')
})

test('sessionController：prompt 抛错按 DSH 错误码映射，且不回退 agents', async () => {
  const sc = fakeSessionController({ prompt: async () => { throw Object.assign(new Error('missing'), { code: 'session/not-found' }) } })
  const agents = fakeAgents({})
  const out = createOutbound({ sessionController: sc, agents })
  const res = await out.deliver({ sessionIds: ['s1'], text: 'hi' })
  assert.equal(res.ok, false)
  assert.equal(res.results[0].error.code, 'session_not_found')
  assert.equal(res.results[0].error.detail, 'session/not-found')
  assert.equal(agents.calls.get.length, 0)
})

test('sessionController：显式拒绝形状映射为 prompt_rejected', async () => {
  const sc = fakeSessionController({ prompt: async () => ({ accepted: false }) })
  const out = createOutbound({ sessionController: sc })
  const res = await out.deliver({ sessionIds: ['s1'], text: 'hi' })
  assert.equal(res.results[0].error.code, 'prompt_rejected')
})

test('agents 回退：运行中 steer 用 agent.steer，UserMessage 带 source user', async () => {
  const calls = { steer: [], followup: [], cancel: [] }
  const agents = fakeAgents({ s1: agent('running', calls) })
  const out = createOutbound({ agents, randomUUID: () => 'uuid-1' })
  const res = await out.deliver({ sessionIds: ['s1'], text: '你好', mode: 'steer' })
  assert.equal(res.ok, true)
  assert.equal(res.results[0].via, 'agents')
  assert.equal(res.results[0].agentMethod, 'steer')
  assert.equal(calls.steer.length, 1)
  assert.deepEqual(calls.steer[0], { id: 'uuid-1', role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } })
})

test('agents 回退：空闲 steer 与 queue 都走 followup', async () => {
  const calls = { steer: [], followup: [], cancel: [] }
  const agents = fakeAgents({ s1: agent('idle', calls) })
  const out = createOutbound({ agents })
  await out.deliver(['s1'], 'a', 'steer')
  await out.deliver(['s1'], 'b', 'queue')
  assert.equal(calls.followup.length, 2)
  assert.equal(calls.steer.length, 0)
})

test('agents 回退：cancel 模式运行中先 cancel 再 followup；空闲不 cancel', async () => {
  const calls = { steer: [], followup: [], cancel: [] }
  const running = agent('running', calls)
  const idle = agent('idle', calls)
  const out = createOutbound({ agents: fakeAgents({ s1: running, s2: idle }) })
  const res = await out.deliver(['s1', 's2'], 'hi', 'cancel')
  assert.equal(res.results[0].cancelAttempted, true)
  assert.equal(res.results[1].cancelAttempted, undefined)
  assert.equal(calls.cancel.length, 1)
  assert.deepEqual(calls.cancel[0], { cause: { kind: 'user' }, options: { keepInbox: true } })
  assert.equal(calls.followup.length, 2)
})

test('群发：单会话失败不影响其它会话，汇总 delivered/failed', async () => {
  const calls = { steer: [], followup: [], cancel: [] }
  const agents = fakeAgents({
    s1: agent('idle', calls),
    s3: agent('idle', calls, { followup: async () => { throw new Error('boom') } }),
  })
  const out = createOutbound({ agents })
  const res = await out.deliver(['s1', 's2', 's3', 's1'], 'hi', 'queue')
  assert.equal(res.results.length, 3, '重复目标只发一次')
  assert.equal(res.delivered, 1)
  assert.equal(res.failed, 2)
  assert.equal(res.ok, false)
  assert.equal(res.results[1].error.code, 'session_not_found')
  assert.equal(res.results[2].error.code, 'delivery_failed')
})

test('无传输 → no_transport；已中止 signal 不发起投递', async () => {
  const out = createOutbound({ sessionController: null, agents: null })
  const res = await out.deliver(['s1'], 'hi')
  assert.equal(res.results[0].error.code, 'no_transport')
  const ac = new AbortController()
  ac.abort()
  const sc = fakeSessionController()
  const out2 = createOutbound({ sessionController: sc })
  const res2 = await out2.deliver({ sessionIds: ['s1', 's2'], text: 'hi', signal: ac.signal })
  assert.equal(res2.delivered, 0)
  assert.equal(res2.results[0].error.code, 'aborted')
  assert.equal(sc.calls.prompt.length + sc.calls.resolve.length, 0)
})

test('ctx.get 读取服务；属性抛错形态不逃逸', async () => {
  const calls = { steer: [], followup: [], cancel: [] }
  const agents = fakeAgents({ s1: agent('idle', calls) })
  const ctx = { get: (name) => (name === 'agents' ? agents : undefined) }
  const out = createOutbound(ctx)
  const res = await out.deliver(['s1'], 'hi')
  assert.equal(res.ok, true)
  const throwing = { get() { throw new Error('no inject') } }
  const out2 = createOutbound(throwing)
  const res2 = await out2.deliver(['s1'], 'hi')
  assert.equal(res2.results[0].error.code, 'no_transport')
})

test('deliver 等待异步投递完成（不提前返回）', async () => {
  const d = deferred()
  const sc = fakeSessionController({ agent: { status: 'running' }, prompt: () => d.promise })
  const out = createOutbound({ sessionController: sc })
  let settled = false
  const p = out.deliver(['s1'], 'hi').then((r) => { settled = true; return r })
  await tick()
  assert.equal(settled, false, 'prompt 未完成前不得返回')
  d.resolve({ accepted: true })
  const res = await p
  assert.equal(res.ok, true)
})
