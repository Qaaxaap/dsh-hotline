/**
 * 运行时边界回归：HTTP 请求体超限与异常处理。
 *
 * 覆盖：
 *  1) /asr 超限（> MAX_ASR_BYTES）：回 413 后必须 pause 止读，不得立刻 resume；
 *     请求销毁延到响应 finish 之后（与 index.ts collectBody 的 M14 修复同口径）。
 *  2) collectBody 的异步 onBody 拒绝：记录脱敏日志并补 500 响应，不能静默吞掉让客户端等超时。
 *  3) collectBody 的回调已自行响应后再抛错：只记录日志，不重复写响应。
 *
 * 运行：node --test test/http-body-lifecycle.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { handleAsrRequest } from '../src/asr-host.ts'
import { collectBody } from '../src/index.ts'

const ASR_LIMIT = 4 * 1024 * 1024

/** 假 req：记录 pause/resume/destroy；测试自行 emit data/end。 */
function fakeReq() {
  const req = new EventEmitter()
  req.url = '/asr?sessionId=s1'
  req.pauseCalls = 0
  req.resumeCalls = 0
  req.destroyCalls = 0
  req.pause = () => {
    req.pauseCalls += 1
  }
  req.resume = () => {
    req.resumeCalls += 1
  }
  req.destroy = () => {
    req.destroyCalls += 1
  }
  return req
}

/** 假 res：writeHead/end 收集响应；end 后以微任务派发 finish（模拟 Node 的 finish 时序）。 */
function fakeRes() {
  const res = new EventEmitter()
  res.statusCode = 0
  res.headers = {}
  res.body = ''
  res.writableEnded = false
  res.destroyed = false
  res.writeHead = (status, headers) => {
    res.statusCode = status
    if (headers) Object.assign(res.headers, headers)
  }
  res.setHeader = (k, v) => {
    res.headers[k] = v
  }
  res.end = (chunk) => {
    if (chunk !== undefined) res.body += String(chunk)
    res.writableEnded = true
    queueMicrotask(() => res.emit('finish'))
  }
  res.destroy = () => {
    res.destroyed = true
    res.emit('close')
  }
  return res
}

const stubAsr = {
  feed: async () => ({ text: '' }),
  detect: async () => ({ isSpeech: false }),
  reset: () => {},
  dispose: () => {},
  modelStatus: () => ({}),
  retryModel: async () => false,
}

test('/asr 超限：413 后 pause 止读、不立刻 resume，finish 后才 destroy 请求', async () => {
  const req = fakeReq()
  const res = fakeRes()
  handleAsrRequest(stubAsr, 's1', req, res)

  // 分两包跨过 4MB 上限：第一包累积，第二包触发 413。
  req.emit('data', Buffer.alloc(ASR_LIMIT - 16, 1))
  req.emit('data', Buffer.alloc(64, 2))

  assert.equal(res.statusCode, 413, '超限必须回 413')
  assert.equal(JSON.parse(res.body).code, 'payload_too_large')
  assert.equal(req.pauseCalls, 1, '413 后必须 pause 请求流')
  assert.equal(req.resumeCalls, 0, '413 后不得立刻 resume（旧实现会继续读到客户端停下）')
  assert.equal(req.destroyCalls, 0, '响应尚未 finish 时不得立刻 destroy，否则客户端收不到 413')

  await new Promise((r) => setImmediate(r))
  assert.equal(req.destroyCalls, 1, '响应 finish 后必须 destroy 请求，释放连接')

  // 超限后的残余数据与 end 不得再次响应或改变结果。
  req.emit('data', Buffer.alloc(1024, 3))
  req.emit('end')
  await new Promise((r) => setImmediate(r))
  assert.equal(res.statusCode, 413)
  assert.equal(JSON.parse(res.body).code, 'payload_too_large')
})

test('collectBody：异步 onBody 拒绝时记录日志并回 500（不静默悬挂）', async () => {
  const req = fakeReq()
  const res = fakeRes()
  const logs = []
  const originalWarn = console.warn
  console.warn = (...args) => logs.push(args.map(String).join(' '))
  try {
    collectBody(req, res, 1024, async () => {
      throw new Error('boom-secret-should-still-be-redacted-check')
    })
    req.emit('data', Buffer.from('{"a":1}'))
    req.emit('end')
    await new Promise((r) => setImmediate(r))

    assert.equal(res.statusCode, 500, '逃逸异常必须补 500，不能让客户端等超时')
    assert.equal(JSON.parse(res.body).code, 'internal')
    assert.equal(res.body.includes('boom-secret'), false, '响应不得回显内部异常文本')
    assert.ok(
      logs.some((line) => line.includes('request handler failed') && line.includes('boom-secret')),
      `应记录脱敏后的失败日志；实际：${JSON.stringify(logs)}`,
    )
  } finally {
    console.warn = originalWarn
  }
})

test('collectBody：onBody 已自行响应后再抛错 → 只记录，不重复写响应', async () => {
  const req = fakeReq()
  const res = fakeRes()
  const logs = []
  const originalWarn = console.warn
  console.warn = (...args) => logs.push(args.map(String).join(' '))
  try {
    collectBody(req, res, 1024, async () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
      throw new Error('post-response-failure')
    })
    req.emit('data', Buffer.from('{}'))
    req.emit('end')
    await new Promise((r) => setImmediate(r))

    assert.equal(res.statusCode, 200, '已响应的路由不得被兜底改成 500')
    assert.equal(res.body, '{"ok":true}', '不得追加第二个响应体')
    assert.ok(
      logs.some((line) => line.includes('request handler failed') && line.includes('post-response-failure')),
      '已响应后的异常仍应记录日志',
    )
  } finally {
    console.warn = originalWarn
  }
})
