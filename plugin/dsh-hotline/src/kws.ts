/**
 * KWS 运行时（主线程管理器）。
 *
 * 职责：
 *   - 模型懒准备：只有存在（语法合法的）唤醒词时才下载/校验 KWS 模型（ensureKwsModel）；
 *   - 关键词准备：读模型 tokens.txt，用 wake-words.ts 生成并严格校验关键词缓冲区；
 *   - worker 生命周期：模型/关键词就绪后启动 worker；关键词变化时先停旧再起新；
 *     没有关键词时不启动 worker；模型没准备好也不启动；
 *   - 喂 PCM：`feed()` 把 16k 单声道 f32 音频转发给 worker（未 ready 时丢弃）；
 *   - 命中回调：worker 上报的 `@显示名` 经 `onHit` 回调与 `kws-hit` 广播；
 *   - 状态：`idle | loading | ready | error`，带稳定错误码、模型下载进度、关键词与被拒词；
 *   - 鲁棒性：后端启动失败/运行中退出只进入 error 状态并广播，不抛到 host 事件循环；
 *     worker 意外退出后按 `restartDelayMs` 自动重建（最多 `maxRestarts` 次）；
 *   - dispose：中止在途模型下载、清定时器、终止 worker、忽略迟到回调；可重复调用。
 *
 * 可注入假后端（`backend`）与假模型/tokens（`ensureModel`/`loadTokens`），测试不加载原生模型、
 * 不访问网络。
 *
 * 事件（经 options.broadcast）：
 *   - `kws-status`：KwsStatus 快照（状态/错误码/进度/关键词变化时）；
 *   - `kws-hit`：`{ keyword }`（keyword 即 @display）；
 *   - `kws-ready`：`{ keywords, generation }`（进入 ready 时）；
 *   - `kws-error`：`{ code, message }`（进入 error 状态，或错误码变化时）。
 * 模型下载的 `kws-progress`/`kws-error` 由本模块消费并折算进 status.progress/error。
 */
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { ensureKwsModel, loadKwsTokens, type KwsModelPaths } from './kws-model.ts'
import {
  buildKeywordsBuf,
  precheckWakeName,
  type WakeKeywordOptions,
  type WakeNameRejectCode,
  type WakeNameRejection,
} from './wake-words.ts'
import type { KwsWorkerData, KwsWorkerInbound, KwsWorkerOutbound } from './kws-worker.ts'

const DEFAULT_WORKER_START_TIMEOUT_MS = 30_000
const DEFAULT_RESTART_DELAY_MS = 1000
const DEFAULT_MAX_RESTARTS = 2

export type KwsRuntimeState = 'idle' | 'loading' | 'ready' | 'error'

/** 稳定错误码（供状态提示映射文案；原始 error 仅诊断，不下发用户）。 */
export type KwsErrorCode =
  | 'model_download_failed'
  | 'tokens_unavailable'
  | 'no_valid_keywords'
  | 'worker_start_failed'
  | 'worker_exited'

export interface KwsRejectedName {
  name: string
  code: WakeNameRejectCode
  token?: string
  char?: string
  index?: number
}

export interface KwsStatus {
  state: KwsRuntimeState
  errorCode: KwsErrorCode | null
  /** 诊断信息（模型下载/worker 错误原文）；用户可见文案由调用方按 errorCode 映射。 */
  error: string | null
  /** 当前生效（或本次刷新接受）的关键词显示名（@display 顺序）。 */
  keywords: string[]
  /** 被拒绝的唤醒词及原因码。 */
  rejected: KwsRejectedName[]
  /** 模型下载总进度 0–100（loading 且正在下载模型时）。 */
  progress: number | null
  /** 当前下载中的模型文件（仓库内相对路径）。 */
  downloading: string | null
  /** 后端实例代号；每次创建后端递增（便于诊断重建次数）。 */
  generation: number
}

export interface KwsBackendExit {
  code: number | null
  signal?: string | null
  error?: Error
}

export interface KwsBackendConfig {
  model: KwsModelPaths
  keywordsBuf: string
  keywordsBufSize: number
  generation: number
  onHit: (keyword: string) => void
  /** 仅在 start() 成功之后、非 dispose 的意外终止时调用一次。 */
  onExit: (info: KwsBackendExit) => void
}

