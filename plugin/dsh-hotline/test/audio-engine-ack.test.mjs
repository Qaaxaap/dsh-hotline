/**
 * audio-engine.ts 播放回执（PlayFrame.onEnded）行为测试。
 *
 * 覆盖：
 *  ① Web Audio 主路径：真实播完（onended）→ onEnded() 恰好一次；多句各自回调；
 *  ② 降级 <audio> 路径：自然播完 → onEnded() 成功一次；onerror / play() 拒绝 / 卡死兜底
 *     → onEnded(Error) 一次，且后续句继续播放；
 *  ③ 解码失败连带停掉已调度句 → 被停句按失败回调；
 *  ④ skip 与 close/dispose 不触发任何 onEnded（不误报成功也不误报失败）；
 *  ⑤ onEnded 抛错不影响播放推进与 onAllPlayed。
 *
 * 运行：node --test test/audio-engine-ack.test.mjs
 */
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { createAudioEngine } from '../src/audio-engine.ts'

/** 把已 settle 的 Promise 链（decode → 调度）推进到完成；不使用计时器。 */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const decodedBuffer = (duration = 1) => {
  const pcm = new Float32Array(10).fill(0.1)
  return { duration, sampleRate: 48000, getChannelData: () => pcm }
}

class FakeGain {
  constructor() {
    this.gain = {
      value: 1,
      setValueAtTime() {},
      exponentialRampToValueAtTime() {},
      setTargetAtTime() {},
      cancelScheduledValues() {},
    }
  }
  connect() {}
}

class FakeAnalyser {
  constructor() {
    this.fftSize = 8
    this.fill = 0
  }
  connect() {}
  getFloatTimeDomainData(a) {
    a.fill(this.fill)
  }
}

class FakeSrc {
  constructor(ctx) {
    this.context = ctx
    this.buffer = null
    this.onended = null
    this.startAt = null
    this.stopCalls = 0
    FakeSrc.instances.push(this)
  }
  connect() {}
  start(at) {
    this.startAt = at
  }
  stop() {
    this.stopCalls += 1
  }
  /** 模拟浏览器在播完时派发 ended（可重复调用以验证 onEnded 只回调一次）。 */
  end() {
    this.onended?.()
  }
}
FakeSrc.instances = []

class FakeCtx {
  constructor() {
    this.currentTime = 0
    this.sampleRate = 48000
    this.outputLatency = 0
    this.destination = {}
    this.state = 'running'
    this.resumeCalls = 0
    this.closeCalls = 0
    this.decodeCalls = 0
    this.listeners = new Map()
    this.decoder = null
    FakeCtx.instances.push(this)
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(fn)
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn)
  }
  listenerCount(type) {
    return this.listeners.get(type)?.size ?? 0
  }
  resume() {
    this.resumeCalls += 1
    return Promise.resolve()
  }
  close() {
    this.closeCalls += 1
    this.state = 'closed'
    return Promise.resolve()
  }
  createGain() {
    return new FakeGain()
  }
  createAnalyser() {
    return new FakeAnalyser()
  }
  createBufferSource() {
    return new FakeSrc(this)
  }
  decodeAudioData() {
    this.decodeCalls += 1
    return this.decoder ? this.decoder() : Promise.resolve(decodedBuffer(1))
  }
}
FakeCtx.instances = []

class FakeAudio {
  constructor() {
    this.paused = true
    this.src = ''
    this.duration = Number.NaN
    this.onended = null
    this.onerror = null
    this.onplaying = null
    this.playCalls = 0
    this.pauseCalls = 0
    this.playImpl = null
    FakeAudio.instances.push(this)
  }
  play() {
    this.playCalls += 1
    this.paused = false
    if (this.playImpl) return this.playImpl()
    return Promise.resolve()
  }
  pause() {
    this.pauseCalls += 1
    this.paused = true
  }
  /** 模拟自然播完。 */
  finish() {
    this.paused = true
    this.onended?.()
  }
  /** 模拟播放失败事件。 */
  fail() {
    this.paused = true
    this.onerror?.(new Error('media error'))
  }
}
FakeAudio.instances = []

