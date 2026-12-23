/**
 * audio-engine.ts 行为测试（从 client.tsx 拆出后的模块级回归）。
 *
 * 覆盖：
 *  ① Web Audio 主路径：push → warm/decode → 无缝调度、字幕推进、电平与回调、
 *    unduck 增益恢复、skip 停源清队列；
 *  ② decode 失败降级：首句一次性 <audio>、连续两次才粘滞、resetFallback 回到 Web Audio；
 *  ③ skip/close 竞态：在途 decode 完成后不得起播或复活；
 *  ④ AudioContext 挂起兜底：看门狗恢复、statechange 重新武装、stopResumeWatchdog 停止重试；
 *  ⑤ close 幂等：关闭上下文、摘 statechange 监听、停在播源、停看门狗，且之后不重建；
 *  ⑥ <audio> 卡死兜底：到期推进并经由注入的 log 上报 tts-fallback-stall。
 *
 * 运行：node --test test/audio-engine.test.mjs
 */
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { createAudioEngine } from '../src/audio-engine.ts'

/** 把已 settle 的 Promise 链（decode → 调度）推进到完成；不使用计时器。 */
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

const decodedBuffer = (duration = 1) => {
  const pcm = new Float32Array(10).fill(0.1)
  return { duration, sampleRate: 48000, getChannelData: () => pcm }
}

