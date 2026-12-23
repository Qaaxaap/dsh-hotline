/**
 * DeepSeek TTS 引擎（src/tts-deepseek.ts）行为测试。
 *
 * 用假 SpeechAdapter：不调用真实 DeepSeek API、不联网。覆盖：TtsEngine 接口与能力声明（mime / retryable /
 * maxAttempts）、synthesize/synthesizeWithMime 委托、忽略 voice/rate、status 状态与错误码、
 * interrupt 取消在途合成、close 无操作、不自动重试、错误码保留与状态脱敏。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DeepSeekTtsEngine } from '../src/tts-deepseek.ts'
import {
  SpeechAdapterError,
  TTS_PROVIDER_ID,
  encodePcm16Wav,
  isSpeechAdapterError,
} from '../src/dsh-speech.ts'

const TTS_WAV = encodePcm16Wav(Buffer.from([0x00, 0x00, 0x10, 0x00]), 24000)

const asrStatus = () => ({
  providerId: 'deepseek-asr',
  service: true,
  registered: true,
  ready: true,
  phase: 'ready',
})

const ttsStatus = (overrides = {}) => ({
  providerId: TTS_PROVIDER_ID,
  service: true,
  registered: true,
  ready: true,
  phase: 'ready',
  selected: TTS_PROVIDER_ID,
  voice: 'stella',
  sampleRate: 24000,
  maxCharacters: 5000,
  ...overrides,
})

const readyStatus = (overrides = {}) => ({
  asr: asrStatus(),
  tts: ttsStatus(overrides),
})

/**
 * 假适配器：记录每次 synthesize 的 text/signal 与所有参数个数。
 * `onSynthesize(text, signal, callIndex)` 可自定义行为；默认返回一份合法 WAV。
 */
function makeAdapter(options = {}) {
  const calls = { status: 0, synthesize: [], args: [] }
  let statusValue = options.status ?? readyStatus()
  const adapter = {
    status() {
      calls.status += 1
      if (options.statusError) throw options.statusError
      return typeof statusValue === 'function' ? statusValue() : statusValue
    },
    async transcribe() {
      throw new Error('transcribe should not be used by the TTS engine')
    },
    async synthesize(...args) {
      calls.args.push(args)
      const [text, signal] = args
      calls.synthesize.push({ text, signal })
      if (options.onSynthesize) return await options.onSynthesize(text, signal, calls.synthesize.length)
      return TTS_WAV
    },
  }
  return {
    adapter,
    calls,
    setStatus(next) {
      statusValue = next
    },
    getStatus: () => statusValue,
  }
}

async function rejectsWithCode(promise, code) {
  let error
  try {
    await promise
  } catch (caught) {
    error = caught
  }
  assert.ok(error, `expected rejection with code ${code}`)
  assert.equal(error.name, 'SpeechAdapterError', `expected SpeechAdapterError, got ${error?.name}: ${error?.message}`)
  assert.equal(error.code, code, `expected code ${code}, got ${error?.code}: ${error?.message}`)
  assert.equal(isSpeechAdapterError(error), true)
  return error
}

// ── 接口与能力声明 ────────────────────────────────────────────────────────────────────────

test('TtsEngine 接口与能力声明：mime=audio/wav、retryable=false、maxAttempts=1、方法齐全', () => {
  const { adapter } = makeAdapter()
  const engine = new DeepSeekTtsEngine(adapter)
  assert.equal(engine.mime, 'audio/wav')
  // 已提交的 DeepSeek TTS 请求按字符计费且无幂等键：引擎明确声明不可自动重试。
  assert.equal(engine.retryable, false)
  assert.equal(engine.maxAttempts, 1)
  for (const method of ['updateVoice', 'synthesize', 'synthesizeWithMime', 'interrupt', 'close', 'status']) {
    assert.equal(typeof engine[method], 'function', method)
  }
  // 第二参可选：只传 adapter 即可工作。
  assert.doesNotThrow(() => new DeepSeekTtsEngine(adapter))
})

