/**
 * TTS 引擎种类单一真源（表驱动）。
 *
 * 每个引擎在 ENGINE_SPECS 里登记一行：kind、对应 @voice-mode/core 的引擎种类（DSH 专属
 * 云端引擎为 null）、是否启用，以及 DSH 专属引擎的显式分类。本地/云端、第三方托管、
 * 双语试听例句等判据全部由行数据派生；core 已有的引擎（vits/kokoro/openai/mimo）分类
 * 继续走 core 的判据，避免两套分类表漂移。
 *
 * 新增引擎只改本表（加一行）+ 实现引擎 + 补 UI 文案表；未实现前可先以 enabled:false 留位。
 * `deepseek` 即预留位：分类已登记（官方云端、非第三方、双语试听），`enabled:false` 时不进入
 * TTS_ENGINE_KINDS / 设置 schema / asTtsEngineKind；接入时翻成 true 并由类型系统强制补齐
 * 各处引擎清单（如 settings-form 的 ENGINE_NAME）。
 */
import {
  isCloudTtsEngine,
  isLocalTtsEngine,
  isThirdPartyTtsEngine,
  usesBilingualSample as coreUsesBilingualSample,
  type TtsEngineKind as CoreTtsEngineKind,
} from '@voice-mode/core'

interface TtsEngineSpec {
  readonly kind: string
  /** 对应 @voice-mode/core 种类；null = DSH 专属引擎（edge / deepseek），分类由显式字段给出。 */
  readonly coreKind: CoreTtsEngineKind | null
  /** 是否启用（进入 TTS_ENGINE_KINDS / 设置 schema / asTtsEngineKind）。 */
  readonly enabled: boolean
  /** DSH 专属引擎的云/本地分类（core 引擎省略，由 core 判据派生）。 */
  readonly cloud?: boolean
  /** DSH 专属引擎是否第三方远程托管（edge/deepseek 为官方通道，非第三方）。 */
  readonly thirdParty?: boolean
  /** DSH 专属引擎的试听例句是否中英双语（edge 按音色语种，deepseek 预留双语）。 */
  readonly bilingualSample?: boolean
}

const ENGINE_SPECS = [
  { kind: 'vits', coreKind: 'vits-wasm', enabled: true },
  { kind: 'kokoro', coreKind: 'kokoro-daemon', enabled: true },
  { kind: 'edge', coreKind: null, enabled: true, cloud: true, thirdParty: false, bilingualSample: false },
  { kind: 'openai', coreKind: 'openai-compat', enabled: true },
  { kind: 'mimo', coreKind: 'mimo', enabled: true },
  // 预留：DeepSeek 官方云端 TTS（计划接入）。分类先登记，enabled 翻 true 前不影响任何清单。
  { kind: 'deepseek', coreKind: null, enabled: false, cloud: true, thirdParty: false, bilingualSample: true },
] as const satisfies readonly TtsEngineSpec[]

type EngineSpec = (typeof ENGINE_SPECS)[number]
type EnabledSpec = Extract<EngineSpec, { enabled: true }>

/** 已启用的引擎种类（设置 schema / UI 下拉 / 运行时判别共用）。 */
export type TtsEngineKind = EnabledSpec['kind']
/** 已登记但尚未启用的预留引擎（目前只有 deepseek）。 */
export type ReservedTtsEngineKind = Exclude<EngineSpec['kind'], TtsEngineKind>

const ACTIVE_SPECS = ENGINE_SPECS.filter((s): s is EnabledSpec => s.enabled)

/** 已启用引擎清单（顺序即 UI 顺序与 schema 联合顺序）。 */
export const TTS_ENGINE_KINDS: readonly TtsEngineKind[] = ACTIVE_SPECS.map((s) => s.kind)

export const CLOUD_ENGINE_KINDS: readonly TtsEngineKind[] = ACTIVE_SPECS.filter(isCloudSpec).map((s) => s.kind)
export const LOCAL_ENGINE_KINDS: readonly TtsEngineKind[] = ACTIVE_SPECS.filter(isLocalSpec).map((s) => s.kind)

/** 已登记但未启用的引擎（deepseek）；接入完成后从该列表消失并进入 TTS_ENGINE_KINDS。 */
export const RESERVED_TTS_ENGINE_KINDS: readonly ReservedTtsEngineKind[] = ENGINE_SPECS.filter((s) => !s.enabled).map(
  (s) => s.kind as ReservedTtsEngineKind,
)

function specOf(value: unknown): EngineSpec | undefined {
  return typeof value === 'string' ? ENGINE_SPECS.find((s) => s.kind === value) : undefined
}

function isCloudSpec(s: EngineSpec): boolean {
  return s.coreKind !== null ? isCloudTtsEngine(s.coreKind) : s.cloud === true
}

function isLocalSpec(s: EngineSpec): boolean {
  if (s.coreKind !== null) return isLocalTtsEngine(s.coreKind)
  return (s as { cloud?: boolean }).cloud === false
}

function isThirdPartySpec(s: EngineSpec): boolean {
  if (s.coreKind !== null) return isThirdPartyTtsEngine(s.coreKind)
  return (s as { thirdParty?: boolean }).thirdParty === true
}

function isBilingualSpec(s: EngineSpec): boolean {
  if (s.coreKind !== null) return coreUsesBilingualSample(s.coreKind)
  return (s as { bilingualSample?: boolean }).bilingualSample === true
}

/** 规范化未知输入：不在已启用清单内一律回落 vits（与设置卡既有语义一致；预留引擎待启用后再接受）。 */
export function asTtsEngineKind(value: unknown): TtsEngineKind {
  return typeof value === 'string' && ACTIVE_SPECS.some((s) => s.kind === value) ? (value as TtsEngineKind) : 'vits'
}

/** 是否云端引擎（edge/openai/mimo；已预留的 deepseek 同样按云端口径分类）。 */
export function isCloudEngine(value: unknown): boolean {
  const s = specOf(value)
  return s ? isCloudSpec(s) : false
}

/** 是否本地引擎（vits/kokoro）。 */
export function isLocalEngine(value: unknown): boolean {
  const s = specOf(value)
  return s ? isLocalSpec(s) : false
}

/** 是否「第三方远程托管」类引擎（openai 兼容 / mimo）：文本发往用户自己配置的端点。 */
export function isThirdPartyEngine(value: unknown): boolean {
  const s = specOf(value)
  return s ? isThirdPartySpec(s) : false
}

/** 试听例句是否用中英双语（kokoro / openai / mimo；deepseek 预留 true；edge 按音色语种、vits 纯中文）。 */
export function usesBilingualSample(value: unknown): boolean {
  const s = specOf(value)
  return s ? isBilingualSpec(s) : false
}
