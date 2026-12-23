/**
 * KWS 运行时行为测试（src/kws.ts + src/kws-worker.ts 的纯配置/审计面）。
 *
 * 运行：node --test test/kws.test.mjs
 *
 * 全部离线：注入假 backend / 假模型确保 / 假 tokens，不启动 worker 线程、不加载原生模型、
 * 不访问网络。覆盖：空闲/加载/就绪/错误状态与错误码、模型进度透传、无关键词与全非法不启动
 * worker、关键词变化重建、相同关键词不重建、句柄切换后旧命中忽略、模型/ tokens/启动/退出
 * 错误、退出自动恢复与次数上限、dispose（含中止在途模型加载与启动）、命中回调异常隔离；
 * 以及 worker 配置参数（numThreads:1、maxActivePaths:4 等）与 OOV 防御性审计。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createKwsRuntime } from '../src/kws.ts'
import {
  KWS_FEATURE_CONFIG,
  KWS_KEYWORDS_SCORE,
  KWS_KEYWORDS_THRESHOLD,
  KWS_MAX_ACTIVE_PATHS,
  KWS_NUM_THREADS,
  KWS_NUM_TRAILING_BLANKS,
  auditKeywordTokens,
  buildKeywordSpotterConfig,
} from '../src/kws-worker.ts'

const FAKE_MODEL = {
  repo: 'pkufool/fake-kws',
  revision: 'fake-rev',
  repoDir: '/tmp/kws-fake/repo',
  encoder: '/tmp/kws-fake/encoder.onnx',
  decoder: '/tmp/kws-fake/decoder.onnx',
  joiner: '/tmp/kws-fake/joiner.onnx',
  tokens: '/tmp/kws-fake/tokens.txt',
}

// 小爱同学 / 周望军 / 嗯 所需 token（真实 tokens.txt 的子集）。
const RUNTIME_TOKENS = new Set(['x', 'iǎo', 'ài', 't', 'óng', 'ué', 'zh', 'ōu', 'w', 'àng', 'j', 'ūn', 'ń'])

const BUF_XIAOAI = 'x iǎo ài t óng x ué :1.0 #0.25 @小爱同学\n'
const BUF_ZHOU = 'zh ōu w àng j ūn :1.0 #0.25 @周望军\n'

function createRig(config = {}) {
  const rig = {
    events: [],
    hits: [],
    statuses: [],
    modelCalls: [],
    tokenCalls: [],
    backends: [],
    model: config.model ?? FAKE_MODEL,
    tokens: config.tokens ?? RUNTIME_TOKENS,
    ensureModelImpl: config.ensureModelImpl ?? null,
    loadTokensImpl: config.loadTokensImpl ?? null,
    startImpl: config.startImpl ?? null,
    feedImpl: config.feedImpl ?? null,
    disposeImpl: config.disposeImpl ?? null,
    onHitImpl: config.onHitImpl ?? null,
  }
  rig.runtime = createKwsRuntime({
    cacheDir: '/tmp/kws-fake/cache',
    wakeNames: config.wakeNames,
    getWakeNames: config.getWakeNames,
    keywordOptions: config.keywordOptions,
    restartDelayMs: config.restartDelayMs ?? 0,
    maxRestarts: config.maxRestarts ?? 2,
    broadcast: (event, payload) => {
      rig.events.push([event, payload])
    },
    onHit: (keyword) => {
      rig.hits.push(keyword)
      if (rig.onHitImpl) rig.onHitImpl(keyword)
    },
    onStatus: (status) => {
      rig.statuses.push(status)
    },
    backend: (cfg) => {
      const index = rig.backends.length
      const b = {
        index,
        cfg,
        started: false,
        disposed: false,
        feeds: [],
        resets: 0,
        startCalls: 0,
        disposeCalls: 0,
        async start() {
          b.startCalls++
          if (rig.startImpl) return await rig.startImpl(b, cfg, index)
          b.started = true
        },
        feed(samples) {
          if (rig.feedImpl) return rig.feedImpl(b, samples)
          b.feeds.push(samples)
        },
        reset() {
          b.resets++
        },
        async dispose() {
          b.disposeCalls++
          b.disposed = true
          if (rig.disposeImpl) return await rig.disposeImpl(b)
        },
        // 测试控制：模拟 worker 命中 / 意外退出。
        hit(keyword) {
          cfg.onHit(keyword)
        },
        exit(info = { code: 1, signal: null }) {
          cfg.onExit(info)
        },
      }
      rig.backends.push(b)
      return b
    },
    ensureModel: async (opts) => {
      rig.modelCalls.push(opts)
      if (rig.ensureModelImpl) return await rig.ensureModelImpl(opts)
      return rig.model
    },
    loadTokens: async (model) => {
      rig.tokenCalls.push(model)
      if (rig.loadTokensImpl) return await rig.loadTokensImpl(model)
      return rig.tokens
    },
  })
  return rig
}

function withRig(t, config = {}) {
  const rig = createRig(config)
  t.after(async () => {
    await rig.runtime.dispose()
  })
  return rig
}

const eventsOf = (rig, name) => rig.events.filter(([n]) => n === name).map(([, p]) => p)

async function waitFor(fn, timeoutMs = 1500, label = 'condition') {
  const start = Date.now()
  for (;;) {
    if (await fn()) return
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('初始 idle；空唤醒词列表保持 idle，不加载模型/tokens、不启动 worker', async (t) => {
  const rig = withRig(t)
  assert.deepEqual(rig.runtime.status(), {
    state: 'idle',
    errorCode: null,
    error: null,
    keywords: [],
    rejected: [],
    progress: null,
    downloading: null,
    generation: 0,
  })
  const s = await rig.runtime.refresh([])
  assert.equal(s.state, 'idle')
  assert.equal(s.errorCode, null)
  assert.equal(rig.modelCalls.length, 0)
  assert.equal(rig.tokenCalls.length, 0)
  assert.equal(rig.backends.length, 0)
  assert.equal(rig.events.length, 0, '状态未变不应广播')
  // 未就绪时喂 PCM 直接忽略，不抛错。
  assert.doesNotThrow(() => rig.runtime.feed(new Float32Array(160)))
  assert.doesNotThrow(() => rig.runtime.reset())
})

test('refresh() 无参数时读取 getWakeNames；getWakeNames 抛错回退到已有名称', async (t) => {
  let names = ['小爱同学']
  const rig = withRig(t, {
    wakeNames: ['周望军'],
    getWakeNames: () => {
      if (names === null) throw new Error('settings unavailable')
      return names
    },
  })
  const s1 = await rig.runtime.refresh()
  assert.equal(s1.state, 'ready')
  assert.deepEqual(s1.keywords, ['小爱同学'])
  assert.equal(rig.backends[0].cfg.keywordsBuf, BUF_XIAOAI)
  names = null
  const s2 = await rig.runtime.refresh()
  assert.equal(s2.state, 'ready')
  assert.deepEqual(s2.keywords, ['小爱同学'], '读取设置失败时沿用上次名称，不崩溃')
  assert.equal(rig.backends.length, 1, '名称未变不重建')
})

test('模型未就绪 → error model_download_failed，不启动 worker；再次 refresh 可恢复', async (t) => {
  const rig = withRig(t, {
    ensureModelImpl: async (opts) => {
      opts.broadcast('kws-error', { file: 'onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx', reason: 'checksum_or_download_failed' })
      return null
    },
  })
  const s = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s.state, 'error')
  assert.equal(s.errorCode, 'model_download_failed')
  assert.match(s.error, /encoder-epoch-13-avg-2-chunk-8-left-64\.int8\.onnx/)
  assert.match(s.error, /checksum_or_download_failed/)
  assert.deepEqual(s.keywords, [])
  assert.equal(s.progress, null)
  assert.equal(s.downloading, null)
  assert.equal(rig.backends.length, 0, '模型未就绪不得启动 worker')
  assert.equal(rig.tokenCalls.length, 0, '模型未就绪不读 tokens')
  assert.equal(rig.modelCalls.length, 1)
  assert.equal(rig.modelCalls[0].signal instanceof AbortSignal, true)
  const errEvents = eventsOf(rig, 'kws-error')
  assert.equal(errEvents.length, 1)
  assert.equal(errEvents[0].code, 'model_download_failed')
  const statusEvents = eventsOf(rig, 'kws-status')
  assert.equal(statusEvents.at(-1).state, 'error')
  assert.equal(statusEvents.at(-1).errorCode, 'model_download_failed')

  // feed / reset 在 error 状态被忽略且不崩溃。
  assert.doesNotThrow(() => rig.runtime.feed(new Float32Array(160)))
  assert.doesNotThrow(() => rig.runtime.reset())

  // 模型恢复后再次 refresh：模型重新 ensure，成功启动 worker。
  rig.ensureModelImpl = async () => rig.model
  const recovered = await rig.runtime.refresh(['小爱同学'])
  assert.equal(recovered.state, 'ready')
  assert.deepEqual(recovered.keywords, ['小爱同学'])
  assert.equal(rig.modelCalls.length, 2)
  assert.equal(rig.backends.length, 1)
  assert.equal(rig.backends[0].started, true)
})

test('模型加载进度透传到 loading 状态；ready 后喂 PCM、命中回调/事件、reset', async (t) => {
  let releaseModel
  const gate = new Promise((resolve) => {
    releaseModel = resolve
  })
  const rig = withRig(t, {
    ensureModelImpl: async (opts) => {
      await gate
      opts.broadcast('kws-progress', { file: 'onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx', percent: 50, overall: 42, index: 0, count: 4 })
      return rig.model
    },
  })
  const pending = rig.runtime.refresh(['小爱同学', '周望军'])
  await waitFor(() => rig.modelCalls.length === 1, 1000, 'model ensure start')
  // 加载中：状态 loading，喂 PCM 被忽略。
  assert.equal(rig.runtime.status().state, 'loading')
  assert.equal(rig.runtime.status().progress, 0)
  rig.runtime.feed(new Float32Array(160))
  releaseModel()
  const s = await pending

  // 进度快照：loading + progress=42 + downloading=当前文件。
  const loadingWithProgress = rig.statuses.find((x) => x.state === 'loading' && x.progress === 42)
  assert.ok(loadingWithProgress, '应广播含进度 42 的 loading 状态')
  assert.equal(loadingWithProgress.downloading, 'onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx')

  assert.equal(s.state, 'ready')
  assert.equal(s.errorCode, null)
  assert.equal(s.error, null)
  assert.deepEqual(s.keywords, ['小爱同学', '周望军'])
  assert.equal(s.progress, null)
  assert.equal(s.downloading, null)
  assert.equal(s.generation, 1)
  assert.equal(s.rejected.length, 0)
  assert.equal(rig.backends.length, 1)
  const b = rig.backends[0]
  assert.equal(b.started, true)
  assert.equal(b.feeds.length, 0, 'loading 期间喂的 PCM 不得进入后端')

  // 后端配置：关键词行 + UTF-8 字节数 + 模型路径 + 代号。
  const expectedBuf = BUF_XIAOAI + BUF_ZHOU
  assert.equal(b.cfg.keywordsBuf, expectedBuf)
  assert.equal(b.cfg.keywordsBufSize, Buffer.byteLength(expectedBuf, 'utf8'))
  assert.ok(b.cfg.keywordsBufSize > expectedBuf.length)
  assert.deepEqual(b.cfg.model, FAKE_MODEL)
  assert.equal(b.cfg.generation, 1)

  // ready 后喂 PCM 转发给后端（非 Float32Array 或空数组忽略）。
  const pcm = new Float32Array([0.1, -0.1, 0.2, -0.2])
  rig.runtime.feed(pcm)
  rig.runtime.feed(new Float32Array(0))
  rig.runtime.feed(new Uint16Array(4))
  assert.equal(b.feeds.length, 1)
  assert.equal(b.feeds[0], pcm)

  // 命中：回调 + kws-hit 广播（keyword 为 @display）。
  b.hit('小爱同学')
  assert.deepEqual(rig.hits, ['小爱同学'])
  assert.deepEqual(eventsOf(rig, 'kws-hit'), [{ keyword: '小爱同学' }])

  // reset 透传。
  rig.runtime.reset()
  assert.equal(b.resets, 1)

  // ready 广播。
  assert.deepEqual(eventsOf(rig, 'kws-ready'), [{ keywords: ['小爱同学', '周望军'], generation: 1 }])
})

test('关键词变化：相同关键词不重建；变化后先停旧后端再起新后端；旧后端后续命中被忽略', async (t) => {
  const rig = withRig(t)
  const s1 = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s1.state, 'ready')
  assert.equal(s1.generation, 1)
  assert.equal(rig.backends.length, 1)
  const b1 = rig.backends[0]
  assert.equal(b1.cfg.keywordsBuf, BUF_XIAOAI)

  // 相同关键词再次 refresh：不重建、不重新加载模型/tokens、不广播状态。
  rig.events.length = 0
  const s2 = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s2.state, 'ready')
  assert.equal(s2.generation, 1)
  assert.equal(rig.backends.length, 1)
  assert.equal(b1.disposed, false)
  assert.equal(rig.modelCalls.length, 1)
  assert.equal(rig.tokenCalls.length, 1)
  assert.equal(rig.events.length, 0, '无变化不应广播')

  // 关键词变化：旧后端被 dispose，新后端 generation 递增，模型/tokens 复用。
  const s3 = await rig.runtime.refresh(['周望军'])
  assert.equal(s3.state, 'ready')
  assert.deepEqual(s3.keywords, ['周望军'])
  assert.equal(s3.generation, 2)
  assert.equal(rig.backends.length, 2)
  assert.equal(b1.disposed, true, '旧后端必须释放')
  const b2 = rig.backends[1]
  assert.equal(b2.cfg.keywordsBuf, BUF_ZHOU)
  assert.equal(b2.cfg.keywordsBufSize, Buffer.byteLength(BUF_ZHOU, 'utf8'))
  assert.equal(b2.cfg.generation, 2)
  assert.equal(rig.modelCalls.length, 1, '模型已缓存，不重复 ensure')
  assert.equal(rig.tokenCalls.length, 1, 'tokens 已缓存，不重复读取')

  // 旧后端迟到命中被忽略；新后端命中正常。
  b1.hit('小爱同学')
  assert.deepEqual(rig.hits, [], '旧后端命中必须忽略')
  b2.hit('周望军')
  assert.deepEqual(rig.hits, ['周望军'])

  // 关键词从有到无：停后端回到 idle，不启动新后端。
  const s4 = await rig.runtime.refresh([])
  assert.equal(s4.state, 'idle')
  assert.deepEqual(s4.keywords, [])
  assert.equal(b2.disposed, true)
  assert.equal(rig.backends.length, 2)
})

test('全部语法非法：error no_valid_keywords，不下载模型、不启动 worker', async (t) => {
  const rig = withRig(t)
  const s = await rig.runtime.refresh(['HELLO', '123', '', '小D'])
  assert.equal(s.state, 'error')
  assert.equal(s.errorCode, 'no_valid_keywords')
  assert.equal(s.error, null)
  assert.deepEqual(s.keywords, [])
  assert.deepEqual(
    s.rejected.map((r) => [r.name, r.code]),
    [
      ['HELLO', 'non_chinese'],
      ['123', 'non_chinese'],
      ['', 'empty'],
      ['小D', 'non_chinese'],
    ],
  )
  assert.equal(rig.modelCalls.length, 0, '纯语法非法无需下载模型')
  assert.equal(rig.tokenCalls.length, 0)
  assert.equal(rig.backends.length, 0)
  assert.equal(eventsOf(rig, 'kws-error')[0].code, 'no_valid_keywords')
})

test('混合合法/非法：合法词生效并启动 worker；非法与 OOV 词进 rejected', async (t) => {
  const rig = withRig(t, { tokens: new Set([...RUNTIME_TOKENS].filter((x) => x !== 'zh')) })
  // 周望军 的 zh 不在 token 集合 → oov_token；HELLO 语法非法。
  const s = await rig.runtime.refresh(['周望军', 'HELLO', '小爱同学'])
  assert.equal(s.state, 'ready')
  assert.deepEqual(s.keywords, ['小爱同学'])
  assert.equal(rig.backends.length, 1)
  assert.equal(rig.backends[0].cfg.keywordsBuf, BUF_XIAOAI, 'OOV 词绝不能进入关键词缓冲区')
  assert.deepEqual(
    s.rejected.map((r) => [r.name, r.code]),
    [
      ['HELLO', 'non_chinese'],
      ['周望军', 'oov_token'],
    ],
  )
  const oov = s.rejected.find((r) => r.name === '周望军')
  assert.equal(oov.token, 'zh')
  assert.equal(oov.char, '周')
  assert.equal(oov.index, 0)

  // 只剩 OOV 词：error no_valid_keywords，旧 worker 停止。
  const s2 = await rig.runtime.refresh(['周望军'])
  assert.equal(s2.state, 'error')
  assert.equal(s2.errorCode, 'no_valid_keywords')
  assert.deepEqual(s2.keywords, [])
  assert.equal(s2.rejected[0].code, 'oov_token')
  assert.equal(rig.backends[0].disposed, true, '无可用关键词时应停掉旧 worker')
  assert.equal(rig.backends.length, 1)
})

test('自定义 keywordOptions 写入关键词行', async (t) => {
  const rig = withRig(t, { keywordOptions: { score: 2, threshold: 0.5 } })
  const s = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s.state, 'ready')
  assert.equal(rig.backends[0].cfg.keywordsBuf, 'x iǎo ài t óng x ué :2.0 #0.5 @小爱同学\n')
})

test('tokens 读取失败/为空 → error tokens_unavailable，不启动 worker；再次 refresh 可恢复且不重复 ensure 模型', async (t) => {
  const rig = withRig(t, {
    loadTokensImpl: async () => {
      throw new Error('tokens.txt unreadable')
    },
  })
  const s = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s.state, 'error')
  assert.equal(s.errorCode, 'tokens_unavailable')
  assert.equal(s.error, 'tokens.txt unreadable')
  assert.equal(rig.backends.length, 0)
  assert.equal(rig.modelCalls.length, 1)
  assert.equal(rig.tokenCalls.length, 1)

  rig.loadTokensImpl = async () => new Set()
  const s2 = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s2.state, 'error')
  assert.equal(s2.errorCode, 'tokens_unavailable')
  assert.equal(s2.error, 'tokens.txt is empty')
  assert.equal(rig.modelCalls.length, 1, '模型成功后缓存，不重复 ensure')
  assert.equal(rig.tokenCalls.length, 2)
  assert.equal(rig.backends.length, 0)

  rig.loadTokensImpl = null
  const s3 = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s3.state, 'ready')
  assert.equal(rig.backends.length, 1)
})

test('后端启动失败 → error worker_start_failed（不崩溃）；再次 refresh 成功恢复', async (t) => {
  let attempts = 0
  const rig = withRig(t, {
    startImpl: async (b) => {
      attempts++
      if (attempts === 1) throw new Error('worker boom')
      b.started = true
    },
  })
  const s = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s.state, 'error')
  assert.equal(s.errorCode, 'worker_start_failed')
  assert.equal(s.error, 'worker boom')
  assert.deepEqual(s.keywords, ['小爱同学'])
  assert.equal(rig.backends.length, 1)
  assert.equal(rig.backends[0].disposed, true, '启动失败的后端应被清理')
  assert.equal(rig.backends[0].started, false)
  assert.equal(eventsOf(rig, 'kws-error').at(-1).code, 'worker_start_failed')
  assert.equal(rig.runtime.status().state, 'error')
  assert.doesNotThrow(() => rig.runtime.feed(new Float32Array(160)))

  // 重试：缓存模型/tokens 复用，重新创建后端成功。
  const s2 = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s2.state, 'ready')
  assert.equal(s2.generation, 2)
  assert.equal(rig.backends.length, 2)
  assert.equal(rig.modelCalls.length, 1)
  assert.equal(rig.tokenCalls.length, 1)
})

test('后端 feed/命中回调抛异常不导致崩溃', async (t) => {
  const rig = withRig(t, {
    onHitImpl: () => {
      throw new Error('hit callback boom')
    },
    feedImpl: () => {
      throw new Error('feed boom')
    },
  })
  const s = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s.state, 'ready')
  assert.doesNotThrow(() => rig.runtime.feed(new Float32Array(4)))
  assert.doesNotThrow(() => rig.backends[0].hit('小爱同学'))
  // 回调先记录命中，再抛错；kws-hit 仍应广播。
  assert.deepEqual(rig.hits, ['小爱同学'])
  assert.deepEqual(eventsOf(rig, 'kws-hit'), [{ keyword: '小爱同学' }])
  assert.equal(rig.runtime.status().state, 'ready')
})

test('worker 意外退出：报 error worker_exited 并自动恢复；次数用尽后保持 error，显式 refresh 重置', async (t) => {
  const rig = withRig(t, { restartDelayMs: 0, maxRestarts: 1 })
  await rig.runtime.refresh(['小爱同学'])
  assert.equal(rig.backends.length, 1)
  const b1 = rig.backends[0]
  assert.equal(b1.cfg.keywordsBuf, BUF_XIAOAI)

  // 第一次退出：立即进入 error，随后自动重建一个新后端（同关键词，generation+1）。
  b1.exit({ code: 137, signal: null })
  assert.equal(rig.runtime.status().state, 'error')
  assert.equal(rig.runtime.status().errorCode, 'worker_exited')
  assert.match(rig.runtime.status().error, /137/)
  assert.equal(eventsOf(rig, 'kws-error').at(-1).code, 'worker_exited')
  await waitFor(() => rig.backends.length === 2 && rig.runtime.status().state === 'ready', 1500, 'auto recovery')
  const b2 = rig.backends[1]
  assert.equal(rig.runtime.status().generation, 2)
  assert.deepEqual(rig.runtime.status().keywords, ['小爱同学'])
  assert.equal(b2.cfg.keywordsBuf, BUF_XIAOAI)
  assert.equal(rig.modelCalls.length, 1, '恢复不重复下载模型')
  assert.deepEqual(eventsOf(rig, 'kws-ready').at(-1), { keywords: ['小爱同学'], generation: 2 })

  // 旧后端迟到命中/退出不影响新后端。
  b1.hit('小爱同学')
  b1.exit({ code: 9 })
  assert.deepEqual(rig.hits, [])
  assert.equal(rig.runtime.status().state, 'ready')

  // 第二次退出：自动恢复次数已达上限（maxRestarts=1），保持 error，不再新建后端。
  b2.exit({ code: 1 })
  assert.equal(rig.runtime.status().state, 'error')
  assert.equal(rig.runtime.status().errorCode, 'worker_exited')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(rig.backends.length, 2, '达到 maxRestarts 后不再自动恢复')

  // 显式 refresh 重置计数并重新启动。
  const s = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s.state, 'ready')
  assert.equal(s.generation, 3)
  assert.equal(rig.backends.length, 3)
})

test('退出后的自动恢复若启动失败 → error worker_start_failed，不无限重试', async (t) => {
  let starts = 0
  const rig = withRig(t, {
    restartDelayMs: 0,
    maxRestarts: 2,
    startImpl: async (b) => {
      starts++
      if (starts >= 2) throw new Error('restart boom')
      b.started = true
    },
  })
  await rig.runtime.refresh(['小爱同学'])
  rig.backends[0].exit({ code: 2 })
  await waitFor(() => rig.runtime.status().errorCode === 'worker_start_failed', 1500, 'recovery start failure')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(rig.backends.length, 2)
  assert.equal(rig.runtime.status().state, 'error')
  assert.equal(rig.runtime.status().error, 'restart boom')
})

test('dispose：终止后端、回到 idle、清恢复定时器，重复调用幂等，之后回调/刷新均无效', async (t) => {
  const rig = withRig(t, { restartDelayMs: 20, maxRestarts: 2 })
  await rig.runtime.refresh(['小爱同学'])
  const b = rig.backends[0]
  const p1 = rig.runtime.dispose()
  const p2 = rig.runtime.dispose()
  assert.equal(p1, p2, 'dispose 应幂等返回同一 Promise')
  await p1
  const st = rig.runtime.status()
  assert.equal(st.state, 'idle')
  assert.equal(st.errorCode, null)
  assert.equal(st.keywords.length, 0)
  assert.equal(b.disposed, true)
  assert.equal(b.disposeCalls, 1)
  assert.equal(eventsOf(rig, 'kws-status').at(-1).state, 'idle')

  // dispose 后：feed/reset 无操作；命中与退出回调被忽略；refresh 不触发加载。
  const feedsBefore = b.feeds.length
  assert.doesNotThrow(() => rig.runtime.feed(new Float32Array(8)))
  assert.doesNotThrow(() => rig.runtime.reset())
  assert.equal(b.feeds.length, feedsBefore)
  b.hit('小爱同学')
  b.exit({ code: 1 })
  assert.deepEqual(rig.hits, [])
  const s = await rig.runtime.refresh(['小爱同学'])
  assert.equal(s.state, 'idle')
  assert.equal(rig.backends.length, 1)
  assert.equal(rig.modelCalls.length, 1)
  await rig.runtime.dispose()
  assert.equal(b.disposeCalls, 1, '重复 dispose 不应再次调用后端 dispose')
})

test('dispose 在恢复等待期间：清定时器，不创建新后端', async (t) => {
  const rig = withRig(t, { restartDelayMs: 40, maxRestarts: 2 })
  await rig.runtime.refresh(['小爱同学'])
  rig.backends[0].exit({ code: 5 })
  assert.equal(rig.runtime.status().state, 'error')
  await rig.runtime.dispose()
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(rig.backends.length, 1, 'dispose 后不得再自动恢复')
  assert.equal(rig.runtime.status().state, 'idle')
})

test('dispose 中止在途模型下载：signal aborted，不启动 worker，dispose 可完成', async (t) => {
  const rig = withRig(t, {
    ensureModelImpl: (opts) =>
      new Promise((resolve) => {
        if (opts.signal.aborted) return resolve(null)
        opts.signal.addEventListener('abort', () => resolve(null), { once: true })
      }),
  })
  const refreshP = rig.runtime.refresh(['小爱同学'])
  await waitFor(() => rig.modelCalls.length === 1, 1000, 'model ensure start')
  assert.equal(rig.modelCalls[0].signal.aborted, false)
  await rig.runtime.dispose()
  await refreshP
  assert.equal(rig.modelCalls[0].signal.aborted, true, 'dispose 必须 abort 在途下载 signal')
  assert.equal(rig.backends.length, 0)
  assert.equal(rig.runtime.status().state, 'idle')
  assert.equal(eventsOf(rig, 'kws-ready').length, 0)
})

test('dispose 在 worker 启动等待期间：终止在途后端并完成，不进入 ready', async (t) => {
  let rejectStart = null
  const rig = withRig(t, {
    startImpl: () =>
      new Promise((_resolve, reject) => {
        rejectStart = reject
      }),
    disposeImpl: () => {
      rejectStart?.(new Error('disposed before ready'))
    },
  })
  const refreshP = rig.runtime.refresh(['小爱同学'])
  await waitFor(() => rig.backends.length === 1 && rig.backends[0].startCalls === 1, 1000, 'backend start')
  await rig.runtime.dispose()
  await refreshP
  assert.equal(rig.backends.length, 1)
  assert.equal(rig.backends[0].disposed, true)
  assert.equal(rig.runtime.status().state, 'idle')
  assert.equal(eventsOf(rig, 'kws-ready').length, 0)
})

// ---------------------------------------------------------------------------
// kws-worker.ts 的纯逻辑面（不启动 worker / 不加载原生模型）
// ---------------------------------------------------------------------------

test('worker 配置锁定：16k/80、numThreads:1、maxActivePaths:4、numTrailingBlanks:1、1.0/0.25、keywordsBufSize 为 UTF-8 字节数', () => {
  const buf = BUF_XIAOAI + BUF_ZHOU
  const data = {
    encoder: '/m/encoder.onnx',
    decoder: '/m/decoder.onnx',
    joiner: '/m/joiner.onnx',
    tokens: '/m/tokens.txt',
    keywordsBuf: buf,
    keywordsBufSize: Buffer.byteLength(buf, 'utf8'),
  }
  const cfg = buildKeywordSpotterConfig(data)
  assert.deepEqual(KWS_FEATURE_CONFIG, { sampleRate: 16000, featureDim: 80 })
  assert.equal(KWS_NUM_THREADS, 1)
  assert.equal(KWS_MAX_ACTIVE_PATHS, 4)
  assert.equal(KWS_NUM_TRAILING_BLANKS, 1)
  assert.equal(KWS_KEYWORDS_SCORE, 1.0)
  assert.equal(KWS_KEYWORDS_THRESHOLD, 0.25)

  assert.deepEqual(cfg.featConfig, { sampleRate: 16000, featureDim: 80 })
  assert.deepEqual(cfg.modelConfig.transducer, { encoder: '/m/encoder.onnx', decoder: '/m/decoder.onnx', joiner: '/m/joiner.onnx' })
  assert.equal(cfg.modelConfig.tokens, '/m/tokens.txt')
  assert.equal(cfg.modelConfig.numThreads, 1)
  assert.equal(cfg.modelConfig.provider, 'cpu')
  assert.equal(cfg.maxActivePaths, 4)
  assert.equal(cfg.numTrailingBlanks, 1)
  assert.equal(cfg.keywordsScore, 1.0)
  assert.equal(cfg.keywordsThreshold, 0.25)
  assert.equal(cfg.keywordsBuf, buf)
  assert.equal(cfg.keywordsBufSize, Buffer.byteLength(buf, 'utf8'))
  assert.ok(cfg.keywordsBufSize > buf.length, '中文 @display 与带调韵母 → UTF-8 字节数大于 JS 长度')

  // 传错 keywordsBufSize（如误用 JS 字符长度）时以 UTF-8 字节数为准。
  const fixed = buildKeywordSpotterConfig({ ...data, keywordsBufSize: buf.length })
  assert.equal(fixed.keywordsBufSize, Buffer.byteLength(buf, 'utf8'))
  const fixedZero = buildKeywordSpotterConfig({ ...data, keywordsBufSize: 0 })
  assert.equal(fixedZero.keywordsBufSize, Buffer.byteLength(buf, 'utf8'))
})

test('auditKeywordTokens：OOV 防御性兜底（未知 token / 空关键词行被识别）', () => {
  const tokensText = '<blk> 0\nx 179\niǎo 126\nài 183\nt 140\nóng 213\nué 159\nzh 182\nōu 242\nw 178\nàng 186\nj 127\nūn 244\nń 238\n'
  const okBuf = 'x iǎo ài t óng x ué :1.0 #0.25 @小爱同学\nzh ōu w àng j ūn :1.0 #0.25 @周望军\n'
  const ok = auditKeywordTokens(tokensText, okBuf)
  assert.equal(ok.keywordCount, 2)
  assert.deepEqual(ok.unknown, [])

  // 模型 tokens.txt 没有 ǹg（嗯 的 pinyin-pro 原始输出）：若漏到 worker，必须在构造原生对象前拦下。
  const bad = auditKeywordTokens(tokensText, 'ǹg :1.0 #0.25 @嗯\nx iǎo BADTOKEN :1.0 #0.25 @坏词\n')
  assert.equal(bad.keywordCount, 2)
  assert.deepEqual(bad.unknown.sort(), ['BADTOKEN', 'ǹg'].sort())

  // 只有标记、没有 token 的行；空行忽略；无 @ 的 token-only 行仍算关键词。
  const edge = auditKeywordTokens(tokensText, '\n\n:1.0 #0.25 @空\nx iǎo :1.0 #0.25 @小\n')
  assert.equal(edge.keywordCount, 2)
  assert.deepEqual(edge.unknown, ['<no-tokens>'])
})

test('worker 在 ready 之后、登记之前退出：不得停在 ready；报 worker_exited 并恢复重建', async (t) => {
  let starts = 0
  const rig = withRig(t, {
    restartDelayMs: 0,
    maxRestarts: 2,
    startImpl: async (b, cfg, index) => {
      starts += 1
      if (index === 0) {
        // 模拟 start() 期间/返回前 worker 退出（旧实现因 backend 尚未登记被忽略）
        cfg.onExit({ code: 1, signal: null })
      }
      b.started = true
    },
  })
  await rig.runtime.refresh(['小爱同学'])
  // 第一次启动的退出必须被结算为错误并安排恢复
  const afterFirst = rig.statuses.map((s) => s.state)
  assert.ok(afterFirst.includes('error'), '启动期退出应进入 error，而不是停在 ready')
  await waitFor(async () => (await rig.runtime.status()).state === 'ready' && rig.backends.length === 2, 2000, 'recovered ready')
  const st = await rig.runtime.status()
  assert.equal(st.state, 'ready')
  assert.equal(st.keywords[0], '小爱同学')
  assert.equal(rig.backends[0].disposeCalls >= 1, true, '半死 worker 必须被释放')
  assert.equal(rig.backends[1].started, true)
  assert.equal(starts, 2)
})
