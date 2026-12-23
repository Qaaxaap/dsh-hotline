/**
 * DSH 语音服务适配层（src/dsh-speech.ts）行为测试。
 *
 * 全部用假的 speechToText / textToSpeech 服务：不联网、不调用真实 DeepSeek API。
 * 覆盖：服务/Provider 缺失、未登录与准备失败、错误码映射、resolve 普通错误、WAV 头与长度、
 * 16k/24k 采样率、120s/8MiB 限制、文本切段、TTS selected 校验、取消、不自动重试、密钥脱敏。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspect } from 'node:util'
import {
  ASR_MAX_BYTES,
  ASR_MAX_DURATION_SECONDS,
  ASR_PROVIDER_ID,
  SPEECH_ERROR_CODES,
  SPEECH_ERROR_META,
  SpeechAdapterError,
  TTS_PROVIDER_ID,
  createSpeechAdapter,
  encodeFloat32Wav,
  encodePcm16Wav,
  float32ToPcm16,
  isSpeechAdapterError,
  isSpeechErrorCode,
  splitTextByLimit,
  validateAsrWav,
} from '../src/dsh-speech.ts'

// ── 测试辅助 ──────────────────────────────────────────────────────────────────────────────

const sampleWav = () => encodeFloat32Wav(new Float32Array([0, 0.5, -0.5, 0]), 16000)

const textOf = (error) => (error instanceof Error ? error.message : String(error))

/** 断言 Promise 以指定稳定码的 SpeechAdapterError 拒绝，并返回该错误。 */
async function rejectsWithCode(promise, code) {
  let error
  try {
    await promise
  } catch (caught) {
    error = caught
  }
  assert.ok(error, `expected rejection with code ${code}`)
  assert.equal(error.name, 'SpeechAdapterError', `expected SpeechAdapterError, got ${error?.name}: ${textOf(error)}`)
  assert.equal(error.code, code, `expected code ${code}, got ${error?.code}: ${textOf(error)}`)
  assert.equal(isSpeechAdapterError(error), true)
  return error
}

function makeCtx(services = {}) {
  return {
    get(name) {
      return services[name]
    },
  }
}

function makeAsrService(options = {}) {
  const calls = { snapshot: 0, resolve: [], transcribe: [], signals: [] }
  const provider = {
    id: ASR_PROVIDER_ID,
    name: 'DeepSeek',
    location: 'cloud',
    languages: ['auto'],
    preparation: { phase: 'ready' },
    ...(options.provider ?? {}),
  }
  const service = {
    snapshot() {
      calls.snapshot += 1
      if (options.snapshotError) throw options.snapshotError
      return (
        options.snapshot ?? {
          providers: [provider],
          selection: { mode: 'explicit', providerId: ASR_PROVIDER_ID, language: 'auto' },
        }
      )
    },
    resolve(request) {
      calls.resolve.push(request)
      if (options.resolveError) throw options.resolveError
      if (options.resolve) return options.resolve(request, calls)
      return {
        provider: {
          info: { id: options.resolvedProviderId ?? ASR_PROVIDER_ID, name: 'DeepSeek', location: 'cloud', languages: ['auto'] },
        },
        audio: request.audio,
        language: options.resolvedLanguage ?? request.language ?? 'auto',
      }
    },
    async transcribe(spec, signal) {
      calls.transcribe.push(spec)
      calls.signals.push(signal)
      if (options.transcribe) return await options.transcribe(spec, signal, calls)
      return { text: 'hello world', audioSeconds: 1.25, inferenceSeconds: 0.5 }
    },
  }
  return { service, calls, provider }
}

function makeTtsService(options = {}) {
  const audio = options.audio ?? { encoding: 'pcm-s16le', sampleRate: 24000 }
  const maxCharacters = options.maxCharacters ?? 5000
  const voices = options.voices ?? ['stella', 'tide']
  const provider = {
    id: TTS_PROVIDER_ID,
    name: 'DeepSeek',
    location: 'cloud',
    audio,
    maxCharacters,
    voices,
    voice: options.voice ?? 'stella',
    availability: options.availability ?? { phase: 'ready' },
    ...(options.provider ?? {}),
  }
  const calls = { snapshot: 0, resolve: [], synthesize: [], signals: [] }
  const service = {
    snapshot() {
      calls.snapshot += 1
      if (options.snapshotError) throw options.snapshotError
      return (
        options.snapshot ?? {
          providers: [provider],
          selected: options.selected ?? TTS_PROVIDER_ID,
        }
      )
    },
    resolve(request) {
      calls.resolve.push(request)
      if (options.resolveError) throw options.resolveError
      if (options.resolve) return options.resolve(request, calls)
      return {
        provider: {
          info: {
            id: options.resolvedProviderId ?? TTS_PROVIDER_ID,
            name: 'DeepSeek',
            location: 'cloud',
            audio: options.resolvedAudio ?? audio,
            maxCharacters: options.resolvedMaxCharacters ?? maxCharacters,
            voices,
          },
        },
        text: request.text,
        voice: request.voice ?? provider.voice,
      }
    },
    synthesize(spec, signal) {
      calls.synthesize.push({ spec, signal })
      calls.signals.push(signal)
      if (options.synthesize) return options.synthesize(spec, signal, calls)
      return (async function* () {
        yield Buffer.from([0x01, 0x02, 0x03, 0x04])
      })()
    },
  }
  return { service, calls, provider }
}

/** 解析 44 字节标准 WAV 头。 */
function parseWav(buf) {
  return {
    riff: buf.toString('ascii', 0, 4),
    riffSize: buf.readUInt32LE(4),
    wave: buf.toString('ascii', 8, 12),
    fmt: buf.toString('ascii', 12, 16),
    fmtSize: buf.readUInt32LE(16),
    format: buf.readUInt16LE(20),
    channels: buf.readUInt16LE(22),
    sampleRate: buf.readUInt32LE(24),
    byteRate: buf.readUInt32LE(28),
    blockAlign: buf.readUInt16LE(32),
    bitsPerSample: buf.readUInt16LE(34),
    dataTag: buf.toString('ascii', 36, 40),
    dataSize: buf.readUInt32LE(40),
    data: buf.subarray(44),
  }
}

