/**
 * Hotline 发送策略：把一条语音文本发到一个或多个目标会话。
 *
 * 依赖读取（不运行时 import 宿主包）：
 *  - 优先 `ctx.get('sessionController')`：`prompt({ requestId, sessionId, mode, content }, signal)`
 *    可恢复冷会话、按 requestId 幂等，宿主以 source `{ kind: 'user', rpcId: requestId }` 落库；
 *    `resolveAgent(sessionId)` 用于判断运行状态与取 live Agent（取消用）。
 *  - 没有可用 `sessionController.prompt` 时退回 `ctx.get('agents')`：`agents.get(id)` +
 *    手工构造 `UserMessage`（`id` 随机 UUID、`role: 'user'`、`source: { kind: 'user' }`）。
 *  - 测试可直接注入 `sessionController` / `agents` / `now` / `randomUUID`。
 *
 * `runningMessageMode` 映射（DSH 0.3 API，`agent.cancel` 的 cause 为 `{ kind: 'user' }`）：
 *  - `steer`：运行中 `agent.steer`，空闲 `agent.followup`；`sessionController` 路径用
 *    `mode: 'steer'`（运行中）或 `'queue'`（空闲/冷会话）。
 *  - `queue`：`agent.followup` / `sessionController.prompt` 的 `mode: 'queue'`。
 *  - `cancel`：运行中先 `agent.cancel({ kind: 'user' }, { keepInbox: true })`（与 DSH 自己的
 *    `sessionController.cancel` 一致，只中止当前回合，不清空排队中的其它消息），再用 `mode: 'queue'` /
 *    `agent.followup` 发新消息（取消后作为下一回合投递，不丢消息、不重复发送）。
 *
 * 投递语义：
 *  - 逐个会话串行发送；单会话失败/抛错不会中断其它会话（群发继续）。
 *  - 每个会话只尝试一次；`sessionController.prompt` 失败后不回退 `agents`（避免不确定
 *    结果下重复投递，错误如实报告）。
 *  - 空文本、空目标、非法 mode 在调用级拒绝（不接触任何服务）。
 *  - `signal` 传给 `sessionController.prompt`；已中止的信号不会再发起新会话发送，对应
 *    结果返回 `aborted`。
 */

import { randomUUID as cryptoRandomUUID } from 'node:crypto'

export type RunningMessageMode = 'steer' | 'queue' | 'cancel'

/** 文本内容块（DSH `PromptContentPart` / `ContentBlock` 的文本子集）。 */
export interface OutboundContentPart {
  type: 'text'
  text: string
}

/** 手工构造的 UserMessage（无 sessionController 时的回退路径）。 */
export interface OutboundUserMessage {
  id: string
  role: 'user'
  content: OutboundContentPart[]
  source: { kind: 'user' }
}

/** Agent 的最小面（来自 `ctx.get('agents').get(id)`）。 */
export interface OutboundAgent {
  id?: string
  /** DSH AgentStatus：`idle` | `running`；只有 `'running'` 视为运行中。 */
  status?: 'idle' | 'running' | string
  steer?(message: OutboundUserMessage): unknown
  followup?(message: OutboundUserMessage): unknown
  cancel?(cause: { kind: 'user' }, options?: { keepInbox?: boolean }): unknown
}

export interface OutboundAgents {
  get(sessionId: string): OutboundAgent | undefined
}

/** `sessionController.prompt` 的请求形状（DSH 0.3 `SessionPromptRequest` 子集）。 */
export interface SessionPromptRequest {
  requestId: string
  sessionId: string
  mode: 'steer' | 'queue'
  content: OutboundContentPart[]
}

export type ResolveAgentResult = { agent: OutboundAgent } | { error: unknown } | null | undefined

/** `sessionController` 的最小面（Host Session Remote controller）。 */
export interface OutboundSessionController {
  prompt(request: SessionPromptRequest, signal?: AbortSignal): Promise<unknown> | unknown
  resolveAgent?(sessionId: string): Promise<ResolveAgentResult> | ResolveAgentResult
  cancel?(request: { sessionId: string }): unknown
}

/** Cordis 上下文的最小读取面。 */
export interface OutboundContextLike {
  get?(name: string): unknown
}

export interface OutboundDeps {
  ctx?: OutboundContextLike | null
  /** 显式注入优先于 `ctx.get('sessionController')`；`null` 表示强制缺失。 */
  sessionController?: OutboundSessionController | null
  /** 显式注入优先于 `ctx.get('agents')`；`null` 表示强制缺失。 */
  agents?: OutboundAgents | null
  now?: () => number
  randomUUID?: () => string
}

