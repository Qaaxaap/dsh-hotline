/**
 * 试听与一键自测组件（从 settings-form.tsx 拆出）。
 *
 * 两者都复用 host /preview（当前音色 + 当前语速）一次性合成：
 * 试听只管「听一下音色」；一键自测把「哑巴」定位到引擎还是播放，
 * 并复用共享的 /models/status 快照判断本地模型是否就绪。
 */
import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { t as tr } from './i18n.ts'
import { errorText } from './error-text.ts'
import { isCloudEngine } from './engine-kind.ts'
import { t, BASE_PATH } from './settings-ui.ts'
import { useModelsStatus } from './settings-models-status.ts'

/**
 * 试听按钮：请求 host /preview 用「当前音色 + 当前语速」一次性合成并播放。
 * Audio 必须在用户手势内创建（自动播放策略）；fetch 完成后仍处短暂激活期内。
 */
export function VoicePreviewButton({ voice, rate, allowEmptyVoice = false }: { voice: string; rate: number; allowEmptyVoice?: boolean }): React.ReactElement {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  // I19：卸载或重启试听时中止在途 /preview 请求，禁止卸载后继续 audio.play() 或写状态。
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  /** 共享轮询器快照（null=尚未拿到；本地引擎看 tts.local.ready，云端引擎视为就绪）。 */
  const status = useModelsStatus()
  const stTts = status?.tts
  const localReady: boolean | null = stTts
    ? isCloudEngine(stTts.engine)
      ? true
      : !!stTts.local?.ready
    : null
  /** 当前引擎是否正在下载（true 时试听禁用）。 */
  const ttsLoading = !!stTts?.loading
  /** 批 G 任务 6：本地引擎 + 模型未就绪 → 试听按钮 disabled。 */
  const disabledByModel = localReady === false

  const play = (): void => {
    if (busy) return
    if (disabledByModel) {
      setNote(tr('previewModelMissing'))
      return
    }
    if (ttsLoading) {
      setNote(tr('previewModelLoading'))
      return
    }
    const v = voice.trim()
    if (!v && !allowEmptyVoice) {
      setNote(tr('previewNameFirst'))
      return
    }
    setBusy(true)
    setNote(null)
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    const timeoutId = setTimeout(() => ac.abort(new DOMException('timeout', 'TimeoutError')), 90000)
    const audio = new Audio()
    // 新试听打断旧试听：停播并释放旧 blob URL（onended/onerror 之外的打断路径）。
    const prev = audioRef.current
    if (prev) {
      prev.pause()
      if (prev.src.startsWith('blob:')) URL.revokeObjectURL(prev.src)
    }
    audioRef.current = audio
    void (async () => {
      try {
        // 超时兜底：本地模型首次加载/WASM 初始化可能较慢（90s）；
        // Edge 不可达/网络黑洞时避免「合成中…」永久挂死。
        const res = await fetch(`${BASE_PATH}/preview`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ voice: v, rate }),
          signal: ac.signal,
        })
        if (ac.signal.aborted || !mountedRef.current) return
        if (!res.ok) {
          // host 只返回稳定错误码（errors.ts），文案按界面语言由词典给出；不展示 host 的 error 原文。
          let body: unknown = null
          try {
            body = await res.json()
          } catch {
            // 非 JSON 错误体：走状态码/通用文案
          }
          if (ac.signal.aborted || !mountedRef.current) return
          const code = (body as { code?: unknown } | null)?.code
          setNote(
            code === 'voice_disabled' || res.status === 403
              ? tr('previewDisabled')
              : code === 'rate_limited' || res.status === 429
                ? tr('previewRateLimited')
                : errorText(body, 'previewCheck'),
          )
          return
        }
        const blob = await res.blob()
        if (ac.signal.aborted || !mountedRef.current) return
        const url = URL.createObjectURL(blob)
        audio.src = url
        audio.onended = () => URL.revokeObjectURL(url)
        audio.onerror = () => {
          URL.revokeObjectURL(url)
          if (mountedRef.current) setNote(tr('previewPlayFail'))
        }
        try {
          await audio.play()
        } catch (e) {
          URL.revokeObjectURL(url)
          if (ac.signal.aborted || !mountedRef.current) return
          setNote(
            e instanceof DOMException && e.name === 'NotAllowedError'
              ? tr('previewAutoplay')
              : tr('previewPlayFail'),
          )
        }
      } catch (e) {
        if (!mountedRef.current) return
        const isTimeout =
          (e instanceof DOMException && e.name === 'TimeoutError') ||
          (ac.signal.reason instanceof DOMException && ac.signal.reason.name === 'TimeoutError')
        if (ac.signal.aborted && !isTimeout) return
        setNote(isTimeout ? tr('previewTimeout') : tr('previewCheck'))
      } finally {
        clearTimeout(timeoutId)
        if (abortRef.current === ac) abortRef.current = null
        if (mountedRef.current) setBusy(false)
      }
    })()
  }

  // A2 Minor + I19：组件卸载时中止在途请求并停播音频。
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      abortRef.current = null
      const a = audioRef.current
      if (a) {
        a.pause()
        if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src)
      }
    }
  }, [])
  const btnStyle: React.CSSProperties = {
    font: 'inherit',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
    cursor: busy ? 'default' : 'pointer',
    color: t.label,
    background: 'var(--dsw-alias-bg-layer-2)',
    border: `1px solid ${t.border}`,
    borderRadius: 6,
    padding: '4px 10px',
    fontSize: 12,
    lineHeight: '18px',
  }
  const btnDisabledStyle: React.CSSProperties = disabledByModel
    ? { ...btnStyle, opacity: 0.5, cursor: 'default' }
    : btnStyle
  const btnTitle = disabledByModel ? tr('previewModelMissing') : tr('previewBtnTitle')
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
      <button
        type="button"
        onClick={play}
        disabled={busy || disabledByModel}
        style={btnDisabledStyle}
        title={btnTitle}
        // A4 审计 Important：禁用时原因此前只在 title（键盘/读屏都看不到）→ 按钮变灰像坏了。
        aria-describedby={disabledByModel ? 'hotline-preview-hint' : undefined}
      >
        <svg viewBox="0 0 16 16" width={11} height={11} aria-hidden="true">
          <path fill="currentColor" d="M4 3l9 5-9 5z" />
        </svg>
        {busy ? tr('synthesizing') : tr('preview')}
      </button>
      {/* 禁用原因就地可见（而非只在 title 里）。 */}
      {disabledByModel ? (
        <span id="hotline-preview-hint" style={{ fontSize: 11, color: t.term }}>
          {tr('previewModelMissing')}
        </span>
      ) : null}
      {note && (
        <span style={{ color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px' }}>{note}</span>
      )}
    </span>
  )
}