class FakeGain {
  constructor() {
    this.ops = []
    this.gain = {
      value: 1,
      setValueAtTime: (v, at) => this.ops.push({ op: 'setValueAtTime', v, at }),
      exponentialRampToValueAtTime: (v, at) => this.ops.push({ op: 'ramp', v, at }),
      setTargetAtTime: (v, at, tc) => this.ops.push({ op: 'target', v, at, tc }),
      cancelScheduledValues: (at) => this.ops.push({ op: 'cancel', at }),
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
  /** 模拟浏览器在播完时派发 ended。 */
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
    this.state = FakeCtx.defaultState
    this.resumeCalls = 0
    this.closeCalls = 0
    this.decodeCalls = 0
    this.listeners = new Map()
    this.decoder = FakeCtx.defaultDecoder
    this.resumeBehavior = FakeCtx.defaultResumeBehavior
    this.gain = null
    this.analyser = null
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
  /** 模拟浏览器在挂起/恢复时派发 statechange。 */
  setState(next) {
    this.state = next
    for (const fn of this.listeners.get('statechange') ?? []) fn()
  }
  resume() {
    this.resumeCalls += 1
    this.resumeBehavior?.(this)
    return Promise.resolve()
  }
  close() {
    this.closeCalls += 1
    this.state = 'closed'
    return Promise.resolve()
  }
  createGain() {
    this.gain = new FakeGain()
    return this.gain
  }
  createAnalyser() {
    this.analyser = new FakeAnalyser()
    return this.analyser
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
FakeCtx.defaultDecoder = null
FakeCtx.defaultResumeBehavior = null
FakeCtx.defaultState = 'running'

/** 降级路径的 <audio> 元素桩（浏览器全局 Audio 的替身）。 */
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
    FakeAudio.instances.push(this)
  }
  play() {
    this.playCalls += 1
    this.paused = false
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
  FakeCtx.defaultDecoder = null
  FakeCtx.defaultResumeBehavior = null
  FakeCtx.defaultState = 'running'
}

let seq = 0
const frame = (text, bytes = [1, 2, 3]) => ({
  sessionId: 's1',
  seq: ++seq,
  text,
  audio: new Uint8Array(bytes),
  mime: 'audio/wav',
})

test('Web Audio 主路径：push 解码调度、字幕推进、电平/回调、unduck 与 skip', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const patches = []
    const played = []
    const refs = []
    let allPlayed = 0
    const engine = createAudioEngine(
      (patch) => patches.push(patch),
      () => played.push(1),
      (pcm, rate, wallMs) => refs.push({ pcm, rate, wallMs }),
      () => {
        allPlayed += 1
      },
    )

    engine.push(frame('第一句'))
    await flush()
    assert.equal(FakeCtx.instances.length, 1, 'push 应创建 AudioContext')
    const ctx = FakeCtx.instances[0]
    assert.equal(ctx.listenerCount('statechange'), 1, 'warm 后应注册 statechange 监听')
    assert.equal(FakeSrc.instances.length, 1, '首句应被解码并调度')
    const src1 = FakeSrc.instances[0]
    assert.ok(src1.buffer, '调度前应解码出 AudioBuffer')
    assert.ok(Math.abs(src1.startAt - 0.02) < 1e-9, `首句起播应约在 now+20ms，实际 ${src1.startAt}`)
    assert.deepEqual(patches[0], { playing: true, playingCaption: '第一句', ttsNotice: null })
    assert.equal(played.length, 1, '真实起播埋点应触发一次')
    assert.equal(refs.length, 1, 'AEC 参考回调应触发一次')
    assert.equal(refs[0].rate, 48000)
    assert.ok(refs[0].pcm instanceof Float32Array)
    assert.ok(typeof refs[0].wallMs === 'number' && Number.isFinite(refs[0].wallMs))

    // 电平：analyser 输出 0.1 → RMS 0.1 / 0.2 = 0.5
    ctx.analyser.fill = 0.1
    assert.ok(Math.abs(engine.level() - 0.5) < 1e-6, `level 应为 0.5，实际 ${engine.level()}`)

    // unduck：增益目标回到 1，恢复斜坡 35ms
    engine.unduck()
    assert.ok(
      ctx.gain.ops.some((o) => o.op === 'target' && o.v === 1 && o.tc === 0.035),
      'unduck 应把增益目标恢复为 1（35ms 斜坡）',
    )

    // 第二句无缝接在第一句结束时刻（0.02 + 1s 时长）
    engine.push(frame('第二句'))
    await flush()
    assert.equal(FakeSrc.instances.length, 2)
    const src2 = FakeSrc.instances[1]
    assert.ok(Math.abs(src2.startAt - 1.02) < 1e-9, `第二句应接在 1.02s，实际 ${src2.startAt}`)

    // 第一句播完：字幕切到第二句，playing 保持 true
    src1.end()
    assert.equal(patches.at(-1).playingCaption, '第二句')
    assert.equal(patches.at(-1).playing, undefined, '多句连播中第一句结束不应清 playing')
    assert.equal(allPlayed, 0, '队列未播空不得回调 onAllPlayed')

    // 第二句播完：全队列播空
    src2.end()
    assert.deepEqual(patches.at(-1), { playing: false, playingCaption: null })
    assert.equal(allPlayed, 1)

    // skip：停在播源、清队列、回写未播放
    engine.push(frame('第三句'))
    await flush()
    const src3 = FakeSrc.instances[2]
    engine.skip()
    assert.equal(src3.onended, null, 'skip 应摘除在播源的 onended')
    assert.equal(src3.stopCalls, 1, 'skip 应停止在播源')
    assert.deepEqual(patches.at(-1), { playing: false, playingCaption: null })
    src3.end()
    assert.equal(allPlayed, 1, '被 skip 的源不得再触发 onAllPlayed')

    engine.close()
    assert.equal(ctx.closeCalls, 1)
    assert.equal(ctx.listenerCount('statechange'), 0)
  } finally {
    restore()
  }
})

test('decode 失败降级：首句一次性 <audio>、连续两次粘滞、resetFallback 回到 Web Audio', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const patches = []
    let allPlayed = 0
    let rejectDecode = true
    FakeCtx.defaultDecoder = () => {
      if (rejectDecode) return Promise.reject(new Error('decode failed'))
      return Promise.resolve(decodedBuffer(1))
    }
    const engine = createAudioEngine(
      (patch) => patches.push(patch),
      undefined,
      undefined,
      () => {
        allPlayed += 1
      },
    )

    // ① 首句解码失败：仅本句降级到 <audio>，不粘滞
    engine.push(frame('坏一'))
    await flush()
    assert.equal(FakeCtx.instances.length, 1)
    const ctx = FakeCtx.instances[0]
    assert.equal(FakeAudio.instances.length, 1)
    const audio = FakeAudio.instances[0]
    assert.equal(audio.playCalls, 1, '首句失败应一次性降级到 <audio>')
    assert.ok(audio.src.startsWith('blob:'), '<audio> 应指向新创建的 ObjectURL')
    assert.equal(FakeSrc.instances.length, 0, '解码失败不得创建 Web Audio 源')
    assert.equal(patches.at(-1).playing, true)
    audio.finish()
    assert.equal(allPlayed, 1)
    assert.deepEqual(patches.at(-1), { playing: false, playingCaption: null })

    // ② 第二句再次失败：连续 2 次才粘滞 fallback
    assert.equal(ctx.decodeCalls, 1)
    engine.push(frame('坏二'))
    await flush()
    assert.equal(ctx.decodeCalls, 2, '未粘滞前仍应尝试 Web Audio 解码')
    assert.equal(audio.playCalls, 2, '第二次失败后仍走 <audio>')
    audio.finish()
    assert.equal(allPlayed, 2)

    // ③ 已粘滞：第三句不再尝试 decode，直接走 <audio>
    engine.push(frame('坏三'))
    await flush()
    assert.equal(ctx.decodeCalls, 2, '粘滞后不得再尝试 Web Audio 解码')
    assert.equal(audio.playCalls, 3)
    audio.finish()
    assert.equal(allPlayed, 3)

    // ④ resetFallback：失败计数与粘滞复位，下一句回到 Web Audio 路径
    engine.resetFallback()
    rejectDecode = false
    engine.push(frame('好四'))
    await flush()
    assert.equal(ctx.decodeCalls, 3, 'resetFallback 后应重新尝试 Web Audio 解码')
    assert.equal(FakeSrc.instances.length, 1, '解码成功后应走 Web Audio 源')
    assert.equal(FakeAudio.instances[0].playCalls, 3, '复位后不得再落到 <audio>')
    assert.equal(patches.at(-1).playing, true)

    engine.skip()
    engine.close()
  } finally {
    restore()
  }
})