/** 可注入后端（默认：独立 worker 线程加载 sherpa-onnx KeywordSpotter）。 */
export interface KwsBackend {
  /** 启动并等待就绪；失败必须 reject；dispose 应使未完成的 start reject。 */
  start(): Promise<void>
  feed(samples: Float32Array): void
  reset?(): void
  dispose(): Promise<void>
}

export type KwsBackendFactory = (config: KwsBackendConfig) => KwsBackend

export type KwsEnsureModelFn = (opts: {
  cacheDir: string
  broadcast: (event: string, payload: unknown) => void
  signal: AbortSignal
}) => Promise<KwsModelPaths | null>

export interface KwsRuntimeOptions {
  /** 模型缓存根目录（~/.cache/dsh-hotline/models）。 */
  cacheDir: string
  /** 初始唤醒词名称（refresh 未传参数且无 getWakeNames 时沿用）。 */
  wakeNames?: string[]
  /** 唤醒词来源（每次 refresh 读取最新设置）。 */
  getWakeNames?: () => string[] | Promise<string[]>
  /** 事件广播（SSE）。 */
  broadcast?: (event: string, payload: unknown) => void
  /** 命中回调（参数为 @display 名称）。 */
  onHit?: (keyword: string) => void
  /** 状态变化回调（与 kws-status 广播同一快照）。 */
  onStatus?: (status: KwsStatus) => void
  /** 测试注入：假后端工厂（不启动真实 worker/原生模型）。 */
  backend?: KwsBackendFactory
  /** 测试注入：假模型确保函数（默认 ensureKwsModel）。 */
  ensureModel?: KwsEnsureModelFn
  /** 测试注入：tokens 读取（默认读模型 tokens.txt）。 */
  loadTokens?: (model: KwsModelPaths) => Promise<ReadonlySet<string>>
  /** 关键词行 boost/threshold（默认 :1.0 #0.25）。 */
  keywordOptions?: WakeKeywordOptions
  /** worker 启动超时（毫秒，默认 30s）。 */
  workerStartTimeoutMs?: number
  /** 测试/自定义构建：kws-worker.mjs 路径（默认相对 lib/index.js 同目录）。 */
  workerPath?: string
  /** worker 意外退出后的自动恢复延迟（默认 1000ms）。 */
  restartDelayMs?: number
  /** 连续自动恢复次数上限（默认 2；用尽后保持 error，下一次 refresh 重置）。 */
  maxRestarts?: number
}

export interface KwsRuntime {
  status(): KwsStatus
  /** 重新评估唤醒词（传入新列表或读取 getWakeNames）；必要时下载模型并重建 worker。 */
  refresh(wakeNames?: readonly string[]): Promise<KwsStatus>
  /** 喂入 16k 单声道 f32 PCM；未 ready 时忽略。 */
  feed(samples: Float32Array): void
  /** 清空当前底层流（保留 worker/关键词）。 */
  reset(): void
  /** 停止 worker、清定时器、中止在途下载；不删除模型缓存。可重复调用。 */
  dispose(): Promise<void>
}

interface ActiveSpec {
  model: KwsModelPaths
  keywordsBuf: string
  keywordsBufSize: number
  keywords: string[]
  rejected: KwsRejectedName[]
}

