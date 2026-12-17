/**
 * 设置定义模块（src/settings-schema.ts）行为测试。
 * 运行：node test/settings-schema.test.mjs（npm test 自动发现）。
 *
 * 覆盖拆分后的定义模块：
 *  - 平台默认值与 settings schema 缺省输出一致，覆盖项与范围约束生效；
 *  - Config 默认值与 VoiceSettingsValue 重叠字段一致（modelHost 有意不同：设置层空串表示用默认源）；
 *  - index.ts 仍 re-export 原公开名称（既有导入方与 lib/index.d.ts 兼容）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Config,
  MimoTtsConfig,
  OpenAiTtsConfig,
  VOICE_SETTINGS_DEFAULTS,
  VoiceSettingsSchema,
  createVoiceSettingsSchema,
} from '../src/settings-schema.ts'

test('createVoiceSettingsSchema 缺省输出与 VOICE_SETTINGS_DEFAULTS 逐键一致', () => {
  const schema = createVoiceSettingsSchema()
  const out = schema({})
  for (const [key, value] of Object.entries(VOICE_SETTINGS_DEFAULTS)) {
    assert.deepEqual(out[key], value, `schema 默认值偏离 VOICE_SETTINGS_DEFAULTS.${key}`)
  }
  // I10 稳定锚点（拆分过程不得改变默认体验）。
  assert.equal(out.bargeInMode, 'detect')
  assert.equal(out.rate, 1.1)
  assert.equal(out.yieldMs, 1500)
  assert.equal(out.captionFontSize, 0)
  assert.equal(out.captionMaxWidth, 1)
})

test('createVoiceSettingsSchema 支持 base 覆盖，且非法取值抛 ValidationError', () => {
  const out = createVoiceSettingsSchema({ bargeInMode: 'manual', rate: 1.5 })({})
  assert.equal(out.bargeInMode, 'manual')
  assert.equal(out.rate, 1.5)
  for (const bad of [{ rate: 2.1 }, { yieldMs: 100 }, { echoGateDb: 2 }, { mode: 'nope' }, { asrReplacements: [{ from: 'x' }] }]) {
    assert.throws(() => createVoiceSettingsSchema()(bad), JSON.stringify(bad))
  }
})

test('VoiceSettingsSchema 与工厂默认等价', () => {
  assert.equal(typeof VoiceSettingsSchema, 'function')
  assert.deepEqual(VoiceSettingsSchema({}), createVoiceSettingsSchema()({}))
})

test('Config 默认值与边界：重叠字段与 VOICE_SETTINGS_DEFAULTS 对齐（modelHost 除外）', () => {
  const cfg = Config({})
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.allowLan, false)
  assert.equal(cfg.ttsEngine, 'edge')
  assert.equal(cfg.bargeInMode, 'detect')
  assert.equal(cfg.yieldMs, 1500)
  assert.equal(cfg.modelHost, 'https://huggingface.co')
  assert.equal(VOICE_SETTINGS_DEFAULTS.modelHost, '')
  for (const [key, value] of Object.entries(VOICE_SETTINGS_DEFAULTS)) {
    if (key === 'modelHost' || !(key in cfg)) continue
    assert.deepEqual(cfg[key], value, `Config.${key} 与 VOICE_SETTINGS_DEFAULTS 不一致`)
  }
  assert.equal(cfg.openaiTts.fallback, 'none')
  assert.equal(cfg.mimoTts.baseUrl, 'https://api.xiaomimimo.com/v1')
  assert.equal(OpenAiTtsConfig({}).responseFormat, 'mp3')
  assert.equal(MimoTtsConfig({}).responseFormat, 'wav')
  for (const bad of [{ rate: 0.1 }, { silenceMs: 100 }, { idleTimeoutMinutes: 0 }, { echoGateDb: 13 }, { yieldMs: 4000 }]) {
    assert.throws(() => Config(bad), JSON.stringify(bad))
  }
})

test('index.ts 继续导出设置面公开名称（与定义模块同一引用）', async () => {
  const index = await import('../src/index.ts')
  assert.equal(index.createVoiceSettingsSchema, createVoiceSettingsSchema)
  assert.equal(index.VoiceSettingsSchema, VoiceSettingsSchema)
  assert.equal(index.Config, Config)
  assert.equal(index.OpenAiTtsConfig, OpenAiTtsConfig)
  assert.equal(index.MimoTtsConfig, MimoTtsConfig)
})
