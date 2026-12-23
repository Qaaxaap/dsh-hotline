/**
 * 唤醒词 → KWS token 生成与校验。
 *
 * 模型（icefall-kws-zipformer-zh-en-3M）的 `tokens.txt` 以「声母 + 带调韵母」为建模单元
 * （如 小爱同学 → `x iǎo ài t óng x ué`）。本模块用 pinyin-pro 把中文唤醒词转成同一套 token，
 * 并在生成阶段逐 token 对照 `tokens.txt` 严格校验：
 *   - 任何 OOV token 直接拒绝，绝不把未知 token 交给原生 `KeywordSpotter`。原生层遇到未知
 *     token 会 `exit(255)`，整个 host 进程一起退出，因此这里是唯一的安全闸门；
 *   - 第一版只接受 1–12 个 U+4E00–U+9FFF 汉字，拒绝空串、英文、数字、标点与空白；
 *   - pinyin-pro 的韵母在 j/q/x 后写作 ü（如 xué → üé），而模型 tokens 用表面拼写
 *     （x ué）；这里把 j/q/x 后的 ü/ǖ/ǘ/ǚ/ǜ 归一化为 u/ū/ú/ǔ/ù。n/l 保留 ü（nǚ、lüè）；
 *   - 「嗯」在 pinyin-pro 中整体读作 ǹg（tokens.txt 无 ǹg），特例映射为 token ń；
 *   - 多音字采用 pinyin-pro 默认读音；
 *   - 关键词行格式为 `tokens... :score #threshold @名字`，模型命中时 `getResult().keyword`
 *     返回 `@` 后的显示名。
 */
import { pinyin } from 'pinyin-pro'

/** 第一版唤醒词长度上限（按 Unicode 码点计）。 */
export const WAKE_NAME_MAX_CHARS = 12
/** 允许的汉字范围：CJK 统一表意文字基本区（1–12 个）。 */
export const WAKE_NAME_CHAR_RE = /^[\u4e00-\u9fff]$/u
/** 关键词行默认的 boost / threshold（与 KeywordSpotter 配置一致）。 */
export const KWS_KEYWORD_SCORE = 1.0
export const KWS_KEYWORD_THRESHOLD = 0.25

/** 唤醒词被拒绝的稳定原因码（供设置页/工具调用方映射文案，不直接展示 message）。 */
export type WakeNameRejectCode = 'empty' | 'too_long' | 'non_chinese' | 'unconvertible' | 'oov_token'

export interface WakeNameRejection {
  ok: false
  name: string
  code: WakeNameRejectCode
  message: string
  /** oov_token：缺失的 token；non_chinese / unconvertible：出问题的字符。 */
  token?: string
  char?: string
  /** 出问题的字符在唤醒词中的码点下标（从 0 开始）。 */
  index?: number
}

export interface WakeNameOk {
  ok: true
  name: string
  tokens: string[]
  /** 完整关键词行：`token ... :1.0 #0.25 @name`。 */
  keyword: string
}

export type WakeNameValidation = WakeNameOk | WakeNameRejection

export interface WakeKeywordOptions {
  /** 关键词 boost（默认 1.0）。 */
  score?: number
  /** 关键词触发阈值（默认 0.25）。 */
  threshold?: number
}

/** tokens.txt 校验集合：Set 或 token 字符串数组。 */
export type WakeTokenCollection = ReadonlySet<string> | readonly string[]

export interface BuiltKeywords {
  /** 关键词行文本（每行一个，末尾带 \n；无有效词时为空串）。 */
  buf: string
  /** buf 的 UTF-8 字节数（传给 KeywordSpotter 的 keywordsBufSize）。 */
  size: number
  entries: WakeNameOk[]
  /** 被接受的关键词显示名（与 entries 顺序一致）。 */
  keywords: string[]
  rejected: WakeNameRejection[]
}

const FULL_OPTS = { toneType: 'symbol', type: 'array' } as const
const INITIAL_OPTS = { pattern: 'initial', toneType: 'symbol', type: 'array' } as const
const FINAL_OPTS = { pattern: 'final', toneType: 'symbol', type: 'array' } as const

/** pinyin-pro 对「嗯」返回 ǹg；模型 tokens.txt 提供 ń/ň/ǹ，特例取 ń。 */
const SPECIAL_CHAR_TOKENS: Readonly<Record<string, readonly string[]>> = {
  '嗯': ['ń'],
}

/** j/q/x 后的 ü 归一化：模型 tokens 用 u/ū/ú/ǔ/ù（如 x ué、q ù、j ūn），带调映射保留声调。 */
const JQX_U_MAP: Readonly<Record<string, string>> = {
  ü: 'u',
  ǖ: 'ū',
  ǘ: 'ú',
  ǚ: 'ǔ',
  ǜ: 'ù',
}

function reject(
  name: string,
  code: WakeNameRejectCode,
  message: string,
  extra: { token?: string; char?: string; index?: number } = {},
): WakeNameRejection {
  const out: WakeNameRejection = { ok: false, name, code, message }
  if (extra.token !== undefined) out.token = extra.token
  if (extra.char !== undefined) out.char = extra.char
  if (extra.index !== undefined) out.index = extra.index
  return out
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value)
}

function toTokenSet(tokens: WakeTokenCollection | undefined): ReadonlySet<string> | null {
  if (tokens === undefined) return null
  if (tokens instanceof Set) return tokens as ReadonlySet<string>
  return new Set(tokens as readonly string[])
}

function normalizeFinal(initial: string, final: string): string {
  if ((initial === 'j' || initial === 'q' || initial === 'x') && final.length > 0) {
    const mapped = JQX_U_MAP[final[0]]
    if (mapped) return mapped + final.slice(1)
  }
  return final
}