/** 稳定错误码：调用级、传输级、会话级共用一套。 */
export const OUTBOUND_ERROR_CODES = Object.freeze({
  emptyText: 'empty_text',
  noTargets: 'no_targets',
  invalidMode: 'invalid_mode',
  noTransport: 'no_transport',
  aborted: 'aborted',
  sessionNotFound: 'session_not_found',
  agentBusy: 'agent_busy',
  writerHeld: 'writer_held',
  promptRejected: 'prompt_rejected',
  deliveryFailed: 'delivery_failed',
})

export type OutboundErrorCode =
  | 'empty_text'
  | 'no_targets'
  | 'invalid_mode'
  | 'no_transport'
  | 'aborted'
  | 'session_not_found'
  | 'agent_busy'
  | 'writer_held'
  | 'prompt_rejected'
  | 'delivery_failed'

export interface OutboundError {
  code: OutboundErrorCode
  message: string
  /** 原始错误码（如 DSH 的 `session/not-found`），便于诊断。 */
  detail?: string
}

export interface DeliverSessionResult {
  sessionId: string
  ok: boolean
  /** 实际使用的传输路径。 */
  via: 'sessionController' | 'agents' | 'none'
  /** `sessionController` 路径实际使用的 prompt mode。 */
  promptMode?: 'steer' | 'queue'
  /** `agents` 回退路径实际调用的 Agent 方法。 */
  agentMethod?: 'steer' | 'followup'
  /** `sessionController` 路径的幂等请求标识（每个会话每次投递一个新 UUID）。 */
  requestId?: string
  /** `agents` 回退路径手工构造的 UserMessage.id。 */
  messageId?: string
  /** `cancel` 模式是否调用过取消（Agent 路径或 sessionController.cancel）。 */
  cancelAttempted?: boolean
  /** 取消失败时的错误；消息仍会继续投递，`ok` 反映投递本身。 */
  cancelError?: OutboundError
  /** 投递失败时的稳定错误。 */
  error?: OutboundError
}

export interface DeliverResult {
  ok: boolean
  /** 仅调用级拒绝（空文本/空目标/非法 mode，未尝试任何会话）时给出。 */
  code?: 'empty_text' | 'no_targets' | 'invalid_mode'
  /** 本次投递的时间戳（注入的 `now()`）。 */
  at: number
  results: DeliverSessionResult[]
  delivered: number
  failed: number
}

export interface DeliverArgs {
  sessionIds: readonly string[]
  text: string
  /** 缺省按 `steer`。 */
  mode?: RunningMessageMode
  signal?: AbortSignal
}

