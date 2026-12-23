/**
 * Hotline 提供给 Agent 的两个工具：`hotline_register` 与 `hotline_speak`。
 *
 * 不运行时 import 宿主 `@deepseek-ai/dsh-tools`：工具定义就是宿主约定的普通对象，
 * 由 index 在 `ctx.get('tools')` 可用时注册。参数在 execute 内再次校验（模型输入不可信）。
 */
import type { SpeakToolResult } from './speech-coordinator.ts'

export type WakeToolType = 'exclusive' | 'group'

export interface RegisterWakeResult {
  ok: boolean
  code?: string
  message?: string
  name?: string
  type?: WakeToolType
  sessions?: string[]
  created?: boolean
  overridden?: boolean
  kwsReady?: boolean
}

export interface HotlineToolDeps {
  registerWake: (name: string, type: WakeToolType, sessionId: string) => Promise<RegisterWakeResult>
  speak: (sessionId: string, text: string, signal?: AbortSignal) => Promise<SpeakToolResult>
  /** 只读诊断信息，附在工具成功结果后（例如 KWS 正在准备模型）。 */
  wakeRuntimeHint?: () => string | undefined
}

export interface ToolRunContextLike {
  agent?: { id?: unknown }
  signal?: AbortSignal
}

export interface HotlineToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render: (args: unknown, value: unknown) => Array<{ type: 'text'; text: string }>
  }
  execute: (args: unknown, exec: ToolRunContextLike) => Promise<{ text: string }>
}

const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
  render: (_args: unknown, value: unknown): Array<{ type: 'text'; text: string }> => [
    { type: 'text', text: typeof (value as { text?: unknown })?.text === 'string' ? (value as { text: string }).text : '' },
  ],
}

function agentSession(exec: ToolRunContextLike): string {
  const id = exec?.agent?.id
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('This tool must be called by an agent session.')
  }
  return id
}

function parseRegisterArgs(args: unknown): { name: string; type: WakeToolType } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('hotline_register expects an object with name and type.')
  }
  const rec = args as Record<string, unknown>
  if (typeof rec.name !== 'string' || rec.name.trim() === '') {
    throw new Error('hotline_register requires a non-empty Chinese wake word in name.')
  }
  if (rec.type !== 'exclusive' && rec.type !== 'group') {
    throw new Error('hotline_register requires type to be "exclusive" or "group".')
  }
  return { name: rec.name.trim(), type: rec.type }
}

function parseSpeakArgs(args: unknown): string {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('hotline_speak expects an object with text.')
  }
  const text = (args as Record<string, unknown>).text
  if (typeof text !== 'string') throw new Error('hotline_speak requires a text string.')
  const trimmed = text.trim()
  if (trimmed === '') throw new Error('hotline_speak requires non-empty text.')
  return trimmed
}

/**
 * 创建工具定义。index 在 `ctx.get('tools')` 可用时逐个 `register`，并把返回的 disposer 交给
 * `ctx.effect`；不可用时插件仍正常加载，只是没有这两个工具。
 */
export function createHotlineToolDefinitions(deps: HotlineToolDeps): HotlineToolDefinition[] {
  const registerTool: HotlineToolDefinition = {
    name: 'hotline_register',
    description:
      'Register a Chinese wake word for the Hotline browser voice listener and bind it to the calling session. ' +
      'The wake word is the name itself (for example "xiao ai tong xue"); English names and non-Chinese characters are rejected. ' +
      'type "exclusive" binds only this session (registering the same name from another session replaces the old binding); ' +
      'type "group" adds this session and delivers one spoken message to every bound session. ' +
      'The user can change the type or bindings in Hotline settings; user settings take precedence over this call. ' +
      'Registering a name may download the small local KWS model; the wake word becomes active when the model is ready.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: 'Chinese wake word, 1-12 Han characters; the name is the wake word.' },
        type: { type: 'string', enum: ['exclusive', 'group'], description: 'exclusive = one session; group = broadcast to all bound sessions.' },
      },
      required: ['name', 'type'],
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const sessionId = agentSession(exec)
      const { name, type } = parseRegisterArgs(args)
      const result = await deps.registerWake(name, type, sessionId)
      if (!result.ok) {
        throw new Error(`hotline_register failed (${result.code ?? 'wake_register_failed'}): ${result.message ?? 'could not register wake word'}`)
      }
      const effectiveType = result.type ?? type
      const sessions = result.sessions ?? []
      let text =
        `Wake word "${result.name ?? name}" is registered as ${effectiveType}` +
        (sessions.length > 0 ? ` for sessions: ${sessions.join(', ')}.` : ' with no bound sessions.')
      if (result.overridden === true) {
        text += ' User-configured type or bindings were kept and not overridden by this registration.'
      }
      if (result.kwsReady === false) {
        text += ' The wake-word model is still preparing; the wake word becomes active when it is ready.'
      }
      const hint = deps.wakeRuntimeHint?.()
      if (hint) text += ` ${hint}`
      return { text }
    },
  }

  const speakTool: HotlineToolDefinition = {
    name: 'hotline_speak',
    description:
      'Speak text aloud through the Hotline browser voice queue. Audio plays on the open DSH page and follows the ' +
      'configured Hotline TTS engine, captions, and interruption rules. Multiple calls queue and play one at a time. ' +
      'The call blocks until playback finishes or the user interrupts or stops it. ' +
      'An interruption is a normal result: do not repeat the spoken text unless the user asks. ' +
      'DeepSeek TTS is billed per character and is not retried after submission; other selected engines follow their own limits. ' +
      'Text is read as written; keep it to natural spoken language.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: 'Text to speak aloud; natural language, no Markdown required.' },
      },
      required: ['text'],
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const sessionId = agentSession(exec)
      const text = parseSpeakArgs(args)
      try {
        const result = await deps.speak(sessionId, text, exec.signal)
        if (result.status === 'interrupted') {
          return { text: 'Playback was interrupted by the user. Do not repeat the spoken text unless asked.' }
        }
        return { text: `Finished speaking ${text.length} characters.` }
      } catch (error) {
        if (exec.signal?.aborted) throw error
        const rec = error as { code?: unknown; message?: unknown }
        const code = typeof rec?.code === 'string' ? rec.code : 'tts_error'
        const message = typeof rec?.message === 'string' ? rec.message : String(error)
        throw new Error(`hotline_speak failed (${code}): ${message}`)
      }
    },
  }

  return [registerTool, speakTool]
}