/** 手工拼一个（可能非法的）WAV，用来覆盖各拒绝分支。 */
function rawWav({ dataLength = 4, sampleRate = 16000, channels = 1, bits = 16, format = 1, riffSize, dataSize } = {}) {
  const out = Buffer.alloc(44 + dataLength)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(riffSize ?? out.length - 8, 4)
  out.write('WAVE', 8, 'ascii')
  out.write('fmt ', 12, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(format, 20)
  out.writeUInt16LE(channels, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * channels * (bits / 8), 28)
  out.writeUInt16LE(channels * (bits / 8), 32)
  out.writeUInt16LE(bits, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(dataSize ?? dataLength, 40)
  return out
}

/** 构造一个指定秒数、规范 16k 单声道 PCM16 的 WAV。 */
const wavOfSeconds = (seconds) => encodePcm16Wav(Buffer.alloc(Math.round(seconds * 32000)), 16000)

// ── 错误码清单与元数据 ────────────────────────────────────────────────────────────────────

test('错误码清单：联合类型清单、建议词典键与重试标记自洽', () => {
  assert.ok(SPEECH_ERROR_CODES.length >= 25)
  assert.equal(SPEECH_ERROR_CODES.length, Object.keys(SPEECH_ERROR_META).length)
  assert.ok(SPEECH_ERROR_CODES.includes('audio_too_long'))
  const keys = new Set()
  for (const code of SPEECH_ERROR_CODES) {
    const meta = SPEECH_ERROR_META[code]
    assert.ok(meta, `no metadata for ${code}`)
    assert.ok(meta.operation === 'asr' || meta.operation === 'tts')
    assert.equal(typeof meta.retryable, 'boolean')
    assert.match(meta.i18nKey, /^speechErr[A-Za-z0-9]+$/)
    assert.ok(!keys.has(meta.i18nKey), `duplicate i18nKey ${meta.i18nKey}`)
    keys.add(meta.i18nKey)
    assert.equal(isSpeechErrorCode(code), true)
  }
  assert.equal(SPEECH_ERROR_META.audio_too_long.operation, 'asr')
  assert.equal(SPEECH_ERROR_META.audio_too_long.retryable, false)
  assert.equal(SPEECH_ERROR_META.asr_rate_limited.retryable, true)
  assert.equal(SPEECH_ERROR_META.tts_api_key_invalid.retryable, false)
  assert.equal(isSpeechErrorCode('nope'), false)
  assert.equal(isSpeechErrorCode(42), false)
  assert.equal(Object.isFrozen(SPEECH_ERROR_CODES), true)
})

// ── WAV / PCM 工具 ────────────────────────────────────────────────────────────────────────

test('encodePcm16Wav：规范 44 字节头、长度与字节布局', () => {
  const pcm = Buffer.from([0x01, 0x00, 0xff, 0x7f, 0x00, 0x80])
  const wav = encodePcm16Wav(pcm, 16000)
  assert.equal(wav.length, 44 + pcm.length)
  const p = parseWav(wav)
  assert.equal(p.riff, 'RIFF')
  assert.equal(p.riffSize, wav.length - 8)
  assert.equal(p.wave, 'WAVE')
  assert.equal(p.fmt, 'fmt ')
  assert.equal(p.fmtSize, 16)
  assert.equal(p.format, 1)
  assert.equal(p.channels, 1)
  assert.equal(p.sampleRate, 16000)
  assert.equal(p.byteRate, 32000)
  assert.equal(p.blockAlign, 2)
  assert.equal(p.bitsPerSample, 16)
  assert.equal(p.dataTag, 'data')
  assert.equal(p.dataSize, pcm.length)
  assert.deepEqual([...p.data], [...pcm])
})

test('encodePcm16Wav：参数非法直接拒绝（奇数长度、非法采样率、非字节输入）', () => {
  assert.throws(() => encodePcm16Wav(Buffer.alloc(3), 16000), RangeError)
  assert.throws(() => encodePcm16Wav(Buffer.alloc(2), 0), RangeError)
  assert.throws(() => encodePcm16Wav(Buffer.alloc(2), -1), RangeError)
  assert.throws(() => encodePcm16Wav(Buffer.alloc(2), 16000.5), RangeError)
  assert.throws(() => encodePcm16Wav('not-bytes', 16000), TypeError)
})

test('float32ToPcm16 / encodeFloat32Wav：裁剪、取整、小端与采样率', () => {
  const pcm = float32ToPcm16(new Float32Array([0, 1, -1, 0.5, -0.5, 2, -2, Number.NaN, Infinity]))
  assert.deepEqual([...pcm], [0, 32767, -32768, 16384, -16384, 32767, -32768, 0, 0])
  const wav = encodeFloat32Wav(new Float32Array([0, 1, -1, 0.5]), 16000)
  const p = parseWav(wav)
  assert.equal(wav.length, 44 + 8)
  assert.equal(p.sampleRate, 16000)
  assert.equal(p.byteRate, 32000)
  assert.deepEqual([...p.data], [0x00, 0x00, 0xff, 0x7f, 0x00, 0x80, 0x00, 0x40])
  // 采样率不传时默认 16k（listener 组 16k 录音的直接入口）。
  assert.equal(parseWav(encodeFloat32Wav(new Float32Array([0]))).sampleRate, 16000)
})

test('validateAsrWav：合法录音返回时长与字节数；最小 46 字节可接受', () => {
  const wav = sampleWav()
  const info = validateAsrWav(wav)
  assert.deepEqual(info, { durationSeconds: 4 / 16000, byteLength: wav.length })
  const minimum = rawWav({ dataLength: 2 })
  assert.equal(validateAsrWav(minimum).durationSeconds, 2 / 32000)
})

test('validateAsrWav：非规范 WAV 一律 asr_invalid_audio（格式/声道/采样率/长度/奇数字节）', () => {
  const cases = [
    ['空 Buffer', Buffer.alloc(0)],
    ['过短', Buffer.alloc(45)],
    ['44 字节空 WAV（DSH 要求至少 2 字节数据）', rawWav({ dataLength: 0 })],
    ['采样率 24k', encodePcm16Wav(Buffer.alloc(4), 24000)],
    ['立体声', rawWav({ channels: 2 })],
    ['8 bit', rawWav({ bits: 8 })],
    ['非 PCM', rawWav({ format: 3 })],
    ['RIFF 长度不符', rawWav({ riffSize: 10 })],
    ['data 长度不符', rawWav({ dataSize: 2 })],
    ['奇数字节 PCM', rawWav({ dataLength: 5 })],
    ['非 Uint8Array', 'RIFF' + 'x'.repeat(50)],
  ]
  for (const [name, wav] of cases) {
    assert.throws(
      () => validateAsrWav(wav),
      (error) => {
        assert.equal(error.name, 'SpeechAdapterError', name)
        assert.equal(error.code, 'asr_invalid_audio', name)
        return true
      },
      name,
    )
  }
})

test('validateAsrWav：120 秒整通过；超过 120 秒或 8 MiB 抛 audio_too_long', () => {
  const exactly120 = wavOfSeconds(ASR_MAX_DURATION_SECONDS)
  assert.equal(exactly120.length, 44 + ASR_MAX_DURATION_SECONDS * 32000)
  assert.equal(validateAsrWav(exactly120).durationSeconds, ASR_MAX_DURATION_SECONDS)

  const overDuration = encodePcm16Wav(Buffer.alloc(ASR_MAX_DURATION_SECONDS * 32000 + 2), 16000)
  assert.throws(
    () => validateAsrWav(overDuration),
    (error) => {
      assert.equal(error.code, 'audio_too_long')
      assert.match(error.message, /s; DeepSeek ASR accepts at most 120 s/)
      return true
    },
  )

  // 规范 16k WAV 的 8 MiB 必然同时超过 120 秒；实现先查字节，所以这里应走字节分支。
  const overBytes = encodePcm16Wav(Buffer.alloc(ASR_MAX_BYTES - 44 + 2), 16000)
  assert.ok(overBytes.length > ASR_MAX_BYTES)
  assert.throws(
    () => validateAsrWav(overBytes),
    (error) => {
      assert.equal(error.code, 'audio_too_long')
      assert.match(error.message, new RegExp(`${ASR_MAX_BYTES} bytes`))
      return true
    },
  )
})

test('splitTextByLimit：不超上限、保留原文、代理对不被拆开、空串返回空数组', () => {
  assert.deepEqual(splitTextByLimit('', 10), [])
  assert.deepEqual(splitTextByLimit('abc', 10), ['abc'])
  assert.deepEqual(splitTextByLimit('abcd', 4), ['abcd'])
  const ascii = splitTextByLimit('abcdefghij', 3)
  assert.deepEqual(ascii, ['abc', 'def', 'ghi', 'j'])
  assert.equal(ascii.join(''), 'abcdefghij')
  assert.ok(ascii.every((part) => part.length <= 3))
  // 'abc😀def'：长度 8（😀 占 2 个 UTF-16 code unit），上限 4 时尾端落在高代理项 → 让出 1。
  const emoji = splitTextByLimit('abc😀def', 4)
  assert.deepEqual(emoji, ['abc', '😀de', 'f'])
  assert.equal(emoji.join(''), 'abc😀def')
  assert.ok(emoji.every((part) => part.length <= 4))
  assert.throws(() => splitTextByLimit('abc', 0), RangeError)
  assert.throws(() => splitTextByLimit('abc', -1), RangeError)
  assert.throws(() => splitTextByLimit('abc', 1.5), RangeError)
  assert.throws(() => splitTextByLimit(123, 3), TypeError)
  // 任意文本都满足不变式。
  const long = 'The quick brown fox jumps over the lazy dog. 你好，世界！😀😀'
  for (const limit of [1, 2, 3, 5, 7, 16, 64]) {
    const parts = splitTextByLimit(long, limit)
    assert.equal(parts.join(''), long, `limit=${limit}`)
    assert.ok(parts.every((part) => part.length <= limit), `limit=${limit}`)
  }
})

// ── 服务与 Provider 可用性 ────────────────────────────────────────────────────────────────

test('ctx / 服务缺失：状态与调用都给出稳定错误码', async () => {
  for (const ctx of [undefined, {}, makeCtx({}), { get() { throw new Error('no service') } }]) {
    const adapter = createSpeechAdapter(ctx)
    const status = adapter.status()
    assert.equal(status.asr.service, false)
    assert.equal(status.asr.registered, false)
    assert.equal(status.asr.ready, false)
    assert.equal(status.asr.errorCode, 'asr_service_missing')
    assert.equal(status.asr.providerId, ASR_PROVIDER_ID)
    assert.equal(status.tts.service, false)
    assert.equal(status.tts.registered, false)
    assert.equal(status.tts.ready, false)
    assert.equal(status.tts.errorCode, 'tts_service_missing')
    assert.equal(status.tts.providerId, TTS_PROVIDER_ID)
    await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_service_missing')
    await rejectsWithCode(adapter.synthesize('hello'), 'tts_service_missing')
  }
})

test('ctx.get 只拿到不完整对象按服务缺失处理，不抛内部异常', async () => {
  const adapter = createSpeechAdapter(makeCtx({ speechToText: { snapshot() {} }, textToSpeech: {} }))
  assert.equal(adapter.status().asr.errorCode, 'asr_service_missing')
  assert.equal(adapter.status().tts.errorCode, 'tts_service_missing')
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_service_missing')
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_service_missing')
})

test('ASR Provider 未注册 / 准备状态：不再自动回退，状态与调用都报明确码', async () => {
  const notRegistered = makeAsrService({
    snapshot: { providers: [{ id: 'other-asr', languages: ['auto'], preparation: { phase: 'ready' } }] },
  })
  let adapter = createSpeechAdapter(makeCtx({ speechToText: notRegistered.service }))
  assert.equal(adapter.status().asr.registered, false)
  assert.equal(adapter.status().asr.errorCode, 'asr_provider_missing')
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_provider_missing')
  assert.equal(notRegistered.calls.resolve.length, 0)
  assert.equal(notRegistered.calls.transcribe.length, 0)

  const notSignedIn = makeAsrService({ provider: { preparation: { phase: 'unavailable', reason: 'sign-in-required' } } })
  adapter = createSpeechAdapter(makeCtx({ speechToText: notSignedIn.service }))
  assert.equal(adapter.status().asr.registered, true)
  assert.equal(adapter.status().asr.ready, false)
  assert.equal(adapter.status().asr.phase, 'unavailable')
  assert.equal(adapter.status().asr.errorCode, 'asr_sign_in_required')
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_sign_in_required')
  assert.equal(notSignedIn.calls.resolve.length, 0)

  const failed = makeAsrService({ provider: { preparation: { phase: 'failed', message: 'bad config' } } })
  adapter = createSpeechAdapter(makeCtx({ speechToText: failed.service }))
  assert.equal(adapter.status().asr.errorCode, 'asr_config_error')
  assert.match(adapter.status().asr.detail, /bad config/)
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_config_error')
  assert.equal(failed.calls.resolve.length, 0)

  for (const phase of ['checking', 'loading', 'downloading', 'unprepared', 'cancelled', 'cancelling']) {
    const pending = makeAsrService({ provider: { preparation: { phase } } })
    adapter = createSpeechAdapter(makeCtx({ speechToText: pending.service }))
    assert.equal(adapter.status().asr.ready, false, phase)
    assert.equal(adapter.status().asr.errorCode, 'asr_not_ready', phase)
    await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_not_ready')
    assert.equal(pending.calls.resolve.length, 0, phase)
  }

  // DSH RECORDABLE 口径：ready / standby / waking 均可直接开始录音。
  for (const phase of ['ready', 'standby', 'waking']) {
    const ready = makeAsrService({ provider: { preparation: { phase } } })
    adapter = createSpeechAdapter(makeCtx({ speechToText: ready.service }))
    assert.equal(adapter.status().asr.ready, true, phase)
    assert.equal(adapter.status().asr.phase, phase)
    const transcript = await adapter.transcribe(sampleWav())
    assert.equal(transcript.text, 'hello world')
  }
})

test('ASR 缺少 auto 语言提示或 snapshot 抛错：状态报错误码，调用失败但不重试', async () => {
  const noAuto = makeAsrService({ provider: { languages: ['zh'] } })
  let adapter = createSpeechAdapter(makeCtx({ speechToText: noAuto.service }))
  assert.equal(adapter.status().asr.errorCode, 'asr_config_error')
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_config_error')
  assert.equal(noAuto.calls.resolve.length, 0)

  const broken = makeAsrService({ snapshotError: new Error('snapshot exploded') })
  adapter = createSpeechAdapter(makeCtx({ speechToText: broken.service }))
  const status = adapter.status()
  assert.equal(status.asr.service, true)
  assert.equal(status.asr.ready, false)
  assert.equal(status.asr.phase, 'error')
  assert.equal(status.asr.errorCode, 'asr_internal')
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_internal')
  assert.equal(broken.calls.resolve.length, 0)
})

test('TTS 准备状态与 selected：缺失/未注册/选错/未登录/配置失败各自稳定码', async () => {
  // selected 不是 deepseek-tts：即便 deepseek-tts 已注册且就绪也不使用，不静默切到别的 Provider。
  const mismatch = makeTtsService({
    selected: 'edge',
    snapshot: {
      selected: 'edge',
      providers: [
        { id: 'edge', name: 'Edge', location: 'cloud', audio: { encoding: 'pcm-s16le', sampleRate: 24000 }, maxCharacters: 5000, voices: ['x'], availability: { phase: 'ready' } },
        { id: TTS_PROVIDER_ID, name: 'DeepSeek', location: 'cloud', audio: { encoding: 'pcm-s16le', sampleRate: 24000 }, maxCharacters: 5000, voices: ['stella', 'tide'], voice: 'stella', availability: { phase: 'ready' } },
      ],
    },
  })
  let adapter = createSpeechAdapter(makeCtx({ textToSpeech: mismatch.service }))
  let status = adapter.status().tts
  assert.equal(status.selected, 'edge')
  assert.equal(status.registered, true)
  assert.equal(status.ready, false)
  assert.equal(status.phase, 'mismatch')
  assert.equal(status.errorCode, 'tts_provider_mismatch')
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_provider_mismatch')
  assert.equal(mismatch.calls.resolve.length, 0)
  assert.equal(mismatch.calls.synthesize.length, 0)

  // selected 是 deepseek-tts 但未注册。
  const missing = makeTtsService({
    snapshot: { selected: TTS_PROVIDER_ID, providers: [{ id: 'edge', name: 'Edge', location: 'cloud', audio: { encoding: 'pcm-s16le', sampleRate: 24000 }, maxCharacters: 5000, voices: ['x'], availability: { phase: 'ready' } }] },
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: missing.service }))
  status = adapter.status().tts
  assert.equal(status.selected, TTS_PROVIDER_ID)
  assert.equal(status.registered, false)
  assert.equal(status.errorCode, 'tts_provider_missing')
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_provider_missing')
  assert.equal(missing.calls.resolve.length, 0)

  // availability unavailable(sign-in-required) / failed / 未知阶段。
  const cases = [
    [{ phase: 'unavailable', reason: 'sign-in-required' }, 'tts_sign_in_required', 'unavailable'],
    [{ phase: 'failed', message: 'cannot resolve credential' }, 'tts_config_error', 'failed'],
    [{ phase: 'warming' }, 'tts_not_ready', 'warming'],
  ]
  for (const [availability, code, phase] of cases) {
    const fake = makeTtsService({ availability })
    adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake.service }))
    status = adapter.status().tts
    assert.equal(status.ready, false, phase)
    assert.equal(status.phase, phase)
    assert.equal(status.errorCode, code)
    await rejectsWithCode(adapter.synthesize('hello'), code)
    assert.equal(fake.calls.resolve.length, 0)
    assert.equal(fake.calls.synthesize.length, 0)
  }

  // Provider 音频格式/字符上限非法 = 配置错误，不猜 24k。
  for (const provider of [
    { audio: { encoding: 'pcm-s16le', sampleRate: 0 } },
    { audio: { encoding: 'pcm-s16le' } },
    { audio: { encoding: 'mp3', sampleRate: 24000 } },
    { audio: undefined },
    { maxCharacters: 0 },
    { maxCharacters: undefined },
  ]) {
    const fake = makeTtsService({ provider })
    adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake.service }))
    assert.equal(adapter.status().tts.errorCode, 'tts_config_error', JSON.stringify(provider))
    await rejectsWithCode(adapter.synthesize('hello'), 'tts_config_error')
  }

  const broken = makeTtsService({ snapshotError: new Error('snapshot exploded') })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: broken.service }))
  status = adapter.status().tts
  assert.equal(status.service, true)
  assert.equal(status.phase, 'error')
  assert.equal(status.errorCode, 'tts_internal')
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_internal')
})

