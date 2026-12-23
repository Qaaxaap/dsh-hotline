/**
 * 设置定义模块（src/settings-schema.ts）行为测试。
 * 运行：node test/settings-schema.test.mjs（npm test 自动发现）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Config,
  MimoTtsConfig,
  OpenAiTtsConfig,
  VOICE_SETTINGS_DEFAULTS,
  VoiceSettingsSchema,
  WakeNameEntrySchema,
  createVoiceSettingsSchema,
} from '../src/settings-schema.ts'

test('createVoiceSettingsSchema 缺省输出与 VOICE_SETTINGS_DEFAULTS 逐键一致', () => {
  const schema = createVoiceSettingsSchema()
  const out = schema({})
  for (const [key, value] of Object.entries(VOICE_SETTINGS_DEFAULTS)) {
    assert.deepEqual(out[key], value, `schema 默认值偏离 VOICE_SETTINGS_DEFAULTS.${key}`)
  }
  // v1 产品默认值锚点。
  assert.equal(out.ttsEngine, 'deepseek')
  assert.equal(out.readAloud, 'off')
  assert.equal(out.asrBackend, 'deepseek')
  assert.equal(out.allowLocalFallback, false)
  assert.equal(out.backgroundListening, false)
  assert.equal(out.followUpWindowMs, 10000)
  assert.equal(out.previewMs, 2000)
  assert.equal(out.interruptMode, 'open')
  assert.equal(out.runningMessageMode, 'steer')
  assert.equal(out.senseVoice, false)
  assert.equal(out.rate, 1.1)
  assert.equal(out.yieldMs, 1500)
  assert.deepEqual(out.wakeNames, [])
  assert.equal(out.defaultTargetSession, '')
})

test('createVoiceSettingsSchema 支持 base 覆盖，且非法取值抛 ValidationError', () => {
  const base = createVoiceSettingsSchema({ ttsEngine: 'vits', readAloud: 'voice', previewMs: 500 })
  const out = base({})
  assert.equal(out.ttsEngine, 'vits')
  assert.equal(out.readAloud, 'voice')
  assert.equal(out.previewMs, 500)
  assert.equal(out.asrBackend, 'deepseek')
  const schema = createVoiceSettingsSchema()
  for (const bad of [
    { ttsEngine: 'nope' },
    { readAloud: 'nope' },
    { asrBackend: 'nope' },
    { interruptMode: 'auto' },
    { runningMessageMode: 'drop' },
    { followUpWindowMs: 500 },
    { previewMs: -1 },
    { previewMs: 20000 },
    { wakeNames: [{ name: '', type: 'exclusive', sessions: [], typeSource: 'user', bindingSource: 'user' }] },
    { wakeNames: [{ name: '小爱', type: 'nope', sessions: [], typeSource: 'user', bindingSource: 'user' }] },
    { yieldMs: 4000 },
  ]) {
    assert.throws(() => schema(bad), /Validation|invalid|expected/i, `应拒绝 ${JSON.stringify(bad)}`)
  }
})

test('Config 默认值与 VOICE_SETTINGS_DEFAULTS 重叠字段对齐（modelHost 除外）', () => {
  const cfg = Config({})
  for (const key of Object.keys(VOICE_SETTINGS_DEFAULTS)) {
    if (key === 'modelHost') continue
    if (!(key in cfg)) continue
    assert.deepEqual(cfg[key], VOICE_SETTINGS_DEFAULTS[key], `Config.${key} 与设置默认不一致`)
  }
  assert.equal(cfg.ttsEngine, 'deepseek')
  assert.equal(cfg.readAloud, 'off')
  assert.equal(cfg.asrBackend, 'deepseek')
  assert.equal(cfg.allowLocalFallback, false)
  assert.equal(cfg.backgroundListening, false)
  assert.equal(cfg.followUpWindowMs, 10000)
  assert.equal(cfg.previewMs, 2000)
  assert.equal(cfg.interruptMode, 'open')
  assert.equal(cfg.runningMessageMode, 'steer')
  assert.equal(cfg.senseVoice, false)
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.ttsEngine, 'deepseek')
})

test('WakeNameEntrySchema 校验并填充来源默认', () => {
  const parsed = WakeNameEntrySchema({ name: '小爱同学', type: 'exclusive', sessions: ['s1'] })
  assert.equal(parsed.name, '小爱同学')
  assert.equal(parsed.type, 'exclusive')
  assert.deepEqual(parsed.sessions, ['s1'])
  assert.equal(parsed.typeSource, 'agent')
  assert.equal(parsed.bindingSource, 'agent')
  assert.throws(() => WakeNameEntrySchema({ name: 'x', type: 'group', sessions: 's1' }))
})

test('index.ts 继续导出设置面公开名称（同一引用）', async () => {
  const store = await import('../src/settings-store.ts')
  assert.equal(typeof store.settingsFilePath, 'function')
  const indexSrc = (await import('node:fs')).readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  assert.ok(indexSrc.includes('createVoiceSettingsSchema'))
  assert.ok(indexSrc.includes('WakeNameEntry'))
  assert.ok(VoiceSettingsSchema({}).ttsEngine === 'deepseek')
  assert.equal(typeof OpenAiTtsConfig, 'function')
  assert.equal(typeof MimoTtsConfig, 'function')
})
