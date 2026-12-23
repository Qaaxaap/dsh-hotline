/**
 * 回声参考与回声门控模块（从 src/client.tsx 的回声参考池/NLMS 与 src/asr.ts 的回声
 * 地板/峰值/预录环/抢救种子抽取）。
 *
 * 组成：
 *  1) 参考池：播放引擎回传 PCM + 采样率 + 调度墙钟（pushRef），按墙钟取窗（windowAt）。
 *     保留 I1 修复：播放间断 > 250ms 视为新回合（清空重设起点但保持 refActive），
 *     间段 1..250ms 补零；最多保留最近 60s；取窗时间按 ECHO_DELAY_MS 前导偏移。
 *  2) NLMS AEC：src/aec.ts 的 NlmsAec（filterLength=1024, delay=0）。先用
 *     estimateBulkDelay 在播放期历史（≤1s）上周期估计 bulk delay（每 2s、需 ≥0.5s、
 *     peak>0.5 才采信、指数平滑 0.8/0.2），平移参考后再交给短滤波器；低置信保留旧值。
 *     原生 AEC 生效时旁路自研 NLMS（见 setNativeAec）。
 *  3) 回声门控：对 AEC 后残差算 RMS；播放期用慢均值维护回声地板、用慢衰减峰值保持
 *     「刚才确实有语音」；双讲（残差 > 地板 × 10^(echoGateDb/20)）冻结地板与 NLMS 权重；
 *     aboveEchoFloor(marginDb) 返回峰值是否明显高于地板。
 *     保留 A-6：非有限帧不参与地板/峰值更新、NaN 帧不污染下游；地板/峰值自愈。
 *     帧长按 durationMs/64 折算峰值衰减与地板 alpha（Safari 48k 短帧与 16k 长帧同口径）。
 *  4) 播放态：setPlaying / notePlaybackEnd / hardStop 维护裸播放态与尾音宽限
 *     （ECHO_TAIL_MS=400ms + 估计 bulk delay；skip 硬停清尾音，自然播完保留尾音）。
 *  5) 预录环与打断抢救：裸播放期积累 AEC 后帧（PRE_ROLL_MS=2000ms）；VAD 判真交付
 *     （deliverIsSpeech）时锁种子 = 请求体起点 - 250ms，且要求响应时裸播放、请求体
 *     起点不早于本次裸播放起点（I-18 跨句守卫）。takeSalvage 按种子墙钟切片并清环。
 *     保留 R15-5：门控询问作用域内 aboveEchoFloor 判否 → 作废种子；作用域外询问不
 *     作废；回调抛异常时 finally 关闭作用域；客户端显式放弃可调 invalidateSalvageSeed。
 *
 * 两个时钟沿用旧实现：参考对齐与 delay 估计用 refNow（默认 performance.now，与播放
 * 调度 wallMs 同源）；尾音/预录环/种子墙钟用 wallNow（默认 Date.now，与旧 handleAudio
 * 的 Date.now() 一致）。测试可注入。
 */
import { NlmsAec, estimateBulkDelay } from './aec.ts'
import type { DelayEstimateOptions } from './aec.ts'
import { resampleLinear } from './resample.ts'

