/**
 * Hotline 唤醒词注册表与路由解析（纯逻辑模块，不依赖宿主包）。
 *
 * 设计要点：
 *  - 条目字段：`{ name, type, sessions, typeSource, bindingSource }`；`name` 就是
 *    唤醒词，`typeSource` / `bindingSource` 记录类型与绑定由谁决定，用户设置优先。
 *  - 依赖注入：
 *      `validateName(name)` 由调用方提供（wake-words 用 pinyin-pro + tokens.txt 校验），
 *      失败时返回的 `code` 原样透传；
 *      `load()` 同步读取已持久化条目（构造时只调用一次，不校验 token）；
 *      `save(entries)` 持久化（可异步；所有写操作串行执行，save 成功后才提交内存状态）；
 *      `sessionsExist(id)` 可选；提供时在写入绑定前检查会话是否存在，拒绝不存在的会话。
 *  - 写操作（register/add/update/delete/setDefaultTarget）返回 Promise，按调用顺序串行；
 *    读操作（list/resolveWake/resolveDirect/getDefaultTarget）同步读取已提交状态。
 *  - 变更通知 `onChange` 只在条目实际变化且持久化成功后触发（默认目标变更不触发，
 *    避免进入语音模式设置默认目标时白白重建 KWS 关键词）；`kwsChanged` 标出名字集合
 *    是否变化（新增、删除、改名），调用方据此决定是否重建 KWS 关键词。
 *  - 错误码：注册表自有错误码见 `WAKE_ERROR_CODES`；注入的 `validateName` 返回的
 *    code 视为稳定错误码并原样返回（结构非法才用 `wake_name_invalid`）。
 */

/** 绑定类型：独占一个会话，或群发到多个会话。 */
export type WakeNameType = 'exclusive' | 'group'

/** 字段来源：`user` 表示用户设置优先，Agent 注册不覆盖该字段。 */
export type WakeSource = 'user' | 'agent'

/** 一个唤醒词条目（与 settings-schema.ts 的 WakeNameEntry 结构一致）。 */
export interface WakeNameEntry {
  name: string
  type: WakeNameType
  sessions: string[]
  typeSource: WakeSource
  bindingSource: WakeSource
}

/** `validateName` 的返回；`code` 由调用方定义并原样透传。 */
export type WakeNameValidation = { ok: true } | { ok: false; code: string }

export interface WakeRegistryDeps {
  /** 唤醒词 token 校验（调用方提供）；失败时 `code` 原样作为操作错误码返回。 */
  validateName(name: string): WakeNameValidation
  /** 同步读取已持久化条目；构造时调用一次。返回 Promise 视为用法错误。 */
  load(): WakeNameEntry[]
  /** 持久化条目快照（可异步）；按写操作顺序串行调用，只在成功后才提交内存状态。 */
  save(entries: WakeNameEntry[]): void | Promise<void>
  /**
   * 可选：检查会话是否存在（可异步）。提供时，注册/新增/更新绑定会拒绝不存在的会话
   * （`wake_session_unknown`）。回调抛错按“存在”处理（辅助校验不阻断操作）。
   * 注意：若只检查 live 会话，冷会话会被判为不存在；调用方应保证这里返回的是
   * durable 存在性，否则不要注入该回调。
   */
  sessionsExist?(sessionId: string): boolean | Promise<boolean>
  /** 初始默认目标（来自 `defaultTargetSession` 设置）；缺省为空。 */
  initialDefaultTarget?: string
  /** 可选：持久化默认目标；成功后才更新内存状态。 */
  saveDefaultTarget?(sessionId: string): void | Promise<void>
}

/** 注册表自有错误码（稳定；注入校验器的 code 另行透传）。 */
export const WAKE_ERROR_CODES = Object.freeze({
  nameInvalid: 'wake_name_invalid',
  nameExists: 'wake_name_exists',
  unknown: 'wake_unknown',
  notBound: 'wake_not_bound',
  typeInvalid: 'wake_type_invalid',
  sessionsInvalid: 'wake_sessions_invalid',
  sessionsConflict: 'wake_sessions_conflict',
  sessionUnknown: 'wake_session_unknown',
  limitReached: 'wake_limit_reached',
  persistFailed: 'persist_failed',
  targetInvalid: 'target_invalid',
  noTarget: 'no_target',
})