/** 安装浏览器全局替身；AudioContext 传 null 模拟无 Web Audio（走 <audio> 降级）。 */
function installEnv({ AudioContext = null } = {}) {
  const prevWindow = globalThis.window
  const prevAudio = globalThis.Audio
  globalThis.window = AudioContext ? { AudioContext } : {}
  globalThis.Audio = FakeAudio
  return () => {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevAudio === undefined) delete globalThis.Audio
    else globalThis.Audio = prevAudio
  }
}

function resetFakes() {
  FakeCtx.instances.length = 0
  FakeSrc.instances.length = 0
  FakeAudio.instances.length = 0
}

let seq = 0
const frame = (text, onEnded, bytes = [1, 2, 3]) => {
  const f = { sessionId: 's1', seq: ++seq, text, audio: new Uint8Array(bytes), mime: 'audio/wav' }
  if (onEnded) f.onEnded = onEnded
  return f
}

test('Web Audio 主路径：真实播完 → onEnded() 恰好一次且无错误；多句各自回调', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const ended = []
    let allPlayed = 0
    const engine = createAudioEngine(
      () => {},
      undefined,
      undefined,
      () => {
        allPlayed += 1
      },
    )
    engine.push(frame('句一', (err) => ended.push({ text: '句一', err })))
    engine.push(frame('句二', (err) => ended.push({ text: '句二', err })))
    await flush()
    assert.equal(FakeSrc.instances.length, 2, '两句都应被解码并调度')
    assert.equal(ended.length, 0, '未播完前不得回调 onEnded')

    const [src1, src2] = FakeSrc.instances
    src1.end()
    assert.equal(ended.length, 1, '第一句播完应回调一次')
    assert.equal(ended[0].text, '句一')
    assert.equal(ended[0].err, undefined, '自然播完不得带错误')
    assert.equal(allPlayed, 0, '队列未播空不得 onAllPlayed')

    // 重复派发 ended 不得重复回调。
    src1.end()
    assert.equal(ended.length, 1, 'onEnded 每帧至多一次')

    src2.end()
    assert.equal(ended.length, 2)
    assert.equal(ended[1].text, '句二')
    assert.equal(ended[1].err, undefined)
    assert.equal(allPlayed, 1, '全队列播完仍应触发 onAllPlayed')

    engine.close()
  } finally {
    restore()
  }
})

test('降级 <audio> 路径：自然播完 → onEnded() 成功一次；onerror → onEnded(Error) 一次且后续句继续', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: null })
  try {
    const ended = []
    let allPlayed = 0
    const engine = createAudioEngine(
      () => {},
      undefined,
      undefined,
      () => {
        allPlayed += 1
      },
    )
    const audio = FakeAudio.instances[0]
    assert.ok(audio, '引擎构造时应预建降级 <audio>')

    engine.push(frame('成功句', (err) => ended.push({ text: '成功句', err })))
    engine.push(frame('失败句', (err) => ended.push({ text: '失败句', err })))
    engine.push(frame('后续句', (err) => ended.push({ text: '后续句', err })))
    await flush()
    assert.equal(audio.playCalls, 1, '首句应走 <audio>')

    audio.finish()
    assert.equal(ended.length, 1, '成功句应回调 onEnded 一次')
    assert.equal(ended[0].err, undefined, '自然播完无错误')
    assert.equal(allPlayed, 0)

    // 第二句：媒体 error 事件 → 按失败回调一次，并继续推进到第三句。
    assert.equal(audio.playCalls, 2, '失败后应继续播放下一句')
    audio.fail()
    assert.equal(ended.length, 2)
    assert.equal(ended[1].text, '失败句')
    assert.ok(ended[1].err instanceof Error, '播放失败应带 Error 回调')
    assert.equal(allPlayed, 0, '仍有后续句不得 onAllPlayed')

    // 第三句：正常播完。
    assert.equal(audio.playCalls, 3)
    audio.finish()
    assert.equal(ended.length, 3)
    assert.equal(ended[2].text, '后续句')
    assert.equal(ended[2].err, undefined)
    assert.equal(allPlayed, 1)

    engine.close()
  } finally {
    restore()
  }
})

