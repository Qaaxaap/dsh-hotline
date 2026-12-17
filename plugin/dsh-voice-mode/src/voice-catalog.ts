/**
 * 音色目录与在线 TTS 预设：host（name ↔ sid 解析、预设解析）与客户端（设置面板下拉、
 * 音色标签）共用的单一数据源，现统一由 `@voice-mode/core` 维护并在此重导出。
 *
 * OPENAI_PRESETS 保留 DSH 对外的旧四字段形状（baseUrl/model/voice/voices）：core 的
 * TTS_OPENAI_PRESETS 还带 requiresKey / label / region，这些元数据不随 `/presets` 下发，
 * 也不进客户端可见表；presetRequiresKey 走 core 的显式元数据，避免按 id 前缀猜。
 */
import { TTS_OPENAI_PRESETS } from '@voice-mode/core'

export {
  EDGE_COMMON_VOICES,
  KOKORO_F0,
  KOKORO_NAMED,
  KOKORO_PINNED,
  KOKORO_POPULAR_MALE,
  KOKORO_VOICES,
  MIMO_DEFAULT_BASE_URL,
  MIMO_DEFAULT_MODEL,
  MIMO_DEFAULT_VOICE,
  MIMO_VOICES,
  TTS_OPENAI_PRESETS,
  VITS_SPEAKERS,
  resolveTtsOpenAiPreset,
  ttsPresetRequiresKey,
  type BiName,
  type EdgeAccent,
  type EdgeCommonVoice,
  type Gender,
  type KokoroStyle,
  type TtsOpenAiPreset,
  type VitsSpeaker,
} from '@voice-mode/core'

/** DSH 对外预设形状（/presets、设置卡片与测试共用；不含 requiresKey 等内部元数据）。 */
export interface OpenAiPreset {
  baseUrl: string
  model: string
  voice: string
  voices: string[]
}

/** 由 core 的 TTS_OPENAI_PRESETS 派生，只投影 DSH 需要的四字段。 */
export const OPENAI_PRESETS: Record<string, OpenAiPreset> = Object.fromEntries(
  Object.entries(TTS_OPENAI_PRESETS).map(([id, p]) => [
    id,
    {
      baseUrl: p.baseUrl,
      model: p.model,
      voice: p.voice,
      voices: [...p.voices],
    },
  ]),
)