/** 与 settings-schema 中 WakeNameEntrySchema 的上限保持一致。 */
export const WAKE_LIMITS = Object.freeze({
  maxNameLength: 24,
  maxEntries: 50,
  maxSessions: 32,
  maxSessionIdLength: 128,
})

/** 操作失败结果（`code` 稳定；注入校验器的 code 原样透传）。 */
export interface WakeError {
  ok: false
  code: string
  message: string
  /** 相关唤醒词名（`wake_unknown` / `wake_not_bound` / `wake_name_exists` 等）。 */
  name?: string
  /** 结构校验的细分原因：missing/not_string/empty/too_long/too_many/not_array/validator… */
  reason?: string
  /** `wake_session_unknown` 时列出缺失的会话。 */
  sessions?: string[]
}

export interface RegisterByAgentOk {
  ok: true
  name: string
  /** 操作后的完整条目快照。 */
  entry: WakeNameEntry
  /** 有效类型（可能因用户类型优先而保留原值）。 */
  type: WakeNameType
  /** 有效绑定（可能因用户绑定优先而保留原值）。 */
  sessions: string[]
  /** 是否新建条目。 */
  created: boolean
  /** 条目是否有实际变化（未变化时不写盘、不通知）。 */
  changed: boolean
  /** 名字集合是否变化（`registerByAgent` 仅新建时为 true）。 */
  kwsChanged: boolean
  /** 类型字段由用户设置控制（`typeSource==='user'`），本次 Agent 注册未改动该字段。 */
  typeOverridden: boolean
  /** 绑定字段由用户设置控制（`bindingSource==='user'`），本次 Agent 注册未改动该字段。 */
  bindingOverridden: boolean
  /** `typeOverridden || bindingOverridden`。 */
  overridden: boolean
}
export type RegisterByAgentResult = RegisterByAgentOk | WakeError

export interface AddByUserInput {
  name: string
  /** 缺省为 `exclusive`。 */
  type?: WakeNameType
  /** 缺省为空（未绑定）；自动去重、去空白、trim。 */
  sessions?: readonly string[]
}
export interface AddByUserOk {
  ok: true
  name: string
  entry: WakeNameEntry
  changed: true
  kwsChanged: true
}
export type AddByUserResult = AddByUserOk | WakeError

export interface UpdateByUserInput {
  /** 新名字；配合 `originalName` 时表示改名。缺省等于 `originalName`。 */
  name?: string
  type?: WakeNameType
  sessions?: readonly string[]
  /** 要修改的现有名字；缺省时按 `name` 查找（即不改名）。空白串视为未提供。 */
  originalName?: string
}
export interface UpdateByUserOk {
  ok: true
  /** 更新后的名字。 */
  name: string
  /** 更新前的名字（未改名时与 `name` 相同）。 */
  previousName: string
  renamed: boolean
  entry: WakeNameEntry
  changed: boolean
  /** 仅在改名时为 true。 */
  kwsChanged: boolean
}
export type UpdateByUserResult = UpdateByUserOk | WakeError

export interface DeleteByUserOk {
  ok: true
  name: string
  /** 被删除条目的快照。 */
  entry: WakeNameEntry
  changed: true
  kwsChanged: true
}
export type DeleteByUserResult = DeleteByUserOk | WakeError

export interface ResolveWakeOk {
  ok: true
  name: string
  type: WakeNameType
  sessions: string[]
}
export type ResolveWakeResult = ResolveWakeOk | WakeError

export interface ResolveDirectOk {
  ok: true
  targets: string[]
  source: 'current' | 'default'
}
export type ResolveDirectResult = ResolveDirectOk | WakeError

export interface SetDefaultTargetOk {
  ok: true
  sessionId: string
  changed: boolean
}
export type SetDefaultTargetResult = SetDefaultTargetOk | WakeError

