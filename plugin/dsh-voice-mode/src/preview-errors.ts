/**
 * /preview 试听失败的错误归类（从 index.ts 提取）。
 *
 * 只由 host 侧使用：把引擎、网络、鉴权与合成失败分成稳定类别，并映射到稳定错误码；
 * 用户可见文案由客户端按界面语言翻译，host 不发自然语言。
 */
import type { HostErrorCode } from './errors.ts'

/**
 * /preview 错误归类（批 I 任务 4/4）：把引擎/网络/鉴权/合成失败分成
 * network / auth / engine / text / unknown 五类，透传用户友好的归类提示
 * 而不暴露 errMsg / 模型路径等内部细节。
 * 诊断上下文走 console.warn，结构与 tts-queue.ts pump catch 一致。
 *
 * 网络错误：Edge 云端不可达 / DNS / 超时
 * 鉴权错误：401/403、无效或缺失 key
 * 引擎错误：本地模型下载/校验失败 / 子进程 init 失败 / 子进程崩溃
 * 文本错误：合成产出空/非法音频（音色-语种不匹配等）
 * 其余：未归类错误（unknown）
 */
export type PreviewErrorCategory = 'network' | 'engine' | 'text' | 'auth' | 'unknown'

export const PREVIEW_NETWORK_PATTERN = /fetch failed|ECONN|ENOTFOUND|getaddrinfo|ETIMEDOUT|EAI_AGAIN|network|unreachable|socket hang up|aborted|WebSocket error/i
/** 鉴权类失败（401/403/无效 key）：必须与「网络坏/引擎坏」分开——否则用户不知道是 Key 问题。 */
export const PREVIEW_AUTH_PATTERN = /HTTP 401|HTTP 403|unauthorized|invalid[ _-]?api[ _-]?key|incorrect api key|authentication failed|missing api key/i
export const PREVIEW_ENGINE_PATTERN = /model download|model verify|init failed|child exited|tts child|local TTS|prepare|sherpa|local Kokoro|closed|init cooldown/i
export const PREVIEW_TEXT_PATTERN = /empty or invalid audio|invalid audio|invalid text|too long|truncat|exceeds \d+ bytes|bad_payload|bad_audio|invalid base64|textual body/i

export function classifyPreviewError(msg: string): PreviewErrorCategory {
  if (PREVIEW_TEXT_PATTERN.test(msg)) return 'text'
  if (PREVIEW_AUTH_PATTERN.test(msg)) return 'auth'
  if (PREVIEW_NETWORK_PATTERN.test(msg)) return 'network'
  if (PREVIEW_ENGINE_PATTERN.test(msg)) return 'engine'
  return 'unknown'
}

/** 试听失败分类 → 稳定错误码（用户可见文案由客户端按界面语言翻译，host 不发中文）。 */
export const PREVIEW_ERROR_CODES: Record<PreviewErrorCategory, HostErrorCode> = {
  network: 'preview_network',
  engine: 'preview_engine',
  text: 'preview_text',
  auth: 'preview_auth',
  unknown: 'preview_unknown',
}
