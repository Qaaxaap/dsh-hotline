/**
 * 「已保存但尚未生效」纯函数（v1 所有设置即时生效，默认清单为空；纯函数保留供扩展）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NEXT_ENTRY_FIELD_SPECS, computePendingFields } from '../src/effective-pending.ts'

const specs = [
  { key: 'a', label: 'aLabel' },
  { key: 'b', label: 'bLabel' },
]

test('v1 默认清单为空：所有设置即时生效，不显示待生效项', () => {
  assert.deepEqual([...NEXT_ENTRY_FIELD_SPECS], [])
  assert.deepEqual(computePendingFields({ ttsEngine: 'deepseek' }, { ttsEngine: 'vits' }, true), [])
})

test('自定义清单：ready=false / effective=null 返回空，缺键不比较', () => {
  assert.deepEqual(computePendingFields({ a: 'x' }, { a: 'y' }, false, specs), [])
  assert.deepEqual(computePendingFields(null, { a: 'y' }, true, specs), [])
  assert.deepEqual(computePendingFields({ a: 'x' }, { a: 'y', b: 'z' }, true, specs), [{ key: 'a', label: 'aLabel' }])
})

test('严格 !== 比较，值相等不出项', () => {
  assert.deepEqual(computePendingFields({ a: 'x', b: 1 }, { a: 'x', b: '1' }, true, specs), [{ key: 'b', label: 'bLabel' }])
  assert.deepEqual(computePendingFields({ a: 'x', b: 1 }, { a: 'x', b: 1 }, true, specs), [])
})
