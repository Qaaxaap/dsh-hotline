/**
 * KWS（唤醒词）模型清单与下载。
 *
 * 模型：ModelScope `pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20`，固定 revision
 * `541d04e28be57efc6fdf46a341da09e043a37b52`（Apache-2.0）。逐文件走 `ensureModelFile`：
 * SHA256 校验、`.part` 断点续传、headers 超时、body 空闲看门狗、校验失败自愈；
 * 下载到 `cacheDir/<repo>/` 固定目录（与 HF 模型相同的 repoDir 布局）。
 *
 * 上游：`https://www.modelscope.cn/models/<repo>/resolve/<rev>/<path>`（302 到
 * `cdn-lfs-*.modelscope.cn`）；`www` 失败时重试裸域 `https://modelscope.cn/models`。
 * `models.ts` 的 `redirectHostAllowed` 已允许 `modelscope.cn` 及其子域；
 * 用户可配 `modelHost` 的 HF 白名单（`ALLOWED_MODEL_HOSTNAMES`）不放宽。
 *
 * 事件：
 *   - `kws-progress` `{ file, percent, index, count, overall }`：单文件进度与按字节加权的总进度；
 *   - `kws-error` `{ file, reason }`：校验/下载失败（沿用 ensureModelFile 的稳定 reason）。
 *
 * 模型选择：encoder 用 `chunk-8`（低延迟版，调研实测命中延迟约 300–345ms）；decoder/joiner
 * 在仓库里 chunk-8 与 chunk-16 内容逐字节相同，这里固定用清单提供的 chunk-16 文件名，
 * 避免重复条目。
 */
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureModelFile } from './models.ts'
import { parseTokensTxt } from './wake-words.ts'

/** 固定模型仓库（ModelScope 作者仓库）。 */
export const KWS_MODEL_REPO = 'pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20'
/** 固定 revision：避免上游替换文件后与已锁定 SHA 不一致。 */
export const KWS_MODEL_REVISION = '541d04e28be57efc6fdf46a341da09e043a37b52'
/** 主上游（含 `/models` 段，与 ensureModelFile 的 `<host>/<repo>/resolve/...` 拼接）。 */
export const KWS_MODEL_HOST = 'https://www.modelscope.cn/models'
/** 备选上游：裸域重试（同一路径形态，实测可用）。 */
export const KWS_MODEL_FALLBACK_HOST = 'https://modelscope.cn/models'
export const KWS_MODEL_HOSTS: readonly string[] = [KWS_MODEL_HOST, KWS_MODEL_FALLBACK_HOST]

export type KwsModelFileRole = 'encoder' | 'decoder' | 'joiner' | 'tokens'

export interface KwsModelFileSpec {
  role: KwsModelFileRole
  revision: string
  /** 仓库内相对路径（同时决定缓存目录内的相对位置）。 */
  file: string
  /** 官方内容 SHA256。 */
  sha256: string
  /** 期望字节数（清单核对与总进度计算；内容一致性由 SHA 保证）。 */
  size: number
}

export const KWS_MODEL_FILES: readonly KwsModelFileSpec[] = [
  {
    role: 'encoder',
    revision: KWS_MODEL_REVISION,
    file: 'onnx/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx',
    sha256: '2ca84d6bfe73e1ea3c9c49f600f7cad1c9ddd423c53c906b8bfe802444dd78d5',
    size: 4600657,
  },
  {
    role: 'decoder',
    revision: KWS_MODEL_REVISION,
    file: 'onnx/decoder-epoch-13-avg-2-chunk-16-left-64.onnx',
    sha256: '63a22dd60f40fff082ac3e09afa507f6787da36df76ded2fbe145fa233e22c21',
    size: 759829,
  },
  {
    role: 'joiner',
    revision: KWS_MODEL_REVISION,
    file: 'onnx/joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx',
    sha256: '190d4067b4cc20b72a42a1916e69d92052000fb7051a427ebb1bc72a69207dc1',
    size: 86629,
  },
  {
    role: 'tokens',
    revision: KWS_MODEL_REVISION,
    file: 'data/lang_phone/tokens.txt',
    sha256: '2d3f32311f9b692b964da3c90e830258d3e78e013cb0c992dbfb15cd5a1a71b0',
    size: 1928,
  },
]