test('synthesize / synthesizeWithMime 委托适配器：返回 WAV、每句只调用一次、信号未中止', async () => {
  const { adapter, calls } = makeAdapter()
  const engine = new DeepSeekTtsEngine(adapter)

  const first = await engine.synthesize('hello')
  assert.equal(first, TTS_WAV)
  assert.equal(calls.synthesize.length, 1)
  assert.equal(calls.synthesize[0].text, 'hello')
  assert.ok(calls.synthesize[0].signal instanceof AbortSignal)
  assert.equal(calls.synthesize[0].signal.aborted, false)

  const second = await engine.synthesizeWithMime('world')
  assert.deepEqual(second, { buf: TTS_WAV, mime: 'audio/wav' })
  assert.equal(calls.synthesize.length, 2)
  assert.equal(calls.synthesize[1].text, 'world')
  assert.notEqual(calls.synthesize[0].signal, calls.synthesize[1].signal, '每次合成使用独立 AbortController')
  assert.equal(calls.synthesize[1].signal.aborted, false)
})

test('updateVoice 忽略 Hotline 音色/语速：不转给适配器、不改变调用形状', async () => {
  const { adapter, calls } = makeAdapter()
  const engine = new DeepSeekTtsEngine(adapter)
  engine.updateVoice('tide', 1.5)
  engine.updateVoice('zh-CN-XiaoxiaoNeural', 2)
  assert.equal(calls.synthesize.length, 0)

  await engine.synthesize('hello')
  assert.equal(calls.synthesize.length, 1)
  // 适配器只收到 (text, signal)；没有 voice/rate 选项，音色由 DSH textToSpeech 决定。
  assert.equal(calls.args[0].length, 2)
  assert.equal(calls.args[0][0], 'hello')
  assert.ok(calls.args[0][1] instanceof AbortSignal)
})

// ── 不重试与错误码保留 ────────────────────────────────────────────────────────────────────

test('不自动重试：适配器失败一次即失败，不发起第二次提交，错误码保留', async () => {
  const rateLimited = new SpeechAdapterError('tts_rate_limited', 'DeepSeek speech synthesis failed (rate-limited): slow down', {
    operation: 'tts',
  })
  const { adapter, calls } = makeAdapter({
    onSynthesize: async () => {
      throw rateLimited
    },
  })
  const engine = new DeepSeekTtsEngine(adapter)
  const error = await rejectsWithCode(engine.synthesize('hello'), 'tts_rate_limited')
  assert.equal(error, rateLimited, '原错误对象与稳定 code 原样抛出')
  assert.equal(calls.synthesize.length, 1, '失败后不重试')
  assert.equal(calls.synthesize[0].text, 'hello')
})

test('不自动重试：普通错误对象上的稳定字符串 code 原样保留（如 tts_unavailable）', async () => {
  const custom = Object.assign(new Error('service unavailable'), { code: 'tts_unavailable' })
  const { adapter, calls } = makeAdapter({
    onSynthesize: async () => {
      throw custom
    },
  })
  const engine = new DeepSeekTtsEngine(adapter)
  let caught
  try {
    await engine.synthesize('hello')
  } catch (error) {
    caught = error
  }
  assert.equal(caught, custom, '保留原始 error 对象与 code')
  assert.equal(caught.code, 'tts_unavailable')
  assert.equal(calls.synthesize.length, 1)
  // 未知/不可用类错误 → ready=false 并暴露 errorCode；下次成功后清除。
  assert.equal(engine.status().errorCode, 'tts_unavailable')
  assert.equal(engine.status().ready, false)
})

test('普通 Error 归为 tts_internal；成功合成后清除最近错误', async () => {
  let fail = true
  const { adapter, calls } = makeAdapter({
    onSynthesize: async () => {
      if (fail) throw new Error('boom')
      return TTS_WAV
    },
  })
  const engine = new DeepSeekTtsEngine(adapter)
  let caught
  try {
    await engine.synthesize('hello')
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error)
  assert.equal(caught.message, 'boom', '普通错误原样抛出')
  assert.equal(calls.synthesize.length, 1)
  assert.equal(engine.status().errorCode, 'tts_internal')
  // tts_internal 视为可稍后重试的瞬时错误：引擎仍 ready，但带最近错误码。
  assert.equal(engine.status().ready, true)

  fail = false
  await engine.synthesize('hello again')
  assert.equal(calls.synthesize.length, 2)
  const status = engine.status()
  assert.equal(status.ready, true)
  assert.equal(status.errorCode, undefined)
  assert.equal(status.error, undefined)
})

