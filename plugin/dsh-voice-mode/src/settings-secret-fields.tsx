/**
 * 设置卡的密钥输入组件（2026-11-19 SecretField / Q2 PresetKeyField）。
 *
 * GET /settings 永不回传密钥明文，所以这里只显示「是否已保存」：
 * 留空 = 保持原值；输入新值 = 覆盖；点「清除」显式清空。
 * 从 settings-form.tsx 拆出，行为不变；宿主 scope 与 HTTP 前缀由 settings-ui.ts 提供。
 */
import * as React from 'react'
import { useEffect, useState } from 'react'
import { t as tr, type TKey } from './i18n.ts'
import { t, inputStyle, BASE_PATH, type ScopeController } from './settings-ui.ts'

/**
 * 密钥输入框（2026-11-19）：GET /settings 永不回传密钥，所以这里只显示「是否已保存」，
 * 留空 = 保持原值；输入新值 = 覆盖；点「清除」显式清空（POST clearSecrets）。
 */
export function SecretField({
  score,
  field,
  saved,
  configOnly = false,
  onChanged,
}: {
  score: ScopeController
  field: string
  saved: boolean
  /** 设置层已清、但配置文件层仍有 key（A3 审计 Minor：不能显示成「已清除成功但还显示已配置」）。 */
  configOnly?: boolean
  onChanged: () => void
}): React.ReactElement {
  // 自带 draft：密钥输入框不显示旧值（GET 恒空串），保存成功后必须清空，否则密码框里
  // 一直留着用户刚敲的那串（视觉上像「还没保存」）。保存/清除都会刷新 has* 状态。
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<'saved' | 'cleared' | null>(null)
  const [failed, setFailed] = useState(false)
  const commit = (): void => {
    const value = draft.trim()
    if (!value || busy) return
    setBusy(true)
    void Promise.resolve(score.set(field, value))
      .then((ok) => {
        // A4 审计 Important：失败必须可见（此前 ok===false 直接 return，用户以为已保存）。
        if (ok === false) {
          setFailed(true)
          return
        }
        setFailed(false)
        setDraft('')
        setNote('saved')
        onChanged()
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false))
  }
  const clear = (): void => {
    if (busy) return
    setBusy(true)
    void (async () => {
      try {
        const res = await fetch(location.origin + BASE_PATH + '/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ clearSecrets: [field] }),
          signal: AbortSignal.timeout(8000),
        })
        if (res.ok) {
          setFailed(false)
          setNote('cleared')
          onChanged()
          return
        }
        // I19：路径 A（dsh 托管，409 settings_managed）回退经 score.set(field, '') 清空。
        if (res.status === 409) {
          const ok = await Promise.resolve(score.set(field, ''))
          if (ok === false) {
            setFailed(true)
            return
          }
          setFailed(false)
          setNote('cleared')
          onChanged()
          return
        }
        setFailed(true)
      } catch {
        setFailed(true)
      } finally {
        setBusy(false)
      }
    })()
  }
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <input
        style={inputStyle}
        type="password"
        autoComplete="new-password"
        value={draft}
        placeholder={saved ? tr('secretKeep') : tr('secretPlaceholderEmpty')}
        aria-label={tr(`${field}Label` as TKey)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
      {saved && (!configOnly || note === 'saved') ? (
        <button
          type="button"
          onClick={clear}
          aria-busy={busy || undefined}
          style={{
            font: 'inherit',
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.6 : 1,
            color: t.label,
            background: 'var(--dsw-alias-bg-layer-2)',
            border: `1px solid ${t.border}`,
            borderRadius: 6,
            padding: '4px 8px',
            fontSize: 12,
            lineHeight: '16px',
          }}
        >
          {busy ? tr('secretClearing') : tr('secretClear')}
        </button>
      ) : null}
      <span
        role="status"
        aria-live="polite"
        style={{ fontSize: 11, color: failed ? 'var(--dsw-alias-state-error-primary)' : note === 'cleared' ? t.term : 'var(--dsw-alias-state-success-primary)' }}
      >
        {failed
          ? tr('secretSaveFailed')
          : note === 'saved'
            ? tr('secretSaved')
            : note === 'cleared'
              ? tr(configOnly ? 'secretClearedConfigRemains' : 'secretCleared')
              : saved
                ? tr(configOnly ? 'secretFromConfig' : 'secretSaved')
                : tr('secretHintBrowser')}
      </span>
    </span>
  )
}