/**
 * P1-1 一键自测：复用 host /preview（当前音色 + 当前语速）一次性合成，
 * 分两段上报——合成✓（HTTP 200 + 非空音频 + 耗时）与播放✓（Audio 播到 onended）。
 * 与试听按钮的区别：试听只管“听一下音色”，自测要把“哑巴”定位到引擎还是播放。
 * 与 P1-2 共用 TtsEngineStatus 口径（EngineStatusInline 同源数据），不另建健康接口。
 */
export function SelfTestSection({
  voice,
  rate,
  engine,
  onSwitchLocal,
}: {
  voice: string
  rate: number
  engine: string
  onSwitchLocal: () => void
}): React.ReactElement {
  const [busy, setBusy] = useState(false)
  const [synth, setSynth] = useState<'ok' | 'fail' | null>(null)
  const [synthMs, setSynthMs] = useState(0)
  const [play, setPlay] = useState<'ok' | 'fail' | 'autoplay' | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const run = (): void => {
    if (busy) return
    const v = voice.trim()
    if (!v && engine !== 'openai') {
      setNote(tr('previewNameFirst'))
      return
    }
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    const timeoutId = setTimeout(() => ac.abort(new DOMException('timeout', 'TimeoutError')), 90000)
    const prev = audioRef.current
    if (prev) {
      prev.pause()
      if (prev.src.startsWith('blob:')) URL.revokeObjectURL(prev.src)
    }
    audioRef.current = null
    setBusy(true)
    setSynth(null)
    setPlay(null)
    setNote(null)
    const t0 = Date.now()
    const audio = new Audio()
    audioRef.current = audio
    void (async () => {
      try {
        const res = await fetch(`${BASE_PATH}/preview`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ voice: v, rate }),
          signal: ac.signal,
        })
        if (ac.signal.aborted || !mountedRef.current) return
        if (!res.ok) {
          let body: unknown = null
          try {
            body = await res.json()
          } catch {
            // 非 JSON 错误体：走通用文案
          }
          if (ac.signal.aborted || !mountedRef.current) return
          const code = (body as { code?: unknown } | null)?.code
          // A2 审计 Important：429（与试听共用 20/min 桶）和 403（插件禁用）不是「引擎坏了」，
          // 若标红会让用户误判引擎故障。这两类只给说明、不置合成失败。
          if (code === 'rate_limited' || res.status === 429) {
            setNote(tr('selftestRateLimited'))
            return
          }
          if (code === 'voice_disabled' || res.status === 403) {
            setNote(tr('selftestDisabled'))
            return
          }
          setSynth('fail')
          // 本地引擎模型未就绪是「还没下载」而非引擎坏：给可行动提示（A2 Important）。
          setNote(code === 'preview_engine' ? tr('previewModelMissing') : errorText(body, 'selftestCheck'))
          return
        }
        const blob = await res.blob()
        if (ac.signal.aborted || !mountedRef.current) return
        if (blob.size === 0) {
          setSynth('fail')
          setNote(tr('selftestCheck'))
          return
        }
        setSynth('ok')
        setSynthMs(Date.now() - t0)
        const url = URL.createObjectURL(blob)
        audio.src = url
        audio.onended = () => {
          URL.revokeObjectURL(url)
          if (mountedRef.current) setPlay('ok')
        }
        audio.onerror = () => {
          URL.revokeObjectURL(url)
          if (mountedRef.current) {
            setPlay('fail')
            setNote(tr('previewPlayFail'))
          }
        }
        try {
          await audio.play()
        } catch (e) {
          URL.revokeObjectURL(url)
          if (ac.signal.aborted || !mountedRef.current) return
          if (e instanceof DOMException && e.name === 'NotAllowedError') {
            setPlay('autoplay')
            setNote(tr('selftestAutoplay'))
          } else {
            setPlay('fail')
            setNote(tr('previewPlayFail'))
          }
        }
      } catch (e) {
        if (!mountedRef.current) return
        const isTimeout =
          (e instanceof DOMException && e.name === 'TimeoutError') ||
          (ac.signal.reason instanceof DOMException && ac.signal.reason.name === 'TimeoutError')
        if (ac.signal.aborted && !isTimeout) return
        setSynth('fail')
        setNote(isTimeout ? tr('selftestTimeout') : tr('selftestCheck'))
      } finally {
        clearTimeout(timeoutId)
        if (abortRef.current === ac) abortRef.current = null
        if (mountedRef.current) setBusy(false)
      }
    })()
  }

  // A2 Minor + I19：卡片折叠/卸载后中止在途请求并停播音频，避免“关了设置还在响”。
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      abortRef.current = null
      const a = audioRef.current
      if (a) {
        a.pause()
        if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src)
      }
    }
  }, [])

  const chip = (st: 'ok' | 'fail' | 'autoplay' | null): React.ReactElement => (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        color:
          st === 'ok'
            ? 'var(--dsw-alias-state-success-primary)'
            : st === null
              ? t.term
              : 'var(--dsw-alias-state-error-primary)',
      }}
    >
      {st === 'ok' ? tr('selftestOk') : st === null ? '–' : st === 'autoplay' ? tr('selftestAutoplay') : tr('selftestFail')}
    </span>
  )

  // 2026-11-20 视觉重构：去掉标题+长说明+两行占位，改「一个主按钮 + 就地结果」；
  // 说明收进 title/问号，结果只在测试后出现（不再常驻 – –）。
  return (
    <span
      role="group"
      aria-label={tr('selftestTitle')}
      title={tr('selftestHint')}
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '2px 0 6px' }}
    >
      <button
        type="button"
        onClick={run}
        disabled={busy}
        style={{
          font: 'inherit',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          cursor: busy ? 'default' : 'pointer',
          // 2026-11-20 Slice4（自审计实测）：主行动按钮走品牌主色；成功绿只留给「已配/正常」状态文案。
          // 原 success 绿底白字在浅色下对比约 2.5:1，且把「动作」与「状态」混成一种颜色。
          color: 'var(--dsw-alias-bg-base, #fff)',
          background: 'var(--dsw-alias-brand-primary)',
          border: '1px solid transparent',
          borderRadius: 6,
          padding: '4px 12px',
          fontSize: 12,
          fontWeight: 600,
          lineHeight: '18px',
        }}
      >
        {busy ? tr('selftestRunning') : tr('selftestRun')}
      </button>
      {synth !== null || play !== null ? (
        <span
          role="status"
          aria-live="polite"
          style={{ display: 'inline-flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 11, color: t.term }}
        >
          <span>
            {tr('selftestSynth')} {chip(synth)}
            {synth === 'ok' ? ` ${synthMs} ${tr('unitMs')}` : ''}
          </span>
          <span>
            {tr('selftestPlay')} {chip(play)}
          </span>
        </span>
      ) : null}
      {synth === 'fail' && isCloudEngine(engine) ? (
        <button
          type="button"
          onClick={onSwitchLocal}
          style={{
            font: 'inherit',
            cursor: 'pointer',
            color: t.label,
            background: 'transparent',
            border: `1px solid ${t.border}`,
            borderRadius: 6,
            padding: '3px 10px',
            fontSize: 11,
            lineHeight: '18px',
          }}
        >
          {tr('switchToLocalTts')}
        </button>
      ) : null}
      {note ? (
        <span role="status" style={{ color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px', flexBasis: '100%' }}>
          {note}
        </span>
      ) : null}
    </span>
  )
}