export const ECHO_SAMPLE_RATE = 16000
/** 参考池取窗的固定前导延迟（旧 ECHO_DELAY_MS；归零后由 NLMS 自适应任意声学路径延迟）。 */
export const ECHO_DELAY_MS = 0
/** playing 从 true→false 后的回声尾音宽限（扬声器残响/硬件缓冲）。 */
export const ECHO_TAIL_MS = 400
/** 参考池最多保留秒数（防无界累积）。 */
export const ECHO_REF_CACHE_SECONDS = 60
/** 播放间断超过此值视为新回合（清空参考池并更新起点）。 */
export const ECHO_ROUND_GAP_MS = 250
/** 播放间断大于此值（且 ≤ 回合阈值）时补零。 */
export const ECHO_GAP_PAD_MS = 1
/** 回声门控阈值（dB，默认 6）：双讲判定与默认 aboveEchoFloor 口径。 */
export const ECHO_GATE_DB = 6
/** 峰值保持每 64ms 衰减系数。 */
export const ECHO_PEAK_DECAY = 0.9
/** 地板慢均值每 64ms alpha（旧 1 - 0.98^(duration/64)）。 */
export const ECHO_FLOOR_ALPHA = 0.02
/** 帧时长折算基准（ms）。 */
export const ECHO_FRAME_BASE_MS = 64
/** 客户端生产配置：NLMS 1024 taps（64ms）+ 参考平移后 delay=0。 */
export const ECHO_AEC_FILTER_LENGTH = 1024
export const ECHO_AEC_DELAY = 0
export const ECHO_ESTIMATE_INTERVAL_MS = 2000
export const ECHO_ESTIMATE_MIN_HISTORY_MS = 500
export const ECHO_ESTIMATE_MAX_LAG_MS = 250
export const ECHO_ESTIMATE_PEAK_THRESHOLD = 0.5
export const ECHO_ESTIMATE_SMOOTHING = 0.2
/** Issue #15 批 1（ADR-0012）：播放期预录环长（打断抢救种子）。 */
export const PRE_ROLL_MS = 2000
/** 抢救种子前导：锚请求体起点 - 250ms（锚窗头，永不切句首）。 */
export const SALVAGE_LEAD_MS = 250

export interface EchoAec {
  process(mic: Float32Array, ref: Float32Array): Float32Array
  setFrozen(frozen: boolean): void
}

export interface EchoDelayEstimateOptions {
  /** 两次估计的最小间隔（ms，默认 2000）。 */
  intervalMs?: number
  /** 估计所需最少历史（ms，默认 500）。 */
  minHistoryMs?: number
  /** 最大滞后（ms，默认 250）。 */
  maxLagMs?: number
  /** 归一化互相关峰值下限（默认 0.5；低于则保留上次估计）。 */
  peakThreshold?: number
  /** 新 estimate.lag 的平滑权重（默认 0.2：old*0.8 + new*0.2）。 */
  smoothing?: number
  /** 互相关下采样因子（透传 estimateBulkDelay，默认 4）。 */
  downsample?: number
}

export interface EchoReferenceOptions {
  /** 参考/采集采样率（默认 16000）。 */
  sampleRate?: number
  /** 参考取窗的固定前导延迟（ms，默认 0）。 */
  echoDelayMs?: number
  /** 参考池最多保留秒数（默认 60）。 */
  refCacheSeconds?: number
  /** 播放间断重置回合阈值（ms，默认 250）。 */
  roundGapMs?: number
  /** 间断补零阈值（ms，默认 1）。 */
  gapPadMs?: number
  /** 回放结束后的尾音宽限（ms，默认 400；另按估计 bulk delay 延长）。 */
  tailMs?: number
  /** NLMS 配置（透传 aec.ts；默认 filterLength=1024、delay=0）。 */
  aec?: {
    filterLength?: number
    delay?: number
    step?: number
    epsilon?: number
  }
  /** 可注入 AEC 实现（测试/复用）；缺省按 aec 选项创建 NlmsAec。 */
  aecInstance?: EchoAec
  /** 双讲判定的门限（dB，默认 6）。aboveEchoFloor 默认 margin 仍为 6（与旧签名一致）。 */
  echoGateDb?: number
  /** 峰值保持每 64ms 衰减系数（默认 0.9）。 */
  peakDecay?: number
  /** 地板慢均值每 64ms alpha（默认 0.02，即旧 1 - 0.98^(duration/64)）。 */
  floorAlpha?: number
  /** 帧时长折算基准（ms，默认 64）。 */
  frameBaseMs?: number
  /** bulk delay 估计参数。 */
  delayEstimate?: EchoDelayEstimateOptions
  /** 打断语音抢救总闸（默认 true；false = 不积累预录环、takeSalvage 返回 null）。 */
  bargeInSalvage?: boolean
  /** 预录环长度（ms，默认 PRE_ROLL_MS=2000）。 */
  preRollMs?: number
  /** 抢救种子前导（ms，默认 SALVAGE_LEAD_MS=250）。 */
  salvageLeadMs?: number
  /** 按住说话期间不积累预录环（旧 holdActive / hold 模式语义）；默认 false。 */
  isHolding?: () => boolean
  /** 参考对齐与 delay 估计时钟（默认 performance.now）。 */
  refNow?: () => number
  /** 尾音/预录环/种子墙钟（默认 Date.now）。 */
  wallNow?: () => number
}