// ── ASR 成功路径与 WAV 传递 ──────────────────────────────────────────────────────────────

test('ASR 成功：显式 providerId/language、规范 WAV 原样提交、返回文本与耗时、调用一次', async () => {
  const fake = makeAsrService({
    transcribe: async () => ({ text: '你好 world', audioSeconds: 2.5, inferenceSeconds: 0.75 }),
  })
  const adapter = createSpeechAdapter(makeCtx({ speechToText: fake.service }))
  const status = adapter.status().asr
  assert.equal(status.service, true)
  assert.equal(status.registered, true)
  assert.equal(status.ready, true)
  assert.equal(status.phase, 'ready')
  assert.equal(status.providerId, ASR_PROVIDER_ID)

  const wav = sampleWav()
  const transcript = await adapter.transcribe(wav)
  assert.deepEqual(transcript, { text: '你好 world', audioSeconds: 2.5, inferenceSeconds: 0.75 })
  assert.equal(fake.calls.snapshot, 2, 'status 读一次 snapshot，提交前再读一次最新状态')
  assert.equal(fake.calls.resolve.length, 1)
  assert.equal(fake.calls.resolve[0].providerId, 'deepseek-asr')
  assert.equal(fake.calls.resolve[0].language, 'auto')
  assert.equal(fake.calls.resolve[0].audio, wav)
  assert.equal(fake.calls.transcribe.length, 1)
  // 传给 transcribe 的 spec 是 resolve 的返回（含 provider pin 与 WAV），不是原始请求对象。
  assert.equal(fake.calls.transcribe[0].provider.info.id, ASR_PROVIDER_ID)
  assert.equal(fake.calls.transcribe[0].language, 'auto')
  assert.deepEqual([...fake.calls.transcribe[0].audio], [...wav])

  // 空文本（无语音）是合法结果；缺失耗时字段不补 undefined 属性。
  const noSpeech = makeAsrService({ transcribe: async () => ({ text: '' }) })
  const adapter2 = createSpeechAdapter(makeCtx({ speechToText: noSpeech.service }))
  assert.deepEqual(await adapter2.transcribe(wav), { text: '' })
})

