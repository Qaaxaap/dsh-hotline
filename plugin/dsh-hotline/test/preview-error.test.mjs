/**
 * /preview 错误归类单测：纯模块，不暴露内部错误原文；用户文案由客户端词典翻译。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PREVIEW_ERROR_CODES,
  classifyPreviewError,
} from '../src/preview-errors.ts'

test('错误归类：text / auth / network / engine / unknown 优先级正确', () => {
  assert.equal(classifyPreviewError('The engine produced empty or invalid audio'), 'text')
  assert.equal(classifyPreviewError('HTTP 401 unauthorized'), 'auth')
  assert.equal(classifyPreviewError('fetch failed: getaddrinfo ENOTFOUND'), 'network')
  assert.equal(classifyPreviewError('local Kokoro init failed'), 'engine')
  assert.equal(classifyPreviewError('something odd happened'), 'unknown')
  // 文本类优先于引擎/网络（组合错误时按源码顺序归类）
  assert.equal(classifyPreviewError('invalid audio from local TTS'), 'text')
})

test('每个归类都有稳定错误码；错误码都能在客户端词典找到映射', async () => {
  const { readFileSync } = await import('node:fs')
  const dict = readFileSync(new URL('../src/strings.ts', import.meta.url), 'utf8')
  const keys = { preview_network: 'previewNetwork', preview_engine: 'previewEngine', preview_text: 'previewText', preview_auth: 'previewAuth', preview_unknown: 'previewCheck' }
  for (const [category, code] of Object.entries(PREVIEW_ERROR_CODES)) {
    assert.ok(typeof code === 'string' && code.startsWith('preview_'), `${category} 映射不是 preview_*`)
    assert.ok(dict.includes(`${keys[code]}:`), `缺词典映射 ${code}`)
  }
})