export interface Outbound {
  deliver(args: DeliverArgs): Promise<DeliverResult>
  /** 兼容位置参数形式：`deliver(sessionIds, text, mode, signal)`。 */
  deliver(
    sessionIds: readonly string[],
    text: string,
    mode?: RunningMessageMode,
    signal?: AbortSignal,
  ): Promise<DeliverResult>
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

const abortedError = (message = 'delivery aborted'): OutboundError => ({ code: 'aborted', message })

const DSH_ERROR_CODE_MAP: Record<string, OutboundErrorCode> = {
  'session/not-found': 'session_not_found',
  'session/agent-busy': 'agent_busy',
  'session/writer-held': 'writer_held',
  'prompt_rejected': 'prompt_rejected',
}

/** 把宿主错误归一到稳定错误码；未知错误落 `delivery_failed`，原始 code 保留在 detail。 */
function mapError(error: unknown, signal?: AbortSignal): OutboundError {
  if (signal?.aborted) return abortedError()
  if (error && typeof error === 'object') {
    const rec = error as { name?: unknown; code?: unknown; message?: unknown }
    const name = typeof rec.name === 'string' ? rec.name : ''
    const rawCode = typeof rec.code === 'string' && rec.code ? rec.code : undefined
    const message = typeof rec.message === 'string' && rec.message ? rec.message : 'delivery failed'
    if (name === 'AbortError' || rawCode === 'ABORT_ERR' || rawCode === 'aborted') return abortedError(message)
    const mapped = rawCode !== undefined ? DSH_ERROR_CODE_MAP[rawCode] : undefined
    return {
      code: mapped ?? 'delivery_failed',
      message,
      ...(rawCode !== undefined ? { detail: rawCode } : {}),
    }
  }
  if (typeof error === 'string' && error) return { code: 'delivery_failed', message: error }
  return { code: 'delivery_failed', message: 'delivery failed' }
}

const normalizeTargets = (raw: unknown): string[] => {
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

/**
 * 读取 `sessionController.prompt` 的返回值：`{ accepted: true }` 或 `{ ok: true, ... }` 视为成功；
 * 显式 `{ ok: false }` / `{ accepted: false }` / `{ ok: false, error }` 视为拒绝。
 * 其它 resolved 形状按成功处理（宿主契约用抛错表示失败；宁可不错判成功导致重复投递）。
 */
function rejectionOf(result: unknown): OutboundError | undefined {
  if (!result || typeof result !== 'object') return undefined
  let rec = result as Record<string, unknown>
  if (rec.ok === false) {
    return rec.error !== undefined
      ? mapError(rec.error)
      : { code: 'prompt_rejected', message: 'prompt was rejected' }
  }
  if (rec.ok === true && rec.value !== undefined) {
    if (rec.value && typeof rec.value === 'object') rec = rec.value as Record<string, unknown>
  }
  if (rec.accepted === false) {
    return rec.error !== undefined
      ? mapError(rec.error)
      : { code: 'prompt_rejected', message: 'prompt was not accepted' }
  }
  return undefined
}

interface ProbeResult {
  /** 是否运行中；`undefined` 表示既无 resolveAgent 也无 agents 可判断。 */
  running: boolean | undefined
  agent?: OutboundAgent
}

const isRunning = (agent: OutboundAgent | undefined): boolean => agent?.status === 'running'

/**
 * 判断目标会话的运行状态并拿到可取消的 live Agent（取消/steer 判定用）。
 * 优先 `sessionController.resolveAgent`（可恢复冷会话；返回 `{ error }` 时按未运行处理，
 * 由随后 `prompt` 自行恢复或报错）；没有时退回 `agents.get`（只覆盖 live Agent）。
 */
async function probeAgent(
  sessionController: OutboundSessionController,
  agents: OutboundAgents | undefined,
  sessionId: string,
): Promise<ProbeResult> {
  if (typeof sessionController.resolveAgent === 'function') {
    try {
      const resolved = await sessionController.resolveAgent(sessionId)
      if (resolved && typeof resolved === 'object' && 'agent' in resolved && resolved.agent) {
        const agent = resolved.agent as OutboundAgent
        return { running: isRunning(agent), agent }
      }
      return { running: false }
    } catch {
      return { running: false }
    }
  }
  if (agents && typeof agents.get === 'function') {
    try {
      const agent = agents.get(sessionId)
      return agent ? { running: isRunning(agent), agent } : { running: false }
    } catch {
      return { running: false }
    }
  }
  return { running: undefined }
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

const isRawContext = (value: unknown): value is OutboundContextLike =>
  Boolean(value) && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function'

export function createOutbound(options?: OutboundDeps | OutboundContextLike | null): Outbound {
  // 兼容 createOutbound(ctx) 与 createOutbound({ ctx, ... }) 两种调用；窄依赖直接传 { sessionController, agents }。
  const deps: OutboundDeps = isRawContext(options) ? { ctx: options } : (options ?? {})
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const randomUUID = typeof deps.randomUUID === 'function' ? deps.randomUUID : () => cryptoRandomUUID()

  const readService = (name: string): unknown => {
    const ctx = deps.ctx
    if (!ctx || typeof ctx !== 'object' || typeof ctx.get !== 'function') return undefined
    try {
      return ctx.get(name)
    } catch {
      return undefined
    }
  }

  const resolveTransport = (): { sessionController?: OutboundSessionController; agents?: OutboundAgents } => {
    const rawSessionController = deps.sessionController !== undefined ? deps.sessionController : readService('sessionController')
    const rawAgents = deps.agents !== undefined ? deps.agents : readService('agents')
    const sessionController =
      rawSessionController &&
      typeof rawSessionController === 'object' &&
      typeof (rawSessionController as OutboundSessionController).prompt === 'function'
        ? (rawSessionController as OutboundSessionController)
        : undefined
    const agents =
      rawAgents && typeof rawAgents === 'object' && typeof (rawAgents as OutboundAgents).get === 'function'
        ? (rawAgents as OutboundAgents)
        : undefined
    return { sessionController, agents }
  }

  const deliverViaSessionController = async (
    args: { sessionId: string; text: string; mode: RunningMessageMode; signal?: AbortSignal },
    sessionController: OutboundSessionController,
    agents: OutboundAgents | undefined,
  ): Promise<DeliverSessionResult> => {
    const { sessionId, text, mode, signal } = args
    if (signal?.aborted) return { sessionId, ok: false, via: 'none', error: abortedError() }

    let promptMode: 'steer' | 'queue'
    let cancelAttempted: boolean | undefined
    let cancelError: OutboundError | undefined

    if (mode === 'queue') {
      promptMode = 'queue'
    } else if (mode === 'steer') {
      // 运行中 steer；空闲/冷会话按 followup（queue）。
      const probe = await probeAgent(sessionController, agents, sessionId)
      promptMode = probe.running === true ? 'steer' : probe.running === false ? 'queue' : 'steer'
    } else {
      // cancel：先取消当前回合，再以 queue 投递新消息（取消后的新输入作为下一回合运行）。
      promptMode = 'queue'
      const probe = await probeAgent(sessionController, agents, sessionId)
      if (probe.running === true) {
        const agent = probe.agent
        if (agent && typeof agent.cancel === 'function') {
          cancelAttempted = true
          try {
            await agent.cancel({ kind: 'user' }, { keepInbox: true })
          } catch (error) {
            cancelError = mapError(error, signal)
          }
        } else if (typeof sessionController.cancel === 'function') {
          cancelAttempted = true
          try {
            await sessionController.cancel({ sessionId })
          } catch (error) {
            const mapped = mapError(error, signal)
            // 会话不在 live 状态时 cancel 报 not-found，无可取消的回合，忽略。
            if (mapped.code !== 'session_not_found') cancelError = mapped
          }
        } else {
          cancelError = { code: 'delivery_failed', message: 'agent.cancel is unavailable' }
        }
      } else if (probe.running === undefined && typeof sessionController.cancel === 'function') {
        // 无法判断运行状态：尽力取消当前回合；冷会话/不存在忽略，随后仍发消息。
        cancelAttempted = true
        try {
          await sessionController.cancel({ sessionId })
        } catch (error) {
          const mapped = mapError(error, signal)
          if (mapped.code !== 'session_not_found') cancelError = mapped
        }
      }
      // 取消失败不丢弃消息：继续投递，cancelError 随结果返回供调用方提示。
    }

    const cancelFields = {
      ...(cancelAttempted !== undefined ? { cancelAttempted } : {}),
      ...(cancelError !== undefined ? { cancelError } : {}),
    }
    if (signal?.aborted) {
      return { sessionId, ok: false, via: 'sessionController', promptMode, ...cancelFields, error: abortedError() }
    }

    const requestId = randomUUID()
    // DSH 0.3 `sessionController.prompt(request, signal)` 会立刻调用 `signal.throwIfAborted()`；
    // 不传 signal 时真实宿主会抛 TypeError，导致所有语音发送失败。缺省用永不中止的信号。
    const promptSignal = signal ?? new AbortController().signal
    try {
      const result = await sessionController.prompt(
        { requestId, sessionId, mode: promptMode, content: [{ type: 'text', text }] },
        promptSignal,
      )
      const rejection = rejectionOf(result)
      if (rejection) {
        return { sessionId, ok: false, via: 'sessionController', promptMode, requestId, ...cancelFields, error: rejection }
      }
      return { sessionId, ok: true, via: 'sessionController', promptMode, requestId, ...cancelFields }
    } catch (error) {
      return {
        sessionId,
        ok: false,
        via: 'sessionController',
        promptMode,
        requestId,
        ...cancelFields,
        error: mapError(error, signal),
      }
    }
  }

  const deliverViaAgents = async (
    args: { sessionId: string; text: string; mode: RunningMessageMode; signal?: AbortSignal },
    agents: OutboundAgents,
  ): Promise<DeliverSessionResult> => {
    const { sessionId, text, mode, signal } = args
    if (signal?.aborted) return { sessionId, ok: false, via: 'none', error: abortedError() }

    let agent: OutboundAgent | undefined
    try {
      agent = agents.get(sessionId)
    } catch (error) {
      return { sessionId, ok: false, via: 'agents', error: mapError(error, signal) }
    }
    if (!agent) {
      return {
        sessionId,
        ok: false,
        via: 'agents',
        error: { code: 'session_not_found', message: `no live agent for session "${sessionId}"` },
      }
    }

    const running = isRunning(agent)
    let cancelAttempted: boolean | undefined
    let cancelError: OutboundError | undefined
    if (mode === 'cancel' && running) {
      cancelAttempted = true
      if (typeof agent.cancel === 'function') {
        try {
          await agent.cancel({ kind: 'user' }, { keepInbox: true })
        } catch (error) {
          cancelError = mapError(error, signal)
        }
      } else {
        cancelError = { code: 'delivery_failed', message: 'agent.cancel is unavailable' }
      }
      // 取消失败不丢弃消息：继续投递，cancelError 随结果返回。
    }
    const cancelFields = {
      ...(cancelAttempted !== undefined ? { cancelAttempted } : {}),
      ...(cancelError !== undefined ? { cancelError } : {}),
    }
    if (signal?.aborted) {
      return { sessionId, ok: false, via: 'agents', ...cancelFields, error: abortedError() }
    }

    // 只有运行中的 steer 用 agent.steer；queue、cancel 与空闲 steer 都按 followup（下一回合）。
    const agentMethod: 'steer' | 'followup' = mode === 'steer' && running ? 'steer' : 'followup'
    const messageId = randomUUID()
    const message: OutboundUserMessage = {
      id: messageId,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    }
    try {
      if (agentMethod === 'steer') {
        if (typeof agent.steer !== 'function') {
          return {
            sessionId,
            ok: false,
            via: 'agents',
            agentMethod,
            messageId,
            ...cancelFields,
            error: { code: 'delivery_failed', message: 'agent.steer is unavailable' },
          }
        }
        await agent.steer(message)
      } else {
        if (typeof agent.followup !== 'function') {
          return {
            sessionId,
            ok: false,
            via: 'agents',
            agentMethod,
            messageId,
            ...cancelFields,
            error: { code: 'delivery_failed', message: 'agent.followup is unavailable' },
          }
        }
        await agent.followup(message)
      }
      return { sessionId, ok: true, via: 'agents', agentMethod, messageId, ...cancelFields }
    } catch (error) {
      return { sessionId, ok: false, via: 'agents', agentMethod, messageId, ...cancelFields, error: mapError(error, signal) }
    }
  }

  const deliverOne = async (
    args: { sessionId: string; text: string; mode: RunningMessageMode; signal?: AbortSignal },
    transport: { sessionController?: OutboundSessionController; agents?: OutboundAgents },
  ): Promise<DeliverSessionResult> => {
    const { sessionId, signal } = args
    if (signal?.aborted) return { sessionId, ok: false, via: 'none', error: abortedError() }
    if (transport.sessionController) {
      return deliverViaSessionController(args, transport.sessionController, transport.agents)
    }
    if (transport.agents) {
      return deliverViaAgents(args, transport.agents)
    }
    // 注意：不把 mode 写进错误；调用方看 results[].via === 'none'。
    return {
      sessionId,
      ok: false,
      via: 'none',
      error: { code: 'no_transport', message: 'neither sessionController nor agents service is available' },
    }
  }

  const deliver: Outbound['deliver'] = async (
    arg1: DeliverArgs | readonly string[],
    arg2?: string,
    arg3?: RunningMessageMode,
    arg4?: AbortSignal,
  ): Promise<DeliverResult> => {
    const at = now()
    const args: DeliverArgs = Array.isArray(arg1)
      ? { sessionIds: arg1, text: typeof arg2 === 'string' ? arg2 : '', mode: arg3, signal: arg4 }
      : ((arg1 ?? {}) as DeliverArgs)

    const rawMode = args.mode === undefined ? 'steer' : args.mode
    if (rawMode !== 'steer' && rawMode !== 'queue' && rawMode !== 'cancel') {
      return { ok: false, code: 'invalid_mode', at, results: [], delivered: 0, failed: 0 }
    }
    const mode: RunningMessageMode = rawMode

    const text = args.text
    if (typeof text !== 'string' || text.trim() === '') {
      return { ok: false, code: 'empty_text', at, results: [], delivered: 0, failed: 0 }
    }

    const targets = normalizeTargets(args.sessionIds)
    if (targets.length === 0) {
      return { ok: false, code: 'no_targets', at, results: [], delivered: 0, failed: 0 }
    }

    const signal = args.signal
    const transport = resolveTransport()
    const results: DeliverSessionResult[] = []
    for (const sessionId of targets) {
      if (signal?.aborted) {
        results.push({ sessionId, ok: false, via: 'none', error: abortedError() })
        continue
      }
      try {
        results.push(await deliverOne({ sessionId, text, mode, signal }, transport))
      } catch (error) {
        // 兜底：deliverOne 内部已收口错误；这里保证单会话的意外失败不中断群发。
        results.push({
          sessionId,
          ok: false,
          via: transport.sessionController ? 'sessionController' : transport.agents ? 'agents' : 'none',
          error: mapError(error, signal),
        })
      }
    }
    const delivered = results.filter((result) => result.ok).length
    const failed = results.length - delivered
    return { ok: failed === 0 && delivered > 0, at, results, delivered, failed }
  }

  return { deliver }
}