test('ASR 输入检查在提交前：非法 WAV / 超 120s / 超 8MiB 不调用 resolve/transcribe', async () => {
  const fake = makeAsrService()
  const adapter = createSpeechAdapter(makeCtx({ speechToText: fake.service }))
  await rejectsWithCode(adapter.transcribe(Buffer.from('not a wav')), 'asr_invalid_audio')
  await rejectsWithCode(adapter.transcribe(wavOfSeconds(ASR_MAX_DURATION_SECONDS + 0.01)), 'audio_too_long')
  await rejectsWithCode(
    adapter.transcribe(encodePcm16Wav(Buffer.alloc(ASR_MAX_BYTES - 44 + 2), 16000)),
    'audio_too_long',
  )
  assert.equal(fake.calls.resolve.length, 0)
  assert.equal(fake.calls.transcribe.length, 0)

  // 恰好 120 秒允许提交。
  const exactly = wavOfSeconds(ASR_MAX_DURATION_SECONDS)
  const transcript = await adapter.transcribe(exactly)
  assert.equal(transcript.text, 'hello world')
  assert.equal(fake.calls.resolve.length, 1)
  assert.equal(fake.calls.transcribe.length, 1)
})

test('ASR resolve 后的 provider/language 复核，以及 resolve 普通错误归类为配置错误', async () => {
  // resolve 返回别的 Provider：不提交，报配置错误。
  const wrongProvider = makeAsrService({ resolvedProviderId: 'other-asr' })
  let adapter = createSpeechAdapter(makeCtx({ speechToText: wrongProvider.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_config_error')
  assert.equal(wrongProvider.calls.transcribe.length, 0)

  const wrongLanguage = makeAsrService({ resolvedLanguage: 'zh' })
  adapter = createSpeechAdapter(makeCtx({ speechToText: wrongLanguage.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_config_error')
  assert.equal(wrongLanguage.calls.transcribe.length, 0)

  // 普通 Error 在 resolve 阶段 → asr_config_error；不重试。
  const resolveBoom = makeAsrService({ resolveError: new Error('resolve failed') })
  adapter = createSpeechAdapter(makeCtx({ speechToText: resolveBoom.service }))
  const error = await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_config_error')
  assert.match(error.message, /resolve failed/)
  assert.equal(resolveBoom.calls.resolve.length, 1)
  assert.equal(resolveBoom.calls.transcribe.length, 0)

  // 普通 Error 在 transcribe 阶段 → asr_internal（不是配置错误），且只提交一次。
  const executeBoom = makeAsrService({ transcribe: async () => { throw new Error('network exploded') } })
  adapter = createSpeechAdapter(makeCtx({ speechToText: executeBoom.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_internal')
  assert.equal(executeBoom.calls.resolve.length, 1)
  assert.equal(executeBoom.calls.transcribe.length, 1)

  // 服务返回坏 transcript → asr_internal。
  const badTranscript = makeAsrService({ transcribe: async () => ({}) })
  adapter = createSpeechAdapter(makeCtx({ speechToText: badTranscript.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_internal')
})

test('ASR 错误分类：SpeechTranscriptionError 按 name+code 映射；普通 Error 不算分类错误', async () => {
  const mapping = [
    ['sign-in-required', 'asr_sign_in_required'],
    ['api-key-invalid', 'asr_api_key_invalid'],
    ['rate-limited', 'asr_rate_limited'],
    ['quota-exceeded', 'asr_quota_exceeded'],
    ['service-unavailable', 'asr_service_unavailable'],
    ['invalid-audio', 'asr_invalid_audio'],
    ['timeout', 'asr_timeout'],
    ['service-error', 'asr_service_error'],
    ['some-new-code', 'asr_service_error'],
  ]
  for (const [providerCode, expected] of mapping) {
    const fake = makeAsrService({
      transcribe: async () => {
        const error = new Error(`provider diagnostic for ${providerCode}`)
        error.name = 'SpeechTranscriptionError'
        error.code = providerCode
        throw error
      },
    })
    const adapter = createSpeechAdapter(makeCtx({ speechToText: fake.service }))
    const error = await rejectsWithCode(adapter.transcribe(sampleWav()), expected)
    assert.equal(fake.calls.transcribe.length, 1, 'no retry')
    assert.match(error.message, /DeepSeek speech recognition failed/)
    assert.equal(error.retryable, SPEECH_ERROR_META[expected].retryable)
  }

  // 按结构识别：普通对象（非 Error 实例）带 name+code 也归类。
  const plain = makeAsrService({
    transcribe: async () => {
      throw { name: 'SpeechTranscriptionError', code: 'rate-limited', message: 'slow down' }
    },
  })
  let adapter = createSpeechAdapter(makeCtx({ speechToText: plain.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_rate_limited')

  // 普通 Error 即使带 code 字段也不算分类错误：resolve 阶段 = 配置错误，执行阶段 = 内部错误。
  const ordinaryWithCodeResolve = makeAsrService({
    resolveError: Object.assign(new Error('ordinary resolve failure'), { code: 'rate-limited' }),
  })
  adapter = createSpeechAdapter(makeCtx({ speechToText: ordinaryWithCodeResolve.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_config_error')

  const ordinaryWithCodeExecute = makeAsrService({
    transcribe: async () => {
      throw Object.assign(new Error('ordinary execute failure'), { code: 'rate-limited' })
    },
  })
  adapter = createSpeechAdapter(makeCtx({ speechToText: ordinaryWithCodeExecute.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_internal')

  // name 对但缺 code 也按普通 Error 处理。
  const missingCode = makeAsrService({
    transcribe: async () => {
      throw Object.assign(new Error('broken'), { name: 'SpeechTranscriptionError' })
    },
  })
  adapter = createSpeechAdapter(makeCtx({ speechToText: missingCode.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_internal')
})

// ── TTS 成功路径、采样率与 WAV 封装 ───────────────────────────────────────────────────────

test('TTS 成功：不传 voice（跟随 DSH）、24 kHz PCM→WAV、分块任意边界、只提交一次', async () => {
  const fake = makeTtsService({
    voice: 'tide',
    synthesize: (spec) => (async function* () {
      // 流分块边界任意：第一块奇数长度，拼接后总长仍为偶数。
      yield Buffer.from([0x00])
      yield Buffer.from([0x01, 0x02])
      yield Buffer.from([0x03])
      yield Buffer.alloc(0)
    })(),
  })
  const adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake.service }))
  const status = adapter.status().tts
  assert.equal(status.providerId, TTS_PROVIDER_ID)
  assert.equal(status.service, true)
  assert.equal(status.registered, true)
  assert.equal(status.selected, TTS_PROVIDER_ID)
  assert.equal(status.ready, true)
  assert.equal(status.phase, 'ready')
  assert.equal(status.voice, 'tide')
  assert.equal(status.sampleRate, 24000)
  assert.equal(status.maxCharacters, 5000)

  const wav = await adapter.synthesize('hello')
  assert.ok(Buffer.isBuffer(wav))
  const p = parseWav(wav)
  assert.equal(p.riff, 'RIFF')
  assert.equal(p.wave, 'WAVE')
  assert.equal(p.fmt, 'fmt ')
  assert.equal(p.format, 1)
  assert.equal(p.channels, 1)
  assert.equal(p.sampleRate, 24000)
  assert.equal(p.byteRate, 48000)
  assert.equal(p.blockAlign, 2)
  assert.equal(p.bitsPerSample, 16)
  assert.equal(p.dataTag, 'data')
  assert.equal(p.riffSize, wav.length - 8)
  assert.equal(p.dataSize, 4)
  assert.equal(wav.length, 44 + 4)
  assert.deepEqual([...p.data], [0x00, 0x01, 0x02, 0x03])

  assert.equal(fake.calls.resolve.length, 1)
  assert.deepEqual(fake.calls.resolve[0], { text: 'hello' })
  assert.equal(fake.calls.synthesize.length, 1)
  assert.equal(fake.calls.synthesize[0].spec.provider.info.id, TTS_PROVIDER_ID)
  assert.equal(fake.calls.synthesize[0].spec.voice, 'tide')
})

test('TTS 采样率以 Provider 声明为准：16k 也按 16k 封装；resolve 缺 audio 时回退 snapshot 速率', async () => {
  const fake16k = makeTtsService({
    audio: { encoding: 'pcm-s16le', sampleRate: 16000 },
    synthesize: () => (async function* () { yield Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60]) })(),
  })
  let adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake16k.service }))
  let p = parseWav(await adapter.synthesize('hello'))
  assert.equal(p.sampleRate, 16000)
  assert.equal(p.byteRate, 32000)
  assert.equal(p.dataSize, 6)

  const noAudioInSpec = makeTtsService({
    resolve: (request) => ({
      provider: { info: { id: TTS_PROVIDER_ID, name: 'DeepSeek', location: 'cloud', maxCharacters: 5000 } },
      text: request.text,
      voice: 'stella',
    }),
    synthesize: () => (async function* () { yield Buffer.from([0x01, 0x02]) })(),
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: noAudioInSpec.service }))
  p = parseWav(await adapter.synthesize('hello'))
  assert.equal(p.sampleRate, 24000)
  assert.equal(p.dataSize, 2)
})

test('TTS 空/纯空白文本不提交；无音频或奇数字节 PCM 报服务错误', async () => {
  const empty = makeTtsService()
  let adapter = createSpeechAdapter(makeCtx({ textToSpeech: empty.service }))
  assert.deepEqual(await adapter.synthesize(''), Buffer.alloc(0))
  assert.deepEqual(await adapter.synthesize('   \n\t '), Buffer.alloc(0))
  assert.equal(empty.calls.resolve.length, 0)
  assert.equal(empty.calls.synthesize.length, 0)

  const none = makeTtsService({ synthesize: () => (async function* () {})() })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: none.service }))
  const noAudioError = await rejectsWithCode(adapter.synthesize('hello'), 'tts_service_error')
  assert.match(noAudioError.message, /no audio/)
  assert.equal(none.calls.synthesize.length, 1)

  const odd = makeTtsService({ synthesize: () => (async function* () { yield Buffer.from([1, 2, 3]) })() })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: odd.service }))
  const oddError = await rejectsWithCode(adapter.synthesize('hello'), 'tts_service_error')
  assert.match(oddError.message, /odd number of PCM16 bytes/)
})

test('TTS resolve 后复核 spec.provider.info.id：selected 中途切走不提交给别的供应商', async () => {
  const wrongSpec = makeTtsService({ resolvedProviderId: 'edge' })
  let adapter = createSpeechAdapter(makeCtx({ textToSpeech: wrongSpec.service }))
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_provider_mismatch')
  assert.equal(wrongSpec.calls.resolve.length, 1)
  assert.equal(wrongSpec.calls.synthesize.length, 0)

  // 多段：第一段正常提交；第二段 resolve 变成别的 Provider → 报 mismatch，且不再提交第二段。
  let calls = 0
  const midFlight = makeTtsService({
    maxCharacters: 10,
    resolve: (request) => {
      calls += 1
      return {
        provider: { info: { id: calls === 1 ? TTS_PROVIDER_ID : 'edge', audio: { encoding: 'pcm-s16le', sampleRate: 24000 }, maxCharacters: 10 } },
        text: request.text,
        voice: 'stella',
      }
    },
    synthesize: () => (async function* () { yield Buffer.from([0x01, 0x02]) })(),
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: midFlight.service }))
  await rejectsWithCode(adapter.synthesize('ABCDEFGHIJKLMNO'), 'tts_provider_mismatch')
  assert.equal(midFlight.calls.resolve.length, 2)
  assert.equal(midFlight.calls.synthesize.length, 1)

  // resolve 抛普通 Error → tts_config_error；不提交、不重试。
  const resolveBoom = makeTtsService({ resolveError: new Error('resolve failed') })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: resolveBoom.service }))
  const error = await rejectsWithCode(adapter.synthesize('hello'), 'tts_config_error')
  assert.match(error.message, /resolve failed/)
  assert.equal(resolveBoom.calls.resolve.length, 1)
  assert.equal(resolveBoom.calls.synthesize.length, 0)

  // resolve 抛分类错误 → 按码映射（不当作普通配置错误）。
  const resolveClassified = makeTtsService({
    resolveError: Object.assign(new Error('provider gone'), { name: 'SpeechSynthesisError', code: 'service-unavailable' }),
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: resolveClassified.service }))
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_service_unavailable')
  assert.equal(resolveClassified.calls.synthesize.length, 0)

  const unsupportedEncoding = makeTtsService({
    resolve: (request) => ({
      provider: { info: { id: TTS_PROVIDER_ID, audio: { encoding: 'mp3', sampleRate: 24000 }, maxCharacters: 5000 } },
      text: request.text,
      voice: 'stella',
    }),
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: unsupportedEncoding.service }))
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_config_error')
  assert.equal(unsupportedEncoding.calls.synthesize.length, 0)
})

// ── TTS 切段 ──────────────────────────────────────────────────────────────────────────────

test('TTS 按 maxCharacters 切段逐段提交：每段 ≤ 上限、拼接原文、PCM 合并封装一次 WAV', async () => {
  const fake = makeTtsService({
    maxCharacters: 10,
    resolvedMaxCharacters: 10,
    synthesize: (spec) => (async function* () {
      // 每段产出 2 字节 PCM，值 = 段长，便于逐段核对。
      yield Buffer.from([spec.text.length, 0x00])
    })(),
  })
  const adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake.service }))
  const text = 'ABCDEFGHIJKLMNOPQRSTUVWXY' // 25 chars → 10 + 10 + 5
  const wav = await adapter.synthesize(text)
  assert.deepEqual(fake.calls.resolve.map((r) => r.text), ['ABCDEFGHIJ', 'KLMNOPQRST', 'UVWXY'])
  assert.equal(fake.calls.resolve.length, 3)
  assert.equal(fake.calls.synthesize.length, 3)
  assert.ok(fake.calls.resolve.every((r) => r.text.length <= 10))
  assert.equal(fake.calls.resolve.map((r) => r.text).join(''), text)
  const p = parseWav(wav)
  assert.equal(p.sampleRate, 24000)
  assert.equal(p.dataSize, 6)
  assert.deepEqual([...p.data], [10, 0, 10, 0, 5, 0])
})

