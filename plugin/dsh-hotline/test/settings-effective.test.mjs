/**
 * 设置生效反馈：v1 设置由 host 即时读取；设置卡订阅运行态镜像，不再显示虚假的“下次进入”清单。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = join(here, '..')
const read = (f) => readFileSync(join(root, f), 'utf8')
let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log('  ✓ ' + name)
}

const strings = read('src/strings.ts')
const form = read('src/settings-form.tsx')
const client = read('src/client.tsx')
const controller = read('src/voice-controller.ts')

t('生效说明：设置保存后立即生效，本地模型按需懒加载', () => {
  const zh = /settingsEffectiveNote: '([^']*)'/.exec(strings)?.[1] ?? ''
  assert.ok(zh.includes('立即生效'), 'zh 说明应声明立即生效')
  assert.ok(zh.includes('懒下载') || zh.includes('按需'), 'zh 说明应说明本地模型懒加载')
  const en = [...strings.matchAll(/settingsEffectiveNote: '([^']*)'/g)][1]?.[1] ?? ''
  assert.ok(en.includes('immediately'), 'en 说明应声明立即生效')
})

t('设置卡订阅运行态 boot 镜像，不从 /config 自比', () => {
  assert.ok(form.includes("from './runtime-boot.ts'"))
  assert.ok(form.includes('useSyncExternalStore(subscribeRuntimeBoot, getRuntimeBoot, getRuntimeBoot)'))
  assert.ok(!/fetch\(location\.origin \+ BASE_PATH \+ '\/config'\)/.test(form))
})

t('客户端 / 控制器刷新运行态镜像', () => {
  assert.ok(controller.includes("from './runtime-boot.ts'"))
  assert.ok(controller.includes('setRuntimeBoot('))
  assert.ok(client.includes('syncBoot'))
})

t('pending 判定走可测模块，ready 门控保留', () => {
  assert.ok(form.includes("ready={snap?.status === 'ready'}"))
  assert.ok(form.includes('computePendingFields(effective, value, ready === true)'))
})
