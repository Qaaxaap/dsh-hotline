/**
 * KWS 模型清单/下载行为测试（src/kws-model.ts + models.ts 的 ModelScope 支持）。
 *
 * 运行：node --test test/kws-model.test.mjs
 *
 * 全部离线：globalThis.fetch 桩化，用测试自有内容 + 自算 SHA（保留生产 file 路径与 revision，
 * 只替换 sha256/size），验证 URL 形态、SHA 校验、缓存命中、断点续传、上游重试、重定向白名单、
 * 进度/错误事件与 tokens-only 快速校验；不下载真实模型、不访问网络。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { redirectHostAllowed, validateModelHost } from '../src/models.ts'
import {
  KWS_MODEL_FALLBACK_HOST,
  KWS_MODEL_FILES,
  KWS_MODEL_HOST,
  KWS_MODEL_REPO,
  KWS_MODEL_REVISION,
  ensureKwsModel,
  ensureKwsTokens,
  kwsModelPaths,
  kwsModelStatus,
  kwsOverallProgress,
  loadKwsTokens,
} from '../src/kws-model.ts'

const originalFetch = globalThis.fetch
after(() => {
  globalThis.fetch = originalFetch
})

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

/** 测试自有内容：tokens 是可供解析的小 tokens.txt，其余文件只求唯一可校验。 */
function contentFor(spec) {
  if (spec.role === 'tokens') return Buffer.from('ń 238\nzh 182\nx 179\niǎo 126\n', 'utf8')
  return Buffer.from(`kws-fixture:${spec.role}:${spec.file}\n`, 'utf8')
}

/** 保留生产 file/revision，替换 sha256/size，使离线测试可走完整 SHA 校验路径。 */
const CUSTOM_FILES = KWS_MODEL_FILES.map((f) => {
  const content = contentFor(f)
  return { ...f, sha256: sha256(content), size: content.length }
})
const CUSTOM_CONTENT = new Map(CUSTOM_FILES.map((f) => [f.file, contentFor(f)]))

function makeTempDir(t, prefix = 'kws-model-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

let fetchCalls = []
function stubFetch(handler) {
  fetchCalls = []
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init: init ?? {} })
    return handler(String(url), init ?? {})
  }
}

function urlFor(file, host = KWS_MODEL_HOST) {
  return `${host}/${KWS_MODEL_REPO}/resolve/${KWS_MODEL_REVISION}/${file}`
}

function fileFromUrl(url) {
  const prefixes = [KWS_MODEL_HOST, KWS_MODEL_FALLBACK_HOST].map((h) => `${h}/${KWS_MODEL_REPO}/resolve/${KWS_MODEL_REVISION}/`)
  for (const p of prefixes) if (url.startsWith(p)) return url.slice(p.length)
  return null
}

function bodyStream(buf) {
  return new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(buf))
      c.close()
    },
  })
}

function okResponse(url, buf, status = 200, extraHeaders = {}) {
  return {
    url,
    status,
    headers: {
      get: (key) => {
        const k = String(key).toLowerCase()
        if (k === 'content-length') return String(buf.length)
        return extraHeaders[k] ?? null
      },
    },
    body: bodyStream(buf),
  }
}

function notFound(url) {
  return { url, status: 404, headers: { get: () => null }, body: null }
}

function eventsOf(events, name) {
  return events.filter(([n]) => n === name).map(([, p]) => p)
}