export interface EchoProcessTimes {
  /** 覆盖本次参考取窗/估计的 ref 时钟（ms）；缺省 refNow()。 */
  refTimeMs?: number
  /** 覆盖本次播放边沿/预录环的墙钟（ms）；缺省 wallNow()。 */
  wallTimeMs?: number
}

export interface EchoLevels {
  floorRms: number
  residualRms: number
  peakRms: number
}

export interface EchoSalvageSegment {
  chunks: Float32Array[]
  durationMs: number
}

export interface EchoPreRollState {
  /** 环内帧数。 */
  frames: number
  /** 环内累计音频毫秒。 */
  durationMs: number
  /** 环首帧对应的墙钟（旧 preRollStartWall）。 */
  startWallMs: number
  /** 抢救种子墙钟（null=未锁定）。 */
  seedWallMs: number | null
  /** 本次裸播放起点墙钟（旧 rawPlayingSinceWall）。 */
  rawPlayingSinceWallMs: number
  /** 边沿跟踪状态。 */
  wasPlaying: boolean
  rawPlaying: boolean
  playing: boolean
}

export interface EchoReference {
  readonly sampleRate: number
  /** 原生 AEC 是否生效；生效时旁路自研 NLMS。 */
  readonly nativeAec: boolean

  // --- 参考池 ---
  /** 接收播放 PCM + 源采样率 + 调度墙钟（对应旧 pushRef）。 */
  pushRef(pcmSrc: Float32Array, srcRate: number, startWallMs: number): void
  /** 取 tWallMs 时刻起 n 个参考样本（16k；越界/未激活返回零数组）。 */
  windowAt(tWallMs: number, n: number): Float32Array
  /** 清空参考池（自然播完 onAllPlayed / skip / dispose）。不改播放态或门控地板。 */
  resetReference(): void

  // --- 播放态与尾音 ---
  /** 写入裸播放态；true→false 时记录尾音起点。 */
  setPlaying(playing: boolean): void
  /** 自然播完：结束裸播放、记录尾音起点并清空参考池（旧 setUi(false)+onAllPlayed）。 */
  notePlaybackEnd(): void
  /** 硬停（skip/interrupt/stop/exit）：清裸播放态、清尾音宽限并清空参考池。 */
  hardStop(): void
  /** 是否处于播放或尾音宽限期（旧 isPlaying：raw || now < tailUntil）。 */
  isPlaying(): boolean
  /** 是否裸播放（旧 isPlayingRaw：不含尾音宽限）。 */
  isPlayingRaw(): boolean
  /** 尾音宽限截止墙钟（无尾音时 0；含估计 bulk delay 延长）。 */
  playingTailUntil(): number

  // --- AEC ---
  /** 原生 AEC 生效时旁路自研 NLMS（原生已消净，自研错位减法反而制造尖峰）。 */
  setNativeAec(on: boolean): void
  /**
   * 处理一帧麦克风（16k）：取参考 → delay 估计/平移 → NLMS（或旁路）→ 非有限清理
   * → 残差 RMS/地板/峰值/双讲冻结 → 预录环/播放边沿。返回处理后的等长帧。
   */
  process(mic: Float32Array, times?: EchoProcessTimes): Float32Array

  // --- 回声门控 ---
  /** 当前残差峰值是否明显高于回声地板（marginDb 默认 6；旧签名口径）。 */
  aboveEchoFloor(marginDb?: number): boolean
  /** 诊断读数：{ 地板 RMS, 当前残差 RMS, 残差峰值 RMS }。 */
  echoLevels(): EchoLevels
  /** 估计出的 bulk delay（ms）。 */
  echoDelayMs(): number
  /** 估计出的 bulk delay（样本）。 */
  echoDelaySamples(): number

