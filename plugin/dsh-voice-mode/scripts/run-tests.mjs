import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

/**
 * 用 Node 内置测试运行器执行测试文件。
 *
 * 旧实现逐文件 spawnSync，123 个文件串行约 2 分钟；绝大部分时间在等测试里的
 * 真实计时器，CPU 只用了约 35 秒。Node 22 的 `node --test` 自带并发文件调度、
 * 子进程隔离与失败汇总，这里只负责发现入口和补充输出策略：
 * - 入口 = test/*.test.mjs（自动发现，新增测试无需登记）+ scripts/test-files.txt
 *   中显式列出的非 *.test.mjs 入口（目前只有 test/verify-client.mjs）。
 * - --test-timeout=60000：单个文件卡死时由 Node 取消，避免整条 CI 挂到 job 超时。
 * - 通过时只打印汇总；失败时打印 Node 的完整输出，方便定位。
 * - 不设 DSH_TEST_JOBS 时沿用 Node 的默认并发（os.availableParallelism() - 1）；
 *   DSH_TEST_JOBS 可显式覆盖；DSH_TEST_VERBOSE=1 时实时输出全部日志。
 */
const pluginRoot = fileURLToPath(new URL('..', import.meta.url))
const discovered = readdirSync(new URL('../test/', import.meta.url))
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => `test/${name}`)
const extraFiles = readFileSync(new URL('./test-files.txt', import.meta.url), 'utf8')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))
const files = [...discovered, ...extraFiles]
const seen = new Set()
for (const file of files) {
  if (seen.has(file)) throw new Error(`测试入口重复：${file}`)
  seen.add(file)
  if (!existsSync(new URL(`../${file}`, import.meta.url))) throw new Error(`测试入口不存在：${file}`)
}
if (!files.length) throw new Error('没有发现任何测试文件')

const TEST_TIMEOUT_MS = 60_000

const rawJobs = process.env.DSH_TEST_JOBS
let jobs = null
if (rawJobs !== undefined) {
  jobs = Number(rawJobs)
  if (!Number.isInteger(jobs) || jobs < 1) {
    console.error(`DSH_TEST_JOBS 必须是正整数，收到：${rawJobs}`)
    process.exit(2)
  }
}

const verbose = process.env.DSH_TEST_VERBOSE === '1'
const startedAt = Date.now()
const effectiveJobs = jobs ?? Math.max(1, availableParallelism() - 1)
const runnerArgs = ['--test', '--test-reporter=spec', `--test-timeout=${TEST_TIMEOUT_MS}`]
if (jobs !== null) runnerArgs.push(`--test-concurrency=${jobs}`)
runnerArgs.push(...files)

console.log(
  `运行 ${files.length} 个测试文件（自动发现 ${discovered.length} 个 .test.mjs + 额外 ${extraFiles.length} 个；` +
    `Node 内置测试运行器，并发 ${effectiveJobs}，单文件超时 ${TEST_TIMEOUT_MS / 1000}s）`,
)

const child = spawn(process.execPath, runnerArgs, {
  cwd: pluginRoot,
  stdio: verbose ? 'inherit' : ['ignore', 'pipe', 'pipe'],
})

let output = ''
if (!verbose) {
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
}

child.on('error', (error) => {
  console.error(`无法启动 Node 测试运行器：${error.message}`)
  process.exitCode = 1
})

child.on('close', (code, signal) => {
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
  if (code === 0) {
    console.log(`\n汇总：${files.length} 个测试文件全部通过（${elapsed}s）`)
    return
  }
  if (!verbose) {
    process.stderr.write(output.endsWith('\n') ? output : `${output}\n`)
  }
  const exitCode = code ?? (signal ? 128 : 1)
  console.error(`\n汇总：测试失败（${elapsed}s），退出码 ${exitCode}`)
  process.exitCode = exitCode
})