test('模型清单固定：ModelScope 仓库/revision、4 个运行文件、chunk-8 encoder 与给定 SHA', () => {
  assert.equal(KWS_MODEL_REPO, 'pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20')
  assert.equal(KWS_MODEL_REVISION, '541d04e28be57efc6fdf46a341da09e043a37b52')
  assert.equal(KWS_MODEL_HOST, 'https://www.modelscope.cn/models')
  assert.equal(KWS_MODEL_FALLBACK_HOST, 'https://modelscope.cn/models')
  // 给定 URL 模板：https://www.modelscope.cn/models/<repo>/resolve/<rev>/<path>
  assert.equal(
    urlFor('onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx'),
    'https://www.modelscope.cn/models/pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20/resolve/541d04e28be57efc6fdf46a341da09e043a37b52/onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx',
  )

  assert.equal(KWS_MODEL_FILES.length, 4)
  const byRole = Object.fromEntries(KWS_MODEL_FILES.map((f) => [f.role, f]))
  assert.equal(byRole.encoder.file, 'onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx')
  assert.equal(byRole.encoder.sha256, '2ca84d6bfe73e1ea3c9c49f600f7cad1c9ddd423c53c906b8bfe802444dd78d5')
  assert.equal(byRole.encoder.size, 4600657)
  assert.equal(byRole.decoder.file, 'onnx/decoder-epoch-13-avg-2-chunk-16-left-64.onnx')
  assert.equal(byRole.decoder.sha256, '63a22dd60f40fff082ac3e09afa507f6787da36df76ded2fbe145fa233e22c21')
  assert.equal(byRole.decoder.size, 759829)
  assert.equal(byRole.joiner.file, 'onnx/joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx')
  assert.equal(byRole.joiner.sha256, '190d4067b4cc20b72a42a1916e69d92052000fb7051a427ebb1bc72a69207dc1')
  assert.equal(byRole.joiner.size, 86629)
  assert.equal(byRole.tokens.file, 'data/lang_phone/tokens.txt')
  assert.equal(byRole.tokens.sha256, '2d3f32311f9b692b964da3c90e830258d3e78e013cb0c992dbfb15cd5a1a71b0')
  assert.equal(byRole.tokens.size, 1928)
  assert.ok(KWS_MODEL_FILES.every((f) => f.revision === KWS_MODEL_REVISION), '所有文件必须同一固定 revision')
  assert.equal(
    KWS_MODEL_FILES.reduce((s, f) => s + f.size, 0),
    4600657 + 759829 + 86629 + 1928,
  )
})

test('kwsOverallProgress 按字节加权，跨越文件单调累计到 100', () => {
  const files = [KWS_MODEL_FILES[0], KWS_MODEL_FILES[1]]
  assert.equal(kwsOverallProgress(files, KWS_MODEL_FILES[0].file, 0), 0)
  assert.equal(kwsOverallProgress(files, KWS_MODEL_FILES[0].file, 100), Math.round((4600657 / (4600657 + 759829)) * 100))
  assert.equal(kwsOverallProgress(files, KWS_MODEL_FILES[1].file, 0), Math.round((4600657 / (4600657 + 759829)) * 100))
  assert.equal(kwsOverallProgress(files, KWS_MODEL_FILES[1].file, 100), 100)
  assert.equal(kwsOverallProgress([KWS_MODEL_FILES[0], KWS_MODEL_FILES[1]], KWS_MODEL_FILES[1].file, 50), 93)
  assert.equal(kwsOverallProgress(files, 'unknown', 42), 42)
  assert.equal(kwsOverallProgress(files, KWS_MODEL_FILES[0].file, 150), Math.round((4600657 / (4600657 + 759829)) * 100))
  assert.equal(kwsOverallProgress(files, KWS_MODEL_FILES[0].file, -5), 0)
  assert.equal(kwsOverallProgress([{ file: 'a', size: 100 }, { file: 'b', size: 300 }], 'a', 50), 13)
  assert.equal(kwsOverallProgress([{ file: 'a', size: 100 }, { file: 'b', size: 300 }], 'b', 50), 63)
  assert.equal(kwsOverallProgress([{ file: 'a', size: 0 }], 'a', 50), 50)
})