  // --- 预录环 / 抢救 ---
  /**
   * 交付一次 VAD 判真/判假（旧 requestDetect 的种子锁定 + deliverIsSpeech）：
   * speech===true 时在「裸播放中 && 请求体起点 >= 本次裸播放起点」且尚未锁种子时，
   * 锁 seed = requestBodyStartWallMs - salvageLeadMs；随后在门控询问作用域内调用
   * handler（作用域内 aboveEchoFloor 判否会作废刚锁的种子；异常时 finally 关闭作用域）。
   */
  deliverIsSpeech<T = void>(
    speech: boolean | undefined,
    requestBodyStartWallMs: number,
    handler?: (speech: boolean | undefined) => T,
  ): T | undefined
  /** 作废抢救种子（客户端放弃本次检测 / 确认帧数未达门槛 / 迟滞衰减归零）。 */
  invalidateSalvageSeed(): void
  /**
   * 取出抢救段并清空预录环与种子（旧 discardSegment 的 salvage 部分）。
   * 无可用段（关闭抢救/环空/种子晚于环尾）返回 null；无论是否取到都会清环与种子。
   */
  takeSalvage(): EchoSalvageSegment | null
  /** 预录环/种子/边沿诊断（测试与调试用）。 */
  preRollState(): EchoPreRollState
  /** 清会话态：地板/峰值/残差、预录环/种子、播放边沿（旧 start()/stop() 的清场）。 */
  resetSession(): void
  /** 释放：清播放态、尾音、参考池、预录环、估计历史与 delay（卸载用）。 */
  dispose(): void
}

/** 非有限样本清零并计算 RMS（沿用旧 handleAudio 的统计口径）。 */
function sanitizeAndRms(data: Float32Array): { frame: Float32Array; rms: number; frameValid: boolean } {
  let sum = 0
  let nonFinite = 0
  for (let i = 0; i < data.length; i++) {
    const v = data[i]
    if (Number.isFinite(v)) sum += v * v
    else nonFinite++
  }
  let rms = Math.sqrt(sum / data.length)
  if (nonFinite > 0) {
    const clean = new Float32Array(data)
    for (let i = 0; i < clean.length; i++) if (!Number.isFinite(clean[i])) clean[i] = 0
    data = clean
    if (!Number.isFinite(rms)) rms = 0
  }
  return { frame: data, rms, frameValid: nonFinite === 0 }
}