test('skip/close 竞态：在途 decode 完成后不得起播或复活', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const patches = []
    let resolveDecode = null
    FakeCtx.defaultDecoder = () =>
      new Promise((resolve) => {
        resolveDecode = resolve
      })
    const engine = createAudioEngine((patch) => patches.push(patch))

    engine.push(frame('在途一'))
    await flush()
    assert.equal(FakeSrc.instances.length, 0, 'decode 未完成前不应调度源')
    engine.skip()
    resolveDecode(decodedBuffer(1))
    await flush()
    assert.equal(FakeSrc.instances.length, 0, 'skip 后迟到的 decode 不得起播')
    assert.deepEqual(patches.at(-1), { playing: false, playingCaption: null })

    // decode 在途时 close：迟到结果同样不得复活
    engine.push(frame('在途二'))
    await flush()
    const patchCount = patches.length
    engine.close()
    resolveDecode(decodedBuffer(1))
    await flush()
    assert.equal(FakeSrc.instances.length, 0, 'close 后迟到的 decode 不得起播')
    assert.equal(patches.length, patchCount, 'close 后不得再写 UI 状态')
  } finally {
    restore()
  }
})

test('AudioContext 挂起兜底：看门狗恢复、statechange 重新武装、stopResumeWatchdog 停止重试', async () => {
  resetFakes()
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    FakeCtx.defaultState = 'suspended'
    // 起始挂起：第一次 resume 不生效，看门狗第二次调用才拉回 running
    FakeCtx.defaultResumeBehavior = (ctx) => {
      if (ctx.resumeCalls >= 2) ctx.state = 'running'
    }
    const patches = []
    const engine = createAudioEngine((patch) => patches.push(patch))

    engine.push(frame('尾句'))
    await flush()
    const ctx = FakeCtx.instances[0]
    assert.equal(ctx.state, 'suspended')
    assert.equal(ctx.resumeCalls, 1, 'warm 时应先尝试一次 resume')
    assert.equal(FakeSrc.instances.length, 1)
    assert.equal(patches.at(-1).playing, true)

    // 无新帧时看门狗每 200ms 重试；第二次 resume 生效后自动停表
    mock.timers.tick(200)
    assert.equal(ctx.resumeCalls, 2, '看门狗应重试 resume')
    mock.timers.tick(200)
    assert.equal(ctx.state, 'running')
    mock.timers.tick(1000)
    assert.equal(ctx.resumeCalls, 2, '恢复 running 后看门狗应自行停止')

    // 调度完成后才被挂起：statechange 重新武装看门狗
    FakeCtx.defaultResumeBehavior = () => {}
    ctx.resumeBehavior = () => {}
    ctx.setState('suspended')
    const before = ctx.resumeCalls
    mock.timers.tick(200)
    assert.equal(ctx.resumeCalls, before + 1, 'statechange 挂起应重新武装看门狗')

    // stopResumeWatchdog：skip/dispose 后不得继续 retry
    const beforeStop = ctx.resumeCalls
    engine.stopResumeWatchdog()
    mock.timers.tick(1000)
    assert.equal(ctx.resumeCalls, beforeStop, 'stopResumeWatchdog 后不得再 resume')

    // recoverIfSuspended：页面恢复可见时主动恢复并重新武装（仍挂起时）
    engine.recoverIfSuspended()
    const afterRecover = ctx.resumeCalls
    assert.equal(afterRecover, beforeStop + 1, 'recoverIfSuspended 应主动 resume')
    mock.timers.tick(200)
    assert.equal(ctx.resumeCalls, afterRecover + 1, 'recoverIfSuspended 应重新武装看门狗')

    engine.close()
  } finally {
    mock.timers.reset()
    restore()
  }
})

