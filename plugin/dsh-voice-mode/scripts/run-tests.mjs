import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

/**
 * 用 Node 内置测试运行器执行清单里的测试文件。
 *
 * 旧实现逐文件 spawnSync，123 个文件串行约 2 分钟；绝大部分时间在等测试里的
 * 真实计时器，CPU 只用了约 35 秒。Node 22 的 `node --test` 自带并发文件调度、
 * 子进程隔离与失败汇总，这里只负责读取清单和补充输出策略：
 * - 通过时只打印汇总；失败时打印 Node 的完整输出，方便定位。
 * - 不设 DSH_TEST_JOBS 时沿用 Node 的默认并发（os.availableParallelism() - 1）；
 *   DSH_TEST_JOBS 可显式覆盖；DSH_TEST_VERBOSE=1 时实时输出全部日志。
 */
const pluginRoot = fileURLToPath(new URL('..', import.meta.url))
const files = readFileSync(new URL('./test-files.txt', import.meta.url), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
if (!files.length) throw new Error('测试清单为空')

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
const runnerArgs = ['--test', '--test-reporter=spec']
if (jobs !== null) runnerArgs.push(`--test-concurrency=${jobs}`)
runnerArgs.push(...files)

console.log(`运行 ${files.length} 个测试文件（Node 内置测试运行器，并发 ${effectiveJobs}）`)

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
