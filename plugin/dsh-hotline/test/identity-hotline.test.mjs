/**
 * 改名身份一致性守卫（dsh-hotline）。
 *
 * 需求规格第 2 节要求包名、插件目录、Cordis row id、host 导出 name、客户端构建 id、
 * HTTP 前缀、设置文件与模型缓存一次性改名；本测试把清单钉住，防止只改一部分或回流旧标识。
 * HTTP 前缀、设置命名空间/文件、缓存目录与旧设置不迁移的行为分别由 host-security-behavior、
 * settings-store 等行为测试覆盖，这里补配置与产物层的身份映射。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'

const root = join(import.meta.dirname, '..')
const repoRoot = join(root, '..', '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))

test('根 manifest 与插件 manifest 使用 dsh-hotline 身份与仓库地址', () => {
  const pluginPkg = readJson(join(root, 'package.json'))
  const rootPkg = readJson(join(repoRoot, 'package.json'))
  for (const pkg of [pluginPkg, rootPkg]) {
    assert.equal(pkg.name, 'dsh-hotline')
    assert.match(pkg.repository.url, /github\.com\/Qaaxaap\/dsh-hotline(\.git)?$/)
    assert.match(pkg.homepage, /github\.com\/Qaaxaap\/dsh-hotline#readme$/)
    assert.match(pkg.bugs.url, /github\.com\/Qaaxaap\/dsh-hotline\/issues$/)
  }
  assert.equal(pluginPkg.repository.directory, 'plugin/dsh-hotline')
  const exportedPaths = [rootPkg.main, rootPkg.types, rootPkg.icon, ...Object.values(rootPkg.exports)]
    .filter((p) => p !== './package.json' && !p.includes('*'))
  assert.ok(exportedPaths.length >= 4, '根 manifest 入口路径解析异常')
  for (const p of exportedPaths) {
    assert.ok(p.includes('plugin/dsh-hotline/'), `根 manifest 路径未指向新目录：${p}`)
    assert.ok(existsSync(join(repoRoot, p)), `根 manifest 路径不存在：${p}`)
  }
})

test('cordis.patch.yml 的 row id 与 name 为 hotline / dsh-hotline', () => {
  const patch = read('cordis.patch.yml')
  assert.match(patch, /^\s*-\s+id:\s*hotline\s*$/m)
  assert.match(patch, /^\s*name:\s*dsh-hotline\s*$/m)
  assert.ok(!patch.includes('dsh-voice-mode') && !/id:\s*voice-mode/.test(patch))
})

test('客户端构建产物 id 与 host 类型声明 name 使用新身份', () => {
  assert.ok(read('lib/client.js').includes('__ModuleLoader__.load({ id: "dsh-hotline"'))
  assert.ok(read('lib/index.d.ts').includes("export declare const name = 'hotline'"))
})

test('源码、构建脚本与 scripts 不再包含旧项目标识', () => {
  const old = [/dsh-voice-mode/, /\/voice-mode\b/, /dshvm/i, /DSH_VM_/]
  const files = ['build.mjs', 'cordis.patch.yml']
  for (const dir of ['src', 'scripts']) {
    for (const entry of readdirSync(join(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const rel = relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
      if (!/\.(ts|tsx|mjs|cjs|js|sh|yml|yaml|json)$/.test(rel)) continue
      files.push(rel)
    }
  }
  for (const rel of files) {
    // @voice-mode/core 是上游随包共享核心，保留原包名；其余旧标识不得残留。
    const text = read(rel).replaceAll('@voice-mode/core', '').replaceAll('voice-mode-core', '')
    for (const rx of old) assert.ok(!rx.test(text), `${rel} 仍含旧项目标识 ${rx}`)
  }
})
