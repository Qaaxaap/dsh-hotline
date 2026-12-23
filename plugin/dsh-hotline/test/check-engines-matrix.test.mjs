/**
 * engines 声明 × 验证矩阵守卫（scripts/check-engines-matrix.mjs）的判据自测。
 * v1 只支持 DSH 0.3.x；历史 0.1/0.2 实证归档不再进入声明区间与矩阵。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareVersions,
  evaluate,
  parseEnginesRange,
  DECLARED_UNVERIFIED_LINES,
} from '../scripts/check-engines-matrix.mjs'

const base = {
  pluginEngines: '>=0.3.0-rc.2 <0.4.0-0',
  rootEngines: '>=0.3.0-rc.2 <0.4.0-0',
  current: ['0.3.0-rc.2'],
  full: ['0.3.0-rc.2'],
  published: ['0.3.0-rc.2', '0.3.0-rc.3'],
  declaredUnverified: DECLARED_UNVERIFIED_LINES,
}

test('版本比较：正式版高于同号预发布、预发布逐段比较', () => {
  assert.equal(compareVersions('0.3.0-rc.3', '0.3.0-rc.2'), 1)
  assert.equal(compareVersions('0.3.0', '0.3.0-rc.3'), 1)
  assert.equal(compareVersions('0.4.0-alpha.1', '0.3.0-rc.3'), 1)
  assert.equal(compareVersions('0.3.0-rc.10', '0.3.0-rc.9'), 1)
  assert.equal(compareVersions('0.3.0-rc.2', '0.3.0-rc.2'), 0)
})

test('区间只接受 ">=LO <HI"', () => {
  assert.deepEqual(parseEnginesRange('>=0.3.0-rc.2 <0.4.0-0'), { lo: '0.3.0-rc.2', hi: '0.4.0-0' })
  assert.equal(parseEnginesRange('^0.3.0'), null)
  assert.equal(parseEnginesRange(undefined), null)
})

test('自洽形状通过：下界=矩阵最小、上界=最新线+1、区间内各线都有实证', () => {
  assert.deepEqual(evaluate(base).errors, [])
})

test('事故形态：根/插件声明不一致 → R1', () => {
  assert.ok(evaluate({ ...base, rootEngines: '>=0.3.0-rc.3 <0.4.0-0' }).errors.some((e) => e.startsWith('R1')))
})

test('事故形态：上界跨到未验证的小版本线 → R5', () => {
  const r = evaluate({ ...base, pluginEngines: '>=0.3.0-rc.2 <0.5.0-0', rootEngines: '>=0.3.0-rc.2 <0.5.0-0' })
  assert.ok(r.errors.some((e) => e.startsWith('R5')), r.errors.join('\n'))
})

test('事故形态：下界高于矩阵最小、矩阵版本越界、现行集不在全集 → R3/R4/R6', () => {
  const r = evaluate({
    ...base,
    pluginEngines: '>=0.3.0-rc.3 <0.4.0-0',
    rootEngines: '>=0.3.0-rc.3 <0.4.0-0',
    current: ['0.3.0-rc.2', '0.4.0-rc.1', '0.9.0-rc.1'],
    full: ['0.3.0-rc.2', '0.4.0-rc.1'],
  })
  assert.ok(r.errors.some((e) => e.startsWith('R3')), r.errors.join('\n'))
  assert.ok(r.errors.some((e) => e.startsWith('R4')), r.errors.join('\n'))
  assert.ok(r.errors.some((e) => e.startsWith('R6')), r.errors.join('\n'))
})

test('R7：区间内已发布版本的小版本线必须有实证；未登记则报错', () => {
  const missing = evaluate({
    ...base,
    full: ['0.3.0-rc.2'],
    published: ['0.3.0-rc.2', '0.4.0-rc.1', '0.5.0-alpha.1'],
    declaredUnverified: [],
  })
  // 0.4/0.5 由 R5 之外，R7 只查区间内（<0.4.0-0）；0.3.0 线已覆盖，故不报 R7
  assert.equal(missing.errors.some((e) => e.startsWith('R7')), false)
  const inRange = evaluate({
    ...base,
    pluginEngines: '>=0.3.0-rc.2 <0.4.0-0',
    rootEngines: '>=0.3.0-rc.2 <0.4.0-0',
    full: ['0.3.0-rc.2'],
    published: ['0.3.0-rc.2'],
    declaredUnverified: [],
  })
  assert.deepEqual(inRange.errors, [])
})

test('离线（不给 published）只降级为警告', () => {
  const r = evaluate({ ...base, published: undefined })
  assert.deepEqual(r.errors, [])
  assert.ok(r.warnings.some((w) => w.includes('R7')))
})

test('当前仓库矩阵与声明自洽（只支持 0.3.x）', async () => {
  const { readFileSync } = await import('node:fs')
  const { readMatrix } = await import('../scripts/check-engines-matrix.mjs')
  const src = readFileSync(new URL('../scripts/verify-dual.sh', import.meta.url), 'utf8')
  const m = readMatrix(src)
  assert.deepEqual(m.full, ['0.3.0-rc.2', '0.3.0-rc.4', '0.3.0-rc.5'])
  assert.deepEqual(m.current, ['0.3.0-rc.2', '0.3.0-rc.4', '0.3.0-rc.5'])
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const root = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.2 <0.4.0-0')
  assert.equal(root.engines.dsh, '>=0.3.0-rc.2 <0.4.0-0')
  assert.match(pkg.engines.node, /24\.22\.3/)
  const r = evaluate({ pluginEngines: pkg.engines.dsh, rootEngines: root.engines.dsh, current: m.current, full: m.full, declaredUnverified: DECLARED_UNVERIFIED_LINES })
  assert.deepEqual(r.errors, [])
})