test('ensureKwsModel：按固定 URL 下载 4 个文件 → SHA 校验 → 落盘；CDN 重定向子域放行；二次调用 0 网络', async (t) => {
  const dir = makeTempDir(t)
  const events = []
  stubFetch((url) => {
    const file = fileFromUrl(url)
    const content = file ? CUSTOM_CONTENT.get(file) : null
    if (!content) return notFound(url)
    // 模拟真实 ModelScope：resolve 302 到 cdn-lfs-*.modelscope.cn，响应最终 URL 是 CDN 子域。
    return okResponse(`https://cdn-lfs-cn-1.modelscope.cn/prod/lfs-objects/${file}`, content)
  })
  const paths = await ensureKwsModel({
    cacheDir: dir,
    files: CUSTOM_FILES,
    broadcast: (event, payload) => events.push([event, payload]),
  })
  assert.ok(paths, '下载应成功')
  assert.deepEqual(paths, kwsModelPaths(dir, CUSTOM_FILES))
  assert.equal(paths.repoDir, join(dir, KWS_MODEL_REPO))

  // URL 形态与顺序：4 个文件各一次，全部命中主上游。
  assert.equal(fetchCalls.length, 4)
  assert.deepEqual(
    fetchCalls.map((c) => c.url),
    KWS_MODEL_FILES.map((f) => urlFor(f.file, KWS_MODEL_HOST)),
  )
  assert.ok(fetchCalls.every((c) => c.url.startsWith('https://www.modelscope.cn/models/')), '只应访问 ModelScope 固定主上游')

  // 文件落在固定 repo 目录内且内容与 SHA 对应。
  for (const f of CUSTOM_FILES) {
    const local = join(paths.repoDir, f.file)
    assert.ok(existsSync(local), local)
    assert.deepEqual(readFileSync(local), CUSTOM_CONTENT.get(f.file))
    assert.ok(!existsSync(`${local}.part`), '成功后不应残留 .part')
  }

  // 进度事件：4 个文件各一次（桩 body 单块），index/count/percent/overall 正确。
  const progress = eventsOf(events, 'kws-progress')
  assert.equal(progress.length, 4)
  assert.deepEqual(progress.map((p) => p.file), KWS_MODEL_FILES.map((f) => f.file))
  assert.deepEqual(progress.map((p) => p.index), [0, 1, 2, 3])
  assert.ok(progress.every((p) => p.count === 4 && p.percent === 100))
  assert.equal(progress[0].overall, kwsOverallProgress(CUSTOM_FILES, CUSTOM_FILES[0].file, 100))
  assert.equal(progress[3].overall, 100)
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i].overall >= progress[i - 1].overall, '总进度单调不减')
  assert.equal(eventsOf(events, 'kws-error').length, 0)

  // 缓存命中：文件与 SHA 未变 → 不发起任何请求。
  fetchCalls = []
  events.length = 0
  const again = await ensureKwsModel({ cacheDir: dir, files: CUSTOM_FILES, broadcast: (e, p) => events.push([e, p]) })
  assert.ok(again)
  assert.equal(fetchCalls.length, 0, '已校验且未变的缓存不得重新下载')
  assert.equal(eventsOf(events, 'kws-progress').length, 0)
})

test('ensureKwsModel：上游返回内容 SHA 不匹配 → 失败、kws-error、清理 .part（不落盘）', async (t) => {
  const dir = makeTempDir(t)
  const events = []
  const first = CUSTOM_FILES[0]
  stubFetch((url) => okResponse(url, Buffer.from('tampered bytes')))
  const paths = await ensureKwsModel({
    cacheDir: dir,
    files: CUSTOM_FILES,
    broadcast: (event, payload) => events.push([event, payload]),
  })
  assert.equal(paths, null)
  // 首个文件在 2 个上游各失败一次。
  assert.equal(fetchCalls.length, 2)
  assert.ok(fetchCalls[0].url.startsWith(`https://www.modelscope.cn/models/${KWS_MODEL_REPO}/resolve/${KWS_MODEL_REVISION}/`))
  assert.ok(fetchCalls[1].url.startsWith(`https://modelscope.cn/models/${KWS_MODEL_REPO}/resolve/${KWS_MODEL_REVISION}/`), 'www 失败后应重试裸域上游')
  const errs = eventsOf(events, 'kws-error')
  assert.equal(errs.length, 1)
  assert.equal(errs[0].file, first.file)
  assert.equal(errs[0].reason, 'checksum_or_download_failed')
  assert.ok(!existsSync(join(dir, KWS_MODEL_REPO, first.file)), '校验失败的文件不得落盘')
  assert.ok(!existsSync(join(dir, KWS_MODEL_REPO, `${first.file}.part`)), '校验失败的 .part 必须清理')
  assert.equal(eventsOf(events, 'kws-progress').length, 2, '两个上游各下载一次后校验失败（各产生一次进度事件）')
})

