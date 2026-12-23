/**
 * KWS 独立 worker 线程：加载 sherpa-onnx `KeywordSpotter`，持续喂 16k 单声道 PCM，
 * 命中时把 `@显示名`（`getResult().keyword`）发回主线程。
 *
 * 为什么放 worker：`decode` 是同步原生调用；放主线程会阻塞 host 事件循环。一次 decode
 * 实测约 4ms（chunk-8，numThreads:1），但模型加载 ~400–600ms，且任何原生层异常都不能
 * 拖垮 host。主线程负责模型下载/SHA/关键词生成与校验，worker 不做网络与拼音逻辑。
 *
 * 消息协议（worker_threads）：
 *   启动：workerData = KwsWorkerData（模型路径、keywordsBuf、keywordsBufSize）
 *   主 → worker：{ type:'feed', samples: Float32Array } | { type:'reset' }
 *   worker → 主：{ type:'ready', loadMs } | { type:'hit', keyword } | { type:'error', message }
 *
 * 安全：`KeywordSpotter` 遇到未知 token 会 `exit(255)`（整个进程退出），所以本文件在构造
 * 原生对象前再次对照 tokens.txt 审计关键词 token（防御性兜底；正常路径已在 wake-words.ts
 * 拒绝 OOV）。任何错误（含构造失败/feed 异常）只回发 `error`，不主动退出进程。
 *
 * 配置固定为调研结论：featConfig 16k/80、numThreads:1、maxActivePaths:4、
 * numTrailingBlanks:1、keywordsScore:1.0、keywordsThreshold:0.25；每次 decode 只调用一次
 * getResult（命中即返回显示名）。
 */
import { readFile } from 'node:fs/promises'
import { parentPort, workerData, type MessagePort } from 'node:worker_threads'

export const KWS_FEATURE_CONFIG = { sampleRate: 16000, featureDim: 80 } as const
export const KWS_NUM_THREADS = 1
export const KWS_MAX_ACTIVE_PATHS = 4
export const KWS_NUM_TRAILING_BLANKS = 1
export const KWS_KEYWORDS_SCORE = 1.0
export const KWS_KEYWORDS_THRESHOLD = 0.25

export interface KwsWorkerData {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
  /** 由 wake-words.ts 生成并校验过的关键词缓冲区（每行 `tokens :score #threshold @name`）。 */
  keywordsBuf: string
  /** keywordsBuf 的 UTF-8 字节数。 */
  keywordsBufSize: number
}

export type KwsWorkerInbound = { type: 'feed'; samples: Float32Array } | { type: 'reset' }

export type KwsWorkerOutbound =
  | { type: 'ready'; loadMs: number }
  | { type: 'hit'; keyword: string }
  | { type: 'error'; message: string }

interface SherpaKeywordResult {
  keyword?: unknown
}

interface SherpaKeywordStream {
  acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void
}

interface SherpaKeywordSpotter {
  createStream(): SherpaKeywordStream
  isReady(stream: SherpaKeywordStream): boolean
  decode(stream: SherpaKeywordStream): void
  getResult(stream: SherpaKeywordStream): SherpaKeywordResult
  reset(stream: SherpaKeywordStream): void
}

interface SherpaModule {
  KeywordSpotter: new (config: Record<string, unknown>) => SherpaKeywordSpotter
}

export interface KeywordTokenAudit {
  /** 关键词行数（非空行）。 */
  keywordCount: number
  /** 不在 tokens.txt 中的 token（去重）；空关键词行记为 `<no-tokens>`。 */
  unknown: string[]
}

/**
 * 对照 tokens.txt 审计关键词缓冲区里的每个 token。
 * 忽略 `:score` / `#threshold` / `@display` 标记；未知 token 必须为空，否则不得构造原生对象。
 */
export function auditKeywordTokens(tokensText: string, keywordsBuf: string): KeywordTokenAudit {
  const known = new Set<string>()
  for (const line of tokensText.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const token = trimmed.split(/\s+/)[0]
    if (token) known.add(token)
  }
  const unknown = new Set<string>()
  let keywordCount = 0
  for (const raw of keywordsBuf.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    keywordCount++
    const tokens = line
      .split(/\s+/)
      .filter((part) => !part.startsWith(':') && !part.startsWith('#') && !part.startsWith('@'))
    if (tokens.length === 0) {
      unknown.add('<no-tokens>')
      continue
    }
    for (const token of tokens) {
      if (!known.has(token)) unknown.add(token)
    }
  }
  return { keywordCount, unknown: [...unknown] }
}

