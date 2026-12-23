/**
 * dsh-hotline 浏览器端：麦克风按钮、状态条、字幕浮层与设置入口。
 *
 * 交互状态、路由、采集与播放由 `voice-controller.ts` 承担；本文件只做 UI 与
 * DSH 槽位注册。入口沿用旧版：输入框麦克风按钮、Ctrl+Shift+V、输入框 Alt+Enter；
 * 右键/⋯ 菜单选择默认目标、自动朗读与显示开关；Ctrl 按住说话，Esc 优先取消预览、
 * 其次停止朗读、最后双击退出。
 */
import * as React from 'react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { bindLocale, t, useLang, type TKey } from './i18n.ts'
import { createScopeBridge, registerScopeDispose } from './mic-gesture.ts'
import { createHttpScope, type HttpScope } from './settings-http-scope.ts'
import { setRuntimeBoot } from './runtime-boot.ts'
import { VoiceSettingsCard } from './settings-form.tsx'
import { createVoiceController, type ClientState, type VoiceController, type ClientNotice } from './voice-controller.ts'
import { redactSecrets } from './redact.ts'
import { formatShortcutForDisplay as fmtShortcut } from './mic-gesture.ts'

const BASE_PATH = '/hotline'
/** activity 单槽优先级：低于内置语音输入（0），避免同优先级冲突导致整组槽位不注册。 */
const SLOT_ACTIVITY_PRIORITY = -10

/** DSH 客户端插件注入：槽位注册与客户端会话列表。 */
export const inject = ['slots', 'sessions']

// ---------------------------------------------------------------------------
// 文案映射
// ---------------------------------------------------------------------------
const NOTICE_KEYS: Record<string, TKey> = {
  wake_not_bound: 'noticeWakeNotBound',
  wake_unknown: 'noticeWakeUnknown',
  no_target: 'noticeNoTarget',
  send_failed: 'noticeSendFailed',
  mic_unavailable: 'noticeMicError',
  audio_too_long: 'speechErrAudioTooLong',
  asr_local_fallback_failed: 'noticeAsrLocalFallbackFailed',
  no_page: 'noticeNoPage',
  playback_failed: 'noticePlaybackFailed',
  empty_text: 'noticeEmptyText',
  tts_unavailable: 'noticeTtsUnavailable',
  tts_synthesis_failed: 'noticeTtsSynthesisFailed',
  aborted: 'noticeAborted',
  disposed: 'noticeDisposed',
  not_listening: 'noticeNotListening',
  not_focused: 'noticeNotFocused',
  stop_needs_focus: 'noticeStopNeedsFocus',
  ptt_failed: 'noticePttFailed',
  enter_failed: 'noticeEnterFailed',
  toggle_failed: 'noticeToggleFailed',
  no_session: 'noticeNoSession',
  settings_failed: 'noticeSettingsFailed',
  target_failed: 'noticeTargetFailed',
  audio_upload_failed: 'noticeAudioUploadFailed',
  interrupt_failed: 'noticeInterruptFailed',
  kws_tokens_unavailable: 'noticeKwsTokensUnavailable',
  voice_disabled: 'noticeVoiceDisabled',
  unknown_tab: 'noticeUnknownTab',
  unknown_session: 'noticeUnknownSession',
  rate_limited: 'noticeRateLimited',
  bad_request: 'noticeBadRequest',
  forbidden: 'noticeForbidden',
  mic_permission: 'noticeMicPermission',
  mic_missing: 'noticeMicMissing',
  mic_busy: 'noticeMicBusy',
  mic_error: 'noticeMicError',
  mic_lost: 'noticeMicLost',
  asr_invalid_audio: 'speechErrAsrInvalidAudio',
  asr_timeout: 'speechErrAsrTimeout',
  asr_rate_limited: 'speechErrAsrRateLimited',
  asr_quota_exceeded: 'speechErrAsrQuotaExceeded',
  asr_service_unavailable: 'speechErrAsrServiceUnavailable',
  asr_service_error: 'speechErrAsrServiceError',
  asr_service_missing: 'speechErrAsrServiceMissing',
  asr_provider_missing: 'speechErrAsrProviderMissing',
  asr_sign_in_required: 'speechErrAsrSignInRequired',
  asr_api_key_invalid: 'speechErrAsrApiKeyInvalid',
  asr_not_ready: 'speechErrAsrNotReady',
  asr_config_error: 'speechErrAsrConfigError',
  asr_internal: 'speechErrAsrInternal',
  asr_aborted: 'speechErrAsrAborted',
  tts_service_missing: 'speechErrTtsServiceMissing',
  tts_provider_missing: 'speechErrTtsProviderMissing',
  tts_provider_mismatch: 'speechErrTtsProviderMismatch',
  tts_sign_in_required: 'speechErrTtsSignInRequired',
  tts_api_key_invalid: 'speechErrTtsApiKeyInvalid',
  tts_not_ready: 'speechErrTtsNotReady',
  tts_config_error: 'speechErrTtsConfigError',
  tts_rate_limited: 'speechErrTtsRateLimited',
  tts_quota_exceeded: 'speechErrTtsQuotaExceeded',
  tts_service_unavailable: 'speechErrTtsServiceUnavailable',
  tts_service_error: 'speechErrTtsServiceError',
  tts_timeout: 'speechErrTtsTimeout',
  tts_text_rejected: 'speechErrTtsTextRejected',
  tts_internal: 'speechErrTtsInternal',
}