interface WorkerBackendOptions {
  workerPath: string
  startupTimeoutMs: number
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function toRejected(r: WakeNameRejection): KwsRejectedName {
  const out: KwsRejectedName = { name: r.name, code: r.code }
  if (r.token !== undefined) out.token = r.token
  if (r.char !== undefined) out.char = r.char
  if (r.index !== undefined) out.index = r.index
  return out
}

function cloneStatus(s: KwsStatus): KwsStatus {
  return {
    state: s.state,
    errorCode: s.errorCode,
    error: s.error,
    keywords: [...s.keywords],
    rejected: s.rejected.map((r) => ({ ...r })),
    progress: s.progress,
    downloading: s.downloading,
    generation: s.generation,
  }
}

function disposeSafely(b: KwsBackend | null): Promise<void> {
  if (!b) return Promise.resolve()
  try {
    return b.dispose().catch(() => undefined)
  } catch {
    return Promise.resolve()
  }
}

/** 默认后端：独立 worker 线程（lib/kws-worker.mjs）。 */
function createWorkerKwsBackend(config: KwsBackendConfig, opts: WorkerBackendOptions): KwsBackend {
  let worker: Worker | null = null
  let ready = false
  let disposed = false
  let exited = false
  let startTimer: ReturnType<typeof setTimeout> | null = null
  let resolveStart: (() => void) | null = null
  let rejectStart: ((err: Error) => void) | null = null
  let startSettled = false
  const startPromise = new Promise<void>((resolve, reject) => {
    resolveStart = resolve
    rejectStart = reject
  })

  const clearStartTimer = (): void => {
    if (startTimer !== null) {
      clearTimeout(startTimer)
      startTimer = null
    }
  }
  const settleStart = (err?: Error): void => {
    if (startSettled) return
    startSettled = true
    clearStartTimer()
    if (err) rejectStart?.(err)
    else resolveStart?.()
  }
  const terminate = async (): Promise<void> => {
    const w = worker
    worker = null
    if (!w) return
    try {
      await w.terminate()
    } catch {
      // ignore
    }
  }
  /** 意外终止：start 未完成时只 reject start；ready 后调用 onExit 一次。 */
  const notifyExit = (info: KwsBackendExit): void => {
    if (disposed || exited) return
    exited = true
    clearStartTimer()
    if (!ready) {
      settleStart(info.error ?? new Error(`kws worker exited before ready (code=${String(info.code)})`))
      return
    }
    try {
      config.onExit(info)
    } catch {
      // 回调异常不阻断清理
    }
  }

  return {
    start(): Promise<void> {
      try {
        const workerData: KwsWorkerData = {
          encoder: config.model.encoder,
          decoder: config.model.decoder,
          joiner: config.model.joiner,
          tokens: config.model.tokens,
          keywordsBuf: config.keywordsBuf,
          keywordsBufSize: config.keywordsBufSize,
        }
        const w = new Worker(opts.workerPath, { workerData })
        worker = w
        w.on('message', (raw: unknown) => {
          const msg = raw as KwsWorkerOutbound
          if (!msg || typeof msg !== 'object') return
          if (msg.type === 'ready') {
            if (ready || disposed) return
            ready = true
            settleStart()
            return
          }
          if (msg.type === 'hit') {
            if (!ready || disposed || exited) return
            const keyword = typeof msg.keyword === 'string' ? msg.keyword.trim() : ''
            if (!keyword) return
            try {
              config.onHit(keyword)
            } catch {
              // 命中回调异常不能弄崩 worker 消息循环
            }
            return
          }
          if (msg.type === 'error') {
            const err = new Error(typeof msg.message === 'string' && msg.message ? msg.message : 'kws worker error')
            exited = true
            clearStartTimer()
            if (!ready) {
              settleStart(err)
              void terminate()
            } else {
              try {
                config.onExit({ code: null, error: err })
              } catch {
                // ignore
              }
              void terminate()
            }
          }
        })
        w.on('error', (err: Error) => {
          notifyExit({ code: null, error: toError(err) })
          void terminate()
        })
        w.on('exit', (code: number) => {
          notifyExit({ code })
        })
        startTimer = setTimeout(() => {
          startTimer = null
          if (ready || disposed) return
          exited = true
          settleStart(new Error('kws worker startup timeout'))
          void terminate()
        }, opts.startupTimeoutMs)
      } catch (e) {
        settleStart(toError(e))
      }
      return startPromise
    },
    feed(samples: Float32Array): void {
      if (!worker || !ready || disposed || exited) return
      try {
        worker.postMessage({ type: 'feed', samples } satisfies KwsWorkerInbound)
      } catch (e) {
        notifyExit({ code: null, error: toError(e) })
        void terminate()
      }
    },
    reset(): void {
      if (!worker || !ready || disposed || exited) return
      try {
        worker.postMessage({ type: 'reset' } satisfies KwsWorkerInbound)
      } catch {
        // reset 是尽力而为
      }
    },
    async dispose(): Promise<void> {
      disposed = true
      clearStartTimer()
      settleStart(new Error('kws worker disposed'))
      await terminate()
    },
  }
}

export function createKwsRuntime(options: KwsRuntimeOptions): KwsRuntime {
  const cacheDir = options.cacheDir
  const restartDelayMs = Math.max(0, options.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS)
  const maxRestarts = Math.max(0, options.maxRestarts ?? DEFAULT_MAX_RESTARTS)
  const workerStartTimeoutMs = Math.max(1, options.workerStartTimeoutMs ?? DEFAULT_WORKER_START_TIMEOUT_MS)
  const keywordOptions: WakeKeywordOptions = options.keywordOptions ?? {}
  const ensureModel: KwsEnsureModelFn =
    options.ensureModel ??
    ((opts) => ensureKwsModel({ cacheDir: opts.cacheDir, broadcast: opts.broadcast, signal: opts.signal }))
  const loadTokens = options.loadTokens ?? ((model: KwsModelPaths) => loadKwsTokens(model.tokens))
  const defaultWorkerPath = options.workerPath ?? fileURLToPath(new URL('./kws-worker.mjs', import.meta.url))
  const backendFactory: KwsBackendFactory =
    options.backend ??
    ((config) => createWorkerKwsBackend(config, { workerPath: defaultWorkerPath, startupTimeoutMs: workerStartTimeoutMs }))

  let disposed = false
  let status: KwsStatus = {
    state: 'idle',
    errorCode: null,
    error: null,
    keywords: [],
    rejected: [],
    progress: null,
    downloading: null,
    generation: 0,
  }
  let backend: KwsBackend | null = null
  let pendingBackend: KwsBackend | null = null
  let generation = 0
  let model: KwsModelPaths | null = null
  let tokens: ReadonlySet<string> | null = null
  let currentNames: string[] = options.wakeNames ? [...options.wakeNames] : []
  let activeSpec: ActiveSpec | null = null
  let restartTimer: ReturnType<typeof setTimeout> | null = null
  let restartCount = 0
  let modelErrorDetail: string | null = null
  let queue: Promise<void> = Promise.resolve()
  let disposePromise: Promise<void> | null = null
  const abort = new AbortController()

  const snapshot = (): KwsStatus => cloneStatus(status)

  const setStatus = (patch: Partial<KwsStatus>): KwsStatus => {
    const next = cloneStatus({
      ...status,
      ...patch,
      keywords: patch.keywords ?? status.keywords,
      rejected: patch.rejected ?? status.rejected,
    })
    if (JSON.stringify(next) === JSON.stringify(status)) return snapshot()
    const prev = status
    status = next
    const snap = snapshot()
    try {
      options.onStatus?.(snap)
    } catch {
      // 回调异常不影响状态机
    }
    try {
      options.broadcast?.('kws-status', snap)
    } catch {
      // ignore
    }
    if (next.state === 'error' && (prev.state !== 'error' || prev.errorCode !== next.errorCode)) {
      try {
        options.broadcast?.('kws-error', { code: next.errorCode, message: next.error })
      } catch {
        // ignore
      }
    }
    if (next.state === 'ready' && prev.state !== 'ready') {
      try {
        options.broadcast?.('kws-ready', { keywords: [...next.keywords], generation: next.generation })
      } catch {
        // ignore
      }
    }
    return snap
  }

  /** 消费默认模型下载器发出的 kws-progress / kws-error 事件。 */
  const handleModelEvent = (event: string, payload: unknown): void => {
    if (event === 'kws-progress') {
      if (disposed || status.state !== 'loading') return
      const p = (payload ?? {}) as { file?: unknown; overall?: unknown; percent?: unknown }
      const overall =
        typeof p.overall === 'number' && Number.isFinite(p.overall)
          ? Math.max(0, Math.min(100, Math.round(p.overall)))
          : typeof p.percent === 'number' && Number.isFinite(p.percent)
            ? Math.max(0, Math.min(100, Math.round(p.percent)))
            : null
      setStatus({ progress: overall, downloading: typeof p.file === 'string' && p.file ? p.file : null })
    } else if (event === 'kws-error') {
      const p = (payload ?? {}) as { file?: unknown; reason?: unknown }
      const file = typeof p.file === 'string' && p.file ? p.file : 'model'
      const reason = typeof p.reason === 'string' && p.reason ? p.reason : 'download_failed'
      modelErrorDetail = `${file}: ${reason}`
    }
  }

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const stopActiveBackend = async (): Promise<void> => {
    if (restartTimer !== null) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    const b = backend
    backend = null
    activeSpec = null
    await disposeSafely(b)
  }

  const scheduleRecovery = (): void => {
    if (disposed || restartTimer !== null || activeSpec === null) return
    if (restartCount >= maxRestarts) return
    restartTimer = setTimeout(() => {
      restartTimer = null
      void enqueue(async () => {
        if (disposed || backend !== null || activeSpec === null) return
        restartCount++
        await startActiveBackend(activeSpec)
      })
    }, restartDelayMs)
  }

  const handleBackendExit = (instance: KwsBackend, info: KwsBackendExit): void => {
    if (disposed || backend !== instance) return
    backend = null
    const codeText = info.code === null ? 'unknown' : String(info.code)
    const detail = info.error
      ? errorText(info.error)
      : `worker exited (code=${codeText}${info.signal ? `, signal=${info.signal}` : ''})`
    setStatus({ state: 'error', errorCode: 'worker_exited', error: detail, progress: null, downloading: null })
    scheduleRecovery()
  }

  const startActiveBackend = async (spec: ActiveSpec): Promise<KwsStatus> => {
    if (disposed) return snapshot()
    const gen = ++generation
    setStatus({
      state: 'loading',
      errorCode: null,
      error: null,
      keywords: spec.keywords,
      rejected: spec.rejected,
      progress: null,
      downloading: null,
      generation: gen,
    })
    let instance: KwsBackend | null = null
    /** 启动完成前 worker 退出的记录：不能在 backend 登记前丢掉，否则状态停在 ready 而后端已死。 */
    let exitDuringStart: KwsBackendExit | null = null
    const created = backendFactory({
      model: spec.model,
      keywordsBuf: spec.keywordsBuf,
      keywordsBufSize: spec.keywordsBufSize,
      generation: gen,
      onHit: (keyword: string) => {
        if (disposed || instance === null || backend !== instance) return
        const kw = typeof keyword === 'string' ? keyword.trim() : ''
        if (!kw) return
        try {
          options.onHit?.(kw)
        } catch {
          // 回调异常不影响 host
        }
        try {
          options.broadcast?.('kws-hit', { keyword: kw })
        } catch {
          // ignore
        }
      },
      onExit: (info: KwsBackendExit) => {
        if (instance === null) return
        if (backend === instance) {
          handleBackendExit(instance, info)
        } else {
          // 仍在 start()/等待 ready 阶段：先记录，启动完成后再结算并安排恢复。
          exitDuringStart = info
        }
      },
    })
    instance = created
    pendingBackend = created
    let startFailed = false
    let startError: unknown = null
    try {
      await created.start()
    } catch (e) {
      startFailed = true
      startError = e
    } finally {
      if (pendingBackend === created) pendingBackend = null
    }
    if (disposed) {
      await disposeSafely(created)
      return snapshot()
    }
    if (startFailed) {
      await disposeSafely(created)
      activeSpec = null
      setStatus({
        state: 'error',
        errorCode: 'worker_start_failed',
        error: errorText(startError),
        keywords: spec.keywords,
        rejected: spec.rejected,
        progress: null,
        downloading: null,
      })
      return snapshot()
    }
    const pendingExit = exitDuringStart as KwsBackendExit | null
    if (pendingExit !== null) {
      // ready 之后、登记之前退出：清理半死 worker，报 worker_exited 并走恢复，而不是停在 ready。
      await disposeSafely(created)
      activeSpec = spec
      const info = pendingExit
      const codeText = info.code === null ? 'unknown' : String(info.code)
      const detail = info.error
        ? errorText(info.error)
        : `worker exited (code=${codeText}${info.signal ? `, signal=${info.signal}` : ''})`
      setStatus({ state: 'error', errorCode: 'worker_exited', error: detail, progress: null, downloading: null })
      scheduleRecovery()
      return snapshot()
    }
    backend = created
    activeSpec = spec
    setStatus({
      state: 'ready',
      errorCode: null,
      error: null,
      keywords: spec.keywords,
      rejected: spec.rejected,
      progress: null,
      downloading: null,
      generation: gen,
    })
    return snapshot()
  }

  const reconcile = async (rawNames: readonly string[]): Promise<KwsStatus> => {
    if (disposed) return snapshot()
    // 显式刷新取代待执行的自动恢复。
    if (restartTimer !== null) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    restartCount = 0

    const names: string[] = []
    for (const n of rawNames) {
      if (typeof n === 'string' && !names.includes(n)) names.push(n)
    }
    currentNames = [...names]

    const candidates: string[] = []
    const rejected: KwsRejectedName[] = []
    for (const name of names) {
      const pre = precheckWakeName(name)
      if (pre) rejected.push(toRejected(pre))
      else candidates.push(name)
    }

    if (names.length === 0) {
      await stopActiveBackend()
      if (disposed) return snapshot()
      setStatus({ state: 'idle', errorCode: null, error: null, keywords: [], rejected: [], progress: null, downloading: null })
      return snapshot()
    }

    // 全部语法预检失败：无需 tokens/模型即可判定没有可用关键词（不下载模型、不启动 worker）。
    if (candidates.length === 0) {
      await stopActiveBackend()
      if (disposed) return snapshot()
      setStatus({ state: 'error', errorCode: 'no_valid_keywords', error: null, keywords: [], rejected, progress: null, downloading: null })
      return snapshot()
    }

    if (model === null) {
      modelErrorDetail = null
      setStatus({ state: 'loading', errorCode: null, error: null, keywords: [], rejected, progress: 0, downloading: null })
      let ensured: KwsModelPaths | null = null
      try {
        ensured = await ensureModel({ cacheDir, broadcast: handleModelEvent, signal: abort.signal })
      } catch (e) {
        modelErrorDetail = errorText(e)
        ensured = null
      }
      if (disposed) return snapshot()
      if (ensured === null) {
        setStatus({
          state: 'error',
          errorCode: 'model_download_failed',
          error: modelErrorDetail,
          keywords: [],
          rejected,
          progress: null,
          downloading: null,
        })
        return snapshot()
      }
      model = ensured
      tokens = null
    }

    if (tokens === null) {
      try {
        const loaded = await loadTokens(model)
        if (!loaded || loaded.size === 0) throw new Error('tokens.txt is empty')
        tokens = loaded
      } catch (e) {
        if (disposed) return snapshot()
        setStatus({
          state: 'error',
          errorCode: 'tokens_unavailable',
          error: errorText(e),
          keywords: [],
          rejected,
          progress: null,
          downloading: null,
        })
        return snapshot()
      }
      if (disposed) return snapshot()
    }

    const built = buildKeywordsBuf(candidates, tokens, keywordOptions)
    for (const r of built.rejected) rejected.push(toRejected(r))
    if (built.entries.length === 0) {
      await stopActiveBackend()
      if (disposed) return snapshot()
      setStatus({ state: 'error', errorCode: 'no_valid_keywords', error: null, keywords: [], rejected, progress: null, downloading: null })
      return snapshot()
    }

    const nextSpec: ActiveSpec = {
      model,
      keywordsBuf: built.buf,
      keywordsBufSize: built.size,
      keywords: built.keywords,
      rejected,
    }

    // 关键词/模型未变且 worker 就绪：不重建（可能只更新 rejected 列表）。
    if (backend !== null && activeSpec !== null && activeSpec.model === nextSpec.model && activeSpec.keywordsBuf === nextSpec.keywordsBuf) {
      activeSpec = nextSpec
      setStatus({ state: 'ready', errorCode: null, error: null, keywords: nextSpec.keywords, rejected, progress: null, downloading: null })
      return snapshot()
    }

    await stopActiveBackend()
    if (disposed) return snapshot()
    return await startActiveBackend(nextSpec)
  }

  const refresh = (nextWakeNames?: readonly string[]): Promise<KwsStatus> => {
    return enqueue(async () => {
      if (disposed) return snapshot()
      let raw: readonly string[]
      if (nextWakeNames !== undefined) {
        raw = nextWakeNames
      } else if (options.getWakeNames) {
        try {
          raw = await options.getWakeNames()
        } catch {
          raw = currentNames
        }
      } else {
        raw = currentNames
      }
      return await reconcile(raw)
    })
  }

  const feed = (samples: Float32Array): void => {
    if (disposed || status.state !== 'ready' || backend === null) return
    if (!(samples instanceof Float32Array) || samples.length === 0) return
    try {
      backend.feed(samples)
    } catch {
      // host 不因后端异常崩溃
    }
  }

  const reset = (): void => {
    if (disposed || status.state !== 'ready' || backend === null) return
    try {
      backend.reset?.()
    } catch {
      // ignore
    }
  }

  const dispose = (): Promise<void> => {
    if (disposePromise !== null) return disposePromise
    disposed = true
    abort.abort()
    if (restartTimer !== null) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    const b = backend
    backend = null
    const pending = pendingBackend
    pendingBackend = null
    activeSpec = null
    const bDispose = disposeSafely(b)
    const pendingDispose = disposeSafely(pending)
    setStatus({ state: 'idle', errorCode: null, error: null, keywords: [], rejected: [], progress: null, downloading: null })
    disposePromise = (async () => {
      await Promise.all([bDispose, pendingDispose])
      await queue.catch(() => undefined)
    })()
    return disposePromise
  }

  return {
    status: () => snapshot(),
    refresh,
    feed,
    reset,
    dispose,
  }
}