test('ensureKwsModel：本地已存在损坏文件 → 删除并按 SHA 自愈重下', async (t) => {
  const dir = makeTempDir(t)
  const first = CUSTOM_FILES[0]
  const local = join(dir, KWS_MODEL_REPO, first.file)
  mkdirSync(dirname(local), { recursive: true })
  writeFileSync(local, 'corrupted local copy')
  stubFetch((url) => {
    const file = fileFromUrl(url)
    const content = file ? CUSTOM_CONTENT.get(file) : null
    return content ? okResponse(url, content) : notFound(url)
  })
  const paths = await ensureKwsModel({ cacheDir: dir, files: CUSTOM_FILES })
  assert.ok(paths)
  assert.equal(fetchCalls.length, 4, '损坏文件应触发全部文件重新下载')
  assert.deepEqual(readFileSync(local), CUSTOM_CONTENT.get(first.file))
})

test('ensureKwsModel：断点续传复用 .part（Range → 206），补齐后 SHA 通过', async (t) => {
  const dir = makeTempDir(t)
  const first = CUSTOM_FILES[0]
  const content = CUSTOM_CONTENT.get(first.file)
  const local = join(dir, KWS_MODEL_REPO, first.file)
  mkdirSync(dirname(local), { recursive: true })
  const half = Math.floor(content.length / 2)
  writeFileSync(`${local}.part`, content.subarray(0, half))
  let firstRange = null
  stubFetch((url, init) => {
    const file = fileFromUrl(url)
    const body = file ? CUSTOM_CONTENT.get(file) : null
    if (!body) return notFound(url)
    const range = init.headers && init.headers.range
    if (file === first.file && range) {
      firstRange = range
      const start = Number(/^bytes=(\d+)-$/.exec(range)?.[1] ?? 0)
      const rest = body.subarray(start)
      return okResponse(url, rest, 206, { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` })
    }
    return okResponse(url, body)
  })
  const paths = await ensureKwsModel({ cacheDir: dir, files: CUSTOM_FILES })
  assert.ok(paths)
  assert.equal(firstRange, `bytes=${half}-`, '应带 Range 从 .part 已有长度续传')
  assert.deepEqual(readFileSync(local), content)
  assert.ok(!existsSync(`${local}.part`))
  assert.equal(fetchCalls.length, 4)
})

test('ensureKwsModel：上游 404 → 自动重试裸域上游 `modelscope.cn` 成功', async (t) => {
  const dir = makeTempDir(t)
  stubFetch((url) => {
    if (url.startsWith(`${KWS_MODEL_HOST}/`)) return notFound(url) // www 上游 404
    const file = fileFromUrl(url)
    const content = file ? CUSTOM_CONTENT.get(file) : null
    return content ? okResponse(url, content) : notFound(url)
  })
  const paths = await ensureKwsModel({ cacheDir: dir, files: CUSTOM_FILES })
  assert.ok(paths, '备用上游应完成下载')
  assert.equal(fetchCalls.length, 8, '每个文件：www 失败 1 次 + 裸域成功 1 次')
  for (const f of KWS_MODEL_FILES) {
    assert.ok(fetchCalls.some((c) => c.url === urlFor(f.file, KWS_MODEL_HOST)))
    assert.ok(fetchCalls.some((c) => c.url === urlFor(f.file, KWS_MODEL_FALLBACK_HOST)))
  }
  for (const f of CUSTOM_FILES) assert.deepEqual(readFileSync(join(dir, KWS_MODEL_REPO, f.file)), CUSTOM_CONTENT.get(f.file))
})

test('ensureKwsModel：重定向到非白名单域名 → 拒绝（不采纳响应体、不落盘）', async (t) => {
  const dir = makeTempDir(t)
  const events = []
  const first = CUSTOM_FILES[0]
  stubFetch((url) => okResponse('https://evil.example/steal', CUSTOM_CONTENT.get(first.file)))
  const paths = await ensureKwsModel({
    cacheDir: dir,
    files: CUSTOM_FILES,
    broadcast: (event, payload) => events.push([event, payload]),
  })
  assert.equal(paths, null)
  assert.equal(fetchCalls.length, 2, '主/备上游各一次，均因重定向越界被拒')
  assert.ok(!existsSync(join(dir, KWS_MODEL_REPO, first.file)))
  assert.equal(eventsOf(events, 'kws-error')[0]?.file, first.file)
})

test('重定向白名单：modelscope.cn 及 CDN 子域放行；用户可配 modelHost 的 HF 白名单不被放宽', () => {
  // 重定向白名单：ModelScope resolve 会 302 到 cdn-lfs-cn-*.modelscope.cn。
  assert.equal(redirectHostAllowed('https://www.modelscope.cn/models/x', false), true)
  assert.equal(redirectHostAllowed('https://cdn-lfs-cn-1.modelscope.cn/prod/lfs-objects/x', false), true)
  assert.equal(redirectHostAllowed('https://modelscope.cn/models/x', false), true)
  assert.equal(redirectHostAllowed('https://modelscope.cn.evil.com/x', false), false)
  assert.equal(redirectHostAllowed('https://evil-modelscope.cn/x', false), false)
  // 既有 HF 白名单行为不变。
  assert.equal(redirectHostAllowed('https://huggingface.co/x', false), true)
  assert.equal(redirectHostAllowed('https://cdn-lfs.huggingface.co/x', false), true)
  assert.equal(redirectHostAllowed('https://hf-mirror.com/x', false), true)
  assert.equal(redirectHostAllowed('https://attacker-hf.co/x', false), false)
  assert.equal(redirectHostAllowed('http://modelscope.cn/x', false), false)

  // 用户可配 modelHost 仍只接受 HF 白名单（不因 KWS 下载而放宽）。
  assert.equal(validateModelHost('https://huggingface.co', false), 'https://huggingface.co')
  assert.equal(validateModelHost('https://www.modelscope.cn', false), null)
  assert.equal(validateModelHost('https://www.modelscope.cn/models', false), null)
  assert.equal(validateModelHost('https://evil.example', false), null)
})

test('ensureKwsModel：预中止 signal 不发起请求、不广播错误', async (t) => {
  const dir = makeTempDir(t)
  const events = []
  const ac = new AbortController()
  ac.abort(new Error('disposed'))
  stubFetch((url) => notFound(url))
  const paths = await ensureKwsModel({
    cacheDir: dir,
    files: CUSTOM_FILES,
    signal: ac.signal,
    broadcast: (event, payload) => events.push([event, payload]),
  })
  assert.equal(paths, null)
  assert.equal(fetchCalls.length, 0)
  assert.equal(events.length, 0)
})

test('ensureKwsTokens：只下载并解析 tokens.txt（~2KB），不下载模型权重', async (t) => {
  const dir = makeTempDir(t)
  const events = []
  stubFetch((url) => {
    const file = fileFromUrl(url)
    const content = file ? CUSTOM_CONTENT.get(file) : null
    return content ? okResponse(url, content) : notFound(url)
  })
  const res = await ensureKwsTokens({
    cacheDir: dir,
    files: CUSTOM_FILES,
    broadcast: (event, payload) => events.push([event, payload]),
  })
  assert.ok(res)
  assert.deepEqual([...res.tokens].sort(), ['iǎo', 'x', 'zh', 'ń'])
  assert.equal(res.tokensPath, join(dir, KWS_MODEL_REPO, 'data/lang_phone/tokens.txt'))
  assert.equal(fetchCalls.length, 1)
  assert.equal(fetchCalls[0].url, urlFor('data/lang_phone/tokens.txt'))
  assert.ok(!existsSync(join(dir, KWS_MODEL_REPO, 'onnx')), '只确保 tokens 时不应下载 onnx 权重')
  const progress = eventsOf(events, 'kws-progress')
  assert.equal(progress.length, 1)
  assert.deepEqual({ index: progress[0].index, count: progress[0].count, overall: progress[0].overall }, { index: 0, count: 1, overall: 100 })
})

test('loadKwsTokens：读取 tokens.txt 并返回 token 集合', async (t) => {
  const dir = makeTempDir(t)
  const p = join(dir, 'tokens.txt')
  writeFileSync(p, '\uFEFF<blk> 0\nń 238\nzh 182\n')
  const set = await loadKwsTokens(p)
  assert.deepEqual([...set].sort(), ['<blk>', 'zh', 'ń'].sort())
  await assert.rejects(() => loadKwsTokens(join(dir, 'missing.txt')))
})

test('kwsModelStatus：空缓存未就绪；写齐文件后 ready/tokensReady，大小与清单一致', (t) => {
  const dir = makeTempDir(t)
  const empty = kwsModelStatus(dir)
  assert.equal(empty.repo, KWS_MODEL_REPO)
  assert.equal(empty.revision, KWS_MODEL_REVISION)
  assert.equal(empty.repoDir, join(dir, KWS_MODEL_REPO))
  assert.equal(empty.ready, false)
  assert.equal(empty.tokensReady, false)
  assert.equal(empty.size, 0)
  assert.equal(empty.totalSize, KWS_MODEL_FILES.reduce((s, f) => s + f.size, 0))
  assert.equal(empty.files.length, 4)
  assert.ok(empty.files.every((f) => f.exists === false && f.size === 0))
  assert.deepEqual(empty.files.map((f) => f.name), KWS_MODEL_FILES.map((f) => f.file))
  assert.deepEqual(empty.files.map((f) => f.expectedSize), KWS_MODEL_FILES.map((f) => f.size))

  // 只写 encoder + tokens：仍有文件缺失 → ready=false，但 tokensReady=true。
  const paths = kwsModelPaths(dir)
  for (const f of KWS_MODEL_FILES) {
    if (f.role !== 'encoder' && f.role !== 'tokens') continue
    const p = join(dir, KWS_MODEL_REPO, f.file)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, Buffer.alloc(10, 1))
  }
  const partial = kwsModelStatus(dir)
  assert.equal(partial.ready, false)
  assert.equal(partial.tokensReady, true)
  assert.equal(partial.size, 20)
  assert.equal(partial.files.find((f) => f.role === 'encoder').exists, true)
  assert.equal(partial.files.find((f) => f.role === 'decoder').exists, false)

  // 写齐 4 个非空文件 → ready=true / tokensReady=true。
  for (const f of KWS_MODEL_FILES) {
    const p = join(dir, KWS_MODEL_REPO, f.file)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, Buffer.alloc(10, 2))
  }
  const full = kwsModelStatus(dir)
  assert.equal(full.ready, true)
  assert.equal(full.tokensReady, true)
  assert.equal(full.size, 40)
  assert.equal(paths.tokens, join(dir, KWS_MODEL_REPO, 'data/lang_phone/tokens.txt'))
})