test('close 幂等释放：关闭上下文、摘监听、停源停表，之后不再重建', async () => {
  resetFakes()
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    FakeCtx.defaultState = 'suspended'
    FakeCtx.defaultResumeBehavior = null // 保持 suspended，确保看门狗真的被武装
    const patches = []
    const engine = createAudioEngine((patch) => patches.push(patch))
    engine.push(frame('待播'))
    await flush()
    const ctx = FakeCtx.instances[0]
    const src = FakeSrc.instances[0]
    assert.equal(ctx.state, 'suspended')
    assert.equal(ctx.listenerCount('statechange'), 1)
    assert.equal(ctx.resumeCalls, 1)
    const resumeBefore = ctx.resumeCalls

    engine.close()
    assert.equal(ctx.closeCalls, 1, 'close 应关闭 AudioContext')
    assert.equal(ctx.listenerCount('statechange'), 0, 'close 应摘除 statechange 监听')
    assert.equal(src.stopCalls, 1, 'close 应停止在播源')
    assert.equal(src.onended, null, 'close 应摘除在播源 onended')
    mock.timers.tick(1000)
    assert.equal(ctx.resumeCalls, resumeBefore, 'close 后看门狗不得再 resume')

    // 幂等：重复 close 不重复释放
    engine.close()
    assert.equal(ctx.closeCalls, 1, '重复 close 不得再次关闭上下文')

    // 关闭后任何入口都不得重建上下文或重新播放
    const patchCount = patches.length
    engine.push(frame('迟到'))
    engine.warm()
    engine.recoverIfSuspended()
    await flush()
    assert.equal(FakeCtx.instances.length, 1, 'close 后不得重建 AudioContext')
    assert.equal(FakeSrc.instances.length, 1, 'close 后 push 不得创建音频源')
    assert.equal(patches.length, patchCount, 'close 后不得再写 UI 状态')
  } finally {
    mock.timers.reset()
    restore()
  }
})

