/**
 * 麦克风采集抽取模块（mic-capture）行为测试：约束、AudioWorklet/ScriptProcessor 路径、
 * 16k 重采样与定长帧、NaN 清理、AEC 状态、设备中断、启动竞态与资源释放。
 * 用假浏览器音频对象，不访问真实麦克风。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMicCapture } from '../src/mic-capture.ts'

const waitFor = async (pred, label, timeout = 1500) => {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error(`timed out: ${label}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function installEnv(opts = {}) {
  const env = {
    streams: [],
    ctxs: [],
    nodes: [],
    procs: [],
    sources: [],
    warn: [],
    getUMCalls: [],
    ended: 0,
    frames: [],
    levels: [],
    aecStates: [],
    failAudioCtx: opts.failAudioCtx === true,
    audioWorklet: opts.audioWorklet !== false,
    addModule: opts.addModule ?? (async () => {}),
    resume: opts.resume ?? (async () => {}),
    getUM: opts.getUM ?? (async (constraints) => {
      env.getUMCalls.push(constraints)
      return env.makeStream()
    }),
  }
  class FakeTrack {
    constructor(settings = opts.trackSettings ?? { echoCancellation: true }) {
      this.settings = settings
      this.onended = null
      this.stopCalls = 0
    }
    getSettings() {
      return this.settings
    }
    stop() {
      this.stopCalls += 1
    }
  }
  env.makeStream = () => {
    const tracks = [new FakeTrack()]
    const stream = {
      tracks,
      getTracks: () => tracks,
      getAudioTracks: () => tracks,
    }
    env.streams.push(stream)
    return stream
  }
  class FakeSource {
    constructor() {
      this.connected = []
      env.sources.push(this)
    }
    connect(dest) {
      this.connected.push(dest)
    }
    disconnect() {}
  }
  class FakeWorkletNode {
    constructor(ctx, name) {
      this.ctx = ctx
      this.name = name
      this.port = { onmessage: null }
      this.disconnected = false
      env.nodes.push(this)
    }
    connect() {}
    disconnect() {
      this.disconnected = true
    }
  }
  class FakeProc {
    constructor(ctx) {
      this.ctx = ctx
      this.onaudioprocess = null
      this.disconnected = false
      env.procs.push(this)
    }
    connect() {}
    disconnect() {
      this.disconnected = true
    }
  }
  class FakeCtx {
    constructor(options = {}) {
      if (env.failAudioCtx) throw new Error('AudioContext construction failed')
      this.options = options
      this.sampleRate = opts.ctxSampleRate ?? 16000
      this.state = 'suspended'
      this.destination = {}
      this.closed = 0
      this.resumed = 0
      this.audioWorklet = env.audioWorklet
        ? {
            addModule: async (url) => {
              env.addModuleCalls = env.addModuleCalls ?? []
              env.addModuleCalls.push(url)
              await env.addModule(url)
            },
          }
        : undefined
      env.ctxs.push(this)
    }
    async resume() {
      this.resumed += 1
      await env.resume()
      this.state = 'running'
    }
    async close() {
      this.closed += 1
      this.state = 'closed'
    }
    createMediaStreamSource(stream) {
      const s = new FakeSource()
      s.stream = stream
      return s
    }
    createScriptProcessor() {
      return new FakeProc(this)
    }
  }
  const prev = {
    window: globalThis.window,
    navigator: globalThis.navigator,
    AudioWorkletNode: globalThis.AudioWorkletNode,
    createObjectURL: URL.createObjectURL,
  }
  globalThis.window = { AudioContext: FakeCtx }
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getUserMedia: env.getUM } }, configurable: true, writable: true })
  globalThis.AudioWorkletNode = FakeWorkletNode
  URL.createObjectURL = () => 'blob:hotline-test-worklet'
  env.restore = () => {
    if (prev.window === undefined) delete globalThis.window
    else globalThis.window = prev.window
    Object.defineProperty(globalThis, 'navigator', { value: prev.navigator, configurable: true, writable: true })
    if (prev.AudioWorkletNode === undefined) delete globalThis.AudioWorkletNode
    else globalThis.AudioWorkletNode = prev.AudioWorkletNode
    URL.createObjectURL = prev.createObjectURL
  }
  return env
}

function makeCapture(env, options = {}) {
  return createMicCapture({
    workletSource: '// test worklet',
    onFrame: (frame) => env.frames.push(frame),
    onLevel: (level) => env.levels.push(level),
    onAecState: (on) => env.aecStates.push(on),
    onDeviceEnded: () => { env.ended += 1 },
    logger: { warn: (m) => env.warn.push(m) },
    ...options,
  })
}

test('AudioWorklet 路径：固定约束、定长帧、电平、processFrame 顺序与 NaN 清理', async () => {
  const env = installEnv()
  try {
    const capture = makeCapture(env, { processFrame: (f) => { f[0] = 9; return f } })
    await capture.start()
    assert.equal(capture.active, true)
    assert.equal(capture.mode, 'worklet')
    assert.equal(env.getUMCalls.length, 1)
    assert.deepEqual(env.getUMCalls[0].audio, { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false })
    assert.equal(env.ctxs.length, 1)
    assert.equal(env.ctxs[0].options.sampleRate, 16000)
    assert.equal(env.aecStates.at(-1), true)
    assert.equal(env.warn.length, 0)
    const node = env.nodes[0]
    assert.equal(node.name, 'voice-capture')
    assert.ok(node.port.onmessage)
    node.port.onmessage({ data: new Float32Array(1024).fill(0.5) })
    assert.equal(env.frames.length, 1)
    assert.equal(env.frames[0].length, 1024)
    assert.equal(env.frames[0][0], 9, 'processFrame 输出应进入 onFrame')
    assert.equal(env.levels[0], 1, '0.5 RMS / 0.25 ceiling = 2 封顶 1')
    const bad = new Float32Array(1024)
    bad[10] = NaN
    bad[11] = Infinity
    bad[12] = -Infinity
    node.port.onmessage({ data: bad })
    assert.equal(env.frames.length, 2)
    assert.equal(env.frames[1][10], 0)
    assert.equal(env.frames[1][11], 0)
    assert.equal(env.frames[1][12], 0)
    assert.equal(Number.isFinite(env.levels[1]), true)
    await capture.stop()
    assert.equal(capture.active, false)
    assert.equal(capture.mode, null)
    assert.equal(node.port.onmessage, null)
    assert.equal(env.streams[0].tracks[0].stopCalls, 1)
    assert.equal(env.ctxs[0].closed, 1)
  } finally {
    env.restore()
  }
})

test('原生 AEC 未生效：onAecState(false) 并告警', async () => {
  const env = installEnv({ trackSettings: { echoCancellation: false } })
  try {
    const capture = makeCapture(env)
    await capture.start()
    assert.equal(env.aecStates.at(-1), false)
    assert.ok(env.warn.some((m) => /echoCancellation is not in effect/.test(m)))
    await capture.stop()
  } finally {
    env.restore()
  }
})

test('无 AudioWorklet 时回退 ScriptProcessor；48k 输入重采样并攒成 16k 定长帧', async () => {
  const env = installEnv({ audioWorklet: false, ctxSampleRate: 48000 })
  try {
    const capture = makeCapture(env)
    await capture.start()
    assert.equal(capture.mode, 'script-processor')
    assert.equal(env.procs.length, 1)
    const proc = env.procs[0]
    assert.ok(proc.onaudioprocess)
    // 48k 下 4096 样本 ≈ 85ms → 16k 约 1365 样本 → 攒出 1 帧 1024（64ms）
    proc.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.1) } })
    assert.equal(env.frames.length, 1)
    assert.equal(env.frames[0].length, 1024)
    // 再喂一帧，拼满下一帧
    proc.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.1) } })
    assert.ok(env.frames.length >= 2)
    await capture.stop()
    assert.equal(proc.onaudioprocess, null)
    assert.equal(proc.disconnected, true)
  } finally {
    env.restore()
  }
})

test('addModule 失败：回退 ScriptProcessor；若此时已被 stop 抢占则不得置 active', async () => {
  const env = installEnv({ addModule: async () => { throw new Error('addModule failed') } })
  try {
    const capture = makeCapture(env)
    await capture.start()
    assert.equal(capture.mode, 'script-processor')
    assert.equal(capture.active, true)
    await capture.stop()
  } finally {
    env.restore()
  }

  const d = deferred()
  const env2 = installEnv({ addModule: () => d.promise })
  try {
    const capture = makeCapture(env2)
    const p = capture.start()
    await waitFor(() => env2.addModuleCalls?.length === 1, 'addModule started')
    const stopP = capture.stop()
    d.resolve()
    await Promise.all([p, stopP])
    assert.equal(capture.active, false, '停止后迟到的 addModule 不得把采集置为 active')
    assert.equal(env2.procs.length, 0, '不得在已停止的启动上回退 ScriptProcessor')
    assert.equal(env2.streams[0].tracks[0].stopCalls, 1)
    assert.equal(env2.ctxs[0].closed, 1)
  } finally {
    env2.restore()
  }
})

test('授权挂起中被 stop：迟到流立即释放，不创建 AudioContext，不置 active', async () => {
  const d = deferred()
  const env = installEnv({ getUM: () => d.promise })
  try {
    const capture = makeCapture(env)
    const p = capture.start()
    const stopP = capture.stop()
    const stream = env.makeStream()
    d.resolve(stream)
    await Promise.all([p, stopP])
    assert.equal(capture.active, false)
    assert.equal(stream.tracks[0].stopCalls, 1, '迟到授权必须停止音轨')
    assert.equal(env.ctxs.length, 0, '被抢占后不得创建音频上下文')
  } finally {
    env.restore()
  }
})

test('resume 挂起中被 stop：释放流与上下文，不置 active', async () => {
  const d = deferred()
  const env = installEnv({ resume: () => d.promise })
  try {
    const capture = makeCapture(env)
    const p = capture.start()
    await waitFor(() => env.ctxs.length === 1, 'context created')
    const stopP = capture.stop()
    d.resolve()
    await Promise.all([p, stopP])
    assert.equal(capture.active, false)
    assert.equal(env.streams[0].tracks[0].stopCalls, 1)
    assert.equal(env.ctxs[0].closed, 1)
  } finally {
    env.restore()
  }
})

test('AudioContext 构造失败：start 拒绝并释放已取得的音轨', async () => {
  const env = installEnv({ failAudioCtx: true })
  try {
    const capture = makeCapture(env)
    await assert.rejects(() => capture.start(), /AudioContext construction failed/)
    assert.equal(capture.active, false)
    assert.equal(env.streams[0].tracks[0].stopCalls, 1)
  } finally {
    env.restore()
  }
})

test('设备音轨意外结束：通知 onDeviceEnded 并释放采集', async () => {
  const env = installEnv()
  try {
    const capture = makeCapture(env)
    await capture.start()
    const track = env.streams[0].tracks[0]
    track.onended()
    await waitFor(() => env.ended === 1 && capture.active === false, 'device ended cleanup')
    assert.equal(track.stopCalls, 1)
    assert.equal(env.ctxs[0].closed, 1)
    assert.equal(capture.mode, null)
  } finally {
    env.restore()
  }
})

test('stop 幂等；dispose 释放资源且之后 start 拒绝；stop 后迟到回调不产帧', async () => {
  const env = installEnv()
  try {
    const capture = makeCapture(env)
    await capture.start()
    const node = env.nodes[0]
    await capture.stop()
    await capture.stop()
    assert.equal(env.ctxs[0].closed, 1)
    node.port.onmessage?.({ data: new Float32Array(1024).fill(0.5) })
    assert.equal(env.frames.length, 0, '停止后迟到消息不得产出帧')
    await capture.start()
    assert.equal(capture.active, true)
    capture.dispose()
    assert.equal(capture.disposed, true)
    assert.equal(capture.active, false)
    assert.equal(env.streams[1].tracks[0].stopCalls, 1)
    assert.equal(env.ctxs[1].closed, 1)
    await assert.rejects(() => capture.start(), /disposed/)
  } finally {
    env.restore()
  }
})
