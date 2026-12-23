/**
 * 唤醒词注册表（src/wake-registry.ts）行为测试。
 * 运行：node --test test/wake-registry.test.mjs（scripts/run-tests.mjs 自动发现）。
 *
 * 覆盖：Agent 注册（独占解绑、群发追加）、用户优先（类型/绑定/持久化恢复）、
 * 用户新增/修改/改名/删除、非法名与 token 校验码透传、会话校验、默认目标与空目标、
 * 写串行与 save 失败回滚、变更通知、上限与加载规范化。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAKE_ERROR_CODES, WAKE_LIMITS, createWakeRegistry } from '../src/wake-registry.ts'

const allowAll = () => ({ ok: true })
const cloneEntry = (entry) => ({ ...entry, sessions: [...entry.sessions] })
const cloneEntries = (entries) => entries.map(cloneEntry)

const makeEntry = (name, type, sessions, typeSource = 'agent', bindingSource = 'agent') => ({
  name,
  type,
  sessions: [...sessions],
  typeSource,
  bindingSource,
})

const silent = () => new Promise((resolve) => setImmediate(resolve))

function memoryStore(initial = []) {
  let saved = cloneEntries(initial)
  const saves = []
  return {
    load: () => cloneEntries(saved),
    save: async (entries) => {
      saves.push(cloneEntries(entries))
      saved = cloneEntries(entries)
    },
    read: () => cloneEntries(saved),
    saves,
  }
}

function makeRegistry(options = {}) {
  const {
    initial = [],
    validateName = allowAll,
    store = memoryStore(initial),
    sessionsExist,
    initialDefaultTarget,
    saveDefaultTarget,
    onChange,
  } = options
  const registry = createWakeRegistry({
    validateName,
    load: () => store.load(),
    save: (entries) => store.save(entries),
    sessionsExist,
    initialDefaultTarget,
    saveDefaultTarget,
  })
  if (onChange) registry.onChange(onChange)
  return { registry, store }
}

const expectError = (result, code, extra = {}) => {
  assert.equal(result.ok, false, `expected failure ${code}, got ok`)
  assert.equal(result.code, code)
  for (const [key, value] of Object.entries(extra)) assert.deepEqual(result[key], value)
}

// ---------------------------------------------------------------------------
// Agent 注册：创建、独占、群发
// ---------------------------------------------------------------------------

test('Agent 注册：新建条目为 agent 来源，名字/会话 trim，触发保存与变更通知', async () => {
  const changes = []
  const { registry, store } = makeRegistry({ onChange: (entries, change) => changes.push({ entries, change }) })
  const validated = []
  const { registry: tracked } = makeRegistry({
    validateName: (name) => {
      validated.push(name)
      return { ok: true }
    },
  })

  const created = await registry.registerByAgent('  A  ', 'exclusive', '  s1  ')
  assert.equal(created.ok, true)
  assert.equal(created.name, 'A')
  assert.equal(created.created, true)
  assert.equal(created.changed, true)
  assert.equal(created.kwsChanged, true)
  assert.equal(created.type, 'exclusive')
  assert.deepEqual(created.sessions, ['s1'])
  assert.equal(created.typeOverridden, false)
  assert.equal(created.bindingOverridden, false)
  assert.equal(created.overridden, false)
  assert.deepEqual(created.entry, makeEntry('A', 'exclusive', ['s1']))

  assert.equal(store.saves.length, 1)
  assert.deepEqual(store.read(), [makeEntry('A', 'exclusive', ['s1'])])
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].entries, [makeEntry('A', 'exclusive', ['s1'])])
  assert.deepEqual(changes[0].change, { action: 'register', name: 'A', created: true, kwsChanged: true })

  const second = await registry.registerByAgent('B', 'group', 's2')
  assert.equal(second.ok, true)
  assert.deepEqual(second.entry, makeEntry('B', 'group', ['s2']))
  assert.deepEqual(registry.list(), [makeEntry('A', 'exclusive', ['s1']), makeEntry('B', 'group', ['s2'])])

  // token 校验收到 trim 后的名字
  await tracked.registerByAgent(' C ', 'exclusive', 's3')
  assert.deepEqual(validated, ['C'])

  // list/entry 是深拷贝：外部修改不影响内部状态
  const listed = registry.list()
  listed[0].name = 'HACK'
  listed[0].sessions.push('s9')
  assert.deepEqual(registry.list()[0], makeEntry('A', 'exclusive', ['s1']))
})

test('独占解绑：另一个会话注册同名时替换旧会话；同会话重复注册幂等', async () => {
  const changes = []
  const { registry, store } = makeRegistry({ onChange: (entries, change) => changes.push(change) })

  await registry.registerByAgent('A', 'exclusive', 's1')
  const second = await registry.registerByAgent('A', 'exclusive', 's2')
  assert.equal(second.ok, true)
  assert.equal(second.created, false)
  assert.equal(second.changed, true)
  assert.equal(second.kwsChanged, false)
  assert.deepEqual(second.sessions, ['s2'])
  assert.deepEqual(second.entry, makeEntry('A', 'exclusive', ['s2']))
  assert.deepEqual(registry.resolveWake('A'), { ok: true, name: 'A', type: 'exclusive', sessions: ['s2'] })
  assert.equal(store.saves.length, 2)
  assert.deepEqual(store.read(), [makeEntry('A', 'exclusive', ['s2'])])
  assert.equal(changes.length, 2)
  assert.deepEqual(changes[1], { action: 'register', name: 'A', created: false, kwsChanged: false })

  // 同一会话重复注册：无变化，不写盘、不通知
  const same = await registry.registerByAgent('A', 'exclusive', 's2')
  assert.equal(same.ok, true)
  assert.equal(same.changed, false)
  assert.equal(same.kwsChanged, false)
  assert.equal(store.saves.length, 2)
  assert.equal(changes.length, 2)
})

test('群发追加：group 累加绑定会话，重复注册同一会话不变化', async () => {
  const { registry, store } = makeRegistry()
  await registry.registerByAgent('A', 'group', 's1')
  const second = await registry.registerByAgent('A', 'group', 's2')
  assert.equal(second.ok, true)
  assert.equal(second.changed, true)
  assert.equal(second.type, 'group')
  assert.deepEqual(second.sessions, ['s1', 's2'])

  // 已在绑定内：幂等
  const again = await registry.registerByAgent('A', 'group', 's1')
  assert.equal(again.ok, true)
  assert.equal(again.changed, false)
  assert.equal(store.saves.length, 2)

  const third = await registry.registerByAgent('A', 'group', 's3')
  assert.deepEqual(third.sessions, ['s1', 's2', 's3'])
  assert.deepEqual(registry.resolveWake('A'), { ok: true, name: 'A', type: 'group', sessions: ['s1', 's2', 's3'] })
})

// ---------------------------------------------------------------------------
// 用户优先
// ---------------------------------------------------------------------------

test('用户类型优先：Agent 不改用户设置的类型，但按 effective type 更新绑定', async () => {
  const { registry, store } = makeRegistry()
  await registry.registerByAgent('A', 'exclusive', 's1')
  const userType = await registry.updateByUser({ name: 'A', type: 'group' })
  assert.equal(userType.ok, true)
  assert.equal(userType.entry.type, 'group')
  assert.equal(userType.entry.typeSource, 'user')
  assert.equal(userType.entry.bindingSource, 'agent', '未提交 sessions 时不改 bindingSource')
  assert.deepEqual(userType.entry.sessions, ['s1'])

  // Agent 请求 exclusive：类型保留用户 group；绑定仍是 agent 来源 → 按 effective type(group) 追加 s2
  const agent = await registry.registerByAgent('A', 'exclusive', 's2')
  assert.equal(agent.ok, true)
  assert.equal(agent.type, 'group')
  assert.deepEqual(agent.sessions, ['s1', 's2'])
  assert.equal(agent.typeOverridden, true)
  assert.equal(agent.bindingOverridden, false)
  assert.equal(agent.overridden, true)
  assert.equal(agent.changed, true)
  assert.equal(agent.entry.typeSource, 'user')
  assert.equal(agent.entry.bindingSource, 'agent')

  // 再次从 s1 注册：绑定已含 s1，无变化；typeOverridden 仍表示用户控制类型
  const savesBefore = store.saves.length
  const noop = await registry.registerByAgent('A', 'exclusive', 's1')
  assert.equal(noop.ok, true)
  assert.equal(noop.changed, false)
  assert.equal(noop.typeOverridden, true)
  assert.equal(noop.bindingOverridden, false)
  assert.equal(store.saves.length, savesBefore)
})

test('用户绑定优先：Agent 不改用户设置的绑定（exclusive 不替换、group 不追加）', async () => {
  const { registry, store } = makeRegistry()

  // 独占 + 用户绑定 s2：Agent 从 s3 注册 exclusive → 绑定保留 s2
  await registry.registerByAgent('A', 'exclusive', 's1')
  await registry.updateByUser({ name: 'A', sessions: ['s2'] })
  const exclusive = await registry.registerByAgent('A', 'exclusive', 's3')
  assert.equal(exclusive.ok, true)
  assert.equal(exclusive.type, 'exclusive')
  assert.deepEqual(exclusive.sessions, ['s2'])
  assert.equal(exclusive.typeOverridden, false)
  assert.equal(exclusive.bindingOverridden, true)
  assert.equal(exclusive.overridden, true)
  assert.equal(exclusive.changed, false, '类型与绑定都未变化')
  assert.equal(store.saves.length, 2)

  // 群发 + 用户绑定 s1：Agent 从 s2 注册 group → 绑定保留 s1
  await registry.registerByAgent('B', 'group', 's1')
  await registry.updateByUser({ name: 'B', sessions: ['s1'] })
  const group = await registry.registerByAgent('B', 'group', 's2')
  assert.equal(group.ok, true)
  assert.deepEqual(group.sessions, ['s1'])
  assert.equal(group.bindingOverridden, true)
  assert.equal(group.changed, false)

  // 用户新增的条目：类型与绑定都由用户控制，Agent 注册只读保留
  await registry.addByUser({ name: 'C', type: 'group', sessions: ['s1', 's2'] })
  const savesBefore = store.saves.length
  const userOwned = await registry.registerByAgent('C', 'exclusive', 's3')
  assert.equal(userOwned.ok, true)
  assert.equal(userOwned.type, 'group')
  assert.deepEqual(userOwned.sessions, ['s1', 's2'])
  assert.equal(userOwned.typeOverridden, true)
  assert.equal(userOwned.bindingOverridden, true)
  assert.equal(userOwned.overridden, true)
  assert.equal(userOwned.changed, false)
  assert.equal(store.saves.length, savesBefore)
})

test('独占不变式：用户多会话绑定与 Agent 改 exclusive 冲突时拒绝且不改状态', async () => {
  const { registry, store } = makeRegistry()
  await registry.registerByAgent('A', 'group', 's1')
  await registry.registerByAgent('A', 'group', 's2')
  await registry.updateByUser({ name: 'A', sessions: ['s1', 's2'] })
  assert.equal(registry.list()[0].bindingSource, 'user')
  const savesBefore = store.saves.length
  const changes = []
  registry.onChange((_, change) => changes.push(change))

  const conflict = await registry.registerByAgent('A', 'exclusive', 's3')
  expectError(conflict, WAKE_ERROR_CODES.sessionsConflict, { name: 'A' })
  assert.equal(store.saves.length, savesBefore)
  assert.equal(changes.length, 0)
  assert.deepEqual(registry.list(), [makeEntry('A', 'group', ['s1', 's2'], 'agent', 'user')])
  assert.deepEqual(registry.resolveWake('A'), { ok: true, name: 'A', type: 'group', sessions: ['s1', 's2'] })
})

// ---------------------------------------------------------------------------
// 用户新增
// ---------------------------------------------------------------------------

test('用户新增：来源置 user、sessions 去重/过滤空/trim、默认类型 exclusive', async () => {
  const changes = []
  const { registry, store } = makeRegistry({ onChange: (entries, change) => changes.push({ entries, change }) })
  const added = await registry.addByUser({
    name: ' A ',
    type: 'group',
    sessions: [' s1 ', '', 's1', '  ', 's2'],
  })
  assert.equal(added.ok, true)
  assert.equal(added.name, 'A')
  assert.equal(added.changed, true)
  assert.equal(added.kwsChanged, true)
  assert.deepEqual(added.entry, makeEntry('A', 'group', ['s1', 's2'], 'user', 'user'))
  assert.deepEqual(store.read(), [makeEntry('A', 'group', ['s1', 's2'], 'user', 'user')])
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].change, { action: 'add', name: 'A', kwsChanged: true })

  // 缺省 type → exclusive；缺省 sessions → 未绑定，且绑定来源留给 Agent（用户未指定绑定）
  const unbound = await registry.addByUser({ name: 'B' })
  assert.equal(unbound.ok, true)
  assert.deepEqual(unbound.entry, makeEntry('B', 'exclusive', [], 'user', 'agent'))
  assert.equal(registry.resolveWake('B').ok, false)
  assert.equal(registry.resolveWake('B').code, WAKE_ERROR_CODES.notBound)

  // 独占只允许一个会话
  const one = await registry.addByUser({ name: 'C', type: 'exclusive', sessions: ['s1', 's1', ''] })
  assert.equal(one.ok, true)
  assert.deepEqual(one.entry.sessions, ['s1'])
})

test('用户新增拒绝：非法名、token 校验码透传、非法类型、非法 sessions、重复名', async () => {
  const { registry, store } = makeRegistry({
    validateName: (name) => (name === 'BAD' ? { ok: false, code: 'kws_token_oov' } : { ok: true }),
  })
  const changes = []
  registry.onChange((_, change) => changes.push(change))

  expectError(await registry.addByUser({ name: '' }), WAKE_ERROR_CODES.nameInvalid, { reason: 'empty' })
  expectError(await registry.addByUser({ name: '   ' }), WAKE_ERROR_CODES.nameInvalid, { reason: 'empty' })
  expectError(await registry.addByUser({ name: 42 }), WAKE_ERROR_CODES.nameInvalid, { reason: 'not_string' })
  expectError(await registry.addByUser({ name: 'x'.repeat(WAKE_LIMITS.maxNameLength + 1) }), WAKE_ERROR_CODES.nameInvalid, {
    reason: 'too_long',
  })
  expectError(await registry.addByUser({ name: 'BAD' }), 'kws_token_oov')
  expectError(await registry.addByUser({ name: 'T', type: 'weird' }), WAKE_ERROR_CODES.typeInvalid)
  expectError(await registry.addByUser({ name: 'T', sessions: 's1' }), WAKE_ERROR_CODES.sessionsInvalid, {
    reason: 'not_array',
  })
  expectError(await registry.addByUser({ name: 'T', sessions: ['s1', 7] }), WAKE_ERROR_CODES.sessionsInvalid, {
    reason: 'not_string',
  })
  expectError(await registry.addByUser({ name: 'T', sessions: ['x'.repeat(WAKE_LIMITS.maxSessionIdLength + 1)] }), WAKE_ERROR_CODES.sessionsInvalid, {
    reason: 'too_long',
  })
  expectError(
    await registry.addByUser({ name: 'T', sessions: Array.from({ length: WAKE_LIMITS.maxSessions + 1 }, (_, i) => `s${i}`) }),
    WAKE_ERROR_CODES.sessionsInvalid,
    { reason: 'too_many' },
  )
  expectError(await registry.addByUser({ name: 'T', type: 'exclusive', sessions: ['s1', 's2'] }), WAKE_ERROR_CODES.sessionsConflict)
  assert.equal(store.saves.length, 0)
  assert.equal(changes.length, 0)

  // 正常新增后重复新增 → wake_name_exists（不覆盖用户条目）
  assert.equal((await registry.addByUser({ name: 'A' })).ok, true)
  expectError(await registry.addByUser({ name: 'A' }), WAKE_ERROR_CODES.nameExists, { name: 'A' })
  assert.equal(store.saves.length, 1)
  assert.equal(changes.length, 1)
})

test('会话存在性校验：sessionsExist 拒绝绑定不存在的会话', async () => {
  const { registry, store } = makeRegistry({ sessionsExist: (id) => id !== 'ghost' })

  expectError(await registry.addByUser({ name: 'A', type: 'group', sessions: ['s1', 'ghost'] }), WAKE_ERROR_CODES.sessionUnknown, {
    sessions: ['ghost'],
  })
  assert.deepEqual(registry.list(), [])
  assert.equal(store.saves.length, 0)

  // 不存在的会话不阻塞其它合法目标
  assert.equal((await registry.addByUser({ name: 'A', type: 'group', sessions: ['s1'] })).ok, true)
  // Agent 注册的当前会话不存在 → 拒绝，且不创建条目
  expectError(await registry.registerByAgent('B', 'exclusive', 'ghost'), WAKE_ERROR_CODES.sessionUnknown, {
    sessions: ['ghost'],
  })
  assert.equal(registry.list().length, 1)
  assert.equal(store.saves.length, 1)
})

// ---------------------------------------------------------------------------
// 用户修改与改名
// ---------------------------------------------------------------------------

test('用户修改：只把显式提交的字段来源置 user，未提交字段保持原来源', async () => {
  const { registry, store } = makeRegistry()
  await registry.registerByAgent('A', 'group', 's1')

  // 只改 type：typeSource=user，bindingSource 仍为 agent
  const typeOnly = await registry.updateByUser({ name: 'A', type: 'exclusive' })
  assert.equal(typeOnly.ok, true)
  assert.equal(typeOnly.renamed, false)
  assert.equal(typeOnly.changed, true)
  assert.equal(typeOnly.kwsChanged, false)
  assert.equal(typeOnly.entry.type, 'exclusive')
  assert.equal(typeOnly.entry.typeSource, 'user')
  assert.equal(typeOnly.entry.bindingSource, 'agent')
  assert.deepEqual(typeOnly.entry.sessions, ['s1'])

  // 同时改 type 与 sessions：bindingSource=user；sessions 去重、过滤空、trim
  const both = await registry.updateByUser({ name: 'A', type: 'group', sessions: [' s2 ', 's3', 's2', ''] })
  assert.equal(both.ok, true)
  assert.equal(both.entry.bindingSource, 'user')
  assert.equal(both.entry.typeSource, 'user')
  assert.equal(both.entry.type, 'group')
  assert.deepEqual(both.entry.sessions, ['s2', 's3'])

  // 空修改：无变化、不写盘
  const savesBefore = store.saves.length
  const noop = await registry.updateByUser({ name: 'A' })
  assert.equal(noop.ok, true)
  assert.equal(noop.changed, false)
  assert.equal(noop.renamed, false)
  assert.equal(store.saves.length, savesBefore)

  // 非法类型/非法 sessions/独占多绑定/未知条目拒绝
  expectError(await registry.updateByUser({ name: 'A', type: 'weird' }), WAKE_ERROR_CODES.typeInvalid)
  expectError(await registry.updateByUser({ name: 'A', sessions: 's1' }), WAKE_ERROR_CODES.sessionsInvalid)
  expectError(await registry.updateByUser({ name: 'A', type: 'exclusive' }), WAKE_ERROR_CODES.sessionsConflict)
  expectError(await registry.updateByUser({ name: 'A', type: 'exclusive', sessions: ['s2', 's3'] }), WAKE_ERROR_CODES.sessionsConflict)
  expectError(await registry.updateByUser({ name: 'NOPE', type: 'group' }), WAKE_ERROR_CODES.unknown, { name: 'NOPE' })
  expectError(await registry.updateByUser({}), WAKE_ERROR_CODES.nameInvalid, { reason: 'missing' })
  // 仍保持原状态
  assert.deepEqual(registry.list(), [makeEntry('A', 'group', ['s2', 's3'], 'user', 'user')])
})

test('用户修改：sessionsExist 只校验显式提交的 sessions，历史遗留绑定不阻塞其它修改', async () => {
  const initial = [makeEntry('A', 'group', ['stale'], 'agent', 'user')]
  const { registry } = makeRegistry({ initial, sessionsExist: (id) => id === 'fresh' })

  // 只改 type：不重查历史绑定
  const typeOnly = await registry.updateByUser({ name: 'A', type: 'group' })
  assert.equal(typeOnly.ok, true)
  assert.equal(typeOnly.entry.typeSource, 'user')
  assert.deepEqual(typeOnly.entry.sessions, ['stale'])

  // 显式提交不存在的会话 → 拒绝且不改状态
  const before = registry.list()
  expectError(await registry.updateByUser({ name: 'A', sessions: ['fresh', 'ghost'] }), WAKE_ERROR_CODES.sessionUnknown, {
    sessions: ['ghost'],
  })
  assert.deepEqual(registry.list(), before)
  assert.equal((await registry.updateByUser({ name: 'A', sessions: ['fresh'] })).ok, true)
})

test('用户改名：重校验新名字、冲突拒绝、保持位置与来源', async () => {
  const validated = []
  const { registry, store } = makeRegistry({
    validateName: (name) => {
      validated.push(name)
      return name === 'BAD' ? { ok: false, code: 'kws_token_oov' } : { ok: true }
    },
  })
  const changes = []
  registry.onChange((_, change) => changes.push(change))

  await registry.registerByAgent('A', 'group', 's1')
  await registry.addByUser({ name: 'X', type: 'exclusive', sessions: ['s9'] })
  await registry.registerByAgent('C', 'exclusive', 's2')
  validated.length = 0

  const renamed = await registry.updateByUser({ originalName: 'A', name: 'B' })
  assert.equal(renamed.ok, true)
  assert.equal(renamed.name, 'B')
  assert.equal(renamed.previousName, 'A')
  assert.equal(renamed.renamed, true)
  assert.equal(renamed.kwsChanged, true)
  assert.equal(renamed.changed, true)
  assert.deepEqual(renamed.entry, makeEntry('B', 'group', ['s1'], 'agent', 'agent'))
  assert.deepEqual(registry.list().map((e) => e.name), ['B', 'X', 'C'], '改名保持原位置')
  assert.deepEqual(validated, ['B'], '查找名只做结构校验，新名字做 token 校验')
  assert.equal(store.saves.length, 4)
  assert.equal(changes.length, 4)
  assert.deepEqual(changes[3], { action: 'update', name: 'B', previousName: 'A', renamed: true, kwsChanged: true })

  // 改名到已存在的名字 → 冲突
  expectError(await registry.updateByUser({ originalName: 'B', name: 'C' }), WAKE_ERROR_CODES.nameExists, { name: 'C' })
  // 新名字 token 校验失败 → 透传校验码
  expectError(await registry.updateByUser({ originalName: 'B', name: 'BAD' }), 'kws_token_oov')
  // 查不到原名字
  expectError(await registry.updateByUser({ originalName: 'NOPE', name: 'Q' }), WAKE_ERROR_CODES.unknown, { name: 'NOPE' })
  // 名字不变：不算改名，不写盘
  const savesBefore = store.saves.length
  const same = await registry.updateByUser({ originalName: 'B', name: 'B' })
  assert.equal(same.ok, true)
  assert.equal(same.renamed, false)
  assert.equal(same.changed, false)
  assert.equal(store.saves.length, savesBefore)

  // 改名同时修改类型：typeSource 置 user；绑定保持 agent
  const combined = await registry.updateByUser({ originalName: 'B', name: 'D', type: 'exclusive' })
  assert.equal(combined.ok, true)
  assert.equal(combined.renamed, true)
  assert.equal(combined.entry.typeSource, 'user')
  assert.equal(combined.entry.bindingSource, 'agent')
  assert.deepEqual(combined.entry, makeEntry('D', 'exclusive', ['s1'], 'user', 'agent'))

  // originalName 为空串视为未提供：按 name 查找，仅修改字段
  const blankOriginal = await registry.updateByUser({ originalName: '', name: 'D', type: 'group' })
  assert.equal(blankOriginal.ok, true)
  assert.equal(blankOriginal.renamed, false)
  assert.equal(blankOriginal.entry.type, 'group')
  assert.equal(blankOriginal.entry.typeSource, 'user')
})

// ---------------------------------------------------------------------------
// 用户删除
// ---------------------------------------------------------------------------

test('用户删除：存在移除并通知；不存在报 wake_unknown；空名拒绝', async () => {
  const changes = []
  const { registry, store } = makeRegistry({ onChange: (_, change) => changes.push(change) })
  await registry.registerByAgent('A', 'exclusive', 's1')
  await registry.addByUser({ name: 'B', type: 'group', sessions: ['s1', 's2'] })

  const deleted = await registry.deleteByUser(' A ')
  assert.equal(deleted.ok, true)
  assert.equal(deleted.name, 'A')
  assert.equal(deleted.changed, true)
  assert.equal(deleted.kwsChanged, true)
  assert.deepEqual(deleted.entry, makeEntry('A', 'exclusive', ['s1']))
  assert.deepEqual(registry.list(), [makeEntry('B', 'group', ['s1', 's2'], 'user', 'user')])
  assert.equal(registry.resolveWake('A').code, WAKE_ERROR_CODES.unknown)
  assert.equal(store.saves.length, 3)
  assert.deepEqual(changes[2], { action: 'delete', name: 'A', kwsChanged: true })

  // 删除不存在的名字：明确报错，不写盘、不通知
  expectError(await registry.deleteByUser('A'), WAKE_ERROR_CODES.unknown, { name: 'A' })
  assert.equal(store.saves.length, 3)
  assert.equal(changes.length, 3)

  expectError(await registry.deleteByUser(''), WAKE_ERROR_CODES.nameInvalid, { reason: 'empty' })
  expectError(await registry.deleteByUser('   '), WAKE_ERROR_CODES.nameInvalid, { reason: 'empty' })
})

test('删除不重新做 token 校验：token 规则变化后旧名字仍可删除', async () => {
  const initial = [makeEntry('OLD', 'exclusive', ['s1'], 'user', 'user')]
  const validated = []
  const { registry, store } = makeRegistry({
    initial,
    validateName: (name) => {
      validated.push(name)
      return { ok: false, code: 'kws_token_oov' }
    },
  })
  const deleted = await registry.deleteByUser('OLD')
  assert.equal(deleted.ok, true)
  assert.deepEqual(validated, [])
  assert.deepEqual(registry.list(), [])
  assert.equal(store.saves.length, 1)
})

// ---------------------------------------------------------------------------
// 路由解析
// ---------------------------------------------------------------------------

test('resolveWake：未注册 wake_unknown、未绑定 wake_not_bound、正常返回绑定副本', async () => {
  const { registry } = makeRegistry()
  expectError(registry.resolveWake('A'), WAKE_ERROR_CODES.unknown, { name: 'A' })
  expectError(registry.resolveWake(''), WAKE_ERROR_CODES.unknown)

  await registry.addByUser({ name: 'UNBOUND' })
  expectError(registry.resolveWake('UNBOUND'), WAKE_ERROR_CODES.notBound, { name: 'UNBOUND' })

  await registry.addByUser({ name: 'G', type: 'group', sessions: ['s1', 's2'] })
  const resolved = registry.resolveWake('  G  ')
  assert.deepEqual(resolved, { ok: true, name: 'G', type: 'group', sessions: ['s1', 's2'] })
  resolved.sessions.push('s9')
  assert.deepEqual(registry.resolveWake('G').sessions, ['s1', 's2'], '返回值是副本')

  await registry.registerByAgent('E', 'exclusive', 's3')
  assert.deepEqual(registry.resolveWake('E'), { ok: true, name: 'E', type: 'exclusive', sessions: ['s3'] })
})

test('resolveDirect：current 优先，否则 default，空则 no_target', () => {
  const { registry } = makeRegistry({ initialDefaultTarget: ' def ' })
  assert.equal(registry.getDefaultTarget(), 'def')

  assert.deepEqual(registry.resolveDirect([' s1 ', '', 's1', 's2'], 'other'), {
    ok: true,
    targets: ['s1', 's2'],
    source: 'current',
  })
  assert.deepEqual(registry.resolveDirect([], 'other'), { ok: true, targets: ['other'], source: 'default' })
  assert.deepEqual(registry.resolveDirect(null, 'other'), { ok: true, targets: ['other'], source: 'default' })
  assert.deepEqual(registry.resolveDirect(['  '], undefined), { ok: true, targets: ['def'], source: 'default' })
  assert.deepEqual(registry.resolveDirect(undefined, undefined), { ok: true, targets: ['def'], source: 'default' })
  expectError(registry.resolveDirect([], ''), WAKE_ERROR_CODES.noTarget)
  expectError(registry.resolveDirect(['', ' '], null), WAKE_ERROR_CODES.noTarget)
  expectError(registry.resolveDirect(undefined, ''), WAKE_ERROR_CODES.noTarget)

  const empty = makeRegistry().registry
  expectError(empty.resolveDirect([], ''), WAKE_ERROR_CODES.noTarget)
  expectError(empty.resolveDirect(undefined), WAKE_ERROR_CODES.noTarget)
})

test('默认目标：设置/清除/幂等/持久化回调，失败时回滚', async () => {
  const calls = []
  const { registry, store } = makeRegistry({
    initialDefaultTarget: 'init',
    saveDefaultTarget: (id) => {
      calls.push(id)
    },
  })
  assert.equal(registry.getDefaultTarget(), 'init')

  const set = await registry.setDefaultTarget('  s1  ')
  assert.deepEqual(set, { ok: true, sessionId: 's1', changed: true })
  assert.equal(registry.getDefaultTarget(), 's1')
  assert.deepEqual(calls, ['s1'])
  assert.equal(store.saves.length, 0, '默认目标不写 wakeNames')

  const same = await registry.setDefaultTarget('s1')
  assert.deepEqual(same, { ok: true, sessionId: 's1', changed: false })
  assert.deepEqual(calls, ['s1'])

  const cleared = await registry.setDefaultTarget('')
  assert.deepEqual(cleared, { ok: true, sessionId: '', changed: true })
  assert.equal(registry.getDefaultTarget(), '')
  assert.deepEqual(calls, ['s1', ''])
  expectError(registry.resolveDirect(undefined), WAKE_ERROR_CODES.noTarget)

  expectError(await registry.setDefaultTarget(42), WAKE_ERROR_CODES.targetInvalid)
  expectError(await registry.setDefaultTarget(null), WAKE_ERROR_CODES.targetInvalid)

  // saveDefaultTarget 失败：不更新内存状态
  let failNext = true
  const { registry: failing } = makeRegistry({
    initialDefaultTarget: 'keep',
    saveDefaultTarget: () => {
      if (failNext) throw new Error('disk full')
    },
  })
  const failed = await failing.setDefaultTarget('s2')
  expectError(failed, WAKE_ERROR_CODES.persistFailed)
  assert.match(failed.message, /disk full/)
  assert.equal(failing.getDefaultTarget(), 'keep')
  failNext = false
  assert.equal((await failing.setDefaultTarget('s2')).ok, true)
  assert.equal(failing.getDefaultTarget(), 's2')
})

// ---------------------------------------------------------------------------
// 持久化、写串行与失败回滚
// ---------------------------------------------------------------------------

test('持久化重载：用户优先语义与绑定恢复；load 不重新校验 token', async () => {
  const store = memoryStore()
  const { registry: first } = makeRegistry({ store })
  await first.registerByAgent('A', 'exclusive', 's1')
  await first.updateByUser({ name: 'A', type: 'group' })
  await first.registerByAgent('A', 'group', 's2')
  await first.updateByUser({ name: 'A', sessions: ['s1', 's2'] })
  await first.addByUser({ name: 'B', type: 'group', sessions: ['s2', 's3'] })
  await first.registerByAgent('C', 'exclusive', 's4')
  const expected = first.list()

  const savedSnapshot = store.read()
  // 重新加载：即使 token 校验器现在拒绝所有名字，load 也不校验，状态完整恢复
  const { registry: reloaded } = makeRegistry({
    store: memoryStore(savedSnapshot),
    initialDefaultTarget: 's1',
    // 校验器只放行 A：load 不校验全部名字，重载后的 Agent 注册仍会校验
    validateName: (name) => (name === 'A' ? { ok: true } : { ok: false, code: 'kws_token_oov' }),
  })
  assert.deepEqual(reloaded.list(), expected)
  assert.deepEqual(reloaded.list(), [
    makeEntry('A', 'group', ['s1', 's2'], 'user', 'user'),
    makeEntry('B', 'group', ['s2', 's3'], 'user', 'user'),
    makeEntry('C', 'exclusive', ['s4'], 'agent', 'agent'),
  ])
  assert.deepEqual(reloaded.resolveWake('A'), { ok: true, name: 'A', type: 'group', sessions: ['s1', 's2'] })
  assert.equal(reloaded.getDefaultTarget(), 's1')

  // 重载后 Agent 再注册：用户优先仍然生效（类型/绑定/删除后的名字集合都恢复）
  const agent = await reloaded.registerByAgent('A', 'exclusive', 's5')
  assert.equal(agent.ok, true)
  assert.equal(agent.type, 'group')
  assert.deepEqual(agent.sessions, ['s1', 's2'])
  assert.equal(agent.typeOverridden, true)
  assert.equal(agent.bindingOverridden, true)
  assert.equal(agent.changed, false)
  assert.deepEqual(reloaded.list(), expected)
})

test('写操作串行：save 完成前不开始下一次写，最终状态按调用顺序', async () => {
  const pending = []
  const saves = []
  const registry = createWakeRegistry({
    validateName: allowAll,
    load: () => [],
    save: (entries) => {
      saves.push(cloneEntries(entries))
      return new Promise((resolve) => pending.push(resolve))
    },
  })
  const p1 = registry.addByUser({ name: 'A' })
  const p2 = registry.addByUser({ name: 'B' })
  await silent()
  assert.equal(saves.length, 1, '第一个 save 未完成时第二个不开始')
  assert.deepEqual(saves[0].map((e) => e.name), ['A'])

  assert.deepEqual(registry.list(), [], '第一个 save 未完成前内存状态不提交')

  pending.shift()()
  await silent()
  assert.equal(saves.length, 2)
  assert.deepEqual(saves[1].map((e) => e.name), ['A', 'B'])
  assert.deepEqual(registry.list().map((e) => e.name), ['A'], '第一个 save 成功后提交 A，B 仍待持久化')

  pending.shift()()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)
  assert.deepEqual(registry.list().map((e) => e.name), ['A', 'B'])
})

test('并发同名新增：串行判定，只成功一个', async () => {
  const store = memoryStore()
  const { registry } = makeRegistry({ store })
  const [r1, r2] = await Promise.all([registry.addByUser({ name: 'A' }), registry.addByUser({ name: 'A' })])
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, false)
  assert.equal(r2.code, WAKE_ERROR_CODES.nameExists)
  assert.equal(store.saves.length, 1)
  assert.deepEqual(registry.list().map((e) => e.name), ['A'])
})

test('save 失败：返回 persist_failed 且不提交内存/不通知；队列不被污染', async () => {
  let fail = true
  const saved = []
  const registry = createWakeRegistry({
    validateName: allowAll,
    load: () => [],
    save: (entries) => {
      if (fail) throw new Error('boom')
      saved.push(cloneEntries(entries))
    },
  })
  const changes = []
  registry.onChange((_, change) => changes.push(change))

  const failedAdd = await registry.addByUser({ name: 'A', type: 'group', sessions: ['s1'] })
  expectError(failedAdd, WAKE_ERROR_CODES.persistFailed)
  assert.match(failedAdd.message, /boom/)
  assert.deepEqual(registry.list(), [])
  assert.equal(registry.resolveWake('A').code, WAKE_ERROR_CODES.unknown)
  assert.equal(changes.length, 0)

  const failedRegister = await registry.registerByAgent('A', 'exclusive', 's1')
  expectError(failedRegister, WAKE_ERROR_CODES.persistFailed)
  assert.deepEqual(registry.list(), [])

  fail = false
  const okAdd = await registry.addByUser({ name: 'B', type: 'exclusive', sessions: ['s2'] })
  assert.equal(okAdd.ok, true)
  assert.deepEqual(registry.list(), [makeEntry('B', 'exclusive', ['s2'], 'user', 'user')])
  assert.equal(saved.length, 1)
  assert.equal(changes.length, 1)
})

// ---------------------------------------------------------------------------
// 变更通知
// ---------------------------------------------------------------------------

test('onChange：kwsChanged 标记名字集合变化、取消订阅、监听器隔离与快照保护', async () => {
  const events = []
  const { registry, store } = makeRegistry()
  const off1 = registry.onChange((entries, change) => {
    events.push({ who: 'one', entries, change })
    entries.push(makeEntry('HACK', 'exclusive', ['s1'])) // 改快照不影响内部
  })
  registry.onChange(() => {
    throw new Error('listener boom')
  })
  const off3 = registry.onChange((entries, change) => events.push({ who: 'three', entries, change }))

  await registry.registerByAgent('A', 'exclusive', 's1')
  assert.deepEqual(events.map((e) => e.who), ['one', 'three'])
  assert.deepEqual(events[0].change, { action: 'register', name: 'A', created: true, kwsChanged: true })
  assert.equal(events[0].entries.length, 2, '监听器改的是自己的快照')
  assert.equal(events[1].entries.length, 1, '其它监听器拿到独立快照')
  assert.deepEqual(registry.list(), [makeEntry('A', 'exclusive', ['s1'])])

  // 已有条目改绑定：kwsChanged=false
  await registry.registerByAgent('A', 'exclusive', 's2')
  assert.equal(events.at(-1).change.kwsChanged, false)
  assert.equal(events.at(-1).change.created, false)

  // 用户改类型：条目变化但名字不变 → kwsChanged=false
  events.length = 0
  await registry.updateByUser({ name: 'A', type: 'group' })
  assert.equal(events.at(-1).change.action, 'update')
  assert.equal(events.at(-1).change.kwsChanged, false)

  // 改名：kwsChanged=true，带 previousName
  events.length = 0
  await registry.updateByUser({ originalName: 'A', name: 'B' })
  assert.deepEqual(events.at(-1).change, {
    action: 'update',
    name: 'B',
    previousName: 'A',
    renamed: true,
    kwsChanged: true,
  })

  // 删除：kwsChanged=true
  events.length = 0
  await registry.deleteByUser('B')
  assert.deepEqual(events.at(-1).change, { action: 'delete', name: 'B', kwsChanged: true })

  // 取消订阅后不再收到
  events.length = 0
  off1()
  off3()
  await registry.addByUser({ name: 'C' })
  assert.equal(events.length, 0)
  assert.equal(store.saves.length, 6)

  assert.throws(() => registry.onChange('nope'), TypeError)
})

// ---------------------------------------------------------------------------
// 上限、加载规范化与构造校验
// ---------------------------------------------------------------------------

test('上限：最多 50 个名字；群发最多绑定 32 个会话', async () => {
  const { registry } = makeRegistry()
  for (let i = 0; i < WAKE_LIMITS.maxEntries; i += 1) {
    const added = await registry.addByUser({ name: `w${i}` })
    assert.equal(added.ok, true)
  }
  expectError(await registry.addByUser({ name: 'overflow' }), WAKE_ERROR_CODES.limitReached)
  expectError(await registry.registerByAgent('overflow', 'exclusive', 's1'), WAKE_ERROR_CODES.limitReached)
  // 已有名字仍可更新绑定
  const existing = await registry.registerByAgent('w0', 'group', 's1')
  assert.equal(existing.ok, true)

  const { registry: groupRegistry } = makeRegistry()
  for (let i = 0; i < WAKE_LIMITS.maxSessions; i += 1) {
    const bound = await groupRegistry.registerByAgent('G', 'group', `s${i}`)
    assert.equal(bound.ok, true)
  }
  assert.equal(groupRegistry.resolveWake('G').sessions.length, WAKE_LIMITS.maxSessions)
  expectError(
    await groupRegistry.registerByAgent('G', 'group', 's-overflow'),
    WAKE_ERROR_CODES.sessionsInvalid,
    { reason: 'too_many' },
  )
  // 已在绑定内的会话重复注册不触发上限、无变化
  const duplicate = await groupRegistry.registerByAgent('G', 'group', 's0')
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.changed, false)
  assert.equal(groupRegistry.resolveWake('G').sessions.length, WAKE_LIMITS.maxSessions)
})

test('加载规范化：坏条目丢弃、重复名去重、独占多绑定截断、缺失来源按 user', () => {
  const longName = 'x'.repeat(WAKE_LIMITS.maxNameLength + 1)
  const initial = [
    makeEntry('A', 'group', ['s1', 's2'], 'agent', 'agent'),
    makeEntry('A', 'exclusive', ['s9'], 'agent', 'agent'), // 重复名：保留先出现
    { name: '', type: 'group', sessions: ['s1'], typeSource: 'user', bindingSource: 'user' },
    { name: longName, type: 'group', sessions: ['s1'], typeSource: 'user', bindingSource: 'user' },
    null,
    'garbage',
    {
      name: ' Weird ',
      type: 'unknown',
      sessions: [' s1 ', '', 's1', 's2', 7, 'x'.repeat(WAKE_LIMITS.maxSessionIdLength + 1)],
      // 来源缺失
    },
    makeEntry('E', 'exclusive', ['s1', 's2'], 'agent', 'agent'), // 独占多绑定截断到第一个
    makeEntry('F', 'exclusive', ['s3'], 'agent', 'user'),
  ]
  const store = {
    saves: [],
    load: () => initial,
    save: async (entries) => {
      store.saves.push(entries)
    },
  }
  const { registry } = makeRegistry({ store, validateName: () => ({ ok: false, code: 'never-called' }) })

  assert.deepEqual(registry.list(), [
    makeEntry('A', 'group', ['s1', 's2'], 'agent', 'agent'),
    makeEntry('Weird', 'exclusive', ['s1'], 'user', 'user'),
    makeEntry('E', 'exclusive', ['s1'], 'agent', 'agent'),
    makeEntry('F', 'exclusive', ['s3'], 'agent', 'user'),
  ])
  assert.equal(store.saves.length, 0, 'load 不回写')

  // 非数组 load 结果按空列表处理
  const { registry: empty } = makeRegistryFromRaw('not-an-array')
  assert.deepEqual(empty.list(), [])
})

function makeRegistryFromRaw(raw) {
  return {
    registry: createWakeRegistry({
      validateName: allowAll,
      load: () => raw,
      save: () => {},
    }),
  }
}

test('构造校验：缺失依赖、异步 load、load 抛错、非法 initialDefaultTarget', () => {
  assert.throws(() => createWakeRegistry(), TypeError)
  assert.throws(() => createWakeRegistry({ load: () => [], save: () => {} }), /validateName/)
  assert.throws(() => createWakeRegistry({ validateName: allowAll, save: () => {} }), /load/)
  assert.throws(() => createWakeRegistry({ validateName: allowAll, load: () => [] }), /save/)
  assert.throws(
    () =>
      createWakeRegistry({
        validateName: allowAll,
        load: async () => [],
        save: () => {},
      }),
    /synchronous/,
  )
  assert.throws(
    () =>
      createWakeRegistry({
        validateName: allowAll,
        load: () => {
          throw new Error('settings unavailable')
        },
        save: () => {},
      }),
    /settings unavailable/,
  )

  const { registry } = makeRegistry({ initialDefaultTarget: 42 })
  assert.equal(registry.getDefaultTarget(), '')
})

test('validateName 异常返回码：空 code 兜底 wake_name_invalid，抛错兜底 validator_error', async () => {
  const { registry: emptyCode } = makeRegistry({ validateName: () => ({ ok: false, code: '' }) })
  expectError(await emptyCode.addByUser({ name: 'A' }), WAKE_ERROR_CODES.nameInvalid)

  const { registry: throwing } = makeRegistry({
    validateName: () => {
      throw new Error('token table missing')
    },
  })
  expectError(await throwing.addByUser({ name: 'A' }), WAKE_ERROR_CODES.nameInvalid, { reason: 'validator_error' })
  expectError(await throwing.registerByAgent('A', 'exclusive', 's1'), WAKE_ERROR_CODES.nameInvalid, {
    reason: 'validator_error',
  })
})

test('用户新增未选择绑定时 bindingSource=agent，Agent 同名注册可补绑；用户显式 [] 则保留空绑定', async () => {
  const { registry } = makeRegistry()
  const created = await registry.addByUser({ name: '小爱', type: 'exclusive' })
  assert.equal(created.ok, true)
  assert.equal(created.entry.bindingSource, 'agent', '未提交 sessions 视为未指定绑定')
  const bound = await registry.registerByAgent('小爱', 'exclusive', 's2')
  assert.equal(bound.ok, true)
  assert.deepEqual(bound.sessions, ['s2'])
  assert.equal(bound.bindingOverridden, false)

  const explicit = await registry.addByUser({ name: '小度', type: 'exclusive', sessions: [] })
  assert.equal(explicit.ok, true)
  assert.equal(explicit.entry.bindingSource, 'user')
  const kept = await registry.registerByAgent('小度', 'exclusive', 's3')
  assert.equal(kept.ok, true)
  assert.equal(kept.bindingOverridden, true)
  assert.deepEqual(kept.sessions, [])
})
