/**
 * 监听 VAD（src/vad.ts）生命周期：ensure 并发合并、失败 60s 退避、dispose 中止下载且不再 ready。
 * 不加载真实 Silero 模型；只注入 ensureModel 边界。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createListenerVad } from '../src/vad.ts'

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeVad(ensureModel) {
  return createListenerVad({
    cacheDir: '/tmp/hotline-vad-test',
    modelHost: () => 'https://example.invalid',
    allowCustomHost: false,
    broadcast: () => {},
    ensureModel,
  })
}

test('并发 ensure 合并为一次下载；成功后 ready', async () => {
  const d = deferred()
  let calls = 0
  const vad = makeVad(async ({ signal }) => {
    calls += 1
    assert.ok(signal instanceof AbortSignal)
    return d.promise
  })
  const p1 = vad.ensure()
  const p2 = vad.ensure()
  assert.equal(calls, 1, '并发 ensure 不得重复开始下载')
  assert.equal(vad.ready(), false)
  d.resolve('/tmp/model.onnx')
  assert.equal(await p1, true)
  assert.equal(await p2, true)
  assert.equal(vad.ready(), true)
  assert.equal(await vad.ensure(), true, '已就绪后不再调用 ensureModel')
  assert.equal(calls, 1)
  vad.dispose()
  assert.equal(vad.ready(), false)
})

test('ensure 失败进入 60s 退避；并发等待者共享失败结果', async () => {
  let calls = 0
  const vad = makeVad(async () => {
    calls += 1
    throw new Error('download failed')
  })
  const [r1, r2] = await Promise.all([vad.ensure(), vad.ensure()])
  assert.equal(r1, false)
  assert.equal(r2, false)
  assert.equal(calls, 1)
  assert.equal(await vad.ensure(), false, '退避期内不得重试下载')
  assert.equal(calls, 1)
  assert.match(vad.error() ?? '', /download failed/)
  vad.dispose()
})

test('dispose 中止在途下载，并让已完成的 ensure 不再置 ready', async () => {
  const d = deferred()
  let signal = null
  const vad = makeVad(async (opts) => {
    signal = opts.signal
    return d.promise
  })
  const p = vad.ensure()
  assert.ok(signal)
  assert.equal(signal.aborted, false)
  vad.dispose()
  assert.equal(signal.aborted, true, 'dispose 必须 abort 在途下载')
  d.resolve('/tmp/model.onnx')
  assert.equal(await p, false, 'dispose 后在途结果不得置 ready')
  assert.equal(vad.ready(), false)
  await new Promise((r) => setImmediate(r))
  assert.equal(vad.ensure() instanceof Promise, true)
  assert.equal(await vad.ensure(), false, 'dispose 后 ensure 立即 false')
  assert.equal(vad.feed(new Float32Array(16)).endpointSpeech, false)
})

test('dispose 中止下载抛出的 abort 错误不进入退避/错误状态', async () => {
  const d = deferred()
  const vad = makeVad(async ({ signal }) => {
    signal.addEventListener('abort', () => d.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    return d.promise
  })
  const p = vad.ensure()
  vad.dispose()
  assert.equal(await p, false)
  assert.equal(vad.error(), null)
})

test('retry() 清除失败退避并重新 ensure；dispose 后返回 false', async () => {
  let calls = 0
  let fail = true
  const vad = makeVad(async () => {
    calls += 1
    if (fail) throw new Error('temporary')
    return '/tmp/model.onnx'
  })
  assert.equal(await vad.ensure(), false)
  assert.equal(await vad.ensure(), false, '退避期内不重试')
  assert.equal(calls, 1)
  fail = false
  assert.equal(await vad.retry(), true, 'retry 应清除退避并成功')
  assert.equal(calls, 2)
  assert.equal(vad.ready(), true)
  vad.dispose()
  assert.equal(await vad.retry(), false)
})