/** 按预设存的 key 输入框（Q2：Key 跟预设走）。
 * GET 永不回传明文，留空失焦不改动已存密钥；非空提交仅更新当前预设条目；
 * 点「清除」显式置空当前预设条目，不波及其他预设。 */
export function PresetKeyField({
  score,
  presetId,
  map,
  saved,
  fromConfig,
  requiresKey,
  onChanged,
}: {
  score: ScopeController
  presetId: string
  map: Record<string, string>
  saved: boolean
  fromConfig: boolean
  requiresKey: boolean
  onChanged: () => void
}): React.ReactElement {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<'saved' | 'cleared' | null>(null)
  const [failed, setFailed] = useState(false)
  // 切换预设时复位本地草稿与瞬时提示，避免上一预设的「已保存/失败」残留到新预设。
  useEffect(() => {
    setDraft('')
    setNote(null)
    setFailed(false)
  }, [presetId])
  const commit = (): void => {
    const value = draft.trim()
    // 修复：密码框初始为空，点击失焦严禁发空表抹掉宿主已存的预设密钥！
    if (!value || busy) return
    setBusy(true)
    const next: Record<string, string> = { ...map, [presetId]: value }
    void Promise.resolve(score.set('openaiApiKeys', next))
      .then((ok) => {
        if (ok === false) {
          setFailed(true)
          return
        }
        setFailed(false)
        setDraft('')
        setNote('saved')
        onChanged()
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false))
  }
  const clear = (): void => {
    if (busy) return
    setBusy(true)
    void (async () => {
      try {
        const res = await fetch(location.origin + BASE_PATH + '/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ openaiApiKeys: { [presetId]: '' } }),
          signal: AbortSignal.timeout(8000),
        })
        if (res.ok) {
          setFailed(false)
          setDraft('')
          setNote('cleared')
          onChanged()
          return
        }
        if (res.status === 409) {
          const next: Record<string, string> = { ...map }
          delete next[presetId]
          const ok = await Promise.resolve(score.set('openaiApiKeys', next))
          if (ok === false) {
            setFailed(true)
            return
          }
          setFailed(false)
          setDraft('')
          setNote('cleared')
          onChanged()
          return
        }
        setFailed(true)
      } catch {
        setFailed(true)
      } finally {
        setBusy(false)
      }
    })()
  }
  // 配置文件层已有 key 时：初始只显示「已配（配置文件）」、不显示无效果的「清除」；
  // 用户刚在本面板覆盖保存（note==='saved'）后仍允许清除该覆盖，回到配置文件 key。
  const canClearPanelKey = saved && (!fromConfig || note === 'saved')
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', width: '100%' }}>
      <input
        style={{ ...inputStyle, maxWidth: 320 }}
        type="password"
        autoComplete="new-password"
        value={draft}
        placeholder={saved ? tr('secretKeep') : tr('secretPlaceholderEmpty')}
        aria-label={`${tr('openaiApiKeysLabel')} (${presetId})`}
        onChange={(e) => {
          setDraft(e.target.value)
          if (failed) setFailed(false)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
      {canClearPanelKey ? (
        <button
          type="button"
          onClick={clear}
          aria-busy={busy || undefined}
          style={{
            font: 'inherit',
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.6 : 1,
            color: t.label,
            background: 'var(--dsw-alias-bg-layer-2)',
            border: `1px solid ${t.border}`,
            borderRadius: 7,
            padding: '5px 10px',
            fontSize: 12,
            lineHeight: '18px',
          }}
        >
          {busy ? tr('secretClearing') : tr('secretClear')}
        </button>
      ) : null}
      <span
        role="status"
        aria-live="polite"
        style={{
          fontSize: 11.5,
          fontWeight: saved || (requiresKey && !fromConfig) ? 500 : 400,
          color: failed
            ? 'var(--dsw-alias-state-error-primary)'
            : note === 'saved' || (note === null && saved)
              ? 'var(--dsw-alias-state-success-primary)'
              : note === 'cleared' || fromConfig || !requiresKey
                ? t.term
                : 'var(--dsw-alias-state-warn-primary, #d29922)',
        }}
      >
        {failed
          ? tr('secretSaveFailed')
          : note === 'saved'
            ? tr('secretSaved')
            : note === 'cleared'
              ? tr(fromConfig ? 'secretClearedConfigRemains' : 'secretCleared')
              : saved
                ? tr(fromConfig ? 'presetKeyFromConfig' : 'presetKeySaved')
                : fromConfig
                  ? tr('presetKeyFromConfig')
                  : requiresKey
                    ? tr('presetKeyMissing')
                    : tr('secretHintBrowser')}
      </span>
    </span>
  )
}