export function createEchoReference(options: EchoReferenceOptions = {}): EchoReference {
  const sampleRate = options.sampleRate ?? ECHO_SAMPLE_RATE
  const echoDelayMs = options.echoDelayMs ?? ECHO_DELAY_MS
  const refCacheSamples = Math.max(1, Math.round((options.refCacheSeconds ?? ECHO_REF_CACHE_SECONDS) * sampleRate))
  const roundGapMs = options.roundGapMs ?? ECHO_ROUND_GAP_MS
  const gapPadMs = options.gapPadMs ?? ECHO_GAP_PAD_MS
  const tailMs = options.tailMs ?? ECHO_TAIL_MS
  const echoGateDb = options.echoGateDb ?? ECHO_GATE_DB
  const peakDecayBase = options.peakDecay ?? ECHO_PEAK_DECAY
  const floorAlphaBase = options.floorAlpha ?? ECHO_FLOOR_ALPHA
  const frameBaseMs = options.frameBaseMs ?? ECHO_FRAME_BASE_MS
  const salvageEnabled = options.bargeInSalvage !== false
  const preRollMaxMs = options.preRollMs ?? PRE_ROLL_MS
  const salvageLeadMs = options.salvageLeadMs ?? SALVAGE_LEAD_MS
  const isHolding = options.isHolding ?? (() => false)
  const refNow = options.refNow ?? (() => performance.now())
  const wallNow = options.wallNow ?? (() => Date.now())
  const aec: EchoAec =
    options.aecInstance ??
    new NlmsAec({
      filterLength: options.aec?.filterLength ?? ECHO_AEC_FILTER_LENGTH,
      delay: options.aec?.delay ?? ECHO_AEC_DELAY,
      step: options.aec?.step,
      epsilon: options.aec?.epsilon,
    })

  // --- 参考池（旧 client.tsx refChunks/refTotal/refStartWall/refActive） ---
  const refChunks: Float32Array[] = []
  let refTotal = 0
  let refStartWall = 0
  let refActive = false

  // --- 播放态与尾音 ---
  let rawPlaying = false
  /** playing 从 true→false 的墙钟时刻；null=当前无尾音宽限。 */
  let playingEndAt: number | null = null

  // --- bulk delay 估计（旧 client.tsx A2） ---
  let refDelaySamples = 0
  let estMic: number[] = []
  let estRef: number[] = []
  const estCap = Math.round(sampleRate * 1) // 1s
  let lastEstimateAt = 0
  const estimateIntervalMs = options.delayEstimate?.intervalMs ?? ECHO_ESTIMATE_INTERVAL_MS
  const estimateMinHistorySamples = Math.round(
    ((options.delayEstimate?.minHistoryMs ?? ECHO_ESTIMATE_MIN_HISTORY_MS) / 1000) * sampleRate,
  )
  const estimateMaxLagSamples = Math.floor(
    ((options.delayEstimate?.maxLagMs ?? ECHO_ESTIMATE_MAX_LAG_MS) / 1000) * sampleRate,
  )
  const estimatePeakThreshold = options.delayEstimate?.peakThreshold ?? ECHO_ESTIMATE_PEAK_THRESHOLD
  const estimateSmoothing = options.delayEstimate?.smoothing ?? ECHO_ESTIMATE_SMOOTHING
  const estimateDownsample = options.delayEstimate?.downsample

  // --- 回声门控（旧 asr.ts A2.5/A-6） ---
  let latestResidualRms = 0
  let echoFloorRms = 0
  let echoPeak = 0
  /** 门控询问作用域（Issue #15 R15-5）：仅在 deliverIsSpeech 回调期间为真。 */
  let gateQueryScope = false

  // --- 预录环与抢救种子（旧 asr.ts Issue #15 批 1 / I-18 / R15-5） ---
  let preRoll: Float32Array[] = []
  let preRollMs = 0
  let preRollStartWall = 0
  let preRollSeedWall: number | null = null
  let wasPlaying = false
  let rawPlayingSinceWall = 0
  /** 原生 AEC 旁路（由 setNativeAec 更新）。 */
  let nativeAec = false

  const playingTailUntilAt = (nowMs: number): number => {
    if (playingEndAt === null) return 0
    // 对抗审查 Minor#5：尾音窗随估计 bulk delay 扩展（回声到达麦克风比本地停播晚 D）。
    return playingEndAt + tailMs + (refDelaySamples / sampleRate) * 1000
  }
  const isPlayingAt = (nowMs: number): boolean => rawPlaying || nowMs < playingTailUntilAt(nowMs)

  const resetReferencePool = (): void => {
    refActive = false
    refChunks.length = 0
    refTotal = 0
  }

  const resetSessionState = (): void => {
    latestResidualRms = 0
    echoFloorRms = 0
    echoPeak = 0
    preRoll = []
    preRollMs = 0
    preRollStartWall = 0
    preRollSeedWall = null
    wasPlaying = false
    rawPlayingSinceWall = 0
  }

  const pushRef = (pcmSrc: Float32Array, srcRate: number, startWallMs: number): void => {
    const pcm = resampleLinear(pcmSrc, srcRate, sampleRate)
    if (!refActive) {
      refActive = true
      refStartWall = startWallMs
      refChunks.length = 0
      refTotal = 0
    }
    const tailWall = refStartWall + (refTotal / sampleRate) * 1000
    const gapMs = startWallMs - tailWall
    if (gapMs > roundGapMs) {
      // I1：播放间断（打断/句间隙 >250ms）→ 重置为「新回合」，缺口即静音。
      // 必须更新 refStartWall 并保持 refActive=true，当前块作为新回合首块入库；
      // 原实现设 refActive=false 会让 refWindowAt 返回零数组（AEC 透传，回声不消除）。
      refChunks.length = 0
      refTotal = 0
      refStartWall = startWallMs
    } else if (gapMs > gapPadMs) {
      const padN = Math.floor((gapMs / 1000) * sampleRate)
      refChunks.push(new Float32Array(padN))
      refTotal += padN
    }
    refChunks.push(pcm)
    refTotal += pcm.length
    // 上限滚动（防无界累积）：保留最近 N 秒。
    // 旧实现只减 refTotal、不推进 refStartWall：连续播放超过上限（60s）后 idx 仍按旧起点
    // 计算，取窗会整体前移甚至落到 refTotal 之外（AEC 拿零参考）。本模块按预录环裁剪的
    // 同口径推进 refStartWall，使滚动后取窗仍对齐；其余间隔/补零/回合规则不变。
    while (refTotal - (refChunks[0]?.length ?? 0) > refCacheSamples) {
      const dropped = refChunks.shift()!
      refTotal -= dropped.length
      refStartWall += (dropped.length / sampleRate) * 1000
    }
  }

  const windowAt = (tWallMs: number, n: number): Float32Array => {
    const out = new Float32Array(n)
    if (!refActive || refTotal === 0 || n <= 0) return out
    const idx = Math.floor((((tWallMs - echoDelayMs) - refStartWall) / 1000) * sampleRate)
    if (idx < 0 || idx >= refTotal) return out
    let acc = 0
    let outOff = 0
    for (const c of refChunks) {
      if (outOff >= n) break
      if (idx >= acc + c.length) {
        acc += c.length
        continue
      }
      const start = Math.max(0, idx - acc)
      const cnt = Math.min(c.length - start, n - outOff)
      out.set(c.subarray(start, start + cnt), outOff)
      outOff += cnt
      acc += c.length
    }
    return out
  }

  const setPlaying = (playing: boolean): void => {
    if (playing === rawPlaying) return
    if (!playing) playingEndAt = wallNow()
    rawPlaying = playing
  }

  const notePlaybackEnd = (): void => {
    rawPlaying = false
    playingEndAt = wallNow()
    resetReferencePool()
  }

  const hardStop = (): void => {
    rawPlaying = false
    // skip 是硬停（stop/pause 立即静音），无自然播完的残响——清除尾音宽限起点，
    // 否则 skip 后 400ms 内开口会被 isPlaying 误拦（丢首 400ms 语音）。
    playingEndAt = null
    resetReferencePool()
  }

  const process = (mic: Float32Array, times?: EchoProcessTimes): Float32Array => {
    const n = mic.length
    if (n === 0) return new Float32Array(0)
    const refTime = times?.refTimeMs ?? refNow()
    const wallTime = times?.wallTimeMs ?? wallNow()
    // 播放态与本帧墙钟同源；裸播放边沿同样按本帧。
    const playingNow = isPlayingAt(wallTime)
    const rawNow = rawPlaying
    let data: Float32Array
    if (nativeAec) {
      // 原生 AEC 生效 → 旁路自研 NLMS（旧 client echoBypass 早退）；不累积 delay 估计历史。
      data = mic
    } else {
      const ref = windowAt(refTime, n)
      // 对抗审查 Important#2：仅裸播放期累积估计历史——非播放期 mic=人声、ref=静音，
      // 相关无意义，会把已收敛的 delay 拉偏/清空（每句回复前 2s 失去参考平移）。
      if (rawNow) {
        for (let i = 0; i < n; i++) estMic.push(mic[i])
        for (let i = 0; i < ref.length; i++) estRef.push(ref[i])
        if (estMic.length > estCap) {
          const drop = estMic.length - estCap
          estMic.splice(0, drop)
          estRef.splice(0, drop)
        }
        // 周期估计 bulk delay（每 2s；需 ≥0.5s 历史）。
        if (refTime - lastEstimateAt > estimateIntervalMs && estMic.length > estimateMinHistorySamples) {
          lastEstimateAt = refTime
          const estOptions: DelayEstimateOptions = { sampleRate, maxLag: estimateMaxLagSamples }
          if (estimateDownsample !== undefined) estOptions.downsample = estimateDownsample
          const est = estimateBulkDelay(Float32Array.from(estMic), Float32Array.from(estRef), estOptions)
          // 置信门控（peak>0.5 才采信）+ 指数平滑（防跳变）。
          // 低置信保留上次值：声学路径会话内稳定，清零会让后续播放失去参考平移；
          // 新路径会由下一次高置信估计覆盖。
          if (est.peak > estimatePeakThreshold) {
            refDelaySamples =
              refDelaySamples === 0 ? est.lag : Math.round(refDelaySamples * (1 - estimateSmoothing) + est.lag * estimateSmoothing)
          }
          estMic = []
          estRef = []
        }
      }
      // 平移参考（从参考池取 D 样本前的原始参考），短滤波器只建模残余房间冲激响应。
      let refForAec = ref
      if (refDelaySamples > 0 && refActive && refTotal > refDelaySamples) {
        const shiftMs = (refDelaySamples / sampleRate) * 1000
        refForAec = windowAt(refTime - shiftMs, n)
      }
      data = aec.process(mic, refForAec)
    }
    // A-6：非有限样本不得污染下游（该帧按「无有效信号」处理，不参与地板/峰值更新）。
    const measured = sanitizeAndRms(data)
    data = measured.frame
    const rms = measured.rms
    const frameValid = measured.frameValid
    const durationMs = (data.length / sampleRate) * 1000
    // 墙钟归一化（帧长随 ctxRate 21ms@48k / 64ms@16k 波动）：以 64ms 为基准帧，
    // 把峰值衰减与地板 alpha 折算到本帧时长，跨浏览器口径一致。
    const peakDecay = Math.pow(peakDecayBase, durationMs / frameBaseMs)
    const floorAlpha = 1 - Math.pow(1 - floorAlphaBase, durationMs / frameBaseMs)
    const gateRatio = Math.pow(10, echoGateDb / 20)
    // A-6 自愈：地板/峰值自身非有限时在后续正常帧上重建（纵深防御层）。
    if (!Number.isFinite(echoFloorRms)) echoFloorRms = 0
    if (!Number.isFinite(echoPeak)) echoPeak = 0
    if (playingNow && frameValid) {
      latestResidualRms = rms
      // 峰值保持（慢衰减 ~0.4s，跨音节间隙保持语音证据）。
      echoPeak = Math.max(echoPeak * peakDecay, rms)
    }
    // 双讲冻结用瞬时 rms（保守：稳定回声期地板仍能跟踪）；门控用 echoPeak（激进：跨音节间隙
    // 保持语音证据）。用峰值判冻结会让地板永久锁死在低值，回声变响时全过门致自打断。
    const doubleTalk = playingNow && echoFloorRms > 0 && rms > echoFloorRms * gateRatio
    if (playingNow) {
      // A-6：无有效信号的帧不参与地板更新——地板均值跟踪器被 NaN 污染后回不来。
      if (frameValid) {
        if (echoFloorRms === 0) echoFloorRms = rms
        else if (!doubleTalk) echoFloorRms = echoFloorRms * (1 - floorAlpha) + rms * floorAlpha
      }
    } else {
      echoPeak = 0
    }
    // A2.5 双讲冻结：用户说话时暂停 NLMS 权重更新（旁路时也维持标记，与旧调用一致）。
    aec.setFrozen(doubleTalk)
    // Issue #15 批 1：预录环（打断抢救种子）——与旧 handleAudio 同条件、同顺序：
    // 先按「播放中且非 hold（且关闭尾音窗）且裸播放」入环，再处理裸播放边沿。
    if (playingNow && !isHolding()) {
      if (salvageEnabled && rawNow) {
        if (preRoll.length === 0) preRollStartWall = wallTime
        preRoll.push(data)
        preRollMs += durationMs
        while (preRollMs > preRollMaxMs && preRoll.length > 1) {
          const dropped = preRoll.shift() as Float32Array
          const droppedMs = (dropped.length / sampleRate) * 1000
          preRollMs -= droppedMs
          preRollStartWall += droppedMs
        }
      }
    }
    // I-18：边沿改按裸播放态，上升/下降沿都清环与种子（句间/尾窗内不得跨句存活）。
    if (rawNow !== wasPlaying) {
      wasPlaying = rawNow
      if (rawNow) rawPlayingSinceWall = wallTime - durationMs // 本帧音频起点
      preRollSeedWall = null
      preRoll = []
      preRollMs = 0
      preRollStartWall = 0
    }
    return data
  }

  const aboveEchoFloor = (marginDb = ECHO_GATE_DB): boolean => {
    // 无地板（刚开播）→ 保守拒绝打断：放行会让外放回声在首播秒内误触发自打断。
    // 用峰值（跨音节间隙）而非瞬时值：瞬时值在音节停顿处掉回回声水平被误拒。
    const pass = echoFloorRms > 0 && echoPeak > echoFloorRms * Math.pow(10, marginDb / 20)
    // Issue #15 R15-5：门控否决（pass=false）= 客户端放弃本次检测 → 抢救种子作废；
    // 作用域限定：防 UI 侧同方法调用被误读成「本次检测被否决」。
    if (!pass && gateQueryScope) preRollSeedWall = null
    return pass
  }

  const deliverIsSpeech = <T = void>(
    speech: boolean | undefined,
    requestBodyStartWallMs: number,
    handler?: (speech: boolean | undefined) => T,
  ): T | undefined => {
    // Issue #15 批 1：VAD 首真 → 记录抢救种子起点。锚请求体起点-250ms（非 sentAt/响应到达）。
    // I-18 双守卫：响应时须处于裸播放，且请求体整段在本次裸播放起点之后——尾窗内或跨句的
    // 陈旧检测不得锁种子。R15-5：种子锁定**前置于**交付客户端——门控否决要在本次交付内
    // 作废刚锁的种子（顺序反了则被拒检测仍留下种子）。
    if (
      speech === true &&
      preRollSeedWall === null &&
      rawPlaying &&
      requestBodyStartWallMs >= rawPlayingSinceWall
    ) {
      preRollSeedWall = requestBodyStartWallMs - salvageLeadMs
    }
    gateQueryScope = true
    try {
      return handler?.(speech)
    } finally {
      gateQueryScope = false
    }
  }

  const takeSalvage = (): EchoSalvageSegment | null => {
    let result: EchoSalvageSegment | null = null
    if (salvageEnabled && preRoll.length > 0) {
      // 种子锚点被钳到环起点：种子早于环起点（或未锁）时从环首取。
      const seedFromWall = Math.max(preRollSeedWall ?? preRollStartWall, preRollStartWall)
      // 环内墙钟 seek：找第一个「帧结束时刻 > seedFromWall」的帧，其起点即切割点。
      let acc = 0
      let i = 0
      for (; i < preRoll.length; i++) {
        const frameMs = (preRoll[i].length / sampleRate) * 1000
        if (preRollStartWall + acc + frameMs > seedFromWall) break
        acc += frameMs
      }
      const seeded = preRoll.slice(i)
      const seededMs = seeded.reduce((total, c) => total + (c.length / sampleRate) * 1000, 0)
      if (seeded.length > 0 && seededMs > 0) result = { chunks: seeded, durationMs: seededMs }
    }
    // 旧 discardSegment 语义：无论是否取到，预录环与种子都清空。
    preRoll = []
    preRollMs = 0
    preRollStartWall = 0
    preRollSeedWall = null
    return result
  }

  const resetSession = (): void => {
    resetSessionState()
  }

  const dispose = (): void => {
    rawPlaying = false
    playingEndAt = null
    resetReferencePool()
    resetSessionState()
    estMic = []
    estRef = []
    lastEstimateAt = 0
    refDelaySamples = 0
  }

  return {
    get sampleRate() {
      return sampleRate
    },
    get nativeAec() {
      return nativeAec
    },
    pushRef,
    windowAt,
    resetReference() {
      resetReferencePool()
    },
    setPlaying,
    notePlaybackEnd,
    hardStop,
    isPlaying() {
      return isPlayingAt(wallNow())
    },
    isPlayingRaw() {
      return rawPlaying
    },
    playingTailUntil() {
      return playingTailUntilAt(wallNow())
    },
    setNativeAec(on: boolean) {
      nativeAec = on
    },
    process,
    aboveEchoFloor,
    echoLevels() {
      return { floorRms: echoFloorRms, residualRms: latestResidualRms, peakRms: echoPeak }
    },
    echoDelayMs() {
      return (refDelaySamples / sampleRate) * 1000
    },
    echoDelaySamples() {
      return refDelaySamples
    },
    deliverIsSpeech,
    invalidateSalvageSeed() {
      preRollSeedWall = null
    },
    takeSalvage,
    preRollState() {
      const wallTime = wallNow()
      return {
        frames: preRoll.length,
        durationMs: preRollMs,
        startWallMs: preRollStartWall,
        seedWallMs: preRollSeedWall,
        rawPlayingSinceWallMs: rawPlayingSinceWall,
        wasPlaying,
        rawPlaying,
        playing: isPlayingAt(wallTime),
      }
    },
    resetSession,
    dispose,
  }
}
