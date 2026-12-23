// 文档 × 矩阵真源一致性：兼容契约顶部、根 README、STATE 不得与 verify-dual.sh 漂移。
// 起因：0.3.0-rc.2 轮次曾只追加 §38 而漏改顶部（上界/默认集/历史计数全停在 rc.1），
// 现有门禁都不读这份文档，导致发布版首页给出过期上界（2026-12-15 审查 I-3）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const pluginRoot = join(here, '..')
const repoRoot = join(pluginRoot, '..', '..')
const read = (p) => readFileSync(p, 'utf8')

const verifySrc = read(join(pluginRoot, 'scripts/verify-dual.sh'))
const grab = (name) => {
  const m = new RegExp(`${name}=\\(([^)]*)\\)`).exec(verifySrc)
  assert.ok(m, `verify-dual.sh 缺 ${name}`)
  return m[1].trim().split(/\s+/).filter(Boolean)
}
const current = grab('DEFAULT_VERSIONS')
const full = grab('FULL_VERSIONS')
const latest = full[full.length - 1]

const contract = read(join(repoRoot, 'docs/compat-contract.md'))
const top = contract.slice(0, contract.indexOf('## 1. '))
const readme = read(join(repoRoot, 'README.md'))
const state = read(join(repoRoot, 'docs/rules/STATE.md'))

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log('  ✓ ' + name)
}

t('兼容契约顶部：上界 = 历史全集最大值，且与 §38 的「已验证至」一致', () => {
  const m = /已验证上界为 `([^`]+)`/.exec(top)
  assert.ok(m, '顶部缺「已验证上界为 `…`」')
  assert.equal(m[1], latest)
  assert.ok(contract.includes(`对外「已验证至」更新为 **${latest}**`), `§ 末缺已验证至 ${latest}`)
})

t('兼容契约顶部：默认集与历史计数可从 verify-dual.sh 复算', () => {
  const listM = /默认 (\d+) 版：([^\n]+)/.exec(top)
  assert.ok(listM, '顶部缺「默认 N 版：…」')
  const listed = [...listM[2].split('（')[0].matchAll(/`(0\.[0-9]+\.[0-9]+-[a-z]+\.[0-9]+)`/g)].map((m) => m[1])
  assert.deepEqual(listed, current, '顶部默认集与 DEFAULT_VERSIONS 不一致')
  assert.equal(Number(listM[1]), current.length, '顶部默认版数写错')
  assert.ok(top.includes(`全集共 **${full.length} 版**锚点/双端类型`), `全集计数应为 ${full.length}`)
  assert.ok(top.includes('历史归档共 **33 版**'), '历史归档计数应为 33（原 34 版中 rc.2 仍在现行集）')
  assert.ok(top.includes('0.1/0.2 的 30 版与 0.3 早期 3 版'), '历史归档拆分应为 0.1/0.2 30 + 0.3 早期 3，rc.2 不重复归档')
  assert.ok(!top.includes('0.3 早期 4 版'), 'rc.2 仍在现行集，不得算入历史归档 4 版')
  assert.ok(top.includes(`隔离核心 runtime 冒烟口径为 ${full.length} 个`), `核心冒烟口径应为 ${full.length}（并说明未实跑）`)
})

t('根 README 与 STATE：兼容上界、矩阵计数同步', () => {
  assert.ok(readme.includes(`至 \`${latest}\``), `根 README 兼容上界未到 ${latest}`)
  assert.ok(readme.includes(`矩阵 ${current.length}/${full.length}/${full.length}`), '根 README 缺矩阵计数')
  assert.ok(state.includes(`矩阵 ${current.length}/${full.length}/${full.length}`), 'STATE 缺矩阵计数')
  assert.ok(state.includes(`\`${latest}\``), `STATE 未写兼容上界 ${latest}`)
})

console.log(`compat-contract-doc：${passed} 项通过`)
