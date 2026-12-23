// 验证真实编排脚本的选版、逐版深度及失败传播；子检查用记录调用的桩，避免下载宿主。
// v1 只支持 DSH 0.3.x：现行/全量矩阵为 0.3.0-rc.2、0.3.0-rc.4 与 0.3.0-rc.5；历史 0.1/0.2 证据归档在文档，不再运行。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fixture = mkdtempSync(join(tmpdir(), 'verify-dual-test-'))
try {
  mkdirSync(join(fixture, 'scripts'))
  copyFileSync(new URL('../scripts/verify-dual.sh', import.meta.url), join(fixture, 'scripts/verify-dual.sh'))
  writeFileSync(join(fixture, 'scripts/check-anchors.mjs'), `
import { appendFileSync } from 'node:fs'
appendFileSync('calls', 'anchors ' + process.argv.slice(2).join(' ') + '\\n')
if (process.env.FAIL_STAGE === 'anchors') process.exit(7)
`)
  for (const [file, stage] of [['typecheck-dual.sh', 'types'], ['smoke-runtime.sh', 'runtime']]) {
    writeFileSync(join(fixture, 'scripts', file), `#!/usr/bin/env bash
printf '%s %s hmr=%s\\n' '${stage}' "$*" "\${DSH_TEST_SKIP_HMR_WATCH:-0}" >> calls
if [ "\${FAIL_STAGE:-}" = '${stage}' ]; then exit 7; fi
`)
  }
  const run = (args = [], extraEnv = {}, expected = 0) => {
    writeFileSync(join(fixture, 'calls'), '')
    const result = spawnSync('bash', ['scripts/verify-dual.sh', ...args], {
      cwd: fixture, encoding: 'utf8', env: { ...process.env, DSH_TEST_SKIP_HMR_WATCH: '', HOTLINE_SMOKE_PORT: '3135', FAIL_STAGE: '', ...extraEnv },
    })
    assert.equal(result.status, expected, result.stdout + result.stderr)
    return { output: result.stdout.trim(), calls: readFileSync(join(fixture, 'calls'), 'utf8').trim().split('\n').filter(Boolean) }
  }
  const current = run(['--list']).output.split('\n')
  const full = run(['--list', '--full']).output.split('\n')
  assert.deepEqual(current, ['0.3.0-rc.2', '0.3.0-rc.4', '0.3.0-rc.5'])
  assert.deepEqual(full, ['0.3.0-rc.2', '0.3.0-rc.4', '0.3.0-rc.5'])
  const ci = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  assert.deepEqual(ci.match(/run: bash scripts\/typecheck-dual\.sh (.+)/)[1].split(' '), current)
  assert.equal(ci.match(/name: Typecheck matrix \((.+)\)/)[1], current.join(', '))
  assert.match(ci, /node-version: 24\.22\.3/)
  const anchorsSrc = readFileSync(new URL('../scripts/check-anchors.mjs', import.meta.url), 'utf8')
  const defaultTargetsMatch = anchorsSrc.match(/const DEFAULT_TARGETS = \[([\s\S]*?)\]/)
  assert.ok(defaultTargetsMatch, 'check-anchors.mjs 应声明 DEFAULT_TARGETS')
  const defaultTargets = [...defaultTargetsMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
  assert.deepEqual(defaultTargets, current, 'check-anchors.mjs 默认检查集必须与现行矩阵一致')
  const defaults = run()
  assert.equal(defaults.calls[0], 'anchors 0.3.0-rc.2 0.3.0-rc.4 0.3.0-rc.5')
  assert.equal(defaults.calls[1], 'types 0.3.0-rc.2 0.3.0-rc.4 0.3.0-rc.5 hmr=0')
  assert.equal(defaults.calls.length, 2, 'v1 默认跳过旧隔离核心冒烟')
  assert.match(defaults.output, /跳过旧隔离核心 runtime 冒烟/)
  // 显式 --legacy-runtime 才会跑旧冒烟（保留历史三层编排能力）
  const legacy = run(['--legacy-runtime'])
  assert.equal(legacy.calls.filter((c) => c.startsWith('runtime ')).length, 3)
  assert.match(legacy.calls[2], /dsh-0-3-0-rc-2.*3135 hmr=0$/)
  assert.match(legacy.calls[3], /dsh-0-3-0-rc-4.*3136 hmr=0$/)
  assert.match(legacy.calls[4], /dsh-0-3-0-rc-5.*3137 hmr=0$/)
  // 环境变量同样可显式启用旧冒烟
  assert.equal(run([], { HOTLINE_LEGACY_SMOKE: '1' }).calls.filter((c) => c.startsWith('runtime ')).length, 3)
  // 显式版本去重与自定义核心根目录仍生效（legacy 冒烟开启时）
  const historical = run(['--legacy-runtime', '0.3.0-rc.3', '0.3.0-rc.3'], { HOTLINE_CORE_ROOT: '/tmp/custom cores', HOTLINE_SMOKE_PORT: '4200' })
  assert.equal(historical.calls.length, 3, '显式版本去重，保留三层检查')
  assert.match(historical.calls[2], /^runtime \/tmp\/custom cores\/dsh-0-3-0-rc-3\/node_modules\/@deepseek-ai\/dsh\/lib\/bin\.js 4200 hmr=0$/)
  assert.equal(run(['--list', '0.9.0-rc.1']).output, '0.9.0-rc.1', '显式版本不能被固定列表挡住')
  run(['--full', '0.3.0-rc.2'], {}, 2)
  run(['--typo'], {}, 2)
  for (const [stage, calls] of [['anchors', 1], ['types', 2]]) {
    assert.equal(run([], { FAIL_STAGE: stage }, 7).calls.length, calls, '任一层失败须非零并停止后续层')
  }
  assert.equal(run(['--legacy-runtime'], { FAIL_STAGE: 'runtime' }, 7).calls.length, 3, 'legacy runtime 失败须非零并停止后续层')
  // 版本巡检只承诺 latest/next 在现行支持集内；历史 alpha/其他通道不阻断。
  const workflow = readFileSync(new URL('../../../.github/workflows/dsh-version-check.yml', import.meta.url), 'utf8')
  const shell = workflow.split('        run: |\n')[1].split('\n').map((line) => line.slice(10)).join('\n')
  const readOnly = shell.slice(0, shell.indexOf('KEYWORD=')) + '\nexit 1\n'
  const scriptsDir = join(fixture, 'plugin/dsh-hotline/scripts')
  mkdirSync(scriptsDir, { recursive: true })
  copyFileSync(join(fixture, 'scripts/verify-dual.sh'), join(scriptsDir, 'verify-dual.sh'))
  mkdirSync(join(fixture, 'bin'))
  writeFileSync(join(fixture, 'bin/npm'), `#!/usr/bin/env bash\nprintf '%s\\n' "$MATRIX_TAGS"\n`, { mode: 0o755 })
  for (const [tags, status] of [
    [{ alpha: '0.3.0-alpha.1', beta: '0.2.3-alpha.4', latest: '0.3.0-rc.4', next: '0.3.0-rc.5' }, 0],
    [{ latest: '0.3.0-rc.5', next: '0.3.0-rc.4' }, 0],
    [{ latest: '0.3.0-rc.6', next: '0.3.0-rc.5' }, 1],
    [{ latest: '0.3.0-rc.2', next: '0.2.3-alpha.4' }, 1],
  ]) {
    const result = spawnSync('bash', ['-c', readOnly], {
      cwd: fixture, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', PATH: join(fixture, 'bin') + ':' + process.env.PATH, MATRIX_TAGS: JSON.stringify(tags) },
    })
    assert.equal(result.status, status, result.stdout + result.stderr)
  }
  console.log('verify-dual：选版、CI 一致性、验证深度与失败传播通过')
} finally {
  rmSync(fixture, { recursive: true, force: true })
}
