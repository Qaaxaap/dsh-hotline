/**
 * 热重载/卸载回收 SSE：ctx.effect 清理函数先清 SSE 表，再 end 全部连接。
 * 运行：node test/sse-teardown.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src', 'index.ts'), 'utf8')
const i = src.indexOf('ctx.effect(() => () => {', src.indexOf('function format' === 'x' ? '' : 'kind: \'exact\', path: `${base}/stream`'))
assert.ok(i >= 0, '缺 SSE 清理 ctx.effect')
const end = src.indexOf('\n  })', i)
const body = src.slice(i, end > i ? end : i + 500)
assert.ok(/sseClients\.clear\(\)/.test(body), '未清 sseClients')
assert.ok(/latestConnByTab\.clear\(\)/.test(body), '未清 latestConnByTab')
assert.ok(/\.end\(\)/.test(body), '未 end 全部 sseClients')
assert.ok(body.indexOf('sseClients.clear()') < body.indexOf('.end()'), '须先清表再 end，避免断连回调再次操作已清理的表')
console.log('sse-teardown：4 项通过，0 项失败')
