/**
 * 音频引擎生命周期回归：插件卸载/热重载（bus.dispose）必须释放 AudioContext。
 *
 * 旧实现：createAudioEngine 的 ctx 从未 close()，statechange 监听是匿名函数无法摘除，
 * 看门狗也只在 skip 时停——每次热重载/重建 bus 都泄漏一个未关闭的 AudioContext 与监听闭包。
 *
 * 本测试注入假 AudioContext，经真 client bundle 的 createVoiceBus 驱动：
 *  ① 正常播放后 dispose → ctx.close() 被调用、statechange 监听摘除、在播源停止；
 *  ② dispose 后看门狗不再 resume（计时器已清）、warmAudio/推帧不得重建上下文；
 *  ③ dispose 幂等：重复调用只 close 一次。
 *
 * 运行：node --test test/audio-engine-dispose.test.mjs
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { voiceClient } from './helpers/voice-client.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class FakeGain {
  constructor() {
    this.gain = { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} }
  }
  connect() {}
}
class FakeAnalyser {
  constructor() {
    this.fftSize = 8
  }
  connect() {}
  getFloatTimeDomainData(a) {
    a.fill(0)
  }
}
class FakeSrc {
  constructor(ctx) {
    this.context = ctx
    this.buffer = null
    this.onended = null
    this.stopCalls = 0
    FakeSrc.instances.push(this)
  }
  connect() {}
  start() {}
  stop() {
    this.stopCalls += 1
  }
}
FakeSrc.instances = []

class FakeCtx {
  constructor() {
    this.currentTime = 0
    this.sampleRate = 48000
    this.outputLatency = 0
    this.destination = {}
    // 起始 suspended 且 resume 不改变状态：确保看门狗真的被武装，dispose 必须停掉它。
    this.state = 'suspended'
    this.resumeCalls = 0
    this.closeCalls = 0
    this.listeners = new Map()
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
    return Promise.resolve({ duration: 1, sampleRate: 48000, getChannelData: () => new Float32Array(10) })
  }
}
FakeCtx.instances = []

function wavBase64() {
  const sr = 24000
  const n = sr
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n * 2, 4)
  b.write('WAVE', 8)
  b.write('fmt ', 12)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(sr, 24)
  b.writeUInt32LE(sr * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(n * 2, 40)
  return b.toString('base64')
}

test('bus.dispose() 关闭 AudioContext、摘除 statechange 监听、停在播源并清看门狗', async () => {
  const c = await voiceClient()
  try {
    globalThis.window.AudioContext = FakeCtx
    globalThis.AudioContext = FakeCtx

    c.bus.setUi({ boot: { ...c.bus.ui.boot, readAloud: 'always' } })
    c.bus.setFocusedSession('A', 'tab')
    c.emit('focus', { sessionId: 'A', tabId: 'tab' })
    c.emit('turn', { sessionId: 'A', state: 'agent-speaking', turn: 1 })

    const wav = wavBase64()
    c.emit('audio', { sessionId: 'A', sentenceId: 0, chunkId: 0, final: false, audio: wav, mime: 'audio/wav' })
    c.emit('audio', { sessionId: 'A', sentenceId: 0, chunkId: 1, final: true, audio: '', text: 'S0', mime: 'audio/wav' })

    // 等解码 + 调度 + 看门狗武装
    await sleep(120)
    const ctx = FakeCtx.instances[0]
    assert.ok(ctx, '未创建 AudioContext（假上下文未生效）')
    assert.equal(FakeCtx.instances.length, 1)
    assert.equal(ctx.listenerCount('statechange'), 1, 'warm 后应注册 statechange 监听')
    assert.ok(FakeSrc.instances.length > 0, '音频源未创建')
    assert.equal(c.bus.ui.playing, true, '前提不成立：音频未进入播放态')

    c.bus.dispose()
    await sleep(60)
    assert.equal(ctx.closeCalls, 1, 'dispose 必须 close AudioContext（防热重载泄漏）')
    assert.equal(ctx.listenerCount('statechange'), 0, 'dispose 必须摘除 statechange 监听（匿名监听无法移除是旧实现的泄漏）')
    assert.ok(FakeSrc.instances.every((s) => s.stopCalls > 0), 'dispose 必须停止在播音频源')
    assert.equal(c.bus.ui.playing, false, 'dispose 后 UI 不得仍显示播放中')

    // 看门狗计时器已清：再等超过一个 watchdog 周期（200ms）不得再 resume。
    const resumeAfterDispose = ctx.resumeCalls
    await sleep(350)
    assert.equal(ctx.resumeCalls, resumeAfterDispose, 'dispose 后看门狗仍在 resume（计时器未清理）')

    // dispose 后不得重建音频上下文（warmAudio 是 apply 级 pointerdown/keydown 监听会调用的路径）。
    c.bus.warmAudio()
    await sleep(20)
    assert.equal(FakeCtx.instances.length, 1, 'dispose 后 warmAudio 不得重建 AudioContext')

    // 幂等：重复 dispose 不得再次 close 或抛错。
    c.bus.dispose()
    assert.equal(ctx.closeCalls, 1, '重复 dispose 不得重复 close')
  } finally {
    try {
      c.bus.dispose()
    } catch {
      // ignore
    }
    c.close()
  }
})