test('<audio> 卡死兜底：到期推进并经注入 log 上报 tts-fallback-stall', async () => {
  resetFakes()
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const restore = installEnv({ AudioContext: null })
  try {
    const patches = []
    const logs = []
    let allPlayed = 0
    const engine = createAudioEngine(
      (patch) => patches.push(patch),
      undefined,
      undefined,
      () => {
        allPlayed += 1
      },
      (event, fields) => logs.push({ event, fields }),
    )
    const audio = FakeAudio.instances[0]
    assert.ok(audio, '引擎构造时应预建降级 <audio> 元素')
    audio.duration = 0.05

    engine.push(frame('卡住句'))
    await flush()
    assert.equal(audio.playCalls, 1)
    assert.equal(patches.at(-1).playing, true)
    assert.equal(allPlayed, 0)

    // 兜底等待 = 时长 0.05s + 3s 宽限 = 3050ms
    mock.timers.tick(3049)
    assert.equal(logs.length, 0, '宽限未到不得提前推进')
    assert.equal(allPlayed, 0)

    mock.timers.tick(1)
    assert.deepEqual(logs, [{ event: 'tts-fallback-stall', fields: { dur: 0.05, waitMs: 3050 } }])
    assert.equal(audio.pauseCalls, 1, '卡死兜底应先暂停卡住的媒体元素')
    assert.equal(allPlayed, 1, '卡死兜底应推进到队列播空')
    assert.deepEqual(patches.at(-1), { playing: false, playingCaption: null })

    engine.close()
  } finally {
    mock.timers.reset()
    restore()
  }
})

test('skipPlayback：只取消指定 utterance（playbackId），正在播放的其它 utterance 继续并回收调度基准', async () => {
  resetFakes()
  const restore = installEnv({ AudioContext: FakeCtx })
  try {
    const patches = []
    let allPlayed = 0
    const engine = createAudioEngine(
      (patch) => patches.push(patch),
      undefined,
      undefined,
      () => {
        allPlayed += 1
      },
    )
    const pf = (text, playbackId) => ({ ...frame(text), playbackId })

    // A 与 B 同时排队并调度：A 在播（0.02s），B 接在 1.02s
    engine.push(pf('A', 'pb-a'))
    engine.push(pf('B', 'pb-b'))
    await flush()
    assert.equal(FakeSrc.instances.length, 2)
    const [srcA, srcB] = FakeSrc.instances

    // 只取消 B：B 被停且不触发 onEnded，A 继续播放
    engine.skipPlayback('pb-b')
    assert.equal(srcB.stopCalls, 1)
    assert.equal(srcB.onended, null)
    assert.equal(srcA.stopCalls, 0, '其它 utterance 不得被停')
    assert.equal(allPlayed, 0, 'A 未播完不得触发 onAllPlayed')
    assert.equal(patches.at(-1).playing, true)
    assert.equal(patches.at(-1).playingCaption, 'A')

    // 新帧按“剩余的 A 结束时刻”续排，而不是已取消 B 的 2.02s
    engine.push(pf('C', 'pb-c'))
    await flush()
    assert.equal(FakeSrc.instances.length, 3)
    const srcC = FakeSrc.instances[2]
    assert.ok(Math.abs(srcC.startAt - 1.02) < 1e-9, `C 应接在 A 结束 1.02s，实际 ${srcC.startAt}`)

    srcA.end()
    assert.equal(patches.at(-1).playingCaption, 'C')
    assert.equal(allPlayed, 0)
    srcC.end()
    assert.deepEqual(patches.at(-1), { playing: false, playingCaption: null })
    assert.equal(allPlayed, 1)

    // 待播阶段的取消：还没解码的 B2 直接移除，不产生源
    engine.push(pf('D', 'pb-d'))
    await flush()
    const before = FakeSrc.instances.length
    engine.push(pf('B2', 'pb-b2'))
    engine.skipPlayback('pb-b2')
    await flush()
    assert.equal(FakeSrc.instances.length, before, '待播 B2 被取消后不得再调度')
    FakeSrc.instances.at(-1).end()
    assert.equal(allPlayed, 2)
    engine.close()
  } finally {
    restore()
  }
})