export interface WakeRegistryChange {
  action: 'register' | 'add' | 'update' | 'delete'
  name: string
  /** 改名时的旧名字。 */
  previousName?: string
  created?: boolean
  renamed?: boolean
  /** 名字集合是否变化（新增、删除、改名）。 */
  kwsChanged: boolean
}

export type WakeRegistryListener = (entries: WakeNameEntry[], change: WakeRegistryChange) => void

export interface WakeRegistry {
  registerByAgent(name: string, type: WakeNameType, sessionId: string): Promise<RegisterByAgentResult>
  addByUser(input: AddByUserInput): Promise<AddByUserResult>
  updateByUser(input: UpdateByUserInput): Promise<UpdateByUserResult>
  deleteByUser(name: string): Promise<DeleteByUserResult>
  /** 按唤醒词查绑定；未注册返回 `wake_unknown`，无绑定返回 `wake_not_bound`。 */
  resolveWake(name: string): ResolveWakeResult
  /**
   * 直接说话（后续窗口/未命中唤醒词）的目标选择：
   * `currentTargets` 非空优先，否则用 `defaultTargetSession`（`undefined` 时用注册表内默认目标，
   * 显式 `''` 表示无默认），仍为空返回 `no_target`。
   */
  resolveDirect(
    currentTargets: readonly string[] | null | undefined,
    defaultTargetSession?: string | null,
  ): ResolveDirectResult
  setDefaultTarget(sessionId: string): Promise<SetDefaultTargetResult>
  getDefaultTarget(): string
  /** 返回条目深拷贝（按注册顺序）。 */
  list(): WakeNameEntry[]
  /** 订阅条目变更；返回取消订阅函数。默认目标变更不触发。 */
  onChange(listener: WakeRegistryListener): () => void
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

const cloneEntry = (entry: WakeNameEntry): WakeNameEntry => ({
  name: entry.name,
  type: entry.type,
  sessions: [...entry.sessions],
  typeSource: entry.typeSource,
  bindingSource: entry.bindingSource,
})

const cloneEntries = (entries: readonly WakeNameEntry[]): WakeNameEntry[] => entries.map(cloneEntry)

const sameEntry = (a: WakeNameEntry, b: WakeNameEntry): boolean =>
  a.name === b.name &&
  a.type === b.type &&
  a.typeSource === b.typeSource &&
  a.bindingSource === b.bindingSource &&
  a.sessions.length === b.sessions.length &&
  a.sessions.every((s, i) => s === b.sessions[i])

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const fail = (code: string, message: string, extra?: Omit<Partial<WakeError>, 'ok' | 'code' | 'message'>): WakeError => ({
  ok: false,
  code,
  message,
  ...extra,
})

type NameResult = { ok: true; name: string } | WakeError
type TypeResult = { ok: true; type: WakeNameType } | WakeError
type SessionsResult = { ok: true; sessions: string[] } | WakeError

/** 结构校验名字；不调用注入的 token 校验器。 */
function normalizeName(raw: unknown): NameResult {
  if (typeof raw !== 'string') {
    return fail(WAKE_ERROR_CODES.nameInvalid, 'wake name must be a string', { reason: raw === undefined ? 'missing' : 'not_string' })
  }
  const name = raw.trim()
  if (!name) return fail(WAKE_ERROR_CODES.nameInvalid, 'wake name must not be empty', { reason: 'empty' })
  if (name.length > WAKE_LIMITS.maxNameLength) {
    return fail(WAKE_ERROR_CODES.nameInvalid, `wake name must be at most ${WAKE_LIMITS.maxNameLength} characters`, {
      reason: 'too_long',
    })
  }
  return { ok: true, name }
}

function normalizeType(raw: unknown): TypeResult {
  if (raw === 'exclusive' || raw === 'group') return { ok: true, type: raw }
  return fail(WAKE_ERROR_CODES.typeInvalid, 'wake type must be "exclusive" or "group"')
}

/** 会话列表规范化：去空白、去重、trim、长度限制；独占类型最多一个会话。 */
function normalizeSessionList(raw: unknown, exclusive: boolean): SessionsResult {
  if (!Array.isArray(raw)) {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, 'sessions must be an array of session ids', { reason: 'not_array' })
  }
  const sessions: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      return fail(WAKE_ERROR_CODES.sessionsInvalid, 'session id must be a string', { reason: 'not_string' })
    }
    const id = item.trim()
    if (!id) continue // 过滤空串
    if (id.length > WAKE_LIMITS.maxSessionIdLength) {
      return fail(WAKE_ERROR_CODES.sessionsInvalid, `session id must be at most ${WAKE_LIMITS.maxSessionIdLength} characters`, {
        reason: 'too_long',
      })
    }
    if (!sessions.includes(id)) sessions.push(id)
  }
  if (sessions.length > WAKE_LIMITS.maxSessions) {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, `at most ${WAKE_LIMITS.maxSessions} sessions may be bound`, {
      reason: 'too_many',
    })
  }
  if (exclusive && sessions.length > 1) {
    return fail(WAKE_ERROR_CODES.sessionsConflict, 'an exclusive wake word may bind at most one session')
  }
  return { ok: true, sessions }
}

