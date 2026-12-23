/**
 * Hotline v1 host 集成测试辅助：真 apply + 真 listener/coordinator/outbound/wake-registry，
 * 仅替换外部边界（DSH speech 服务、KWS worker、VAD、本地 ASR、工具注册、HTTP 服务器）。
 * 不访问网络、不启动 worker、不调用真实付费接口。
 */
import { build } from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { generateWakeTokens } from '../../src/wake-words.ts'

const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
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
export { tick, deferred }

const HERE = fileURLToPath(new URL('.', import.meta.url))

function stubSource(name, body) {
  const tmp = mkdtempSync(join(tmpdir(), 'hotline-stub-'))
  const p = join(tmp, name)
  writeFileSync(p, body)
  return p
}

const STUBS = {
  'msedge-tts': `export const OUTPUT_FORMAT = {}; export class MsEdgeTTS { async setMetadata() {} async close() {} async getVoices() { return [] } toStream() { return { audioStream: (async function* () {})() } } }`,
  'dsh-speech.ts': `
export const TTS_PROVIDER_ID = 'deepseek-tts'
export const ASR_PROVIDER_ID = 'deepseek-asr'
export class SpeechAdapterError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'SpeechAdapterError'
    this.code = code
    this.operation = options.operation
  }
}
export function isSpeechAdapterError(error) {
  return Boolean(error) && error.name === 'SpeechAdapterError' && typeof error.code === 'string'
}
export function encodeFloat32Wav(samples) {
  const out = new Uint8Array(44 + samples.length * 2)
  out[0] = 0x52; out[1] = 0x49; out[2] = 0x46; out[3] = 0x46
  return out
}
export function createSpeechAdapter() {
  return {
    status: () => globalThis.__hotlineHost.speech.status(),
    transcribe: (wav, signal) => globalThis.__hotlineHost.speech.transcribe(wav, signal),
    synthesize: (text, signal) => globalThis.__hotlineHost.speech.synthesize(text, signal),
  }
}
`,
  'kws-model.ts': `
export async function ensureKwsTokens() {
  const tokens = globalThis.__hotlineHost.tokens
  if (!tokens || tokens.length === 0) return null
  return { tokens: new Set(tokens), tokensPath: '', paths: {} }
}
`,
  'kws.ts': `
export function createKwsRuntime(options) {
  const st = { state: 'ready', errorCode: null, keywords: [], rejected: [], progress: null, downloading: null, generation: 1 }
  globalThis.__hotlineHost.kws = {
    status: () => ({ ...st, keywords: [...st.keywords] }),
    hit: (name) => options.onHit?.(name),
    refreshes: [],
  }
  return {
    status: () => ({ ...st, keywords: [...st.keywords] }),
    async refresh(names) {
      st.keywords = [...names]
      globalThis.__hotlineHost.kws.refreshes.push([...names])
      options.broadcast?.('kws-status', { ...st, keywords: [...st.keywords] })
      return true
    },
    feed() {},
    reset() {},
    async dispose() {},
  }
}
`,
  'vad.ts': `
export function createListenerVad() {
  return {
    async ensure() { return false },
    feed() { return { endpointSpeech: false, detectSpeech: false } },
    reset() {},
    ready() { return false },
    error() { return null },
    setEndpointParams() {},
    dispose() {},
  }
}
`,
  'asr-host.ts': `
export function createAsrRuntime() {
  return {
    async feed(_key, samples) {
      const fn = globalThis.__hotlineHost.localAsr
      if (!fn) throw new Error('local ASR is not configured in this test')
      return { text: await fn(samples) }
    },
    reset() {},
    modelStatus() { return { asr: { ready: false }, vad: { ready: false }, sense: { enabled: false, ready: false } } },
    warmup() {},
    warmupSense() {},
    dispose() {},
    markStale() {},
    async retryModel() { return false },
  }
}
`,
  'tts-local.ts': `
export const TTS_MODEL_REPO = 'local-tts'
export function kokoroModelDir() { return 'kokoro' }
const engine = () => ({
  mime: 'audio/wav',
  retryable: true,
  updateVoice() {},
  async synthesize() { return Buffer.from([0x52, 0x49, 0x46, 0x46]) },
  status() { return { engine: 'vits', ready: true, loading: false } },
  async prepare() {},
  async close() {},
})
export function createSherpaVitsEngine() { return engine() }
export function createSherpaKokoroEngine() { return engine() }
`,
}

