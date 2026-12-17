/**
 * 本地 TTS 子进程 RPC：`child.send` 同步抛错时的资源清理回归。
 *
 * 场景：IPC 通道恰在 send 时关闭（子进程退出/被杀）。旧实现没有 catch `send`：
 *  - `call()` 的 Promise executor 抛错 → 调用方 reject，但 pending 条目与 120s 超时定时器
 *    仍残留；定时器到期后会执行 respawnChild()，可能误杀此时已经重建的新子进程。
 * 现实现：send 抛错时清 pending/timer、reject，并走与超时相同的重建路径。
 *
 * 台架与 tts-local-rpc-timeout 同构：esbuild 真编译 src/tts-local.ts，FakeChild 可注入
 * send 抛错；将 ≥100s 的超时压到 30ms，以便观察旧定时器是否残留。
 *
 * 运行：node --test test/tts-local-send-failure.test.mjs
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), 'dsh-vm-send-fail-'))

const stubModels = join(tmp, 'stub-models.mjs')
writeFileSync(
  stubModels,
  `export const HOST_PRIMARY = 'https://huggingface.co'
   export const HOST_FALLBACK = 'https://huggingface.co'
   export const ALLOWED_MODEL_HOSTNAMES = []
   export function validateModelHost() { return null }
   export function redirectHostAllowed() { return false }
   export async function sha256OfFile() { return '' }
   export async function ensureModelFile() { return true }
   export async function ensureModelTree() { return true }`,
)
const stubCp = join(tmp, 'stub-cp.mjs')
writeFileSync(
  stubCp,
  `import { EventEmitter } from 'node:events'
   import { PassThrough } from 'node:stream'
   class FakeChild extends EventEmitter {
     constructor() {
       super()
       this.killed = false
       this.stderr = new PassThrough()
       globalThis.__sendFail.children.push(this)
       this.send = (msg) => {
         const m = globalThis.__sendFail
         if (m.failNextSynth && msg.type === 'synth') {
           m.failNextSynth = false
           throw new Error('IPC channel closed')
         }
         if (msg.type === 'init') m.initCalls++
         if (m.hang.has(msg.type)) return
         setImmediate(() => {
           const r = { id: msg.id, ok: true }
           if (msg.type === 'synth') { r.sampleRate = 16000; r.samples = Buffer.alloc(16).toString('base64') }
           this.emit('message', r)
         })
       }
       this.kill = () => { this.killed = true; setImmediate(() => this.emit('exit', 0)) }
     }
   }
   export function fork() { return new FakeChild() }
   export function spawnSync() { return { status: 0, stdout: JSON.stringify(['24.0.0', false, '/usr/bin/node']) } }`,
)

const out = join(tmp, 'tts-local.mjs')
await build({
  entryPoints: [join(here, '..', 'src', 'tts-local.ts')],
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['sherpa-onnx', 'sherpa-onnx-node'],
  alias: { 'node:child_process': stubCp },
  plugins: [{ name: 'stub-models', setup: (b) => b.onResolve({ filter: /^\.\/models\.ts$/ }, () => ({ path: stubModels })) }],
  logLevel: 'silent',
})

const reset = () => {
  globalThis.__sendFail = { children: [], initCalls: 0, hang: new Set(), failNextSynth: false }
}
reset()

const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 100000 ? 30 : ms, ...args)
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms))
const { createSherpaLocalEngine } = await import(pathToFileURL(out).href)
const mk = () =>
  createSherpaLocalEngine({
    kind: 'vits',
    cacheDir: join(tmp, 'cache'),
    modelHost: () => '',
    allowCustomHost: false,
    broadcast: () => {},
  })

try {
  await test('send 同步抛错：pending/timer 清理、reject、重建子进程，且旧定时器不再误杀新子进程', async () => {
    const e = mk()
    try {
      await e.synthesize('第一句') // 建立子进程
      const first = globalThis.__sendFail.children[0]
      assert.ok(first, '未创建子进程')

      globalThis.__sendFail.failNextSynth = true
      await assert.rejects(e.synthesize('触发 send 异常'), /IPC channel closed/)
      assert.equal(first.killed, true, 'send 失败应按传输失败重建：旧子进程被回收')

      // 下一句应能重建子进程并成功。
      await e.synthesize('恢复')
      assert.equal(globalThis.__sendFail.children.length, 2, 'send 失败后下一句应重建子进程')
      const second = globalThis.__sendFail.children[1]

      // 旧实现残留的 120s 超时定时器（测试压缩为 30ms）到期后会 respawnChild() 误杀新子进程。
      await sleep(90)
      assert.equal(second.killed, false, '旧超时定时器残留，误杀了重建后的新子进程')
      assert.equal(globalThis.__sendFail.children.length, 2, '不得因残留定时器再次重建')
    } finally {
      await e.close()
    }
  })
} finally {
  globalThis.setTimeout = realSetTimeout
  rmSync(tmp, { recursive: true, force: true })
}
