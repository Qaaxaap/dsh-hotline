/**
 * 设置卡共享的视觉变量、输入框样式与宿主约定。
 *
 * 从 settings-form.tsx 抽取，供密钥输入组件（settings-secret-fields.tsx）与
 * 试听/自测组件（settings-preview.tsx）复用，避免两个模块各抄一份样式常量。
 */
import type { CSSProperties } from 'react'

export interface ScopeController {
  getSnapshot(): {
    status?: string
    value?: Record<string, unknown>
    [k: string]: unknown
  }
  subscribe(fn: () => void): () => void
  set(field: string, value: unknown): Promise<unknown> | unknown
}

// 与 dshmarket .set* 一致的标签变量
export const t = {
  bg: 'var(--dsw-alias-bg-layer-3)',
  bgOpen: 'var(--dsw-alias-bg-layer-2)',
  border: 'var(--dsw-alias-border-l2)',
  label: 'var(--dsw-alias-label-primary)',
  term: 'var(--dsw-alias-label-tertiary)',
  brand: 'var(--dsw-alias-brand-primary)',
}

/** 插件 HTTP 命名空间（与 host 侧 BASE_PATH 常量及其余 client 引用一致，固定不可配置）。 */
export const BASE_PATH = '/voice-mode'

export const inputStyle: CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: 420,
  minHeight: 34,
  padding: '6px 11px',
  borderRadius: 8,
  border: `1px solid ${t.border}`,
  background: 'var(--dsw-alias-bg-layer-2)',
  color: t.label,
  fontSize: 13,
  lineHeight: '20px',
  fontFamily: 'inherit',
  outline: 'none',
  transition: 'border-color .14s ease, box-shadow .14s ease',
}