/**
 * keywordsBufSize 必须是 UTF-8 字节数。正常由 wake-words.ts 的 buildKeywordsBuf 计算；
 * 若调用方传错（如误用字符串长度），这里以 UTF-8 字节数为准，避免原生层越界/截断。
 */
function resolveKeywordsBufSize(data: KwsWorkerData): number {
  const expected = Buffer.byteLength(data.keywordsBuf, 'utf8')
  return typeof data.keywordsBufSize === 'number' && Number.isFinite(data.keywordsBufSize) && data.keywordsBufSize === expected
    ? data.keywordsBufSize
    : expected
}

/** 构造传给 sherpa-onnx-node KeywordSpotter 的配置（导出供测试锁定参数）。 */
export function buildKeywordSpotterConfig(data: KwsWorkerData): Record<string, unknown> {
  return {
    featConfig: { sampleRate: KWS_FEATURE_CONFIG.sampleRate, featureDim: KWS_FEATURE_CONFIG.featureDim },
    modelConfig: {
      transducer: { encoder: data.encoder, decoder: data.decoder, joiner: data.joiner },
      tokens: data.tokens,
      numThreads: KWS_NUM_THREADS,
      provider: 'cpu',
      debug: 0,
    },
    keywordsBuf: data.keywordsBuf,
    keywordsBufSize: resolveKeywordsBufSize(data),
    maxActivePaths: KWS_MAX_ACTIVE_PATHS,
    numTrailingBlanks: KWS_NUM_TRAILING_BLANKS,
    keywordsScore: KWS_KEYWORDS_SCORE,
    keywordsThreshold: KWS_KEYWORDS_THRESHOLD,
  }
}

async function loadNativeSherpa(): Promise<SherpaModule> {
  const mod = await import('sherpa-onnx-node')
  const resolved = ((mod as unknown as { default?: unknown }).default ?? mod) as SherpaModule
  if (!resolved || typeof resolved.KeywordSpotter !== 'function') {
    throw new Error('sherpa-onnx-node KeywordSpotter is unavailable')
  }
  return resolved
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

async function runKwsWorker(port: MessagePort, data: KwsWorkerData): Promise<void> {
  try {
    if (!data || typeof data.keywordsBuf !== 'string' || data.keywordsBuf.trim() === '') {
      throw new Error('empty keywordsBuf')
    }
    // 防御性审计：正常路径生成阶段已拒绝 OOV；这里再对照 tokens.txt 确认，绝不让原生层 exit 255。
    const tokensText = await readFile(data.tokens, 'utf8')
    const audit = auditKeywordTokens(tokensText, data.keywordsBuf)
    if (audit.keywordCount === 0) throw new Error('no keywords in keywordsBuf')
    if (audit.unknown.length > 0) {
      throw new Error('unknown keyword tokens: ' + audit.unknown.slice(0, 8).join(', '))
    }

    const native = await loadNativeSherpa()
    const startedAt = performance.now()
    const spotter = new native.KeywordSpotter(buildKeywordSpotterConfig(data))
    const stream = spotter.createStream()
    let failed = false

    port.on('message', (raw: KwsWorkerInbound) => {
      if (failed) return
      try {
        if (!raw || typeof raw !== 'object') return
        if (raw.type === 'feed') {
          const samples = raw.samples
          if (!(samples instanceof Float32Array) || samples.length === 0) return
          stream.acceptWaveform({ sampleRate: KWS_FEATURE_CONFIG.sampleRate, samples })
          while (spotter.isReady(stream)) {
            spotter.decode(stream)
            // 每次 decode 只取一次 getResult；命中即返回 @ 后的显示名。
            const result = spotter.getResult(stream)
            const keyword = typeof result?.keyword === 'string' ? result.keyword.trim() : ''
            if (keyword) port.postMessage({ type: 'hit', keyword } satisfies KwsWorkerOutbound)
          }
        } else if (raw.type === 'reset') {
          spotter.reset(stream)
        }
      } catch (e) {
        failed = true
        port.postMessage({ type: 'error', message: errorText(e) } satisfies KwsWorkerOutbound)
      }
    })
    port.postMessage({ type: 'ready', loadMs: Math.round(performance.now() - startedAt) } satisfies KwsWorkerOutbound)
  } catch (e) {
    port.postMessage({ type: 'error', message: errorText(e) } satisfies KwsWorkerOutbound)
  }
}

// worker_threads 直接执行本文件时启动；主线程 import 本模块（测试读取常量/审计函数）不触发。
if (parentPort) {
  void runKwsWorker(parentPort, workerData as KwsWorkerData)
}