/** 模型文件绝对路径集合（运行时与 worker 用）。 */
export interface KwsModelPaths {
  repo: string
  revision: string
  repoDir: string
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

export interface KwsProgressEvent {
  /** 当前文件（仓库内相对路径）。 */
  file: string
  /** 当前文件 0–100。 */
  percent: number
  /** 当前文件在清单中的下标。 */
  index: number
  /** 清单文件总数。 */
  count: number
  /** 按清单字节数加权的总进度 0–100。 */
  overall: number
}

export interface KwsErrorEvent {
  file: string
  reason: string
}

export interface EnsureKwsModelOptions {
  /** 模型缓存根目录（插件的 cacheDir，如 ~/.cache/dsh-hotline/models）。 */
  cacheDir: string
  broadcast?: (event: string, payload: unknown) => void
  signal?: AbortSignal
  /** body 空闲看门狗毫秒数（仅测试覆盖；默认沿用 models.ts 的 120s）。 */
  idleTimeoutMs?: number
  /**
   * 仅测试：替换文件清单。生产固定用 KWS_MODEL_FILES；测试可保留相同 file/revision
   * 仅替换 sha256/size，从而在不下载真实模型的情况下验证 URL、SHA、缓存与重定向。
   */
  files?: readonly KwsModelFileSpec[]
  /** 仅测试：替换上游链。 */
  hosts?: readonly string[]
}

/** 按清单计算总进度：当前文件之前文件字节数 + 当前文件 percent 加权。 */
export function kwsOverallProgress(files: readonly KwsModelFileSpec[], file: string, percent: number): number {
  const p = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
  const index = files.findIndex((f) => f.file === file)
  if (index < 0) return Math.round(p)
  const total = files.reduce((sum, f) => sum + Math.max(0, f.size), 0)
  if (total <= 0) return Math.round(p)
  let before = 0
  for (let i = 0; i < index; i++) before += Math.max(0, files[i].size)
  const current = Math.max(0, files[index].size) * (p / 100)
  return Math.max(0, Math.min(100, Math.round(((before + current) / total) * 100)))
}

/** 由 cacheDir + 清单推导所有模型文件路径。 */
export function kwsModelPaths(cacheDir: string, files: readonly KwsModelFileSpec[] = KWS_MODEL_FILES): KwsModelPaths {
  const repoDir = join(cacheDir, KWS_MODEL_REPO)
  const byRole = (role: KwsModelFileRole): string => {
    const spec = files.find((f) => f.role === role)
    if (!spec) throw new Error(`kws model manifest is missing role: ${role}`)
    return join(repoDir, spec.file)
  }
  return {
    repo: KWS_MODEL_REPO,
    revision: KWS_MODEL_REVISION,
    repoDir,
    encoder: byRole('encoder'),
    decoder: byRole('decoder'),
    joiner: byRole('joiner'),
    tokens: byRole('tokens'),
  }
}

export interface KwsModelFileStatus {
  role: KwsModelFileRole
  /** 仓库内相对路径。 */
  name: string
  exists: boolean
  size: number
  expectedSize: number
}

export interface KwsModelStatus {
  repo: string
  revision: string
  repoDir: string
  /** 所有运行文件存在且非空（完整性仍由 ensureKwsModel 的 SHA 校验保证）。 */
  ready: boolean
  tokensReady: boolean
  files: KwsModelFileStatus[]
  /** 已存在文件的实际字节数之和。 */
  size: number
  /** 清单期望字节数之和。 */
  totalSize: number
}

/** 同步模型状态快照（设置页/`/models` 诊断用；不触发下载、不做 SHA）。 */
export function kwsModelStatus(cacheDir: string, opts: { files?: readonly KwsModelFileSpec[] } = {}): KwsModelStatus {
  const files = opts.files ?? KWS_MODEL_FILES
  const repoDir = join(cacheDir, KWS_MODEL_REPO)
  const rows: KwsModelFileStatus[] = files.map((f) => {
    let exists = false
    let size = 0
    try {
      const st = statSync(join(repoDir, f.file))
      exists = st.isFile()
      if (exists) size = st.size
    } catch {
      // 文件不存在：保持 exists=false / size=0
    }
    return { role: f.role, name: f.file, exists, size, expectedSize: f.size }
  })
  const tokensRow = rows.find((r) => r.role === 'tokens')
  return {
    repo: KWS_MODEL_REPO,
    revision: KWS_MODEL_REVISION,
    repoDir,
    ready: rows.length > 0 && rows.every((r) => r.exists && r.size > 0),
    tokensReady: tokensRow !== undefined && tokensRow.exists && tokensRow.size > 0,
    files: rows,
    size: rows.reduce((sum, r) => sum + r.size, 0),
    totalSize: files.reduce((sum, f) => sum + f.size, 0),
  }
}

/** 读取并解析模型 tokens.txt（用于唤醒词 OOV 校验与 worker 防御性检查）。 */
export async function loadKwsTokens(tokensPath: string): Promise<Set<string>> {
  const text = await readFile(tokensPath, 'utf8')
  return parseTokensTxt(text)
}

async function ensureFiles(
  opts: EnsureKwsModelOptions,
  files: readonly KwsModelFileSpec[],
  progressFiles: readonly KwsModelFileSpec[],
): Promise<boolean> {
  const { cacheDir, broadcast, signal, idleTimeoutMs } = opts
  const repoDir = join(cacheDir, KWS_MODEL_REPO)
  const explicitHosts = (opts.hosts ?? []).filter(Boolean)
  const hosts = explicitHosts.length > 0 ? explicitHosts : KWS_MODEL_HOSTS
  if (hosts.length === 0) return false

  for (const spec of files) {
    const index = progressFiles.findIndex((f) => f.file === spec.file)
    // ensureModelFile 只认 asr-progress / asr-error；这里翻译为 KWS 事件并补总进度。
    const wrappedBroadcast = (event: string, payload: unknown): void => {
      if (!broadcast) return
      if (event === 'asr-progress') {
        const p = (payload ?? {}) as { file?: string; percent?: number }
        const file = typeof p.file === 'string' ? p.file : spec.file
        const percent = typeof p.percent === 'number' && Number.isFinite(p.percent) ? Math.max(0, Math.min(100, p.percent)) : 0
        const evt: KwsProgressEvent = {
          file,
          percent,
          index: index >= 0 ? index : 0,
          count: progressFiles.length,
          overall: kwsOverallProgress(progressFiles, file, percent),
        }
        broadcast('kws-progress', evt)
      } else if (event === 'asr-error') {
        const p = (payload ?? {}) as { file?: string; reason?: string }
        const evt: KwsErrorEvent = {
          file: typeof p.file === 'string' ? p.file : spec.file,
          reason: typeof p.reason === 'string' ? p.reason : 'download_failed',
        }
        broadcast('kws-error', evt)
      }
    }
    const ok = await ensureModelFile({
      repo: KWS_MODEL_REPO,
      repoDir,
      spec,
      primaryHost: hosts[0],
      hosts,
      allowCustomHost: false,
      broadcast: wrappedBroadcast,
      signal,
      idleTimeoutMs,
    })
    if (!ok) return false
  }
  return true
}

/**
 * 确保 KWS 运行文件全部就绪（SHA 校验 + 断点续传 + 自愈）。
 * 成功返回模型路径；失败（含外部取消）返回 null（失败事件已由 kws-error 广播）。
 */
export async function ensureKwsModel(opts: EnsureKwsModelOptions): Promise<KwsModelPaths | null> {
  const files = opts.files ?? KWS_MODEL_FILES
  const ok = await ensureFiles(opts, files, files)
  if (!ok) return null
  return kwsModelPaths(opts.cacheDir, files)
}

export interface KwsTokensResult {
  tokens: ReadonlySet<string>
  tokensPath: string
  paths: KwsModelPaths
}

/**
 * 仅确保并解析 tokens.txt（约 2KB），供注册唤醒词时立即做 OOV 校验，
 * 不必先下载约 5MB 的模型权重。完整模型仍由 ensureKwsModel 在需要启动 KWS 时准备。
 */
export async function ensureKwsTokens(opts: EnsureKwsModelOptions): Promise<KwsTokensResult | null> {
  const files = opts.files ?? KWS_MODEL_FILES
  const tokenFile = files.find((f) => f.role === 'tokens')
  if (!tokenFile) return null
  const ok = await ensureFiles(opts, [tokenFile], [tokenFile])
  if (!ok) return null
  const paths = kwsModelPaths(opts.cacheDir, files)
  try {
    const tokens = await loadKwsTokens(paths.tokens)
    if (tokens.size === 0) return null
    return { tokens, tokensPath: paths.tokens, paths }
  } catch {
    return null
  }
}