test('TTS 切段后不重试：某段已提交失败即终止，不再尝试后续段，也不重发该段', async () => {
  let synthCalls = 0
  const fake = makeTtsService({
    maxCharacters: 10,
    resolvedMaxCharacters: 10,
    synthesize: () => (async function* () {
      synthCalls += 1
      if (synthCalls === 2) {
        throw Object.assign(new Error('rate limited'), { name: 'SpeechSynthesisError', code: 'rate-limited' })
      }
      yield Buffer.from([0x01, 0x02])
    })(),
  })
  const adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake.service }))
  await rejectsWithCode(adapter.synthesize('ABCDEFGHIJKLMNOPQRSTUVWXY'), 'tts_rate_limited')
  assert.equal(fake.calls.resolve.length, 2, '第二段失败后不应继续 resolve 第三段')
  assert.equal(fake.calls.synthesize.length, 2, '失败段不重试，后续段不提交')
  assert.equal(synthCalls, 2)
})

test('TTS resolve 后的 maxCharacters 更小：拒绝超长段（tts_text_rejected），不提交', async () => {
  const fake = makeTtsService({
    maxCharacters: 10,
    resolvedMaxCharacters: 5,
    synthesize: () => (async function* () { yield Buffer.from([0x01, 0x02]) })(),
  })
  const adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake.service }))
  await rejectsWithCode(adapter.synthesize('ABCDEFGH'), 'tts_text_rejected')
  assert.equal(fake.calls.resolve.length, 1)
  assert.equal(fake.calls.synthesize.length, 0)
})