test('状态错误码：阻断型运行错误让 ready=false，修复配置后过期状态不再覆盖最新快照', async () => {
  const { adapter, setStatus } = makeAdapter()
  const engine = new DeepSeekTtsEngine(adapter)

  // 额度耗尽：上游 availability 仍可能显示 ready，但引擎据此报不可用。
  adapter.synthesize = async () => {
    throw new SpeechAdapterError('tts_quota_exceeded', 'DeepSeek speech synthesis failed (quota-exceeded): no balance', {
      operation: 'tts',
    })
  }
  let caught
  try {
    await engine.synthesize('hello')
  } catch (error) {
    caught = error
  }
  assert.equal(caught.code, 'tts_quota_exceeded')
  let status = engine.status()
  assert.equal(status.ready, false)
  assert.equal(status.errorCode, 'tts_quota_exceeded')
  assert.match(status.error, /quota-exceeded/)

  // API key 被拒同理。
  adapter.synthesize = async () => {
    throw new SpeechAdapterError('tts_api_key_invalid', 'rejected key', { operation: 'tts' })
  }
  try {
    await engine.synthesize('hello')
  } catch {
    // expected
  }
  status = engine.status()
  assert.equal(status.ready, false)
  assert.equal(status.errorCode, 'tts_api_key_invalid')

  // 运行期报 selected/mismatch，随后用户改好 DSH 选择（最新 snapshot ready）：旧状态被忽略。
  adapter.synthesize = async () => {
    throw new SpeechAdapterError('tts_provider_mismatch', 'DSH selected TTS provider is "edge"', { operation: 'tts' })
  }
  try {
    await engine.synthesize('hello')
  } catch {
    // expected
  }
  status = engine.status()
  assert.equal(status.ready, true, '最新快照已就绪时，旧的 selected 错误视为过期')
  assert.equal(status.errorCode, undefined)

  // 运行期报服务不可用 → 即使快照 ready 也报 not ready。
  adapter.synthesize = async () => {
    throw new SpeechAdapterError('tts_service_unavailable', 'service unavailable', { operation: 'tts' })
  }
  try {
    await engine.synthesize('hello')
  } catch {
    // expected
  }
  status = engine.status()
  assert.equal(status.ready, false)
  assert.equal(status.errorCode, 'tts_service_unavailable')

  // 成功一次即清除最近错误。
  adapter.synthesize = async () => TTS_WAV
  await engine.synthesize('ok')
  status = engine.status()
  assert.equal(status.ready, true)
  assert.equal(status.errorCode, undefined)

  // 新快照本身不可用（如用户登出）优先于旧错误记录。
  setStatus(readyStatus({ ready: false, phase: 'unavailable', errorCode: 'tts_sign_in_required', detail: 'DeepSeek TTS requires a DeepSeek account sign-in or API key' }))
  status = engine.status()
  assert.equal(status.ready, false)
  assert.equal(status.errorCode, 'tts_sign_in_required')
  assert.match(status.error, /sign-in|API key/)
})

// ── status() ─────────────────────────────────────────────────────────────────────────────

test('status()：从 adapter 读取就绪/未就绪与错误码，返回 TtsEngineStatus 形状', () => {
  const ready = makeAdapter()
  let engine = new DeepSeekTtsEngine(ready.adapter)
  assert.deepEqual(engine.status(), { engine: 'deepseek', ready: true, loading: false })

  const mismatch = makeAdapter({
    status: readyStatus({ ready: false, phase: 'mismatch', selected: 'edge', errorCode: 'tts_provider_mismatch', detail: 'DSH selected TTS provider is "edge", expected "deepseek-tts"' }),
  })
  engine = new DeepSeekTtsEngine(mismatch.adapter)
  let status = engine.status()
  assert.equal(status.engine, 'deepseek')
  assert.equal(status.ready, false)
  assert.equal(status.loading, false)
  assert.equal(status.errorCode, 'tts_provider_mismatch')
  assert.match(status.error, /edge/)

  const signIn = makeAdapter({
    status: readyStatus({ ready: false, phase: 'unavailable', errorCode: 'tts_sign_in_required', detail: 'DeepSeek TTS requires a DeepSeek account sign-in or API key' }),
  })
  engine = new DeepSeekTtsEngine(signIn.adapter)
  status = engine.status()
  assert.equal(status.ready, false)
  assert.equal(status.errorCode, 'tts_sign_in_required')

  // 状态读取抛错不向外抛：返回不可用 + tts_internal。
  const broken = makeAdapter({ statusError: new Error('status exploded') })
  engine = new DeepSeekTtsEngine(broken.adapter)
  status = engine.status()
  assert.equal(status.ready, false)
  assert.equal(status.errorCode, 'tts_internal')
})

