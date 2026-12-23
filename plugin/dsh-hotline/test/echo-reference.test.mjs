/**
 * 回声参考/AEC 抽取模块（echo-reference）行为测试：原生 AEC 旁路、参考池对齐/滚动、
 * 回声门控与双讲冻结、尾音宽限、预录环与打断抢救种子。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEchoReference } from '../src/echo-reference.ts'

const SR = 16000
const frameOf = (value, n = 1024) => new Float32Array(n).fill(value)
const ramp = (n, start = 0) => Float32Array.from({ length: n }, (_, i) => (start + i) / 100000)

function fakeAec(impl) {
  const calls = []
  let frozen = []
  return {
    calls,
    frozen,
    process(mic, ref) {
      calls.push({ mic: mic.slice(), ref: ref.slice() })
      return impl ? impl(mic, ref) : mic.slice()
    },
    setFrozen(f) {
      frozen.push(f)
    },
  }
}

test('参考池：pushRef 按墙钟取窗；未激活/越界返回零；间隔 >250ms 重置新回合', () => {
  const ref = createEchoReference({ sampleRate: SR })
  assert.deepEqual([...ref.windowAt(1000, 4)], [0, 0, 0, 0], '未推参考返回零')
  const pcm = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8])
  ref.pushRef(pcm, SR, 1000)
  assert.deepEqual([...ref.windowAt(1000, 4)], [1, 2, 3, 4])
  assert.deepEqual([...ref.windowAt(1000 + 2 * (1000 / SR), 4)], [3, 4, 5, 6])
  assert.deepEqual([...ref.windowAt(900, 4)], [0, 0, 0, 0], '早于参考起点返回零')
  // 48k 源重采样到 16k：长度约 1/3
  const high = Float32Array.from({ length: 48 }, (_, i) => Math.sin(i / 4))
  ref.resetReference()
  ref.pushRef(high, 48000, 5000)
  assert.ok(ref.windowAt(5000, 8).some((v) => v !== 0), '重采样后仍可取窗')
  // 间隔 > roundGapMs：清空旧回合，从新起点取窗
  ref.pushRef(Float32Array.from([9, 9, 9, 9]), SR, 8000)
  assert.deepEqual([...ref.windowAt(8000, 4)], [9, 9, 9, 9])
  assert.deepEqual([...ref.windowAt(5000, 4)], [0, 0, 0, 0], '旧回合参考已清空')
})

test('参考池滚动：超过上限时推进起点并可继续取窗', () => {
  const ref = createEchoReference({ sampleRate: SR, refCacheSeconds: 0.05 })
  const first = Float32Array.from({ length: 1600 }, (_, i) => i + 1)
  ref.pushRef(first, SR, 1000) // 100ms，超过 0.1s? 保留最近 1600 与上限相等
  // 再推 100ms：旧块被裁掉，起点推进到 1100（上限 50ms，旧块整块移除）
  const second = Float32Array.from({ length: 1600 }, () => 77)
  ref.pushRef(second, SR, 1100)
  assert.deepEqual([...ref.windowAt(1100, 4)], [77, 77, 77, 77])
  assert.deepEqual([...ref.windowAt(1000, 4)], [0, 0, 0, 0], '已滚动掉的旧参考不得再取到')
})

test('窗口/尾部：pushRef 前的参考按零处理；windowAt 长度精确', () => {
  const ref = createEchoReference({ sampleRate: SR })
  assert.equal(ref.windowAt(0, 64).length, 64)
  ref.pushRef(Float32Array.from({ length: 100 }, (_, i) => i), SR, 100)
  const w = ref.windowAt(100, 64)
  assert.equal(w.length, 64)
  assert.deepEqual([...w.subarray(0, 4)], [0, 1, 2, 3])
})

test('原生 AEC 生效：旁路自研 NLMS；关闭后重新走自研', () => {
  const aec = fakeAec((mic) => mic.map((v) => v * 0.1))
  const ref = createEchoReference({ sampleRate: SR, aecInstance: aec })
  ref.setNativeAec(true)
  assert.equal(ref.nativeAec, true)
  const mic = frameOf(0.5, 64)
  const out = ref.process(mic, { refTimeMs: 0, wallTimeMs: 0 })
  assert.equal(aec.calls.length, 0, '原生 AEC 生效时不得调用自研 NLMS')
  assert.deepEqual([...out], [...mic], '旁路时输出原始麦克风（仅清理非有限值）')
  ref.setNativeAec(false)
  const out2 = ref.process(mic, { refTimeMs: 0, wallTimeMs: 0 })
  assert.equal(aec.calls.length, 1)
  assert.ok(Math.abs(out2[0] - 0.05) < 1e-6)
})

test('NLMS 参考对齐：process 把该时刻参考窗喂给 AEC', () => {
  const aec = fakeAec((mic, refPcm) => {
    const out = mic.slice()
    for (let i = 0; i < out.length; i++) out[i] -= refPcm[i]
    return out
  })
  const ref = createEchoReference({ sampleRate: SR, aecInstance: aec })
  const pcm = Float32Array.from({ length: 128 }, (_, i) => i / 128)
  ref.pushRef(pcm, SR, 1000)
  ref.setPlaying(true)
  const mic = new Float32Array(64)
  const out = ref.process(mic, { refTimeMs: 1000, wallTimeMs: 1000 })
  assert.equal(aec.calls.length, 1)
  assert.deepEqual([...aec.calls[0].ref], [...pcm.subarray(0, 64)])
  assert.ok(Math.abs(out[10] - -pcm[10]) < 1e-6, '输出应为 mic - ref')
})

test('回声门控与双讲冻结：稳定回声期 aboveEchoFloor=false；人声峰值高于地板后放行并冻结', () => {
  const aec = fakeAec()
  const ref = createEchoReference({ sampleRate: SR, aecInstance: aec, echoGateDb: 6 })
  ref.setPlaying(true)
  // 稳定回声：每帧 0.1 → 地板/峰值均 0.1
  ref.process(frameOf(0.1, 1024), { refTimeMs: 0, wallTimeMs: 1000 })
  assert.equal(ref.aboveEchoFloor(6), false, '峰值未高于地板门限不得判定打断')
  // 用户开口：残差 0.5 → 峰值 0.5，地板因双讲冻结保持 0.1
  ref.process(frameOf(0.5, 1024), { refTimeMs: 0, wallTimeMs: 1064 })
  assert.equal(ref.aboveEchoFloor(6), true, '峰值高于地板 6dB 应放行')
  assert.equal(aec.frozen.at(-1), true, '双讲帧应冻结 NLMS 权重')
  assert.equal(ref.echoLevels().floorRms <= ref.echoLevels().peakRms, true)
})

test('无地板（刚开播）保守拒绝打断；非有限帧不污染地板并自愈', () => {
  const aec = fakeAec((mic) => mic.slice())
  const ref = createEchoReference({ sampleRate: SR, aecInstance: aec })
  ref.setPlaying(true)
  assert.equal(ref.aboveEchoFloor(6), false, '地板为 0 时拒绝打断')
  const bad = new Float32Array(64)
  bad[0] = NaN
  bad[1] = Infinity
  const out = ref.process(bad, { refTimeMs: 0, wallTimeMs: 1000 })
  assert.equal(Number.isFinite(out[0]) && out[0] === 0, true, '非有限样本清理为 0')
  assert.equal(Number.isFinite(ref.echoLevels().floorRms), true)
  ref.process(frameOf(0.1, 1024), { refTimeMs: 0, wallTimeMs: 1064 })
  assert.ok(ref.echoLevels().floorRms > 0)
})

test('尾音宽限：自然停播后 400ms 内 isPlaying=true，hardStop 立即清除', () => {
  let wall = 5000
  const ref = createEchoReference({ sampleRate: SR, wallNow: () => wall, refNow: () => wall })
  ref.setPlaying(true)
  assert.equal(ref.isPlaying(), true)
  wall = 5100
  ref.setPlaying(false)
  assert.equal(ref.isPlayingRaw(), false)
  assert.equal(ref.isPlaying(), true, '尾音宽限内仍视为播放中')
  wall = 5600
  assert.equal(ref.isPlaying(), false, '超过尾音宽限应结束')
  // hardStop 清尾音
  wall = 6000
  ref.setPlaying(true)
  wall = 6100
  ref.hardStop()
  assert.equal(ref.isPlaying(), false)
  assert.equal(ref.playingTailUntil(), 0)
})

test('预录环/抢救种子：按裸播放起点锁定、按种子墙钟切片；门控否决作废种子', () => {
  let wall = 1000
  const ref = createEchoReference({ sampleRate: SR, wallNow: () => wall, refNow: () => wall, aecInstance: fakeAec() })
  ref.setPlaying(true)
  // 10 帧 × 64ms；第一帧触发上升沿（清环）并设置 rawPlayingSinceWall=1000，环内从第二帧开始共 9 帧。
  for (let i = 0; i < 10; i++) {
    wall = 1000 + i * 64
    ref.process(new Float32Array(1024).fill(0.01), { refTimeMs: wall, wallTimeMs: wall })
  }
  assert.equal(ref.preRollState().frames, 9)
  // 种子 = 请求体起点 1500 - 250 = 1250；第 3 帧 (1192..1256) 是第一个结束 > 1250 的帧
  const seg = ref.deliverIsSpeech(true, 1500, () => ref.takeSalvage())
  assert.ok(seg, '应取得抢救段')
  assert.equal(seg.chunks.length, 7)
  assert.ok(Math.abs(seg.durationMs - 7 * 64) < 1e-6)
  // 取走后清环
  assert.equal(ref.preRollState().frames, 0)

  // 门控否决：handler 内 aboveEchoFloor=false → 种子作废 → 从环首取整环
  const ref2 = createEchoReference({ sampleRate: SR, wallNow: () => wall, refNow: () => wall, aecInstance: fakeAec() })
  wall = 2000
  ref2.setPlaying(true)
  for (let i = 0; i < 10; i++) {
    wall = 2000 + i * 64
    ref2.process(new Float32Array(1024).fill(0.01), { refTimeMs: wall, wallTimeMs: wall })
  }
  const seg2 = ref2.deliverIsSpeech(true, 2500, () => {
    assert.equal(ref2.aboveEchoFloor(6), false, '无地板应拒绝')
    return ref2.takeSalvage()
  })
  // 首帧在上升沿被清环（新回合从下一帧开始），环内共 9 帧；种子作废后从环首取整环。
  assert.equal(seg2.chunks.length, 9, '门控否决后种子作废，应从环首取整环')
  ref2.deliverIsSpeech(true, 2600, () => ref2.takeSalvage())
  assert.equal(ref2.takeSalvage(), null, '取走后再次取应为空')
})

test('跨句守卫与开关：非裸播放时不得锁种子；bargeInSalvage=false/isHolding=true 不积累预录环', () => {
  let wall = 3000
  const ref = createEchoReference({ sampleRate: SR, wallNow: () => wall, refNow: () => wall, aecInstance: fakeAec() })
  // 从未播放：deliverIsSpeech(true, ...) 不锁种子，无环
  ref.deliverIsSpeech(true, 3000, () => {})
  assert.equal(ref.takeSalvage(), null)

  // 尾音窗口内（raw=false）也不锁种子、不积累
  ref.setPlaying(true)
  wall = 3064
  ref.process(new Float32Array(1024).fill(0.01), { refTimeMs: wall, wallTimeMs: wall })
  ref.notePlaybackEnd() // raw=false，进入尾音
  wall = 3100
  ref.process(new Float32Array(1024).fill(0.01), { refTimeMs: wall, wallTimeMs: wall })
  assert.equal(ref.preRollState().frames, 0, '尾音窗口内不得积累预录环')
  const out = ref.deliverIsSpeech(true, 3200, () => ref.takeSalvage())
  assert.equal(out, null, '跨句/尾音检测不得取出抢救段')

  // 关闭抢救
  let wall2 = 4000
  const off = createEchoReference({ sampleRate: SR, wallNow: () => wall2, refNow: () => wall2, aecInstance: fakeAec(), bargeInSalvage: false })
  off.setPlaying(true)
  for (let i = 0; i < 5; i++) {
    wall2 = 4000 + i * 64
    off.process(new Float32Array(1024).fill(0.01), { refTimeMs: wall2, wallTimeMs: wall2 })
  }
  assert.equal(off.preRollState().frames, 0)
  assert.equal(off.deliverIsSpeech(true, 4300, () => off.takeSalvage()), null)

  // 按住说话期间不积累
  let wall3 = 5000
  const hold = createEchoReference({ sampleRate: SR, wallNow: () => wall3, refNow: () => wall3, aecInstance: fakeAec(), isHolding: () => true })
  hold.setPlaying(true)
  for (let i = 0; i < 5; i++) {
    wall3 = 5000 + i * 64
    hold.process(new Float32Array(1024).fill(0.01), { refTimeMs: wall3, wallTimeMs: wall3 })
  }
  assert.equal(hold.preRollState().frames, 0)
})

test('resetSession / dispose 清理会话态与参考', () => {
  let wall = 6000
  const ref = createEchoReference({ sampleRate: SR, wallNow: () => wall, refNow: () => wall, aecInstance: fakeAec() })
  ref.pushRef(Float32Array.from({ length: 64 }, () => 1), SR, 6000)
  ref.setPlaying(true)
  ref.process(new Float32Array(1024).fill(0.01), { refTimeMs: wall, wallTimeMs: wall })
  ref.resetSession()
  assert.equal(ref.echoLevels().floorRms, 0)
  assert.equal(ref.preRollState().frames, 0)
  assert.equal(ref.isPlayingRaw(), true, 'resetSession 不清播放态（由 start/stop 调用方管理）')
  ref.dispose()
  assert.equal(ref.isPlaying(), false)
  assert.equal(ref.windowAt(6000, 4)[0], 0)
  assert.equal(ref.aboveEchoFloor(), false)
})