test('TTS 错误分类：SpeechSynthesisError 按 name+code 映射；普通 Error 归内部错误', async () => {
  const mapping = [
    ['sign-in-required', 'tts_sign_in_required'],
    ['api-key-invalid', 'tts_api_key_invalid'],
    ['rate-limited', 'tts_rate_limited'],
    ['quota-exceeded', 'tts_quota_exceeded'],
    ['service-unavailable', 'tts_service_unavailable'],
    ['text-rejected', 'tts_text_rejected'],
    ['timeout', 'tts_timeout'],
    ['service-error', 'tts_service_error'],
    ['some-new-code', 'tts_service_error'],
  ]
  for (const [providerCode, expected] of mapping) {
    const fake = makeTtsService({
      synthesize: () => (async function* () {
        const error = new Error(`provider diagnostic for ${providerCode}`)
        error.name = 'SpeechSynthesisError'
        error.code = providerCode
        throw error
      })(),
    })
    const adapter = createSpeechAdapter(makeCtx({ textToSpeech: fake.service }))
    const error = await rejectsWithCode(adapter.synthesize('hello'), expected)
    assert.equal(fake.calls.synthesize.length, 1, 'no retry')
    assert.match(error.message, /DeepSeek speech synthesis failed/)
    assert.equal(error.retryable, SPEECH_ERROR_META[expected].retryable)
  }

  // 普通 Error（即使带 code）→ tts_internal；不重试。
  const ordinary = makeTtsService({
    synthesize: () => (async function* () {
      throw Object.assign(new Error('ordinary failure'), { code: 'rate-limited' })
    })(),
  })
  const adapter = createSpeechAdapter(makeCtx({ textToSpeech: ordinary.service }))
  const error = await rejectsWithCode(adapter.synthesize('hello'), 'tts_internal')
  assert.match(error.message, /ordinary failure/)
  assert.equal(ordinary.calls.synthesize.length, 1)

  // 同步抛错（synthesize 本身不是生成器，直接 throw）也走同一分类且不重试。
  const syncThrow = makeTtsService({
    synthesize: () => {
      throw Object.assign(new Error('sync failure'), { name: 'SpeechSynthesisError', code: 'quota-exceeded' })
    },
  })
  const adapter2 = createSpeechAdapter(makeCtx({ textToSpeech: syncThrow.service }))
  await rejectsWithCode(adapter2.synthesize('hello'), 'tts_quota_exceeded')
  assert.equal(syncThrow.calls.synthesize.length, 1)

  // 普通对象结构错误同样识别。
  const plain = makeTtsService({
    synthesize: () => (async function* () {
      throw { name: 'SpeechSynthesisError', code: 'timeout', message: 'slow' }
    })(),
  })
  const adapter3 = createSpeechAdapter(makeCtx({ textToSpeech: plain.service }))
  await rejectsWithCode(adapter3.synthesize('hello'), 'tts_timeout')
})

