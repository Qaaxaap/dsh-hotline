/**
 * 发布前自检：核对 bundle 清单、exports、files 白名单与 client bundle 形状。
 * 无网络、无 dsh 依赖。运行：node test/verify-client.mjs（npm test 串联）。
 */
import assert from 'node:assert/strict'
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log(`  ✓ ${name}`)
}

const read = (p) => readFileSync(join(root, p), 'utf8')
const pkg = JSON.parse(read('package.json'))

t('dsh.bundle.patch 指向 cordis.patch.yml 且文件存在', () => {
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(existsSync(join(root, 'cordis.patch.yml')))
})
t('dsh.client 声明 platform=web + inject 运行时', () => {
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.deepEqual(pkg.dsh?.client?.inject, [
    '@deepseek-ai/dsh-client-connection',
    '@deepseek-ai/dsh-cordis-client-runner',
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-renderer',
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-settings',
  ])
})
t('exports 必须含 ./.client、./cordis.patch.yml、./package.json', () => {
  const e = pkg.exports ?? {}
  for (const k of ['.', './client', './cordis.patch.yml', './package.json']) {
    assert.ok(e[k], `missing exports[${k}]`)
  }
  assert.equal(e['./client'], './lib/client.js')
})
t('files 白名单含 cordis.patch.yml 与 lib 产物', () => {
  const files = pkg.files ?? []
  for (const f of ['lib/index.js', 'lib/index.d.ts', 'lib/client.js', 'lib/kws-worker.mjs', 'cordis.patch.yml', 'README.md', 'README.en.md', 'LICENSE']) {
    assert.ok(files.includes(f), `files missing ${f}`)
  }
  assert.equal(pkg.types, './lib/index.d.ts')
  assert.ok(pkg.author?.name, 'package.json missing author.name')
})
t('lib/index.d.ts 覆盖全部运行时导出与 VoiceSettingsValue 字段且不泄漏 devDependencies', () => {
  const dts = read('lib/index.d.ts')
  const js = read('lib/index.js')
  const m = /export\s*\{([^}]*)\}/.exec(js)
  assert.ok(m, 'host bundle lacks export statement')
  for (const sym of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
    assert.ok(new RegExp(`\\bexport\\s+declare\\s+(?:const|function)\\s+${sym}\\b`).test(dts), `lib/index.d.ts missing value export ${sym}`)
  }
  const schemaTs = read('src/settings-schema.ts')
  const start = schemaTs.indexOf('export function createVoiceSettingsSchema')
  assert.ok(start >= 0, 'settings-schema.ts missing createVoiceSettingsSchema')
  const body = schemaTs.slice(start, schemaTs.indexOf('\n}', start))
  for (const [, key] of body.matchAll(/^ {4}([a-zA-Z][a-zA-Z0-9]*): z/gm)) {
    assert.ok(new RegExp(`^\\s+${key}:`, 'm').test(dts), `lib/index.d.ts VoiceSettingsValue missing ${key}`)
  }
  const declaredDeps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})])
  for (const [, mod] of dts.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
    if (mod.startsWith('node:')) continue
    assert.ok(declaredDeps.has(mod), `lib/index.d.ts imports undeclared/dev module ${mod}`)
  }
})
t('publishConfig.access 为 public', () => {
  assert.equal(pkg.publishConfig?.access, 'public')
})
t('engines.node 如实声明', () => {
  assert.ok(pkg.engines?.node)
})
t('engines.dsh 上界写作 <0.4.0-0（includePrerelease 下排除 0.4 线的 alpha/rc 预发布）', () => {
  assert.match(pkg.engines?.dsh ?? '', /<0\.4\.0-0$/)
})
t('lib/index.js 存在且为 ESM（export 声明含 name/apply/Config/VoiceSettingsSchema）', () => {
  const src = read('lib/index.js')
  // 精确到 export 条目：旧实现 src.includes('name') 可被 "namespace"/"filename" 等任意
  // 含 name 的子串满足（3500 行 bundle 里恒真）——零保护。
  const m = /export\s*\{([^}]*)\}/.exec(src)
  assert.ok(m, 'host bundle lacks export statement')
  const exported = m[1].split(',').map((s) => s.trim()).filter(Boolean)
  for (const s of ['name', 'apply', 'Config', 'VoiceSettingsSchema']) {
    assert.ok(exported.includes(s), `host bundle export missing ${s}`)
  }
  assert.ok(read('lib/index.d.ts').includes("export declare const name = 'hotline'"), 'lib/index.d.ts 的 host name 应为 hotline')
})
t('lib/client.js 是 __ModuleLoader__ 闭包且注入全部三个槽位', () => {
  const src = read('lib/client.js')
  assert.ok(src.includes('window.__ModuleLoader__.load'), 'missing loader wrapper')
  assert.ok(src.includes('__ModuleLoader__.load({ id: "dsh-hotline"'), 'client build id 应为 dsh-hotline')
  for (const s of [
    'conversation.input.right',
    'conversation.input.dock',
    'shell.overlay',
    'settings.plugin.item',
    'hotline',
  ]) {
    assert.ok(src.includes(s), `client bundle missing ${s}`)
  }
})
t('build 产物与源码时间戳对齐（lib 不早于 src）', () => {
  // 修正空断言：真实比较 lib mtime ≥ 最新 src mtime（重建保证）。
  // 审查 Minor-4：改 glob（src 下全部 .ts/.tsx，排除 *.d.ts）——逐个列文件必有遗漏
  // （首批只列 8 个，批 4 补到 18 个仍缺 ~15 个），只改未列文件不重建可假绿。
  const srcDir = join(root, 'src')
  const srcFiles = readdirSync(srcDir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.tsx')) && !e.name.endsWith('.d.ts'))
    .map((e) => join(e.parentPath.slice(root.length + 1), e.name).replaceAll('\\', '/'))
  const newestSrc = Math.max(...srcFiles.map((s) => (existsSync(join(root, s)) ? statSync(join(root, s)).mtimeMs : 0)))
  for (const f of ['lib/index.js', 'lib/client.js']) {
    assert.ok(readFileSync(join(root, f)).length > 10_000, `${f} 疑似未构建`)
    assert.ok(statSync(join(root, f)).mtimeMs >= newestSrc - 500, `${f} 早于源码（需 node build.mjs）`)
  }
})
t('lib/index.js 含 v1 路由与 DeepSeek 语音服务接线', () => {
  const src = read('lib/index.js')
  for (const path of ['presence', 'audio', 'control', 'playback', 'wake-words', 'target', 'toggle', 'stream', 'config', 'settings', 'preview', 'models/status']) {
    assert.ok(src.includes(`\${base}/${path}`), `host bundle missing route ${path}`)
  }
  assert.ok(src.includes('deepseek-asr'), 'host bundle missing deepseek-asr provider')
  assert.ok(src.includes('deepseek-tts'), 'host bundle missing deepseek-tts provider')
  assert.ok(src.includes('kws-worker.mjs'), 'host bundle missing KWS worker path')
  assert.ok(src.includes('wakeNames'), 'host bundle missing wakeNames setting')
})

t('lib 产物含 KWS worker、内置语音管线与唤醒词校验', () => {
  assert.ok(existsSync(join(root, 'lib/kws-worker.mjs')), 'missing lib/kws-worker.mjs')
  const worker = read('lib/kws-worker.mjs')
  assert.ok(worker.length > 1000, 'kws-worker.mjs 疑似空')
  const host = read('lib/index.js')
  assert.ok(host.includes('wake-words'), 'host bundle missing wake word validation')
  assert.ok(host.includes('KeywordSpotter') || host.includes('keyword') || host.includes('onnx'), 'host bundle missing KWS runtime')
  assert.ok(host.includes('senseVoice'), 'host bundle missing local ASR option')
  assert.ok(host.includes('asrBackend'), 'host bundle missing asrBackend setting')
})

t('lib/client.js 含新界面与控制器标记', () => {
  const src = read('lib/client.js')
  for (const s of ['hotline-mic-group', 'hotline-menu', 'hotline-statusbar', 'hotline-caption-overlay', 'hotline.tabId', 'createVoiceController']) {
    assert.ok(src.includes(s), `client bundle missing ${s}`)
  }
  for (const s of ['conversation.input.activity', 'conversation.input.right', 'conversation.input.dock', 'shell.overlay', 'settings.plugin.item', 'settings.section', 'plugins.bundle.config']) {
    assert.ok(src.includes(s), `client bundle missing slot ${s}`)
  }
})

t('lib/client.js 含采集/回声/打断/回执接线', () => {
  const src = read('lib/client.js')
  for (const s of ['AudioWorklet', 'aboveEchoFloor', 'handleSpeechResponse', 'ptt-start', 'preview-cancel', 'NlmsAec', 'estimateBulkDelay']) {
    assert.ok(src.includes(s), `client bundle missing ${s}`)
  }
  assert.ok(src.includes('/playback'), 'client bundle missing playback ack')
  assert.ok(!src.includes('createVoiceBus'), 'client bundle still contains old createVoiceBus')
})

t('lib/index.js 含新 SSE 事件与播放回执/打断管线', () => {
  const src = read('lib/index.js')
  for (const s of ['kws-status', 'kws-hit', 'audio-stop', 'playback', 'preview-end', 'collector', 'capture-error', 'ptt-cancel']) {
    assert.ok(src.includes(s), `host bundle missing ${s}`)
  }
  assert.ok(!src.includes('latestConnByTab') || src.includes('.clear()'), 'SSE cleanup missing')
})

t('lib/index.js 含新 host 工具与路由策略', () => {
  const src = read('lib/index.js')
  for (const s of ['hotline_register', 'hotline_speak', 'runningMessageMode', 'interruptMode', 'backgroundListening']) {
    assert.ok(src.includes(s), `host bundle missing ${s}`)
  }
})

console.log(`\nverify-client：${passed} 项通过`)