test('降级 <audio>：play() 拒绝 → onEnded(Error) 一次，后续句继续', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: null })
  try {
    const ended = []
    const engine = createAudioEngine(() => {})
    const audio = FakeAudio.instances[0]
    let calls = 0
    audio.playImpl = () => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('NotAllowedError (stub)'))
      return Promise.resolve()
    }
    engine.push(frame('被拒句', (err) => ended.push({ text: '被拒句', err })))
    engine.push(frame('正常句', (err) => ended.push({ text: '正常句', err })))
    await flush()
    assert.equal(ended.length, 1, 'play() 拒绝应按失败回调一次')
    assert.equal(ended[0].text, '被拒句')
    assert.ok(ended[0].err instanceof Error)
    assert.equal(audio.playCalls, 2, '应继续播下一句')

    audio.finish()
    assert.equal(ended.length, 2)
    assert.equal(ended[1].text, '正常句')
    assert.equal(ended[1].err, undefined)
    engine.close()
  } finally {
    restore()
  }
})

test('降级 <audio> 卡死兜底：到期按失败回调 onEnded(Error) 一次并推进', async () => {
  resetFakes()
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const restore = installEnv({ AudioContext: null })
  try {
    const ended = []
    const logs = []
    let allPlayed = 0
    const engine = createAudioEngine(
      () => {},
      undefined,
      undefined,
      () => {
        allPlayed += 1
      },
      (event, fields) => logs.push({ event, fields }),
    )
    const audio = FakeAudio.instances[0]
    audio.duration = 0.05
    engine.push(frame('卡住句', (err) => ended.push({ text: '卡住句', err })))
    await flush()
    assert.equal(ended.length, 0)
    mock.timers.tick(3050)
    assert.equal(ended.length, 1, '卡死兜底应按失败回调一次')
    assert.equal(ended[0].text, '卡住句')
    assert.ok(ended[0].err instanceof Error, '卡死兜底应带 Error')
    assert.equal(allPlayed, 1, '卡死兜底仍应推进到队列播空')
    assert.ok(logs.some((l) => l.event === 'tts-fallback-stall'))
    engine.close()
  } finally {
    mock.timers.reset()
    restore()
  }
})

test('解码失败连带停掉已调度句 → 被停句按失败回调；失败句走降级后成功回调', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const ended = []
    const engine = createAudioEngine(() => {}, undefined, undefined, undefined, () => {})
    // 第一句解码成功并调度（push 内同步发起 decode，用默认 decoder）；随后替换 decoder 让第二句失败
    // → 第一句被 stop（按失败回调），第二句降级播完（成功回调）。
    engine.push(frame('已调度句', (err) => ended.push({ text: '已调度句', err })))
    const ctx = FakeCtx.instances[0]
    assert.ok(ctx, 'push 应创建 AudioContext')
    await flush()
    assert.equal(FakeSrc.instances.length, 1, '第一句应已调度')
    const src1 = FakeSrc.instances[0]
    let decodeCall = 0
    ctx.decoder = () => {
      decodeCall += 1
      return Promise.reject(new Error('decode failed (stub)'))
    }
    engine.push(frame('坏句', (err) => ended.push({ text: '坏句', err })))
    await flush()
    // 坏句 decode 失败 → catch 停掉 src1（按失败回调），然后坏句降级 <audio>。
    assert.equal(src1.stopCalls, 1, '解码失败应停掉已调度的旧源')
    assert.ok(
      ended.some((e) => e.text === '已调度句' && e.err instanceof Error),
      '被连带停掉的已调度句应按失败回调一次',
    )
    assert.equal(decodeCall, 1)
    assert.equal(FakeAudio.instances.length, 1)
    const audio = FakeAudio.instances[0]
    assert.equal(audio.playCalls, 1, '失败句应一次性降级到 <audio>')
    audio.finish()
    const bad = ended.find((e) => e.text === '坏句')
    assert.ok(bad, '失败句降级播完应回调 onEnded')
    assert.equal(bad.err, undefined, '降级后真实播完不应带错误')
    engine.close()
  } finally {
    restore()
  }
})

