import type { Context } from '@deepseek-ai/cordis'
import type z from '@deepseek-ai/schemastery'
import type { IncomingMessage, ServerResponse } from 'node:http'

export declare const name = 'hotline'
export declare const inject: string[]

export type TtsEngineKind = 'vits' | 'kokoro' | 'edge' | 'openai' | 'mimo' | 'deepseek'
export type KokoroModel = 'int8' | 'fp32'
export type AsrBackend = 'deepseek' | 'local'
export type InterruptMode = 'open' | 'hold' | 'off'
export type RunningMessageMode = 'steer' | 'queue' | 'cancel'
export type WakeNameType = 'exclusive' | 'group'

export interface AsrReplacement {
  from: string[]
  to: string
}

export interface WakeNameEntry {
  name: string
  type: WakeNameType
  sessions: string[]
  typeSource: 'user' | 'agent'
  bindingSource: 'user' | 'agent'
}

export interface OpenAiTtsConfig {
  baseUrl: string
  apiKey: string
  apiKeys: Record<string, string>
  model: string
  voice: string
  instructions: string
  responseFormat: 'mp3' | 'wav'
  timeoutMs: number
  fallback: 'none' | 'vits' | 'kokoro'
  fallbackVoice: string
}

export declare const OpenAiTtsConfig: z<OpenAiTtsConfig>

export interface MimoTtsConfig {
  apiKey: string
  baseUrl: string
  model: string
  voice: string
  instructions: string
  responseFormat: 'wav' | 'mp3'
  timeoutMs: number
  fallback: 'none' | 'vits' | 'kokoro'
  fallbackVoice: string
}

export declare const MimoTtsConfig: z<MimoTtsConfig>

export interface VoiceSettingsValue {
  ttsEngine: TtsEngineKind
  kokoroModel: KokoroModel
  voice: string
  rate: number
  silenceMs: number
  modelHost: string
  readAloud: 'voice' | 'always' | 'off'
  showCaptions: boolean
  showStatusBar: boolean
  echoGateDb: number
  shortcut: string
  composerShortcut: string
  spokenFormat: boolean
  senseVoice: boolean
  toolBeep: boolean
  senseITN: boolean
  captionFontSize: 0 | 1 | 2 | 3
  captionMaxWidth: 0 | 1 | 2
  backchannelYield: boolean
  bargeInSalvage: boolean
  asrReplacements: AsrReplacement[]
  llmCorrect: boolean
  openaiPreset: string
  openaiBaseUrl: string
  openaiModel: string
  openaiApiKey: string
  openaiApiKeys: Record<string, string>
  mimoApiKey: string
  yieldMs: number
  asrBackend: AsrBackend
  allowLocalFallback: boolean
  backgroundListening: boolean
  followUpWindowMs: number
  previewMs: number
  interruptMode: InterruptMode
  runningMessageMode: RunningMessageMode
  wakeNames: WakeNameEntry[]
  defaultTargetSession: string
}

export declare function createVoiceSettingsSchema(defs?: Partial<VoiceSettingsValue>): z<VoiceSettingsValue>
export declare const VoiceSettingsSchema: z<VoiceSettingsValue>

export interface Config {
  enabled: boolean
  cacheDir: string
  modelHost: string
  ttsEngine: TtsEngineKind
  kokoroModel: KokoroModel
  openaiTts: OpenAiTtsConfig
  mimoTts: MimoTtsConfig
  allowLan: boolean
  asrReplacements: AsrReplacement[]
  allowCustomModelHost: boolean
  voice: string
  rate: number
  silenceMs: number
  readAloud: 'voice' | 'always' | 'off'
  showCaptions: boolean
  showStatusBar: boolean
  echoGateDb: number
  shortcut: string
  composerShortcut: string
  spokenFormat: boolean
  senseVoice: boolean
  toolBeep: boolean
  senseITN: boolean
  captionFontSize: 0 | 1 | 2 | 3
  captionMaxWidth: 0 | 1 | 2
  backchannelYield: boolean
  bargeInSalvage: boolean
  llmCorrect: boolean
  yieldMs: number
  asrBackend: AsrBackend
  allowLocalFallback: boolean
  backgroundListening: boolean
  followUpWindowMs: number
  previewMs: number
  interruptMode: InterruptMode
  runningMessageMode: RunningMessageMode
  wakeNames: WakeNameEntry[]
  defaultTargetSession: string
}

export declare const Config: z<Config>

export declare function apply(ctx: Context, config: Config): void

/** 有界请求体收集；异步回调异常会记录日志并在响应未发送时补 500。 */
export declare function collectBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number,
  onBody: (body: string) => void | Promise<void>,
): void