// ── 取消与不重试 ──────────────────────────────────────────────────────────────────────────

test('取消：预先 abort 直接拒绝，且不调用 resolve/transcribe/synthesize', async () => {
  const asr = makeAsrService()
  const tts = makeTtsService()
  const adapter = createSpeechAdapter(makeCtx({ speechToText: asr.service, textToSpeech: tts.service }))
  const ac = new AbortController()
  ac.abort()
  await rejectsWithCode(adapter.transcribe(sampleWav(), ac.signal), 'asr_aborted')
  await rejectsWithCode(adapter.synthesize('hello', ac.signal), 'tts_aborted')
  assert.equal(asr.calls.resolve.length, 0)
  assert.equal(asr.calls.transcribe.length, 0)
  assert.equal(tts.calls.resolve.length, 0)
  assert.equal(tts.calls.synthesize.length, 0)
})

test('取消：ASR 在途 abort → asr_aborted；返回晚于取消的结果也不交付；不重试', async () => {
  let enteredResolve
  const entered = new Promise((resolve) => { enteredResolve = resolve })
  const hanging = makeAsrService({
    transcribe: (_spec, signal) =>
      new Promise((_, reject) => {
        enteredResolve()
        if (signal.aborted) {
          reject(new Error('aborted'))
          return
        }
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }),
  })
  const adapter = createSpeechAdapter(makeCtx({ speechToText: hanging.service }))
  const ac = new AbortController()
  const pending = adapter.transcribe(sampleWav(), ac.signal)
  await entered
  ac.abort()
  await rejectsWithCode(pending, 'asr_aborted')
  assert.equal(hanging.calls.resolve.length, 1)
  assert.equal(hanging.calls.transcribe.length, 1, '不重试')

  // 取消后服务仍正常返回 → 适配层不交付结果。
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let lateEnteredResolve
  const lateEntered = new Promise((resolve) => { lateEnteredResolve = resolve })
  const lateReturn = makeAsrService({
    transcribe: async () => {
      lateEnteredResolve()
      await gate
      return { text: 'should not be delivered' }
    },
  })
  const adapter2 = createSpeechAdapter(makeCtx({ speechToText: lateReturn.service }))
  const ac2 = new AbortController()
  const late = adapter2.transcribe(sampleWav(), ac2.signal)
  await lateEntered
  ac2.abort()
  release()
  await rejectsWithCode(late, 'asr_aborted')
  assert.equal(lateReturn.calls.transcribe.length, 1)
})

