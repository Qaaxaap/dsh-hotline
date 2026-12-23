/**
 * hotline_register / hotline_speak 工具定义行为测试（参数校验、结果文本、打断返回、错误映射）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHotlineToolDefinitions } from '../src/tools.ts'

function setup(overrides = {}) {
  const calls = { register: [], speak: [] }
  const tools = createHotlineToolDefinitions({
    async registerWake(name, type, sessionId) {
      calls.register.push({ name, type, sessionId })
      if (overrides.register) return overrides.register(name, type, sessionId)
      return { ok: true, name, type, sessions: [sessionId], created: true }
    },
    async speak(sessionId, text, signal) {
      calls.speak.push({ sessionId, text, signal })
      if (overrides.speak) return overrides.speak(sessionId, text, signal)
      return { status: 'completed', playbackId: 'pb1', sentenceCount: 1 }
    },
    wakeRuntimeHint: overrides.wakeRuntimeHint,
  })
  return { tools, calls, register: tools.find((t) => t.name === 'hotline_register'), speak: tools.find((t) => t.name === 'hotline_speak') }
}
const exec = (id = 's1', signal) => ({ agent: { id }, ...(signal ? { signal } : {}) })

test('工具定义：名字、参数 schema、output.render', () => {
  const { tools, register, speak } = setup()
  assert.deepEqual(tools.map((t) => t.name), ['hotline_register', 'hotline_speak'])
  assert.deepEqual(register.parameters.required, ['name', 'type'])
  assert.deepEqual(register.parameters.properties.type.enum, ['exclusive', 'group'])
  assert.deepEqual(speak.parameters.required, ['text'])
  assert.deepEqual(register.output.render({}, { text: 'hello' }), [{ type: 'text', text: 'hello' }])
  assert.deepEqual(speak.output.render({}, {}), [{ type: 'text', text: '' }])
})

test('hotline_register：传给注册表 trimmed 名字、类型与当前 agent 会话；成功文本说明绑定', async () => {
  const { register, calls } = setup()
  const out = await register.execute({ name: ' 小爱同学 ', type: 'group' }, exec('s9'))
  assert.deepEqual(calls.register[0], { name: '小爱同学', type: 'group', sessionId: 's9' })
  assert.match(out.text, /Wake word "小爱同学" is registered as group/)
  assert.match(out.text, /for sessions: s9/)
})

test('hotline_register：用户设置覆盖与 KWS 准备中会如实提示', async () => {
  const { register } = setup({
    register: async (name, type, sessionId) => ({ ok: true, name, type: 'exclusive', sessions: [sessionId], overridden: true, kwsReady: false }),
    wakeRuntimeHint: () => 'Wake-word model is still preparing.',
  })
  const out = await register.execute({ name: '小爱', type: 'group' }, exec('s1'))
  assert.match(out.text, /kept and not overridden/)
  assert.match(out.text, /still preparing/)
  assert.match(out.text, /Wake-word model is still preparing/)
})

test('hotline_register：注册失败抛出带稳定错误码的错误', async () => {
  const { register } = setup({ register: async () => ({ ok: false, code: 'oov_token', message: 'bad token' }) })
  await assert.rejects(
    () => register.execute({ name: '小爱', type: 'exclusive' }, exec('s1')),
    /hotline_register failed \(oov_token\): bad token/,
  )
})

test('hotline_register：依赖调用错误透传为普通 Error；非法参数在调用前拒绝', async () => {
  const { register, calls } = setup({ register: async () => { throw new Error('boom') } })
  await assert.rejects(() => register.execute({ name: '小爱', type: 'exclusive' }, exec('s1')), /boom/)
  for (const bad of [null, [], { name: '', type: 'exclusive' }, { name: '小爱', type: 'nope' }, { name: 1, type: 'exclusive' }]) {
    await assert.rejects(() => register.execute(bad, exec('s1')))
  }
  assert.equal(calls.register.length, 1, '非法参数不得触达注册表')
})

test('hotline_speak：完成时返回完成文本，传 text 与 agent 会话及 signal', async () => {
  const { speak, calls } = setup()
  const ac = new AbortController()
  const out = await speak.execute({ text: '  你好，世界  ' }, exec('s2', ac.signal))
  assert.equal(out.text, 'Finished speaking 5 characters.')
  assert.equal(calls.speak[0].text, '你好，世界')
  assert.equal(calls.speak[0].sessionId, 's2')
  assert.equal(calls.speak[0].signal, ac.signal)
})

test('hotline_speak：被用户打断是正常结果，提示不要重复朗读', async () => {
  const { speak } = setup({ speak: async () => ({ status: 'interrupted', playbackId: 'pb', sentenceCount: 2, reason: 'interrupt' }) })
  const out = await speak.execute({ text: '你好' }, exec('s1'))
  assert.match(out.text, /interrupted by the user/)
  assert.match(out.text, /Do not repeat/)
})

test('hotline_speak：错误映射为带 code 的工具错误；signal 中止原样抛出', async () => {
  const { speak } = setup({ speak: async () => { throw Object.assign(new Error('no page'), { code: 'no_page' }) } })
  await assert.rejects(() => speak.execute({ text: '你好' }, exec('s1')), /hotline_speak failed \(no_page\): no page/)
  const ac = new AbortController()
  ac.abort()
  const { speak: speak2 } = setup({ speak: async () => { throw Object.assign(new Error('aborted'), { code: 'aborted' }) } })
  await assert.rejects(() => speak2.execute({ text: '你好' }, exec('s1', ac.signal)), /aborted/)
  await assert.rejects(() => speak2.execute({ text: '你好' }, exec('s1', ac.signal)), (e) => e.code === undefined || e.code === 'aborted')
})

test('hotline_speak：空文本/非字符串/数组参数拒绝，不触达协调器', async () => {
  const { speak, calls } = setup()
  for (const bad of [null, [], {}, { text: '' }, { text: '   ' }, { text: 3 }]) {
    await assert.rejects(() => speak.execute(bad, exec('s1')))
  }
  assert.equal(calls.speak.length, 0)
})

test('两个工具都要求由 Agent 会话调用', async () => {
  const { register, speak } = setup()
  await assert.rejects(() => register.execute({ name: '小爱', type: 'exclusive' }, {}), /must be called by an agent session/)
  await assert.rejects(() => speak.execute({ text: '你好' }, { agent: {} }), /must be called by an agent session/)
})
