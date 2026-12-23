/**
 * 设置 schema 对旧/未知 payload 的兼容：旧键被忽略、合法字段保留、默认值补齐。
 * 运行：node test/settings-load.test.mjs（npm test 自动发现）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VOICE_SETTINGS_DEFAULTS, createVoiceSettingsSchema } from '../src/settings-schema.ts'

test('旧 v0.x 设置键不会让 v1 schema 崩溃，也不参与校验', () => {
  const schema = createVoiceSettingsSchema()
  const out = schema({
    // 旧 dsh-voice-mode 设置与已删除项
    asrHotwords: '你好 小D 自定义热词',
    asrHotwordsScore: 2.5,
    recognitionLanguage: 'zh',
    mode: 'toggle',
    wakeWord: '你好小D',
    autoSend: true,
    autoResume: true,
    idleTimeoutMinutes: 5,
    interruptLevel: 2,
    bargeInMode: 'auto',
    hotlineLegacyField: 1,
    silenceMs: 2000,
    ttsEngine: 'vits',
  })
  assert.equal(out.silenceMs, 2000)
  assert.equal(out.ttsEngine, 'vits')
  assert.equal(out.readAloud, 'off')
  assert.equal(out.asrBackend, 'deepseek')
  assert.equal(out.backgroundListening, false)
  assert.equal(out.previewMs, VOICE_SETTINGS_DEFAULTS.previewMs)
  // 旧键即使透传也不在类型化默认里
  assert.equal('mode' in VOICE_SETTINGS_DEFAULTS, false)
  assert.equal('wakeWord' in VOICE_SETTINGS_DEFAULTS, false)
  assert.equal('autoSend' in VOICE_SETTINGS_DEFAULTS, false)
  assert.equal('interruptLevel' in VOICE_SETTINGS_DEFAULTS, false)
  assert.equal('bargeInMode' in VOICE_SETTINGS_DEFAULTS, false)
})

test('合法新字段保留；非法新字段抛 ValidationError', () => {
  const schema = createVoiceSettingsSchema()
  const out = schema({ previewMs: 500, followUpWindowMs: 5000, interruptMode: 'hold', runningMessageMode: 'cancel', backgroundListening: true })
  assert.equal(out.previewMs, 500)
  assert.equal(out.followUpWindowMs, 5000)
  assert.equal(out.interruptMode, 'hold')
  assert.equal(out.runningMessageMode, 'cancel')
  assert.equal(out.backgroundListening, true)
  assert.throws(() => schema({ interruptMode: 'auto' }))
  assert.throws(() => schema({ wakeNames: [{ name: 'x', type: 'bad' }] }))
})