test('status() 可选覆盖：支持对象与函数两种形态，失败时回退 adapter', () => {
  const fake = makeAdapter()
  const overrideStatus = {
    asr: asrStatus(),
    tts: ttsStatus({ ready: false, phase: 'mismatch', selected: 'edge', errorCode: 'tts_provider_mismatch', detail: 'selected edge' }),
  }
  let engine = new DeepSeekTtsEngine(fake.adapter, { status: overrideStatus })
  assert.equal(engine.status().ready, false)
  assert.equal(engine.status().errorCode, 'tts_provider_mismatch')
  assert.equal(fake.calls.status, 0, '状态覆盖生效时不读 adapter')

  engine = new DeepSeekTtsEngine(fake.adapter, { status: () => overrideStatus })
  assert.equal(engine.status().errorCode, 'tts_provider_mismatch')

  // 覆盖函数抛错 → 回退 adapter.status()。
  engine = new DeepSeekTtsEngine(fake.adapter, {
    status: () => {
      throw new Error('override exploded')
    },
  })
  assert.equal(engine.status().ready, true)
  assert.equal(fake.calls.status, 1)
})

test('status() 文案脱敏：不把密钥写进状态 error', async () => {
  const secret = 'sk-live-ENGINESECRET123456'
  const { adapter } = makeAdapter({
    onSynthesize: async () => {
      throw new Error(`upstream rejected apiKey=${secret}`)
    },
  })
  const engine = new DeepSeekTtsEngine(adapter)
  try {
    await engine.synthesize('hello')
  } catch {
    // expected
  }
  const status = engine.status()
  assert.equal(status.errorCode, 'tts_internal')
  assert.ok(!String(status.error).includes('ENGINESECRET'), `status leaked secret: ${status.error}`)
})

// ── interrupt() / close()：已提交的付费请求不中止/不重试 ─────────────────────────────────────

test('interrupt() 不中止已提交的在途合成：完成后仍返回音频，只提交一次；后续合成正常', async () => {
  let enteredResolve
  const entered = new Promise((resolve) => { enteredResolve = resolve })
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { adapter, calls } = makeAdapter({
    onSynthesize: async (_text, signal) => {
      enteredResolve()
      await gate
      assert.equal(signal.aborted, false, 'interrupt 不得 abort 已提交请求')
      return TTS_WAV
    },
  })
  const engine = new DeepSeekTtsEngine(adapter)
  const pending = engine.synthesize('hello')
  await entered
  engine.interrupt()
  engine.interrupt()
  assert.equal(calls.synthesize.length, 1)
  assert.equal(calls.synthesize[0].signal.aborted, false)
  release()
  assert.equal(await pending, TTS_WAV)
  assert.equal(calls.synthesize.length, 1, '不因打断重试/重复提交')
  assert.equal(engine.status().ready, true)
  assert.equal(engine.status().errorCode, undefined)
  const next = await engine.synthesize('after interrupt')
  assert.equal(next, TTS_WAV)
  assert.equal(calls.synthesize.length, 2)
})

test('interrupt() 空闲时无操作；close() 无操作且不中止在途合成', async () => {
  let enteredResolve
  const entered = new Promise((resolve) => { enteredResolve = resolve })
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { adapter, calls } = makeAdapter({
    onSynthesize: async () => {
      enteredResolve()
      await gate
      return TTS_WAV
    },
  })
  const engine = new DeepSeekTtsEngine(adapter)
  assert.doesNotThrow(() => engine.interrupt())
  assert.doesNotThrow(() => engine.interrupt())
  assert.equal(calls.synthesize.length, 0)
  await engine.close()
  const pending = engine.synthesize('in flight during close')
  await entered
  await engine.interrupt()
  await engine.close()
  assert.equal(calls.synthesize[0].signal.aborted, false, 'interrupt/close 不应中止已提交请求')
  release()
  assert.equal(await pending, TTS_WAV)
})