export async function createHost(options = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'hotline-host-'))
  const state = {
    speech: {
      asrReady: true,
      ttsReady: true,
      asrText: options.asrText ?? '识别结果',
      asrError: null,
      ttsError: null,
      asrCalls: [],
      ttsCalls: [],
      status() {
        return {
          asr: { providerId: 'deepseek-asr', service: true, registered: this.asrReady, ready: this.asrReady, phase: this.asrReady ? 'ready' : 'error', errorCode: this.asrReady ? undefined : 'asr_not_ready', detail: this.asrReady ? undefined : 'DeepSeek ASR not ready' },
          tts: { providerId: 'deepseek-tts', service: true, registered: this.ttsReady, ready: this.ttsReady, phase: this.ttsReady ? 'ready' : 'error', selected: 'deepseek-tts', errorCode: this.ttsReady ? undefined : 'tts_not_ready', detail: this.ttsReady ? undefined : 'DeepSeek TTS not ready', voice: 'stella', sampleRate: 24000, maxCharacters: 1000 },
        }
      },
      async transcribe(wav) {
        this.asrCalls.push(wav)
        if (options.asrHook) return options.asrHook(wav, this)
        if (state.asrError) throw state.asrError
        return { text: this.asrText ?? state.asrText }
      },
      async synthesize(text) {
        this.ttsCalls.push(text)
        if (options.ttsHook) return options.ttsHook(text, this)
        if (state.ttsError) throw state.ttsError
        // 44 字节合法 WAV 头 + 少量 PCM16 字节
        const wav = Buffer.alloc(48)
        wav.write('RIFF', 0)
        wav.writeUInt32LE(40, 4)
        wav.write('WAVE', 8)
        wav.write('fmt ', 12)
        wav.writeUInt32LE(16, 16)
        wav.writeUInt16LE(1, 20)
        wav.writeUInt16LE(1, 22)
        wav.writeUInt32LE(24000, 24)
        wav.writeUInt32LE(48000, 28)
        wav.writeUInt16LE(2, 32)
        wav.writeUInt16LE(16, 34)
        wav.write('data', 36)
        wav.writeUInt32LE(4, 40)
        return wav
      },
    },
    tokens: [],
    kws: null,
    localAsr: options.localAsr ?? null,
    logs: [],
  }
  globalThis.__hotlineHost = state

  const bundleFile = join(tmp, 'host.mjs')
  await build({
    stdin: {
      contents: "export { apply, Config, collectBody } from './index.ts'; export { validateWakeName } from './wake-words.ts'",
      resolveDir: fileURLToPath(new URL('../../src/', import.meta.url)),
      loader: 'ts',
    },
    outfile: bundleFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-boundaries',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            const base = args.path.split('/').pop()
            if (STUBS[base]) {
              if (!STUB_FILES[base]) STUB_FILES[base] = stubSource(base.replace('.ts', '.mjs'), STUBS[base])
              return { path: STUB_FILES[base] }
            }
            return undefined
          })
        },
      },
    ],
  })
  const mod = await import(pathToFileURL(bundleFile).href)

  const routes = new Map()
  const hooks = new Map()
  const disposers = []
  const tools = []
  const toolDisposers = []
  const sessionCalls = []
  const sessionIds = new Set(options.sessions ?? ['s1', 's2', 's3'])
  const registered = new Map()
  for (const [id, entry] of Object.entries(options.sessionsMap ?? {})) sessionIds.add(id)
  const sessionController = {
    async prompt(req, signal) {
      sessionCalls.push({ kind: 'prompt', req, signal })
      if (options.sessionPrompt) return options.sessionPrompt(req, signal)
      return { accepted: true }
    },
    async resolveAgent(id) {
      sessionCalls.push({ kind: 'resolve', id })
      if (options.resolveAgent) return options.resolveAgent(id)
      return { agent: { status: options.agentRunning ? 'running' : 'idle', cancel: async () => {} } }
    },
    async cancel(req) {
      sessionCalls.push({ kind: 'cancel', req })
    },
  }
  const config = mod.Config({
    enabled: options.enabled !== false,
    cacheDir: tmp,
    allowLan: false,
    allowCustomModelHost: false,
    ...(options.config ?? {}),
  })
  const ctx = {
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
      return d
    },
    on(name, fn) {
      hooks.set(name, fn)
      return () => hooks.delete(name)
    },
    get(name) {
      switch (name) {
        case 'profileContext':
          return { home: tmp }
        case 'sessions':
          return { get: (id) => (sessionIds.has(id) ? { id } : undefined) }
        case 'tools':
          return { register: (def) => { tools.push(def); const d = () => {}; toolDisposers.push(d); return d } }
        case 'sessionController':
          return sessionController
        case 'agentDefaultModel':
          return { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) }
        case 'llm':
          return options.llm ?? { stream: async function* () { yield { type: 'text-delta', index: 0, text: 'ok' } } }
        default:
          return undefined
      }
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
  mod.apply(ctx, config)
  await tick()

  function request(path, { method = 'POST', body, headers = {}, raw = false, remoteAddress = '127.0.0.1' } = {}) {
    const req = new EventEmitter()
    const res = new EventEmitter()
    const done = deferred()
    Object.assign(req, {
      socket: { remoteAddress },
      headers: { host: 'localhost', ...headers },
      url: path,
      method,
      pause() {},
      resume() {},
      destroy() {},
    })
    Object.assign(res, {
      statusCode: 200,
      blocks: [],
      writableLength: 0,
      writableEnded: false,
      destroyed: false,
      headers: {},
      writeHead(code, hdrs = {}) { this.statusCode = code; Object.assign(this.headers, hdrs) },
      setHeader(k, v) { this.headers[k.toLowerCase()] = v },
      getHeader(k) { return this.headers[k.toLowerCase()] },
      flushHeaders() {},
      write(block) { this.blocks.push(String(block)); return true },
      end(chunk) {
        if (chunk !== undefined) this.blocks.push(String(chunk))
        this.writableEnded = true
        done.resolve()
        this.emit('finish')
        queueMicrotask(() => { this.emit('close'); req.emit('close') })
      },
      destroy() { this.destroyed = true; done.resolve() },
    })
    const route = routes.get(path.split('?')[0])
    if (!route) {
      res.statusCode = 404
      res.end('not found')
      return { req, res, done: done.promise }
    }
    route.handler(req, res)
    if (body !== undefined) {
      const data = raw || Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
      req.emit('data', data)
      req.emit('end')
    } else if (method === 'POST' || method === 'PUT') {
      req.emit('end')
    }
    return { req, res, done: done.promise }
  }

  async function call(path, opts = {}) {
    const r = request(path, opts)
    await r.done
    let json = null
    if ((r.res.headers['content-type'] ?? '').includes('application/json')) {
      try { json = JSON.parse(r.res.blocks.join('')) } catch { json = null }
    }
    return { status: r.res.statusCode, json, text: r.res.blocks.join(''), res: r.res }
  }

  function stream(tabId) {
    const r = request(`/hotline/stream${tabId ? `?tabId=${encodeURIComponent(tabId)}` : ''}`, { method: 'GET' })
    const events = () => r.res.blocks.flatMap((s) => {
      const m = /event: ([^\n]+)\ndata: (.*)/.exec(s)
      return m ? [{ type: m[1], ...JSON.parse(m[2]) }] : []
    })
    return { ...r, events, close: () => r.res.end() }
  }
  const activeStreams = []

  return {
    mod,
    state,
    tmp,
    config,
    routes,
    hooks,
    tools,
    sessionCalls,
    sessionController,
    request,
    call,
    stream,
    toolsByName: () => new Map(tools.map((t) => [t.name, t])),
    seedWakeTokens(names) {
      const set = new Set()
      for (const name of names) {
        const r = generateWakeTokens(name)
        if (!r.ok) throw new Error(`test wake token generation failed for ${name}: ${r.code}`)
        for (const tok of r.tokens) set.add(tok)
      }
      state.tokens = [...set]
    },
    hit(name) {
      state.kws?.hit(name)
    },
    async flush() {
      await tick()
      for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
    },
    async close() {
      for (const s of activeStreams) s.close()
      for (const d of disposers.reverse()) {
        try { await d() } catch { /* ignore */ }
      }
      await tick()
      delete globalThis.__hotlineHost
      rmSync(tmp, { recursive: true, force: true })
    },
  }
}

const STUB_FILES = {}