function normalizeSessionId(raw: unknown): { ok: true; sessionId: string } | WakeError {
  if (typeof raw !== 'string') {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, 'sessionId must be a string', { reason: raw === undefined ? 'missing' : 'not_string' })
  }
  const sessionId = raw.trim()
  if (!sessionId) return fail(WAKE_ERROR_CODES.sessionsInvalid, 'sessionId must not be empty', { reason: 'empty' })
  if (sessionId.length > WAKE_LIMITS.maxSessionIdLength) {
    return fail(WAKE_ERROR_CODES.sessionsInvalid, `sessionId must be at most ${WAKE_LIMITS.maxSessionIdLength} characters`, {
      reason: 'too_long',
    })
  }
  return { ok: true, sessionId }
}

/** 宽松规范化 load() 读到的条目：坏条目丢弃，不抛错、不改写持久化数据。 */
function sanitizeLoadedEntries(raw: unknown): WakeNameEntry[] {
  if (!Array.isArray(raw)) return []
  const entries: WakeNameEntry[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (entries.length >= WAKE_LIMITS.maxEntries) break
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    if (!name || name.length > WAKE_LIMITS.maxNameLength || seen.has(name)) continue
    const type: WakeNameType = rec.type === 'group' ? 'group' : 'exclusive'
    const sessions: string[] = []
    if (Array.isArray(rec.sessions)) {
      for (const candidate of rec.sessions) {
        if (typeof candidate !== 'string') continue
        const id = candidate.trim()
        if (!id || id.length > WAKE_LIMITS.maxSessionIdLength || sessions.includes(id)) continue
        sessions.push(id)
        if (sessions.length >= WAKE_LIMITS.maxSessions) break
      }
    }
    // 缺失或非法来源按 user 处理：宁可保护用户设置，也不让 Agent 覆盖未知来源。
    const typeSource: WakeSource = rec.typeSource === 'agent' ? 'agent' : 'user'
    const bindingSource: WakeSource = rec.bindingSource === 'agent' ? 'agent' : 'user'
    seen.add(name)
    entries.push({
      name,
      type,
      sessions: type === 'exclusive' ? sessions.slice(0, 1) : sessions,
      typeSource,
      bindingSource,
    })
  }
  return entries
}

/** 直接目标列表规范化：去空白、去重、trim；非数组视为空。 */
function normalizeTargetList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const targets: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || targets.includes(id)) continue
    targets.push(id)
  }
  return targets
}

const normalizeTarget = (raw: unknown): string => (typeof raw === 'string' ? raw.trim() : '')

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