test('skip：在播句与未解码句都不触发 onEnded（不误报成功/失败）', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const ended = []
    let resolveDecode = null
    let decodeCalls = 0
    const engine = createAudioEngine(() => {})
    engine.push(frame('在播句', (err) => ended.push({ text: '在播句', err })))
    await flush()
    const ctx = FakeCtx.instances[0]
    assert.equal(FakeSrc.instances.length, 1)
    const src1 = FakeSrc.instances[0]

    // 第二句解码挂起，模拟未起播的待播帧。
    ctx.decoder = () =>
      new Promise((resolve) => {
        decodeCalls += 1
        resolveDecode = resolve
      })
    engine.push(frame('未解码句', (err) => ended.push({ text: '未解码句', err })))
    await flush()
    assert.equal(decodeCalls, 1)

    engine.skip()
    assert.equal(src1.onended, null, 'skip 应摘除在播源 onended')
    assert.equal(src1.stopCalls, 1)
    // 迟到的 decode 落地也不得起播，更不得触发 onEnded。
    resolveDecode(decodedBuffer(1))
    await flush()
    src1.end()
    assert.deepEqual(ended, [], 'skip 覆盖的帧不得触发 onEnded')
    assert.equal(FakeSrc.instances.length, 1, 'skip 后迟到 decode 不得创建新源')

    engine.close()
  } finally {
    restore()
  }
})

test('close/dispose：在播句与降级在播句都不触发 onEnded', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const ended = []
    const engine = createAudioEngine(() => {})
    engine.push(frame('在播句', (err) => ended.push({ text: '在播句', err })))
    await flush()
    const src = FakeSrc.instances[0]
    engine.close()
    src.end()
    assert.deepEqual(ended, [], 'close 后不得触发 onEnded（成功或失败都不行）')

    // 降级路径 close：<audio> 的 onended 已摘除，之后派发也不得回调。
    const restoreFallback = installEnv({ AudioContext: null })
    try {
      const ended2 = []
      const engine2 = createAudioEngine(() => {})
      const audio = FakeAudio.instances.at(-1)
      engine2.push(frame('降级在播', (err) => ended2.push({ text: '降级在播', err })))
      await flush()
      engine2.close()
      audio.finish()
      audio.fail()
      assert.deepEqual(ended2, [], 'close 覆盖的降级帧不得触发 onEnded')
    } finally {
      restoreFallback()
    }
  } finally {
    restore()
  }
})

test('onEnded 抛错不影响播放推进与 onAllPlayed', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    let allPlayed = 0
    const calls = []
    const engine = createAudioEngine(
      () => {},
      undefined,
      undefined,
      () => {
        allPlayed += 1
      },
    )
    engine.push(
      frame('抛错句', () => {
        calls.push('throw')
        throw new Error('callback boom (stub)')
      }),
    )
    engine.push(frame('后续句', (err) => calls.push(err ? 'err' : 'ok')))
    await flush()
    const [src1, src2] = FakeSrc.instances
    src1.end()
    assert.deepEqual(calls, ['throw'], '抛错不得阻断后续回调/推进')
    src2.end()
    assert.deepEqual(calls, ['throw', 'ok'])
    assert.equal(allPlayed, 1)
    engine.close()
  } finally {
    restore()
  }
})