function noticeText(notice: ClientNotice | null): string | null {
  if (!notice) return null
  const key = NOTICE_KEYS[notice.code] ?? (notice.errorCode ? NOTICE_KEYS[notice.errorCode] : undefined) ?? 'noticeGeneric'
  return t(key)
}

function useController(controller: VoiceController): ClientState {
  return useSyncExternalStore(
    (onChange) => controller.subscribe(onChange),
    () => controller.getState(),
    () => controller.getState(),
  )
}

function useShortcuts(controller: VoiceController, state: ClientState): string {
  return fmtShortcut(state.boot.shortcut, /Mac|iPhone|iPad/.test(typeof navigator !== 'undefined' ? navigator.platform || '' : ''))
}

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------
const VOICE_CSS_ATTR = 'data-hotline-css'
let styleRefCount = 0
let styleEl: HTMLStyleElement | null = null

function useVoiceCss(): void {
  useEffect(() => {
    styleRefCount++
    if (!styleEl) {
      document.head.querySelectorAll?.(`style[${VOICE_CSS_ATTR}]`).forEach?.((n) => n.remove())
      const el = document.createElement('style')
      el.setAttribute?.(VOICE_CSS_ATTR, '')
      el.textContent = `
@keyframes hotline-fadein { from { opacity: 0; transform: translateY(4px) } to { opacity: 1; transform: none } }
@keyframes hotline-eq { 0%, 100% { transform: scaleY(0.35) } 50% { transform: scaleY(1) } }
@keyframes hotline-spin { to { transform: rotate(360deg) } }
.hotline-mic-group { display: inline-flex; align-items: center; gap: 2px; position: relative; flex: none; }
.hotline-mic { position: relative; flex: none; width: 34px; height: 34px; padding: 0; display: grid; place-items: center; border: none; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary, #8b949e); cursor: pointer; transition: background-color .15s ease, color .15s ease, box-shadow .15s ease; touch-action: manipulation; user-select: none; -webkit-user-select: none; }
.hotline-mic:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(139,148,158,.14)); }
.hotline-mic:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #58a6ff); outline-offset: -2px; }
.hotline-mic[data-state="on"], .hotline-mic[data-state="standby"] { --c: var(--dsw-alias-state-success-primary, #2ea043); }
.hotline-mic[data-state="recording"] { --c: var(--dsw-alias-state-error-primary, #f85149); }
.hotline-mic[data-state="reading"] { --c: var(--dsw-alias-state-business-primary, #58a6ff); }
.hotline-mic[data-state="error"] { --c: var(--dsw-alias-state-error-primary, #f85149); }
.hotline-mic[data-state="loading"] { --c: var(--dsw-alias-label-tertiary, #8b949e); }
.hotline-mic[data-state]:not([data-state="off"]) { color: var(--c); background: color-mix(in srgb, var(--c) 13%, transparent); }
.hotline-mic[data-state="on"], .hotline-mic[data-state="reading"] { box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 10%, transparent); }
.hotline-eq { display: inline-flex; align-items: center; justify-content: center; gap: 2px; width: 16px; height: 16px; pointer-events: none; }
.hotline-eq i { display: block; width: 3px; border-radius: 2px; background: currentColor; }
.hotline-spin { animation: hotline-spin .9s linear infinite; }
.hotline-mic-more { display: none; width: 24px; height: 34px; padding: 0; border: none; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-tertiary, #8b949e); cursor: pointer; place-items: center; touch-action: manipulation; }
.hotline-mic-more:hover, .hotline-mic-more[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover, rgba(139,148,158,.14)); color: var(--dsw-alias-label-primary, inherit); }
@media (pointer: coarse), (hover: none) { .hotline-mic-more { display: inline-grid; } }
.hotline-menu { display: flex; flex-direction: column; gap: 2px; padding: 6px; border-radius: 10px; max-height: calc(100dvh - 16px); overflow-y: auto; box-sizing: border-box; background: var(--dsw-alias-bg-layer-3, #fff); border: 1px solid var(--dsw-alias-border-l2, rgba(139,148,158,.35)); box-shadow: 0 8px 24px rgba(15,17,21,.18); color: var(--dsw-alias-label-primary, #1f2328); font-family: inherit; font-size: 12px; animation: hotline-fadein .12s ease; z-index: 10000; }
.hotline-menu-label { padding: 2px 8px 4px; font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b949e); }
.hotline-menu-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; padding: 5px 8px; border: none; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; font: inherit; font-size: 12px; text-align: left; }
.hotline-menu-item:hover, .hotline-menu-item:focus-visible { background: var(--dsw-alias-interactive-bg-hover, rgba(139,148,158,.14)); }
.hotline-menu-item:focus-visible { outline: 1.5px solid var(--dsw-alias-state-business-primary, #58a6ff); outline-offset: -1.5px; }
.hotline-menu-check { color: var(--dsw-alias-state-business-primary, #58a6ff); font-size: 11px; }
.hotline-menu-sep { height: 1px; margin: 4px 2px; background: var(--dsw-alias-border-l1, rgba(139,148,158,.25)); }
.hotline-menu-hint { padding: 4px 8px 2px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b949e); }
.hotline-statusbar { display: flex; align-items: center; gap: 8px; padding: 5px 10px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08)); border: 1px solid var(--dsw-alias-border-l1, rgba(139,148,158,.22)); color: var(--dsw-alias-label-primary, inherit); font-size: 12px; line-height: 18px; min-width: 0; }
.hotline-statusbar-wave { display: inline-flex; align-items: center; gap: 2px; height: 14px; flex: none; }
.hotline-statusbar-wave i { display: block; width: 2px; border-radius: 2px; background: var(--dsw-alias-state-business-primary, #58a6ff); transition: height .08s linear; }
.hotline-statusbar-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 120px; min-width: 0; }
.hotline-statusbar-target { flex: none; max-width: 38%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-tertiary, #8b949e); font-size: 11px; }
.hotline-statusbar-preview { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.hotline-statusbar-hint { flex: none; color: var(--dsw-alias-label-tertiary, #8b949e); font-size: 11px; }
.hotline-statusbar-notice { color: var(--dsw-alias-state-error-primary, #f85149); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hotline-statusbar-btn { flex: none; border: 1px solid var(--dsw-alias-border-l2, rgba(139,148,158,.35)); background: transparent; color: inherit; border-radius: 999px; padding: 2px 9px; font: inherit; font-size: 11px; cursor: pointer; }
.hotline-statusbar-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(139,148,158,.14)); }
@media (max-width: 520px) { .hotline-statusbar-text, .hotline-statusbar-preview { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; } .hotline-statusbar-target, .hotline-statusbar-hint { display: none; } }
.hotline-caption-overlay { position: fixed; right: max(16px, calc(env(safe-area-inset-right, 0px) + 12px)); bottom: calc(96px + env(safe-area-inset-bottom, 0px)); z-index: 9999; display: flex; align-items: center; gap: 10px; padding: 8px 14px; border-radius: 16px; font-family: system-ui, sans-serif; background: var(--dsw-alias-bg-layer-3); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); border: 1px solid var(--dsw-alias-border-l2, rgba(139,148,158,.28)); box-shadow: 0 8px 24px rgba(15,17,21,.18); color: var(--dsw-alias-label-primary); max-height: 30vh; overflow: hidden; animation: hotline-fadein .25s ease; }
.hotline-caption { white-space: normal; overflow-wrap: anywhere; word-break: break-word; line-height: 1.45; flex: 1; min-width: 0; }
.hotline-caption-btn { flex: none; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 999px; padding: 3px 10px; font-size: 11px; cursor: pointer; }
@media (prefers-reduced-motion: reduce) { .hotline-spin, .hotline-menu, .hotline-eq i { animation: none !important; } }
`
      document.head.appendChild(el)
      styleEl = el
    }
    return () => {
      styleRefCount = Math.max(0, styleRefCount - 1)
      if (styleRefCount === 0 && styleEl) {
        styleEl.remove()
        styleEl = null
      }
    }
  }, [])
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
function Waveform({ levels, count = 12 }: { levels: number[]; count?: number }): React.ReactElement {
  const bars = Array.from({ length: count }, (_, i) => levels[levels.length - count + i] ?? 0)
  return (
    <span className="hotline-statusbar-wave" aria-hidden="true">
      {bars.map((v, i) => (
        <i key={i} style={{ height: `${Math.max(2, Math.round(Math.min(1, v) * 12 + 2))}px` }} />
      ))}
    </span>
  )
}

function sessionLabel(controller: VoiceController, id: string | null): string {
  if (!id) return t('targetMenuNone')
  const list = controller.getSessions()
  return list.find((s) => s.id === id)?.title || id
}

// ---------------------------------------------------------------------------
// 麦克风菜单
// ---------------------------------------------------------------------------
interface MenuProps {
  controller: VoiceController
  state: ClientState
  anchor: { left: number; bottom: number }
  onClose: () => void
}

function MicMenu({ controller, state, anchor, onClose }: MenuProps): React.ReactElement {
  useLang()
  const ref = useRef<HTMLDivElement>(null)
  const sessions = controller.getSessions()
  const current = controller.currentSessionId()
  const defaultTarget = state.boot.defaultTargetSession || (state.currentTargets.length === 1 ? state.currentTargets[0] : '')
  const known = new Map<string, string>()
  for (const s of sessions) known.set(s.id, s.title)
  if (current && !known.has(current)) known.set(current, t('targetMenuCurrent', { title: current }))
  if (defaultTarget && !known.has(defaultTarget)) known.set(defaultTarget, defaultTarget)
  for (const n of state.boot.wakeNames) for (const s of n.sessions) if (!known.has(s)) known.set(s, s)
  const targets = [...known.entries()]

  useEffect(() => {
    const onDoc = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('mousedown', onDoc, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDoc, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

  const chooseTarget = (id: string): void => {
    void controller.setDefaultTarget(id)
    onClose()
  }

  const style: React.CSSProperties = {
    position: 'fixed',
    left: Math.max(8, Math.min(anchor.left, typeof window !== 'undefined' ? window.innerWidth - 296 : anchor.left)),
    bottom: anchor.bottom,
    width: 280,
    maxWidth: 'calc(100vw - 16px)',
  }

  return (
    <div ref={ref} className="hotline-menu" role="menu" aria-label={t('micAriaMenu')} style={style} data-hotline="mic-menu">
      <div className="hotline-menu-label">{t('targetMenuLabel')}</div>
      {targets.length === 0 && <div className="hotline-menu-hint">{t('targetMenuNone')}</div>}
      {targets.map(([id, title]) => (
        <button
          key={id}
          type="button"
          role="menuitemradio"
          aria-checked={defaultTarget === id}
          className="hotline-menu-item"
          onClick={() => chooseTarget(id)}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {id === current ? t('targetMenuCurrent', { title }) : title}
          </span>
          {defaultTarget === id && <span className="hotline-menu-check" aria-hidden="true">✓</span>}
        </button>
      ))}
      {sessions.length === 0 && current && (
        <div className="hotline-menu-hint">{t('targetMenuCurrent', { title: sessionLabel(controller, current) })}</div>
      )}
      <div className="hotline-menu-sep" />
      <div className="hotline-menu-label">{t('readAloudLabel')}</div>
      {(['off', 'voice', 'always'] as const).map((v) => (
        <button
          key={v}
          type="button"
          role="menuitemradio"
          aria-checked={state.boot.readAloud === v}
          className="hotline-menu-item"
          onClick={() => {
            void controller.menuAction('readAloud', v)
            onClose()
          }}
        >
          <span>{t(v === 'off' ? 'readAloudOff' : v === 'voice' ? 'readAloudVoice' : 'readAloudAlways')}</span>
          {state.boot.readAloud === v && <span className="hotline-menu-check" aria-hidden="true">✓</span>}
        </button>
      ))}
      <div className="hotline-menu-sep" />
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={state.boot.showCaptions}
        className="hotline-menu-item"
        onClick={() => {
          void controller.menuAction('showCaptions', !state.boot.showCaptions)
          onClose()
        }}
      >
        <span>{t('showCaptionsLabel')}</span>
        {state.boot.showCaptions && <span className="hotline-menu-check" aria-hidden="true">✓</span>}
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={state.boot.showStatusBar}
        className="hotline-menu-item"
        onClick={() => {
          void controller.menuAction('showStatusBar', !state.boot.showStatusBar)
          onClose()
        }}
      >
        <span>{t('showStatusBarLabel')}</span>
        {state.boot.showStatusBar && <span className="hotline-menu-check" aria-hidden="true">✓</span>}
      </button>
      {state.replayLast && (
        <>
          <div className="hotline-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="hotline-menu-item"
            onClick={() => {
              controller.replayLast()
              onClose()
            }}
          >
            <span>{t('replayLast')}</span>
          </button>
        </>
      )}
      <div className="hotline-menu-sep" />
      <div className="hotline-menu-hint">{t('menuSettingsHint')}</div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// 麦克风按钮
// ---------------------------------------------------------------------------
export interface MicProps {
  controller: VoiceController
  sessionId?: string
  ownerId?: string
}

export function MicButton({ controller, sessionId, ownerId = 'mic' }: MicProps): React.ReactElement {
  useLang()
  useVoiceCss()
  const state = useController(controller)
  const [menu, setMenu] = useState<{ left: number; bottom: number } | null>(null)
  const groupRef = useRef<HTMLSpanElement>(null)
  const owner = `${ownerId}:${sessionId ?? 'none'}`

  useEffect(() => {
    controller.bindSession(owner, sessionId)
    return () => controller.releaseSession(owner)
  }, [controller, owner, sessionId])

  const shortcut = useShortcuts(controller, state)
  const isRecording = state.phase === 'recording' || state.pttHeld
  const isReading = state.phase === 'speaking' || state.playing
  const micState = state.captureError
    ? 'error'
    : state.captureStarting
      ? 'loading'
      : isRecording
        ? 'recording'
        : isReading
          ? 'reading'
          : state.phase === 'standby' || state.phase === 'awake'
            ? state.phase === 'standby'
              ? 'standby'
              : 'on'
            : state.voiceMode
              ? 'on'
              : 'off'
  const title = state.captureError
    ? t('micTitleError', { reason: noticeText({ code: state.captureError, scope: 'capture', level: 'error', at: 0 }) ?? '' })
    : micState === 'recording'
      ? t('micTitleRecording')
      : micState === 'reading'
        ? t('micTitleReading')
        : micState === 'standby'
          ? t('micTitleStandby')
          : state.voiceMode
            ? t('micTitleOn', { shortcut })
            : t('micTitleOff', { shortcut })
  const aria = state.voiceMode ? t('micAriaOn') : t('micAriaOff')

  const openMenu = (el: HTMLElement): void => {
    const rect = el.getBoundingClientRect()
    setMenu({ left: rect.left - 200, bottom: Math.max(8, window.innerHeight - rect.top + 6) })
  }

  return (
    <span ref={groupRef} className="hotline-mic-group" data-hotline="mic-group">
      <button
        type="button"
        className="hotline-mic"
        data-hotline="mic"
        data-state={micState}
        aria-label={aria}
        aria-pressed={state.voiceMode}
        aria-haspopup="menu"
        title={title}
        onClick={() => {
          setMenu(null)
          void controller.toggleVoiceMode()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          openMenu(e.currentTarget)
        }}
      >
        {micState === 'recording' || micState === 'standby' || micState === 'on' ? (
          <span className="hotline-eq" aria-hidden="true">
            {Array.from({ length: 5 }, (_, i) => (
              <i key={i} style={{ height: `${Math.max(3, Math.round((state.levels[state.levels.length - 5 + i] ?? 0.15) * 14 + 3))}px` }} />
            ))}
          </span>
        ) : micState === 'loading' ? (
          <svg className="hotline-spin" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
            <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        ) : (
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="2.5" width="6" height="11" rx="3" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
            <path d="M12 18v3.5" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="hotline-mic-more"
        aria-label={t('micAriaMenu')}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(e) => {
          e.stopPropagation()
          if (menu) setMenu(null)
          else openMenu(e.currentTarget)
        }}
      >
        ⋯
      </button>
      {menu && <MicMenu controller={controller} state={state} anchor={menu} onClose={() => setMenu(null)} />}
    </span>
  )
}

// ---------------------------------------------------------------------------
// 状态条（dock）
// ---------------------------------------------------------------------------
export interface StatusBarProps {
  controller: VoiceController
  sessionId?: string
}

export function VoiceStatusBar({ controller }: StatusBarProps): React.ReactElement | null {
  useLang()
  useVoiceCss()
  const state = useController(controller)
  const show = state.boot.showStatusBar || state.preview !== null || state.playing || state.captionLinger
  if (!show) return null
  if (!state.voiceMode && state.phase === 'off' && !state.preview && !state.playing && !state.captionLinger) return null

  const targetId = state.currentTargets[0] ?? state.boot.defaultTargetSession ?? null
  const target = targetId ? sessionLabel(controller, targetId) : null
  const notice = state.versionMismatch
    ? t('versionMismatchNotice', { client: state.versionMismatch.client, host: state.versionMismatch.host })
    : noticeText(state.notice)
  const kws = state.kws
  const wakeNames = state.boot.wakeNames.map((n) => n.name)
  const previewRemain = state.preview ? Math.max(0, Math.ceil((state.preview.expiresAt - Date.now()) / 1000)) : 0
  let main: string
  if (state.preview) main = t('previewWaiting', { sec: String(previewRemain) })
  else if (state.phase === 'recording') main = state.pttHeld ? t('statusRecordingPtt') : t('statusRecording')
  else if (state.phase === 'transcribing') main = t('statusTranscribing')
  else if (state.phase === 'speaking') main = t('statusSpeaking')
  else if (state.phase === 'standby') main = wakeNames.length > 0 ? t('statusWakeHint', { names: wakeNames.join(' / ') }) : t('statusStandby')
  else if (state.phase === 'awake') main = t('statusAwake')
  else if (state.voiceMode) main = t('statusAwake')
  else main = t('statusOff')

  const kwsHint =
    wakeNames.length === 0
      ? t('wakeNotConfiguredHint')
      : kws.state === 'loading'
        ? kws.progress !== null
          ? t('kwsModelDownloading', { percent: String(kws.progress) })
          : t('statusKwsLoading')
        : kws.state === 'error'
          ? t('statusKwsError')
          : null

  return (
    <div className="hotline-statusbar" data-hotline="statusbar" role="region" aria-label={t('stateVoiceMode')}>
      {state.preview ? (
        <>
          <span className="hotline-statusbar-preview" role="status" aria-live="polite">
            {state.preview.text}
          </span>
          <span className="hotline-statusbar-hint">{t('previewEscHint')}</span>
        </>
      ) : (
        <>
          {state.collector && (state.phase === 'recording' || state.phase === 'awake') && <Waveform levels={state.levels} />}
          {!state.collector && state.phase !== 'off' && (
            <span aria-hidden="true" style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>
              ●
            </span>
          )}
          <span className="hotline-statusbar-text" role="status" aria-live="polite">
            {notice ? <span className="hotline-statusbar-notice">{notice}</span> : main}
          </span>
          {notice && <span className="hotline-statusbar-text">{main}</span>}
          {target && (
            <span className="hotline-statusbar-target" title={target}>
              {t('statusTarget', { target })}
            </span>
          )}
          {kwsHint && <span className="hotline-statusbar-hint">{kwsHint}</span>}
          {state.phase === 'standby' && <span className="hotline-statusbar-hint">{t('statusPttHint')}</span>}
        </>
      )}
      {state.playing && !state.preview && (
        <button type="button" className="hotline-statusbar-btn" onClick={() => void controller.stopReading()}>
          {t('statusStop')}
        </button>
      )}
      {state.voiceMode && (
        <button type="button" className="hotline-statusbar-btn" onClick={() => void controller.toggleVoiceMode()}>
          {t('statusExit')}
        </button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// 字幕浮层
// ---------------------------------------------------------------------------
export function VoiceOverlay({ controller }: { controller: VoiceController }): React.ReactElement | null {
  useLang()
  useVoiceCss()
  const state = useController(controller)
  const visible = (state.playing || state.captionLinger) && state.boot.showCaptions
  if (!visible) return null
  const text = state.playingCaption ?? t('reading')
  const fontSize = [12, 14, 18, 24][state.boot.captionFontSize] ?? 12
  const maxWidth = ['50vw', '70vw', '90vw'][state.boot.captionMaxWidth] ?? '70vw'
  return (
    <div
      className="hotline-caption-overlay"
      data-hotline="caption-overlay"
      style={{ fontSize, maxWidth }}
      role="region"
      aria-label={t('reading')}
    >
      {state.playing && (
        <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 2, height: 12 }}>
          {[0, 1, 2].map((i) => (
            <span key={i} style={{ width: 3, height: '100%', borderRadius: 99, background: '#2ea043', transformOrigin: 'bottom', animation: `hotline-eq .85s ease-in-out ${i * 0.18}s infinite` }} />
          ))}
        </span>
      )}
      <span className="hotline-caption" role="status" aria-live="polite">
        {text}
      </span>
      {state.playing ? (
        <button type="button" className="hotline-caption-btn" onClick={() => void controller.stopReading()} aria-label={t('stopReading')}>
          {t('stopReading')}
        </button>
      ) : (
        <button type="button" className="hotline-caption-btn" onClick={() => controller.dismissCaption()} aria-label={t('captionDismiss')}>
          {t('captionDismiss')}
        </button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------
export function apply(ctx: any): void {
  ctx.effect(() => bindLocale(ctx.get?.('locale')), 'dsh-hotline: locale dictionaries')
  const controller = createVoiceController()
  ctx.effect(() => () => controller.dispose(), 'dsh-hotline: voice controller')

  // 会话目录来自 DSH 客户端会话列表（id + 显示标题）；没有该服务时返回空列表。
  controller.setSessionDirectory(() => {
    try {
      const list = ctx.get?.('sessions')?.list ?? ctx.sessions?.list
      const snap = list?.getSnapshot?.()
      const byId = snap?.byId ?? {}
      return Object.keys(byId).map((id) => ({
        id,
        title: String(byId[id]?.displayTitle ?? byId[id]?.title ?? id),
      }))
    } catch {
      return []
    }
  })
  controller.start()

  // 运行态快照同步给设置卡片（“当前生效值”）；使用 boot 对象引用去重。
  // SSE settings-changed 或本页设置保存都会触发 refreshConfig → boot 引用变化 → 设置卡 invalidate 重拉。
  let invalidateScope: (() => void) | null = null
  let lastBoot: unknown = null
  const syncBoot = (): void => {
    const boot = controller.getState().boot
    if (boot !== lastBoot) {
      const changed = lastBoot !== null
      lastBoot = boot
      setRuntimeBoot(boot as unknown as Record<string, unknown>)
      if (changed) invalidateScope?.()
    }
  }
  controller.subscribe(syncBoot)
  syncBoot()

  if (typeof document !== 'undefined') {
    ctx.effect(() => {
      const resumeAudio = (): void => controller.warmAudio()
      document.addEventListener('pointerdown', resumeAudio, { passive: true })
      document.addEventListener('keydown', resumeAudio, { passive: true })
      return () => {
        document.removeEventListener('pointerdown', resumeAudio)
        document.removeEventListener('keydown', resumeAudio)
      }
    }, 'dsh-hotline: audio gesture resume')
  }

  // 设置 scope：0.3.x 走插件自己的 /hotline/settings；SSE settings-changed → refreshConfig → boot 变化
  // → bridge.invalidate 让设置卡在其它页改动后重拉。
  const raw: HttpScope = createHttpScope()
  const bridge = createScopeBridge(raw)
  const scope = bridge.scope
  invalidateScope = () => bridge.invalidate()
  registerScopeDispose(ctx, raw)
  const sessionDirectory = (): Array<{ id: string; title: string }> => controller.getSessions()

  const injectSlot = (key: string, setup: () => void | (() => void)): void => {
    const slots = (ctx as { slots?: { inject?: (k: string, fn: () => void | (() => void)) => void } }).slots
    if (!slots?.inject) return
    try {
      slots.inject(key, () => {
        try {
          return setup()
        } catch (error) {
          console.warn(`[dsh-hotline] slot ${key} registration failed (isolated)`, redactSecrets(error instanceof Error ? error.message : String(error)))
          return undefined
        }
      })
    } catch (error) {
      console.warn(`[dsh-hotline] slot ${key} inject failed (isolated)`, redactSecrets(error instanceof Error ? error.message : String(error)))
    }
  }

  // 与旧版一致：activity 优先、right 兜底；activity 被内置语音输入等 low priority 抢占时 right 顶上。
  const activity = { declared: false, mounted: 0, listeners: new Set<() => void>() }
  const activityChanged = (): void => activity.listeners.forEach((fn) => fn())
  const ActivityMic = (props: MicProps): React.ReactElement => {
    useEffect(() => {
      activity.mounted++
      activityChanged()
      return () => {
        activity.mounted--
        activityChanged()
      }
    }, [])
    return React.createElement(MicButton, { ...props, controller, ownerId: 'activity' })
  }
  const RightMic = (props: MicProps): React.ReactElement | null => {
    const [show, setShow] = useState(() => !activity.declared)
    useEffect(() => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const evaluate = (): void => {
        clearTimeout(timer)
        if (!activity.declared) setShow(true)
        else if (activity.mounted > 0) setShow(false)
        else timer = setTimeout(() => setShow(!activity.declared || activity.mounted === 0), 1500)
      }
      activity.listeners.add(evaluate)
      evaluate()
      return () => {
        activity.listeners.delete(evaluate)
        clearTimeout(timer)
      }
    }, [])
    return show ? React.createElement(MicButton, { ...props, controller, ownerId: 'right' }) : null
  }

  const inject: Record<string, unknown> = { controller, scope }
  injectSlot('conversation.input.activity', () => {
    let dispose: (() => void) | undefined
    try {
      dispose = ctx.slots.register(
        { name: 'conversation.input.activity', id: 'hotline', priority: SLOT_ACTIVITY_PRIORITY, inject: () => inject },
        ActivityMic,
      )
    } catch (error) {
      activity.declared = false
      activityChanged()
      throw error
    }
    activity.declared = true
    activityChanged()
    return () => {
      activity.declared = false
      activityChanged()
      dispose?.()
    }
  })
  injectSlot('conversation.input.right', () =>
    ctx.slots.register({ name: 'conversation.input.right', id: 'hotline', order: 80, inject: () => inject }, RightMic),
  )
  injectSlot('conversation.input.dock', () =>
    ctx.slots.register({ name: 'conversation.input.dock', id: 'hotline-status', order: 10, inject: () => inject }, VoiceStatusBar),
  )
  injectSlot('shell.overlay', () =>
    ctx.slots.register({ name: 'shell.overlay', id: 'hotline-overlay', order: 100, inject: () => inject }, VoiceOverlay),
  )

  injectSlot('settings.plugin.item', () =>
    ctx.slots.register(
      { name: 'settings.plugin.item', id: 'hotline', key: 'hotline', order: 100, label: () => t('stateVoiceMode') },
      () => React.createElement(VoiceSettingsCard, { scope, sessionDirectory }),
    ),
  )
  injectSlot('settings.section', () =>
    ctx.slots.register(
      { name: 'settings.section', id: 'hotline', order: 100, label: () => t('stateVoiceMode') },
      () => React.createElement(VoiceSettingsCard, { scope, defaultOpen: true, sessionDirectory }),
    ),
  )
  injectSlot('plugins.bundle.config', () =>
    ctx.slots.register(
      { name: 'plugins.bundle.config', key: 'dsh-hotline' },
      (props: { view?: 'summary' | 'page' }) =>
        props?.view === 'summary'
          ? React.createElement('span', null, t('settingsCardDesc'))
          : React.createElement(VoiceSettingsCard, { scope, sessionDirectory }),
    ),
  )
}

export { BASE_PATH }
