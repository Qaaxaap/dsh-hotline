/**
 * 预览错误归类模块（src/preview-errors.ts）行为测试。
 * 运行：node test/preview-errors.test.mjs（npm test 自动发现）。
 *
 * 与 test/preview-error.test.mjs 的 bundle 提取测试互补：此处直接覆盖提取后的模块导出，
 * 锁定归类优先级与稳定错误码映射。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PREVIEW_AUTH_PATTERN,
  PREVIEW_ENGINE_PATTERN,
  PREVIEW_ERROR_CODES,
  PREVIEW_NETWORK_PATTERN,
  PREVIEW_TEXT_PATTERN,
  classifyPreviewError,
} from '../src/preview-errors.ts'

test('五类归类正例与 unknown 兜底', () => {
  assert.equal(classifyPreviewError('HTTP 401 Unauthorized'), 'auth')
  assert.equal(classifyPreviewError('fetch failed'), 'network')
  assert.equal(classifyPreviewError('model download failed'), 'engine')
  assert.equal(classifyPreviewError('empty or invalid audio'), 'text')
  assert.equal(classifyPreviewError('some unexpected error'), 'unknown')
})

test('归类优先级：text > auth > network > engine > unknown', () => {
  assert.equal(classifyPreviewError('HTTP 401: invalid text'), 'text')
  assert.equal(classifyPreviewError('fetch failed: HTTP 401'), 'auth')
  assert.equal(classifyPreviewError('init failed: fetch failed'), 'network')
  assert.equal(classifyPreviewError('search engine timeout'), 'unknown')
})

test('错误码映射覆盖全部五类', () => {
  assert.deepEqual(PREVIEW_ERROR_CODES, {
    network: 'preview_network',
    engine: 'preview_engine',
    text: 'preview_text',
    auth: 'preview_auth',
    unknown: 'preview_unknown',
  })
})

test('四个正则常量均导出且可直接匹配', () => {
  const patterns = [PREVIEW_NETWORK_PATTERN, PREVIEW_AUTH_PATTERN, PREVIEW_ENGINE_PATTERN, PREVIEW_TEXT_PATTERN]
  for (const re of patterns) assert.ok(re instanceof RegExp)
  assert.ok(PREVIEW_NETWORK_PATTERN.test('fetch failed'))
  assert.ok(PREVIEW_AUTH_PATTERN.test('HTTP 403'))
  assert.ok(PREVIEW_ENGINE_PATTERN.test('sherpa error'))
  assert.ok(PREVIEW_TEXT_PATTERN.test('truncated'))
})