test('取消：TTS 在途 abort → tts_aborted；已取消的流不返回 WAV；不重试', async () => {
  let enteredResolve
  const entered = new Promise((resolve) => { enteredResolve = resolve })
  const hanging = makeTtsService({
    synthesize: (_spec, signal) => (async function* () {
      enteredResolve()
      yield Buffer.from([0x01, 0x02])
      await new Promise((_, reject) => {
        if (signal.aborted) {
          reject(new Error('aborted'))
          return
        }
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    })(),
  })
  const adapter = createSpeechAdapter(makeCtx({ textToSpeech: hanging.service }))
  const ac = new AbortController()
  const pending = adapter.synthesize('hello', ac.signal)
  await entered
  ac.abort()
  await rejectsWithCode(pending, 'tts_aborted')
  assert.equal(hanging.calls.resolve.length, 1)
  assert.equal(hanging.calls.synthesize.length, 1, '不重试')

  // 取消后流仍结束 → 已取消的合成不封装 WAV。
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let lateEnteredResolve
  const lateEntered = new Promise((resolve) => { lateEnteredResolve = resolve })
  const lateFinish = makeTtsService({
    synthesize: () => (async function* () {
      lateEnteredResolve()
      yield Buffer.from([0x01, 0x02])
      await gate
    })(),
  })
  const adapter2 = createSpeechAdapter(makeCtx({ textToSpeech: lateFinish.service }))
  const ac2 = new AbortController()
  const late = adapter2.synthesize('hello', ac2.signal)
  await lateEntered
  ac2.abort()
  release()
  await rejectsWithCode(late, 'tts_aborted')
  assert.equal(lateFinish.calls.synthesize.length, 1)
})

test('不自动重试：ASR/TTS 失败服务只被提交一次', async () => {
  const asrFail = makeAsrService({
    transcribe: async () => {
      throw Object.assign(new Error('service error'), { name: 'SpeechTranscriptionError', code: 'service-error' })
    },
  })
  let adapter = createSpeechAdapter(makeCtx({ speechToText: asrFail.service }))
  await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_service_error')
  assert.equal(asrFail.calls.resolve.length, 1)
  assert.equal(asrFail.calls.transcribe.length, 1)

  const ttsFail = makeTtsService({
    synthesize: () => (async function* () {
      throw Object.assign(new Error('service error'), { name: 'SpeechSynthesisError', code: 'service-error' })
    })(),
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: ttsFail.service }))
  await rejectsWithCode(adapter.synthesize('hello'), 'tts_service_error')
  assert.equal(ttsFail.calls.resolve.length, 1)
  assert.equal(ttsFail.calls.synthesize.length, 1)
})

// ── 密钥脱敏 ──────────────────────────────────────────────────────────────────────────────

test('错误消息不泄露密钥：分类错误、普通错误与状态 detail 都经过脱敏', async () => {
  const secret = 'sk-live-SUPERSECRET123456'
  const asrSecret = makeAsrService({
    transcribe: async () => {
      throw Object.assign(new Error(`Authorization: Bearer ${secret} rejected; apiKey=${secret}`), {
        name: 'SpeechTranscriptionError',
        code: 'api-key-invalid',
      })
    },
  })
  let adapter = createSpeechAdapter(makeCtx({ speechToText: asrSecret.service }))
  let error = await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_api_key_invalid')
  assert.ok(!error.message.includes('SUPERSECRET'), `ASR classified error leaked secret: ${error.message}`)
  assert.ok(!error.message.includes(secret))
  assert.ok(!inspect(error).includes('SUPERSECRET'), '原始错误不挂在 cause 上，避免调试输出泄露密钥')
  assert.equal(error.cause, undefined)

  const asrOrdinary = makeAsrService({
    transcribe: async () => {
      throw new Error(`request failed with apiKey=${secret}`)
    },
  })
  adapter = createSpeechAdapter(makeCtx({ speechToText: asrOrdinary.service }))
  error = await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_internal')
  assert.ok(!error.message.includes('SUPERSECRET'), `ASR ordinary error leaked secret: ${error.message}`)

  const ttsSecret = makeTtsService({
    synthesize: () => (async function* () {
      throw Object.assign(new Error(`Authorization: Bearer ${secret}`), {
        name: 'SpeechSynthesisError',
        code: 'service-error',
      })
    })(),
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: ttsSecret.service }))
  error = await rejectsWithCode(adapter.synthesize('hello'), 'tts_service_error')
  assert.ok(!error.message.includes('SUPERSECRET'), `TTS classified error leaked secret: ${error.message}`)
  assert.ok(!inspect(error).includes('SUPERSECRET'), 'TTS 原始错误不应通过 cause 泄露密钥')
  assert.equal(error.cause, undefined)

  const ttsOrdinary = makeTtsService({
    synthesize: () => (async function* () {
      throw new Error(`upstream rejected apiKey=${secret}`)
    })(),
  })
  adapter = createSpeechAdapter(makeCtx({ textToSpeech: ttsOrdinary.service }))
  error = await rejectsWithCode(adapter.synthesize('hello'), 'tts_internal')
  assert.ok(!error.message.includes('SUPERSECRET'), `TTS ordinary error leaked secret: ${error.message}`)

  // 状态 detail 也不泄露准备失败消息里的密钥。
  const failedPrep = makeAsrService({ provider: { preparation: { phase: 'failed', message: `cannot resolve apiKey=${secret}` } } })
  const failedAvail = makeTtsService({ availability: { phase: 'failed', message: `cannot resolve apiKey=${secret}` } })
  adapter = createSpeechAdapter(makeCtx({ speechToText: failedPrep.service, textToSpeech: failedAvail.service }))
  const status = adapter.status()
  assert.ok(!String(status.asr.detail).includes('SUPERSECRET'), `ASR status detail leaked secret: ${status.asr.detail}`)
  assert.ok(!String(status.tts.detail).includes('SUPERSECRET'), `TTS status detail leaked secret: ${status.tts.detail}`)
  assert.equal(status.asr.errorCode, 'asr_config_error')
  assert.equal(status.tts.errorCode, 'tts_config_error')
})

test('SpeechAdapterError 结构与 meta 一致；语音文本/音频不出现在错误消息中', async () => {
  const error = new SpeechAdapterError('asr_rate_limited', 'rate limited', { operation: 'asr' })
  assert.equal(error.name, 'SpeechAdapterError')
  assert.equal(error.code, 'asr_rate_limited')
  assert.equal(error.operation, 'asr')
  assert.equal(error.retryable, true)
  assert.equal(isSpeechAdapterError(error), true)
  assert.equal(isSpeechAdapterError({ name: 'SpeechAdapterError', code: 'audio_too_long', message: 'x' }), true)
  assert.equal(isSpeechAdapterError({ name: 'SpeechAdapterError', code: 'nope', message: 'x' }), false)
  assert.equal(isSpeechAdapterError(new Error('other')), false)

  // 提供方错误消息里若带朗读文本/转写文本，适配层只透传诊断，不额外拼接请求文本。
  const fake = makeAsrService({
    transcribe: async () => {
      throw Object.assign(new Error('provider failed'), { name: 'SpeechTranscriptionError', code: 'service-error' })
    },
  })
  const adapter = createSpeechAdapter(makeCtx({ speechToText: fake.service }))
  const failure = await rejectsWithCode(adapter.transcribe(sampleWav()), 'asr_service_error')
  assert.ok(!failure.message.includes('hello world'))
})