/**
 * 无需 tokens.txt 的语法预检：空串 / 过长 / 含非汉字字符。
 * 通过预检的唤醒词才需要加载 tokens.txt 做 OOV 校验。
 */
export function precheckWakeName(name: unknown): WakeNameRejection | null {
  const text = typeof name === 'string' ? name : ''
  if (text.length === 0 || text.trim().length === 0) {
    return reject(text, 'empty', 'wake name is empty')
  }
  const chars = [...text]
  if (chars.length > WAKE_NAME_MAX_CHARS) {
    return reject(text, 'too_long', `wake name must be 1-${WAKE_NAME_MAX_CHARS} Chinese characters`)
  }
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (!WAKE_NAME_CHAR_RE.test(ch)) {
      return reject(text, 'non_chinese', 'wake name must contain Chinese characters only', { char: ch, index: i })
    }
  }
  return null
}

/** 生成关键词行：`tokens... :score #threshold @name`。 */
export function formatKeywordLine(tokens: readonly string[], name: string, options: WakeKeywordOptions = {}): string {
  const score = typeof options.score === 'number' && Number.isFinite(options.score) ? options.score : KWS_KEYWORD_SCORE
  const threshold =
    typeof options.threshold === 'number' && Number.isFinite(options.threshold) ? options.threshold : KWS_KEYWORD_THRESHOLD
  return `${tokens.join(' ')} :${formatNumber(score)} #${formatNumber(threshold)} @${name}`
}

/**
 * 把中文唤醒词转换为 KWS token 并生成关键词行。
 *
 * 传入 tokens（或 token 数组）时做严格 OOV 校验：任何 token 不在集合内立即拒绝；
 * 不传 tokens 时只做语法/拼音转换（调用方仍需自行用 tokens.txt 校验后才能交给原生层）。
 */
export function generateWakeTokens(
  name: string,
  tokens?: WakeTokenCollection,
  options: WakeKeywordOptions = {},
): WakeNameValidation {
  const pre = precheckWakeName(name)
  if (pre) return pre

  const chars = [...name]
  const fulls = pinyin(name, FULL_OPTS) as string[]
  const initials = pinyin(name, INITIAL_OPTS) as string[]
  const finals = pinyin(name, FINAL_OPTS) as string[]
  if (
    !Array.isArray(fulls) ||
    !Array.isArray(initials) ||
    !Array.isArray(finals) ||
    fulls.length !== chars.length ||
    initials.length !== chars.length ||
    finals.length !== chars.length
  ) {
    return reject(name, 'unconvertible', 'pinyin conversion failed')
  }

  const tokenSet = toTokenSet(tokens)
  const out: string[] = []
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]
    const special = SPECIAL_CHAR_TOKENS[char]
    let charTokens: string[]
    if (special) {
      charTokens = [...special]
    } else {
      const initial = initials[i] ?? ''
      const final = normalizeFinal(initial, finals[i] ?? '')
      if (initial === '' && final === '') {
        // pinyin-pro 对无法转换的字返回原字符，initial/final 均为空。
        return reject(name, 'unconvertible', `cannot convert ${JSON.stringify(char)} to pinyin`, { char, index: i })
      }
      charTokens = []
      if (initial) charTokens.push(initial)
      if (final) charTokens.push(final)
    }
    if (charTokens.length === 0) {
      return reject(name, 'unconvertible', `cannot convert ${JSON.stringify(char)} to pinyin`, { char, index: i })
    }
    for (const token of charTokens) {
      if (tokenSet !== null && !tokenSet.has(token)) {
        return reject(name, 'oov_token', `token ${JSON.stringify(token)} for ${JSON.stringify(char)} is not in tokens.txt`, {
          token,
          char,
          index: i,
        })
      }
      out.push(token)
    }
  }
  if (out.length === 0) return reject(name, 'unconvertible', 'no tokens generated')
  return { ok: true, name, tokens: out, keyword: formatKeywordLine(out, name, options) }
}

/** 严格校验入口：语法 + 拼音转换 + tokens.txt OOV 校验。 */
export function validateWakeName(
  name: string,
  tokens: WakeTokenCollection,
  options: WakeKeywordOptions = {},
): WakeNameValidation {
  return generateWakeTokens(name, tokens, options)
}

/**
 * 批量生成关键词缓冲区。重复名字只保留首次出现；无效词进入 rejected，不影响有效词。
 * 调用方必须用返回的 `entries`/`keywords` 判断是否有可用关键词（没有时不得启动 worker）。
 */
export function buildKeywordsBuf(
  names: readonly string[],
  tokens: WakeTokenCollection,
  options: WakeKeywordOptions = {},
): BuiltKeywords {
  const entries: WakeNameOk[] = []
  const rejected: WakeNameRejection[] = []
  const seen = new Set<string>()
  for (const name of names) {
    if (typeof name === 'string') {
      if (seen.has(name)) continue
      seen.add(name)
    }
    const res = validateWakeName(name, tokens, options)
    if (res.ok) entries.push(res)
    else rejected.push(res)
  }
  const buf = entries.length > 0 ? entries.map((e) => e.keyword).join('\n') + '\n' : ''
  return {
    buf,
    size: Buffer.byteLength(buf, 'utf8'),
    entries,
    keywords: entries.map((e) => e.name),
    rejected,
  }
}

/**
 * 解析 tokens.txt：每行 `token id`，取第一列。容忍 BOM、CRLF 与空行。
 * 只用于构建「已知 token 集合」，不校验 id 单调性。
 */
export function parseTokensTxt(text: string): Set<string> {
  const set = new Set<string>()
  const cleaned = text.replace(/^\uFEFF/, '')
  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const token = trimmed.split(/\s+/)[0]
    if (token) set.add(token)
  }
  return set
}