export function createWakeRegistry(deps: WakeRegistryDeps): WakeRegistry {
  if (!deps || typeof deps !== 'object') throw new TypeError('createWakeRegistry: deps object is required')
  if (typeof deps.validateName !== 'function') throw new TypeError('createWakeRegistry: validateName must be a function')
  if (typeof deps.load !== 'function') throw new TypeError('createWakeRegistry: load must be a function')
  if (typeof deps.save !== 'function') throw new TypeError('createWakeRegistry: save must be a function')

  const loaded = deps.load()
  if (loaded && typeof (loaded as { then?: unknown }).then === 'function') {
    throw new TypeError('createWakeRegistry: load() must be synchronous; read and await settings before creating the registry')
  }
  let entries = sanitizeLoadedEntries(loaded)
  let defaultTarget = normalizeTarget(deps.initialDefaultTarget)
  const listeners = new Set<WakeRegistryListener>()

  // 写操作串行链：上一个 save 失败也不阻塞后续操作。
  let chain: Promise<void> = Promise.resolve()
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const findIndex = (name: string): number => entries.findIndex((entry) => entry.name === name)

  const persistEntries = async (nextEntries: WakeNameEntry[]): Promise<WakeError | undefined> => {
    try {
      await deps.save(cloneEntries(nextEntries))
      return undefined
    } catch (error) {
      return fail(WAKE_ERROR_CODES.persistFailed, `failed to persist wake words: ${errorMessage(error)}`)
    }
  }

  const emit = (change: WakeRegistryChange): void => {
    for (const listener of [...listeners]) {
      try {
        // 每个监听器拿到独立快照，互相隔离且改不到内部状态。
        listener(cloneEntries(entries), change)
      } catch {
        // 监听器错误不影响状态与其它监听器。
      }
    }
  }

  /** 注入的 token 校验；失败时原样透传 code。 */
  const checkKeyword = (raw: unknown): NameResult => {
    const base = normalizeName(raw)
    if (!base.ok) return base
    let validation: WakeNameValidation
    try {
      validation = deps.validateName(base.name)
    } catch {
      return fail(WAKE_ERROR_CODES.nameInvalid, 'wake name validation failed', { reason: 'validator_error' })
    }
    if (!validation || validation.ok !== true) {
      const code =
        validation && typeof validation === 'object' && typeof validation.code === 'string' && validation.code
          ? validation.code
          : WAKE_ERROR_CODES.nameInvalid
      return fail(code, 'wake name is not a valid keyword')
    }
    return base
  }

  /** 检查会话存在性；回调抛错按存在处理（辅助校验不阻断注册）。 */
  const missingSessions = async (sessions: readonly string[]): Promise<string[]> => {
    const check = deps.sessionsExist
    if (typeof check !== 'function' || sessions.length === 0) return []
    const missing: string[] = []
    for (const id of sessions) {
      let exists = true
      try {
        exists = Boolean(await check(id))
      } catch {
        exists = true
      }
      if (!exists) missing.push(id)
    }
    return missing
  }

  const sessionUnknown = (missing: readonly string[]): WakeError =>
    fail(WAKE_ERROR_CODES.sessionUnknown, 'bound session does not exist', { sessions: [...missing] })

  const registerByAgent: WakeRegistry['registerByAgent'] = async (nameRaw, typeRaw, sessionIdRaw) => {
    const nameRes = checkKeyword(nameRaw)
    if (!nameRes.ok) return nameRes
    const name = nameRes.name
    const typeRes = normalizeType(typeRaw)
    if (!typeRes.ok) return typeRes
    const requestedType = typeRes.type
    const sessionRes = normalizeSessionId(sessionIdRaw)
    if (!sessionRes.ok) return sessionRes
    const sessionId = sessionRes.sessionId

    return enqueue(async () => {
      const missing = await missingSessions([sessionId])
      if (missing.length > 0) return sessionUnknown(missing)

      const index = findIndex(name)
      if (index === -1) {
        if (entries.length >= WAKE_LIMITS.maxEntries) {
          return fail(WAKE_ERROR_CODES.limitReached, `at most ${WAKE_LIMITS.maxEntries} wake words may be registered`)
        }
        const next: WakeNameEntry = {
          name,
          type: requestedType,
          sessions: [sessionId],
          typeSource: 'agent',
          bindingSource: 'agent',
        }
        const nextEntries = [...entries, next]
        const saveError = await persistEntries(nextEntries)
        if (saveError) return saveError
        entries = nextEntries
        emit({ action: 'register', name, created: true, kwsChanged: true })
        return {
          ok: true,
          name,
          entry: cloneEntry(next),
          type: next.type,
          sessions: [...next.sessions],
          created: true,
          changed: true,
          kwsChanged: true,
          typeOverridden: false,
          bindingOverridden: false,
          overridden: false,
        }
      }

      const existing = entries[index]
      const typeOverridden = existing.typeSource === 'user'
      const bindingOverridden = existing.bindingSource === 'user'
      // 用户设置优先：只更新来源不是 user 的字段。
      const effectiveType: WakeNameType = typeOverridden ? existing.type : requestedType
      let effectiveSessions: string[]
      if (bindingOverridden) {
        effectiveSessions = [...existing.sessions]
      } else if (effectiveType === 'exclusive') {
        effectiveSessions = [sessionId]
      } else {
        effectiveSessions = [...existing.sessions]
        if (!effectiveSessions.includes(sessionId)) {
          if (effectiveSessions.length >= WAKE_LIMITS.maxSessions) {
            return fail(WAKE_ERROR_CODES.sessionsInvalid, `at most ${WAKE_LIMITS.maxSessions} sessions may be bound`, {
              reason: 'too_many',
            })
          }
          effectiveSessions.push(sessionId)
        }
      }
      // 用户绑定可能有多个会话；Agent 把类型改成 exclusive 时不能悄悄丢绑定，直接拒绝。
      if (effectiveType === 'exclusive' && effectiveSessions.length > 1) {
        return fail(
          WAKE_ERROR_CODES.sessionsConflict,
          `cannot make wake word "${name}" exclusive while user-bound sessions has ${effectiveSessions.length} sessions`,
          { name },
        )
      }

      const next: WakeNameEntry = {
        name,
        type: effectiveType,
        sessions: effectiveSessions,
        typeSource: existing.typeSource,
        bindingSource: existing.bindingSource,
      }
      const changed = !sameEntry(existing, next)
      if (changed) {
        const nextEntries = entries.map((entry, i) => (i === index ? next : entry))
        const saveError = await persistEntries(nextEntries)
        if (saveError) return saveError
        entries = nextEntries
        emit({ action: 'register', name, created: false, kwsChanged: false })
      }
      return {
        ok: true,
        name,
        entry: cloneEntry(next),
        type: next.type,
        sessions: [...next.sessions],
        created: false,
        changed,
        kwsChanged: false,
        typeOverridden,
        bindingOverridden,
        overridden: typeOverridden || bindingOverridden,
      }
    })
  }

  const addByUser: WakeRegistry['addByUser'] = async (input) => {
    if (!input || typeof input !== 'object') {
      return fail(WAKE_ERROR_CODES.nameInvalid, 'addByUser requires an input object', { reason: 'missing' })
    }
    const nameRes = checkKeyword(input.name)
    if (!nameRes.ok) return nameRes
    const name = nameRes.name
    const typeInput = input.type === undefined ? 'exclusive' : input.type
    const typeRes = normalizeType(typeInput)
    if (!typeRes.ok) return typeRes
    const type = typeRes.type
    const sessionsRes = normalizeSessionList(input.sessions === undefined ? [] : input.sessions, type === 'exclusive')
    if (!sessionsRes.ok) return sessionsRes
    const sessions = sessionsRes.sessions

    return enqueue(async () => {
      if (findIndex(name) !== -1) {
        return fail(WAKE_ERROR_CODES.nameExists, `wake word "${name}" already exists`, { name })
      }
      if (entries.length >= WAKE_LIMITS.maxEntries) {
        return fail(WAKE_ERROR_CODES.limitReached, `at most ${WAKE_LIMITS.maxEntries} wake words may be registered`)
      }
      const missing = await missingSessions(sessions)
      if (missing.length > 0) return sessionUnknown(missing)

      // 用户显式提交了绑定（含 []）→ bindingSource=user，Agent 注册不得覆盖；
      // 未提交 sessions（设置面板未选会话时不发送该字段）→ 视为用户未指定绑定，留给 Agent 首次注册绑定。
      const sessionsProvided = input.sessions !== undefined
      const next: WakeNameEntry = { name, type, sessions, typeSource: 'user', bindingSource: sessionsProvided ? 'user' : 'agent' }
      const nextEntries = [...entries, next]
      const saveError = await persistEntries(nextEntries)
      if (saveError) return saveError
      entries = nextEntries
      emit({ action: 'add', name, kwsChanged: true })
      return { ok: true, name, entry: cloneEntry(next), changed: true, kwsChanged: true }
    })
  }

  const updateByUser: WakeRegistry['updateByUser'] = async (input) => {
    if (!input || typeof input !== 'object') {
      return fail(WAKE_ERROR_CODES.nameInvalid, 'updateByUser requires an input object', { reason: 'missing' })
    }
    // originalName 为空白串时视为未提供（方便 HTTP 客户端默认传空字段）。
    const hasOriginal = input.originalName !== undefined && !(typeof input.originalName === 'string' && input.originalName.trim() === '')
    const lookupRaw = hasOriginal ? input.originalName : input.name
    if (lookupRaw === undefined) {
      return fail(WAKE_ERROR_CODES.nameInvalid, 'updateByUser requires name or originalName', { reason: 'missing' })
    }
    const lookupRes = normalizeName(lookupRaw)
    if (!lookupRes.ok) return lookupRes
    const lookupName = lookupRes.name
    // 改名时校验新名字；不改名时对当前名字重校验（token 规则可能变化）。
    const newNameRes = checkKeyword(input.name !== undefined ? input.name : lookupName)
    if (!newNameRes.ok) return newNameRes
    const newName = newNameRes.name

    let requestedType: WakeNameType | undefined
    if (input.type !== undefined) {
      const typeRes = normalizeType(input.type)
      if (!typeRes.ok) return typeRes
      requestedType = typeRes.type
    }
    let requestedSessions: string[] | undefined
    if (input.sessions !== undefined) {
      const sessionsRes = normalizeSessionList(input.sessions, requestedType === 'exclusive')
      if (!sessionsRes.ok) return sessionsRes
      requestedSessions = sessionsRes.sessions
    }

    return enqueue(async () => {
      const index = findIndex(lookupName)
      if (index === -1) {
        return fail(WAKE_ERROR_CODES.unknown, `wake word "${lookupName}" does not exist`, { name: lookupName })
      }
      const existing = entries[index]
      const renamed = newName !== lookupName
      if (renamed && findIndex(newName) !== -1) {
        return fail(WAKE_ERROR_CODES.nameExists, `wake word "${newName}" already exists`, { name: newName })
      }

      const nextType: WakeNameType = requestedType === undefined ? existing.type : requestedType
      const nextTypeSource: WakeSource = requestedType === undefined ? existing.typeSource : 'user'
      const nextSessions: string[] = requestedSessions === undefined ? [...existing.sessions] : [...requestedSessions]
      const nextBindingSource: WakeSource = requestedSessions === undefined ? existing.bindingSource : 'user'
      if (nextType === 'exclusive' && nextSessions.length > 1) {
        return fail(
          WAKE_ERROR_CODES.sessionsConflict,
          `an exclusive wake word may bind at most one session (${nextSessions.length} given)`,
          { name: newName },
        )
      }
      if (requestedSessions !== undefined) {
        // 只检查本次显式提交的会话，避免历史遗留绑定阻塞类型/改名等其它修改。
        const missing = await missingSessions(nextSessions)
        if (missing.length > 0) return sessionUnknown(missing)
      }

      const next: WakeNameEntry = {
        name: newName,
        type: nextType,
        sessions: nextSessions,
        typeSource: nextTypeSource,
        bindingSource: nextBindingSource,
      }
      const changed = !sameEntry(existing, next)
      if (changed) {
        const nextEntries = entries.map((entry, i) => (i === index ? next : entry))
        const saveError = await persistEntries(nextEntries)
        if (saveError) return saveError
        entries = nextEntries
        emit({
          action: 'update',
          name: newName,
          ...(renamed ? { previousName: lookupName } : {}),
          renamed,
          kwsChanged: renamed,
        })
      }
      return {
        ok: true,
        name: newName,
        previousName: lookupName,
        renamed,
        entry: cloneEntry(next),
        changed,
        kwsChanged: renamed,
      }
    })
  }

  const deleteByUser: WakeRegistry['deleteByUser'] = async (nameRaw) => {
    // 删除只做结构校验：token 规则变化后，用户仍应能删掉旧名字。
    const nameRes = normalizeName(nameRaw)
    if (!nameRes.ok) return nameRes
    const name = nameRes.name
    return enqueue(async () => {
      const index = findIndex(name)
      if (index === -1) {
        return fail(WAKE_ERROR_CODES.unknown, `wake word "${name}" does not exist`, { name })
      }
      const removed = entries[index]
      const nextEntries = entries.filter((_, i) => i !== index)
      const saveError = await persistEntries(nextEntries)
      if (saveError) return saveError
      entries = nextEntries
      emit({ action: 'delete', name, kwsChanged: true })
      return { ok: true, name, entry: cloneEntry(removed), changed: true, kwsChanged: true }
    })
  }

  const resolveWake: WakeRegistry['resolveWake'] = (nameRaw) => {
    const name = typeof nameRaw === 'string' ? nameRaw.trim() : ''
    const entry = entries.find((candidate) => candidate.name === name)
    if (!entry) {
      return fail(WAKE_ERROR_CODES.unknown, `wake word "${name}" is not registered`, { name })
    }
    if (entry.sessions.length === 0) {
      return fail(WAKE_ERROR_CODES.notBound, `wake word "${entry.name}" is not bound to any session`, { name: entry.name })
    }
    return { ok: true, name: entry.name, type: entry.type, sessions: [...entry.sessions] }
  }

  const resolveDirect: WakeRegistry['resolveDirect'] = (currentTargets, defaultTargetSession) => {
    const current = normalizeTargetList(currentTargets)
    if (current.length > 0) return { ok: true, targets: current, source: 'current' }
    const fallback = defaultTargetSession === undefined ? defaultTarget : normalizeTarget(defaultTargetSession)
    if (fallback) return { ok: true, targets: [fallback], source: 'default' }
    return fail(WAKE_ERROR_CODES.noTarget, 'no target session is available')
  }

  const setDefaultTarget: WakeRegistry['setDefaultTarget'] = async (sessionIdRaw) => {
    if (typeof sessionIdRaw !== 'string') {
      return fail(WAKE_ERROR_CODES.targetInvalid, 'default target must be a session id string')
    }
    const next = sessionIdRaw.trim()
    return enqueue(async () => {
      if (next === defaultTarget) return { ok: true, sessionId: next, changed: false }
      if (typeof deps.saveDefaultTarget === 'function') {
        try {
          await deps.saveDefaultTarget(next)
        } catch (error) {
          return fail(WAKE_ERROR_CODES.persistFailed, `failed to persist default target: ${errorMessage(error)}`)
        }
      }
      defaultTarget = next
      return { ok: true, sessionId: next, changed: true }
    })
  }

  const getDefaultTarget: WakeRegistry['getDefaultTarget'] = () => defaultTarget

  const list: WakeRegistry['list'] = () => cloneEntries(entries)

  const onChange: WakeRegistry['onChange'] = (listener) => {
    if (typeof listener !== 'function') throw new TypeError('onChange listener must be a function')
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    registerByAgent,
    addByUser,
    updateByUser,
    deleteByUser,
    resolveWake,
    resolveDirect,
    setDefaultTarget,
    getDefaultTarget,
    list,
    onChange,
  }
}
