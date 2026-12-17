/**
 * 设置卡共享的 /models/status 轮询器与载荷类型。
 *
 * 从 settings-form.tsx 拆出：试听/自测组件与设置卡其余区块共用同一份状态快照。
 */
import { useEffect, useState } from 'react'
import { BASE_PATH } from './settings-ui.ts'
import type { TtsEngineKind } from './engine-kind.ts'

/** 模型状态载荷（/voice-mode/models/status 返回）。 */
export interface ModelsStatusPayload {
  asr: { repo: string; ready: boolean; files: Array<{ name: string; exists: boolean; size: number }>; failLatchMs: number }
  vad: { repo: string; ready: boolean; size: number; failLatchMs: number }
  sense: { repo: string; ready: boolean; size: number; failLatchMs: number; enabled: boolean }
  tts: {
    engine: TtsEngineKind
    ready: boolean
    loading: boolean
    error?: string
    errorCode?: string
    keyRequired?: boolean
    keyPresent?: boolean
    progress?: { file: string; percent: number }
    local?: { repo: string; ready: boolean; loading: boolean; error?: string; files: Array<{ name: string; exists: boolean; size: number }> }
  }
  // P1-3：词表规则数与命中计数（本次生效以来；设置变更重建即清零）。
  replacements?: { rules: number; hits: number[] }
  progress: { file: string; percent: number } | null
}

/**
 * 共享的 /models/status 轮询器（性能优化 2026-11-19）。
 *
 * 此前卡片里 4 个组件各自 setInterval 拉同一端点（3s/5s 各一套）：开一次设置页
 * 每秒约 1.3 次重复请求，且四份状态可能不一致（各自更新时机不同）。
 * 现在改为模块级单例：一处轮询、多订阅者共享同一份快照；无订阅者时自动停表。
 */
type ModelsStatusSub = (st: ModelsStatusPayload) => void
const modelsStatusSubs = new Set<ModelsStatusSub>()
let modelsStatusTimer: ReturnType<typeof setInterval> | null = null
let modelsStatusLast: ModelsStatusPayload | null = null
/** B10：按原文本去重——状态未变化时不通知订阅者，消除每 3s 无意义重渲染。 */
let modelsStatusRaw = ''
/** 在途守卫：慢响应时 3s 定时器会叠加请求，串起来会让连接数持续上涨（R4 复核发现）。 */
let modelsStatusInflight = false
const MODELS_STATUS_INTERVAL_MS = 3000

async function pollModelsStatusOnce(): Promise<void> {
  if (modelsStatusInflight) return
  modelsStatusInflight = true
  try {
    const res = await fetch(location.origin + BASE_PATH + '/models/status', { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return
    const text = await res.text()
    if (text === modelsStatusRaw && modelsStatusLast !== null) return
    modelsStatusRaw = text
    modelsStatusLast = JSON.parse(text) as ModelsStatusPayload
    // 复制一份再遍历：订阅者在回调里退订不会中断本轮分发。
    for (const fn of [...modelsStatusSubs]) fn(modelsStatusLast)
  } catch {
    // 轮询失败保留上次快照（下一次再试）
  } finally {
    modelsStatusInflight = false
  }
}

function subscribeModelsStatus(fn: ModelsStatusSub): () => void {
  modelsStatusSubs.add(fn)
  if (modelsStatusLast) fn(modelsStatusLast)
  if (!modelsStatusTimer) {
    void pollModelsStatusOnce()
    modelsStatusTimer = setInterval(() => void pollModelsStatusOnce(), MODELS_STATUS_INTERVAL_MS)
  }
  return () => {
    modelsStatusSubs.delete(fn)
    if (modelsStatusSubs.size === 0 && modelsStatusTimer) {
      clearInterval(modelsStatusTimer)
      modelsStatusTimer = null
    }
  }
}

/** 订阅模型状态（首帧可能为 null = 尚未拿到）；组件卸载自动退订。 */
export function useModelsStatus(): ModelsStatusPayload | null {
  const [st, setSt] = useState<ModelsStatusPayload | null>(modelsStatusLast)
  useEffect(() => subscribeModelsStatus(setSt), [])
  return st
}
