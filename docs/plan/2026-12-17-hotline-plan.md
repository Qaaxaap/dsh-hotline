# Hotline 改造实施计划：DeepSeek 云端语音 + 本地小 KWS

> 状态：前期子 agent 草稿。需求以 [Hotline 需求规格](2026-12-17-hotline-requirements.md) 为准；本文件中与新规格冲突的决定（例如“不做多 Agent 订阅广播/MCP server”）已作废，保留作历史设计参考。
>
> 实施状态（2026-12-17）：项目身份与路径改名已完成（包名与目录 `dsh-hotline`、row id/host name `hotline`、HTTP 前缀 `/hotline`、设置 `hotline.settings.json`、模型缓存 `~/.cache/dsh-hotline/models`）；语音功能改造与兼容矩阵收窄尚未实施。

日期：2026-12-17。上游基线：`dsh-voice-mode` v0.7.55 的独立 fork。项目身份与路径已改为 `dsh-hotline`（见[需求规格](2026-12-17-hotline-requirements.md)第 2 节）；语音功能改造尚未开始，本文只定义计划，**不是已实现功能的说明**。实施前先与 [fork 基建审计](2026-12-17-fork-infrastructure.md) 对齐发布边界。

## 1. 目标、范围与完成标准

### 1.1 要解决的问题

用户 review 代码时，DSH 页面保持在后台，不必切回页面、也不点击麦克风：说出唤醒词，直接在**写这段代码的那个 DSH 会话**里追问（例如“这块为什么这样写”），Agent 带着原会话上下文回答，回答用语音朗读；之后可以继续对话。语音识别和朗读优先走 DeepSeek 云端服务，复用 DSH 的账号或 API key，不再默认下载和加载约 160 MB 的流式 ASR、约 228 MB 的 SenseVoice 以及本地 TTS 模型。本地只保留小型唤醒词模型（KWS）和可接受的小型 VAD。

### 1.2 明确不做

- 不做多 Agent 订阅广播，也不做 MCP server；Hotline 是 DSH 当前会话的语音入口。
- 不新开无上下文的 DSH 会话，不走 ACP/SDK 另起 Agent；不增加“指定子 Agent”能力。
- 不把 DeepSeek ASR 的“整段识别”包装成流式识别；不保留“边说边出字”的承诺。
- 不默认回退到本地重模型，也不在缺少 DSH 语音服务时静默切换供应商。
- 不保存、打印或提交任何密钥；不把 key 写进插件设置文件或本计划。

### 1.3 整体验收（实施完成后逐项证明）

1. 在已登录 DeepSeek 账号或已配置 API key 的 DSH Web profile 中，当前会话进入语音模式后，说“唤醒词 + 指令”即可把指令送进**同一个 session**，Agent 回复朗读出来；不产生新会话。
2. 默认配置下不下载、不加载 zipformer2（约 160 MB）、SenseVoice（约 228 MB）和本地 TTS 重模型；只下载小型 KWS（以及小 VAD）模型。
3. DSH 页面保持打开但浏览器窗口/标签页失去焦点或隐藏时，唤醒、收音、发送、朗读仍可用；具体浏览器行为见 3.6 和 5.2。
4. DeepSeek ASR/TTS 通过 DSH 的 `speechToText` / `textToSpeech` 服务完成，鉴权复用 DSH；错误（未登录、key 拒绝、额度/限流、网络、超时）有明确提示。
5. 根 README 能在两分钟内说明“它能做什么、怎么开始、需要哪些前置条件”，不再要求读者先读上游的 36 项设置和完整故障排查。

## 2. 证据基线（现状，尚未实现）

下文路径均相对当前基线 `plugin/dsh-hotline/`；改名方案见 3.7。

### 2.1 插件现状

| 主题 | 当前事实 | 证据（路径 + 符号） |
| --- | --- | --- |
| 会话绑定 | 宿主维护全局单活 `activeVoiceSession` 和一个可见焦点 `focusedSessionId`；客户端通过 `/toggle` 把语音模式绑定到当前 session，并通过 `/focus` 报告可见会话（用于 readAloud）；消息仍由当前会话的输入动作插入/发送。已有 `llm/stream` tap 把活跃会话的回复分段送入 TTS。 | `src/index.ts`（历史时点：符号已移除） 的 `activeVoiceSession`、`focusedSessionId`、`BASE_PATH`、`/toggle`、`/focus`、`llm/stream` 监听；`src/client.tsx`（历史时点：符号已移除） 的 `createVoiceBus`、`setFocusedSession`；`src/steer-submit.ts` 的 `trySteerSubmit` |
| ASR | 宿主侧流式 ASR：zipformer2 流式模型（`MODEL_REPO`）、Silero VAD（`VAD_REPO`）和可选 SenseVoice 定稿模型（`SENSE_REPO`）。客户端把 16 kHz f32 PCM 上传 `/asr`，宿主返回 partial/`endpoint`/`isSpeech`；客户端依赖 partial 做字幕和唤醒词判断。 | `src/asr-host.ts` 的 `createAsrRuntime`、`handleAsrRequest`、`AsrRuntimeOptions`、`MODEL_REPO`、`VAD_REPO`、`SENSE_REPO`；`src/asr.ts` 的 `createAsrEngine`、`AsrEngine`、`AsrState` |
| 唤醒词 | 客户端用 `matchWakeWord(partial, wakeWord)` 在流式 partial 文本上匹配；`wakeWord` 为空或 `mode` 不是 `toggle` 时不启用；最终文本用 `stripWakePrefix` 裁掉词头。没有专用 KWS 模型。 | `src/wakeword.ts` 的 `matchWakeWord`、`stripWakePrefix`、`normalizeWake`；`src/asr.ts` 的 `wakeEnabled`、`wakeConsumed` 和唤醒分支 |
| 朗读 | `TtsEngine` 返回整句 `Buffer` 与 MIME；`TtsQueue` 按句合成、经 SSE `audio` 帧发给客户端；已有引擎包括 Edge、本地 VITS/Kokoro、OpenAI 兼容和 MiMo。默认 `ttsEngine` 是 `edge`。 | `src/tts-queue.ts` 的 `TtsEngine`、`TtsQueue`、`TtsChunkFrame`；`src/index.ts` 的 `makeEngine`、`llm/stream` tap、SSE `broadcast('audio', ...)`；`src/client.tsx` 的 SSE `audio` 监听 |
| 设置与持久化 | 默认 `ttsEngine: 'edge'`、`senseVoice: true`、`wakeWord: ''`；当前身份下设置保存在 `$DSH_HOME/hotline.settings.json`（`SETTINGS_FILE_NAME`），命名空间为 `hotline`；模型缓存默认在 `~/.cache/dsh-hotline/models`。 | `src/index.ts` 的 `VOICE_SETTINGS_DEFAULTS`、`SETTINGS_KEYS`、`NS_HOTLINE`；`src/settings-store.ts` 的 `SETTINGS_FILE_NAME`、`settingsFilePath`；`src/models.ts` 的 `ensureModelFile` 模型缓存常量 |
| 浏览器失焦 | 当前客户端在 `document.hidden` 时明确停止采集：`onVisibility` 分支调用 `engine.flushAndStop(3000)`、设置 `pausedForHiddenRef`、取消 auto-send；页面重新可见时才恢复。`window.blur` 只取消 `hold` 模式的 Ctrl 收音。可见页面失去键盘焦点但不隐藏时，代码本身没有立刻停麦。 | `src/client.tsx`（历史时点：符号已移除） 的 `onVisibility`、`onVisibilityChange`、`onBlur`、`pausedForHiddenRef`、`hiddenFlushRef` |
| 主动焦点上报 | 客户端一般在会话挂载或页面可见时上报 `/focus`；SSE 重连时仅在页面可见时补报。隐藏页面可能不会重新上报可见会话。 | `src/client.tsx`（历史时点：符号已移除） 中 `setFocusedSession` / `postFocus` 的调用、`visibilitychange` 分支；`src/index.ts` 的 `/focus` 处理 |
| 宿主依赖 | 目前 `inject` 只有 `webServer`、`settings`、`sessions`；尚未使用 DSH 的语音服务。 | `src/index.ts` 的 `inject` 导出；当前 `package.json` 的依赖与运行时外部包 |

### 2.2 DSH 提供的语音服务（主方案依据）

以下均来自本机安装的 DSH 0.3.0-rc.2 源码（包名下的 `src/index.ts`、`README.zh.md` 等），不是推断：

| DSH 包 | 接口与行为 |
| --- | --- |
| `@deepseek-ai/dsh-experimental-speech-to-text` | `SpeechToText` 服务，`ctx.speechToText`；`snapshot()`、`resolve(request)`、`transcribe(spec, signal)`；`SpeechRequest` 包含 `audio`（规范 WAV 字节）、可选 `providerId` 和 `language`；返回 `Transcript`（文本与耗时）。Provider 由 official voice-input bundle 注册。 |
| `@deepseek-ai/dsh-speech-to-text-deepseek` | 注册 `deepseek-asr`；请求发往 `/v1/tools/asr`，multipart 的 `file` 字段，使用 `ctx.deepseekAuth`（账号优先，API key 其次）；只接受**完整录音**的 16 kHz 单声道 PCM16 WAV；服务限制 120 秒 / 8 MiB，语言只支持自动；按音频时长计费；错误码可区分登录、额度、限流、超时等。 |
| `@deepseek-ai/dsh-text-to-speech` | `TextToSpeech` 服务，`ctx.textToSpeech`；`snapshot()` 提供 Provider 列表、可用状态、选中 Provider、音色和采样率；`resolve({ text, voice? })`、`synthesize(spec, signal)` 返回 PCM 字节流的异步迭代器。`resolve` 不接受 providerId，使用当前配置的 Provider 和已保存音色。 |
| `@deepseek-ai/dsh-text-to-speech-deepseek` | 注册 `deepseek-tts`；请求发往 `/v1/tools/tts`，JSON 字段包含 `text`、`voice_id`、`format: 'pcm'`、`filter_markdown: false`；输出 24 kHz 单声道 PCM16；音色 `stella`/`tide`；每个请求最多 5000 个字符；账号/API key 通过 `ctx.deepseekAuth`；按提交的字符计费。 |
| `@deepseek-ai/dsh-deepseek-auth` | `ctx.deepseekAuth` 负责账号登录与 API key 的候选选择、endpoint/请求头和释放；`deepseek-asr`/`deepseek-tts` 已接入它。Hotline 主方案不直接读取凭据，也不复制 `~/.dsh` 里的 key。 |
| 官方 bundle | `@deepseek-ai/dsh-experimental-voice-input-bundle` 注册 speech-to-text 服务、DeepSeek/SenseVoice Provider 和 Remote；`@deepseek-ai/dsh-read-aloud-bundle` 提供 text-to-speech 服务行和 DeepSeek TTS Provider。它们是可选的 profile 行；Hotline 需要用户启用并在 README 中写明前提。 |

### 2.3 构建、兼容与身份约束

- 构建入口是 `plugin/dsh-hotline/build.mjs`：esbuild 生成 host `lib/index.js` 的 `apply`、client `lib/client.js` 和类型；client 的模块加载 id 来自 `PKG_ID = 'dsh-hotline'`，host 类型声明中的 `name` 为 `hotline`。
- `cordis.patch.yml` 的 row id 是 `hotline`，name 是 `dsh-hotline`；根与插件 `package.json` 的名字、版本和仓库元数据必须同步，仓库的 `scripts/check-root-manifest.mjs` 会检查。
- 当前兼容声明覆盖 `dsh 0.1.1-rc.2` 到 `0.3.0-rc.3` 的宽矩阵，并依赖许多旧版本兼容分支；接入 DSH 语音服务后，这个声明不能默认继续成立。建议 Hotline 只在当前实际验证的 DSH 版本（本机 0.3.0-rc.2，或后续明确复验的 0.3.x）上承诺，并在 Phase 1 同步收窄 `engines.dsh`、CI 矩阵和相关文档。
- 发布 workflow（`.github/workflows/release.yml`）的包名、工作目录和 Release 标题已改为 `dsh-hotline`，并加入仓库与包名守卫；但推 `v*` tag 或手动触发仍会尝试发布 `dsh-hotline`，npm 发布尚未处理。该风险与完整改名记录见 [fork 基建审计](2026-12-17-fork-infrastructure.md)，本计划在 Phase 0/1 继续将其列为阻塞项。

## 3. 目标架构与设计决定

### 3.1 主方案：复用 DSH 的 `speechToText` 与 `textToSpeech`

**决定：主方案必须走 DSH 服务。** 在 host 插件里通过 Cordis 注入 `speechToText` 和 `textToSpeech`，识别时显式选择 `deepseek-asr`，朗读时确认选中 Provider 是 `deepseek-tts`。鉴权由两个 Provider 内部的 `ctx.deepseekAuth` 完成，Hotline 不新增 key 字段、不读取凭据文件、不构造 Authorization 头。

实现约束：

- 在 `apply` 中使用可选服务注入（`ctx.inject(['speechToText', 'textToSpeech'], ...)` 或等价作用域），让插件在没有启用两个官方 bundle 的 profile 里仍能加载并显示“语音服务不可用”，而不是整个插件不可见。若为了第一版省事改用硬 `inject`，必须同时收窄 `engines.dsh` 并在 README 写明依赖。
- ASR 使用 `ctx.speechToText.resolve({ audio: wavBytes, providerId: 'deepseek-asr', language: 'auto' })`，随后 `transcribe(spec, signal)`。`providerId` 显式指定 DeepSeek，避免 profile 默认值变化后静默落到本地 SenseVoice。检查 `snapshot()` 中该 Provider 的可用状态；不可用时显示原因，不自动下载本地模型。
- TTS 使用 `ctx.textToSpeech.snapshot()` 检查选中的 Provider 和可用状态，再 `resolve({ text })` / `synthesize(spec, signal)`。`TextToSpeech` 不按请求选 Provider；如果用户 profile 的选中 Provider 不是 `deepseek-tts`，显示配置提示，不静默朗读到另一个供应商。
- 错误处理直接使用 DSH 的错误分类（`SpeechTranscriptionError` / `SpeechSynthesisError` 的 code），在状态条和设置页给出可行动提示；不重试已经提交的计费请求（见 3.3、3.5）。
- 类型依赖优先使用 type-only 引用或本地最小结构类型，运行时只依赖 `ctx.*` 服务；不要把 DSH 服务实现打进插件 bundle。新增 DSH 包类型依赖时同步更新 lockfile、第三方声明和 CI 的依赖审计。

**为什么优先这样做**：同一套账号/API key 路径已处理账号优先、API key 兜底、endpoint 选择和凭据失效；语音 Provider 的音频格式、配额、分类错误和计费语义已经在 DSH 内实现并测试；Hotline 不重复实现 HTTP、鉴权、错误解析和 key 生命周期。代价是 Hotline 绑定官方可选 bundle 与 DSH 版本，测试矩阵变窄，且不能按请求切换 TTS Provider。

### 3.2 备选：直连 DeepSeek API

只有在 DSH 服务不可用、开发调试或将来脱离 DSH 复用时才考虑。作为备选适配器，主流程接口保持相同（输入 WAV，输出文本；输入文本，输出 PCM）。

- ASR：`POST {base}/v1/tools/asr`，multipart 的 `file` 字段，规范 16 kHz 单声道 PCM16 WAV；账号/API key 的基地址和鉴权规则必须与 DSH 的部署配置一致。
- TTS：`POST {base}/v1/tools/tts`，JSON `text`、`voice_id`（`stella`/`tide`）、`format: 'pcm'`、`filter_markdown: false`；读取 24 kHz PCM16 字节流。
- 凭据：优先复用 DSH 的 `ctx.deepseekAuth`（需注入并按其候选用法取请求头）；拿不到时只从显式环境变量引用（例如 `DEEPSEEK_API_KEY`）读取。不得把 key 存进 `hotline.settings.json`（旧文件 `voice-mode.settings.json` 不读取、不迁移），不得写日志或提交仓库。
- 代价：要自己维护 endpoint、账号/API key 顺序、401 失效、限额/限流/超时分类和计费幂等；仅用 API key 的直连无法复现账号登录的凭据选择。**现阶段不把直连作为默认路径，也不为了它引入新的设置项**；先保留接口位置，等主方案验证后再决定是否落地。

### 3.3 ASR 管线：KWS 唤醒 + 整段云端识别

现状是“客户端持续上传 16 kHz f32 PCM → host 流式 ASR → partial 文本驱动唤醒词/字幕/结束判断”。目标改为：

1. 客户端继续使用现有麦克风采集和 PCM 上传通道，保留 per-session 段、VAD、取消和 `isSpeech`/barge-in 流程；把 host 运行时按 `asrBackend` 策略区分（默认 `deepseek`，旧的本地路径只作为显式 fallback 或待删除代码）。
2. host 在 standby 用小型本地 KWS 监听唤醒词；检测到后标记当前语音段进入命令态，并继续缓冲该语音段直到 VAD 结束。VAD 结束、经过现有端点确认后，把该段转换为规范 WAV，调用 DSH `deepseek-asr`。为了让“唤醒词和指令连说”继续可用，缓冲必须覆盖整个语音段（包含唤醒词），最终用现有 `stripWakePrefix` 处理文本；只听到唤醒词时最终文本为空，不发送消息。
3. 云端识别是整段请求；不再有可用的 stream partial。客户端状态中“边说边出字”的实时字幕改为“聆听中/识别中”，最终文本到达后才写回草稿或提交。`onPartial` 仍可保留接口，但在云端模式下只发送空文本/状态，不能伪装流式字幕。
4. 结束判定继续由 Silero VAD 和现有 `silenceMs`/端点确认控制；云端请求的延迟不会改变“用户说完了”的判据，但会改变“final-ready”的延迟。需要重新测量长段、短句、网络慢和超时，再决定是否调整自动发送等待，不能直接沿用旧阈值。
5. 幂等与计费：同一段音频的 final 只在尚未提交过时调用 `transcribe`；请求一旦提交，不在 host、client 或重试定时器中再次上传。`deepseek-asr` 按音频时长计费且没有幂等键；必须保留/新增 final 结果缓存与失败状态，让客户端重试拿到同一个结果或明确失败。超时、拒识、额度不足、限流、未登录分别处理，**不自动切换到本地 ASR**。
6. 取消与并发：沿用 per-session 的段 epoch、取消信号和 `AbortController`；切换会话、退出语音模式、用户打断时终止在途请求，迟到结果不得写回其他会话或新段。长段要在 120 秒/8 MiB 的 Provider 限制前再次分段或拒绝，并说明限制。

协议建议（第一版的最小改动面）：

- 保留当前 `/asr` 的 PCM 上传请求形态（`sessionId`、增量 PCM、`final`、段/epoch 语义），因为客户端采集和 host 分段已经依赖它。扩展响应：增加明确的 `wake`/`kws` 事件（或等价的 `state`），云端模式下 `text` 只在段结束时给出最终值；最终文本仍带 `endpoint`/`isSpeech`/错误字段。若后续为了清晰拆成 `/kws` 与 `/asr` 两条路径，必须同时改 `src/asr.ts`、`src/client.tsx` 和所有协议测试。
- `src/asr.ts` 的 `createAsrEngine` 状态机保留 `wake`/`speech`/`transcribing` 等状态，但唤醒转换改由 host 的 KWS 事件驱动；删除“partial 文本调用 `matchWakeWord`”作为门控的依赖。`stripWakePrefix` 仍用于最终文本。
- UI 的 `partial`/字幕只是显示层；`autoSend` 仍以最终 segment 的文本、草稿版本和自动发送设置为准。`onSegment`/`finalizeSegment`/草稿回填逻辑尽量复用，并新增“无 partial”的回归测试。

### 3.4 本地 KWS

- 引擎：使用 `sherpa-onnx-node` 的 `KeywordSpotter`（仓库当前依赖为 `sherpa-onnx-node@2.0.4`；包内已有 `keyword-spotter.js`、`createStream`、`acceptWaveform`、`decode`、`getResult` 等 API）。KWS 在 host 侧运行，放 worker 中或复用现有 worker 模式，避免阻塞 host 事件循环。保留 Silero VAD 模型用于端点、打断和回声门控。
- 模型：候选为 sherpa-onnx 的 3M 级 KWS 模型（中英或中文，具体选型和关键词文件格式在 Phase 3 开头做 spike）。必须先验证：目标唤醒词（例如“你好小D”，或验证过的 “DeepSeek”）的 tokenization、真实麦克风识别率、误唤醒率、模型大小、下载源、SHA-256、上游许可是否允许使用/再分发。未验证前不写死默认词。
- 模型管理：复用 `src/models.ts` 的 `ensureModelFile` 下载、缓存、SHA-256 校验、`modelHost` 覆盖和下载进度机制，新增一个小型 KWS 模型组；缓存路径随 3.7 改名。模型准备好之前，设置页和状态条显示明确状态；默认云端 ASR 模式不触碰 zipformer2/SenseVoice。
- 设置形态：保留现有 `wakeWord` 作为用户可见标签和最终文本裁剪词；计划新增/调整的设置键为 `asrBackend`（默认 `deepseek`）、`ttsEngine`（新增 DeepSeek 后端并设为默认）、`kwsModel` / `kwsKeyword` / `kwsThreshold` / `kwsPatience`、`backgroundListening`（默认开启）、`followUpWindowMs`（默认值待真机决定），`senseVoice` 在云端模式关闭或移除；最终字段名在 Phase 1 身份决定后统一。KWS 关键词与 `wakeWord` 不一致时，设置页必须同时展示两者，避免用户以为改了显示词就改了模型。阈值/灵敏度、patience、模型来源按现有设置持久化方式管理。
- 只监听当前活跃语音会话；退出语音模式、切走会话、插件卸载时停止 KWS/释放 worker 和麦克风，不把“可唤醒”扩大到未启用语音模式的时候。
- 不使用“把每段话送云端 ASR 再匹配唤醒词”作为默认替代方案：它有持续云端费用、隐私暴露和更高延迟。只有明确的 `cloud-only` 备选实现才考虑，并必须在文档说明代价。

### 3.5 TTS：DeepSeek 云端朗读

- 新增 `TtsEngineKind` 的 DeepSeek 后端（命名在身份决定后统一，例如 `deepseek`），由 host 封装 `ctx.textToSpeech`。`TtsQueue` 的按句入队、SSE 音频帧、客户端播放与打断框架继续使用。
- 适配格式：`ctx.textToSpeech.synthesize` 产出 PCM16；确认 Provider 的实际采样率（DeepSeek TTS 为 24 kHz），在 host 加 WAV 头或扩展现有 frame/MIME 协议，让客户端播放器能解码。保持 `TtsChunkFrame` 的句/帧完整性校验；优先在现有 `Buffer` + MIME 接口内封装 `audio/wav`，不重写播放器。
- 音色：跟随 DSH `textToSpeech` 的 Provider 和保存音色（`stella`/`tide`）；不要同时在 Hotline 与 DSH read-aloud 两处维护音色冲突。Hotline 的 `voice`/`rate` 在当前 DeepSeek 后端下不生效时应隐藏或明确置灰；若需要改音色，指向 DSH 语音设置。
- 计费与重试：DeepSeek TTS 按提交的字符计费。`TtsQueue` 现有的失败重试可能重复提交并重复计费；DeepSeek 引擎必须禁用自动重试（或只在未发出请求时重试），错误直接上报。取消只停止尚未提交的句子，已提交句子的计费边界写入文档。
- 默认值：将 `ttsEngine` 默认从 `edge` 切到 DeepSeek 后端；`senseVoice` 默认取消，并从默认流程移除 zipformer2/SenseVoice 模型下载。Edge、本地 VITS/Kokoro、OpenAI/MiMo 代码现阶段保留为显式选项，但不预热、不宣传、不默认下载；等云端路径通过验收后，再评估删除或进一步隐藏。
- 服务不可用（read-aloud bundle 未启用、未登录、Provider 被换走）时，状态条显示原因；不自动切换 Edge/本地 TTS。若用户显式选了其他 TTS 引擎，才走相应路径。

### 3.6 浏览器失焦行为与 fallback

当前事实（见 2.1）：隐藏页面会主动停麦，因此目标需求中的“切到代码窗口”只有在窗口失焦但页面仍 visible 时才可能继续；最小化/切标签页/隐藏页面会停止。目标是让 DSH 页面保持打开时，隐藏或失焦都能继续收音与朗读。

设计：

- 在 Hotline 中默认关闭“页面隐藏即停麦”的行为（或新增 `backgroundListening: true`，默认开启），只对当前语音模式和已获授权的麦克风生效；退出语音模式、关闭页面、插件卸载仍需释放收藏。保留一个显式隐私开关，文档说明“页面保持打开时，麦克风可能继续工作”。
- 同时修正隐藏页面的焦点上报与 SSE 重连：`/focus` 只用于可见会话的 readAloud，活跃语音会话由 `/toggle` 决定；要检查并确保隐藏时不会因为未重报 `/focus` 或 SSE 断开而错误让出 `activeVoiceSession`/owner tab。`/stream` 的 owner tab 失联宽限逻辑需要回归测试。
- 浏览器限制要先实测而不是假设：Firefox（用户当前浏览器）中分别测试“窗口失焦但可见”“切到另一标签页（hidden）”“最小化窗口”“长时间后台后”“系统休眠恢复”。检查麦克风持续采集、PCM 上传、SSE 重连、自动发送、TTS 播放和打断。背景标签的 `setTimeout` 会被节流，现有代码已有部分后台保护；仍需覆盖计时器、音频上下文挂起和回收。
- 若实测发现浏览器后台无法可靠持续采集或播放，则才进入 host 侧采集 fallback：由 DSH host 通过 PipeWire/PulseAudio（`parecord`/`pw-record` 等）直接收音，host 端完成 KWS/VAD/ASR，并把文本投到已激活的会话。该方案增加系统音频权限、设备选择、回声消除/自打断、桌面环境和平台差异，必须单独设计和验收；在浏览器方案未失败前不实施。备选也可以是独立的小型本地监听 daemon，但它同样要处理会话目标和 echo。

### 3.7 改名影响面与实施顺序

完整清单见 [fork 基建审计](2026-12-17-fork-infrastructure.md)；以下是 Hotline 代码阶段的整合要求，建议在语音行为改造前完成或在同一批迁移中定稿：

- 身份映射建议：仓库/根包/插件包 `dsh-hotline`；插件目录建议 `plugin/dsh-hotline`；Cordis row id 为 `hotline`；host 导出 `name` 为 `hotline`；客户端 build `PKG_ID` 为 `dsh-hotline`；`BASE_PATH` 建议 `/hotline`；设置命名空间/文件建议 `hotline` / `hotline.settings.json`；模型缓存 `~/.cache/dsh-hotline/models`（Windows `%LOCALAPPDATA%\dsh-hotline\models`）；localStorage 前缀、fixture schema、日志捕获和测试路径一起更换。
- 不能只改显示名：`cordis.patch.yml`（含 `voice-mode`）、根与插件 `package.json`（含 `main`/`types`/`exports`/`icon`/`files`/`repository.directory`）、`build.mjs` 的 `PKG_ID` 和 `INDEX_DTS`、`src/index.ts` 的 `name`/`BASE_PATH`/`NS_VOICE_MODE`（现为 `NS_HOTLINE`）、`src/settings-store.ts`、`src/settings-form.tsx`、`src/client.tsx`、`src/fixture-recorder.ts`（含 `fixtureRecorder`）、所有测试/脚本/CI/workflow/文档路径与 `THIRD_PARTY_NOTICES` 都含旧字符串。`scripts/check-root-manifest.mjs`、`check-lib-drift`、`check-doc-anchors`、`verify-install.sh`、`full-e2e.sh`、`smoke-runtime.sh`、`prefetch`/bench 脚本是高风险检查点。
- 旧状态处理：旧 `dsh-voice-mode` 设置不迁移。`voice-mode.settings.json`（可能含用户以前配置的网站在线 TTS key，绝不能提交或打印）、旧 `settings.yaml` 的 `voice-mode` 段、旧模型缓存和旧 localStorage 键都不读取、不删除；改名后首次启动使用默认配置。
- 并存：上游 `dsh-voice-mode` 与 Hotline 如果使用同一 row id/base path/设置命名空间，不能同时启用。安装 Hotline 前应卸载或禁用上游，避免双麦/双行冲突；如果要做并存模式，必须先完成全链路改名。
- 发布安全：在 release workflow 的目标包名、工作目录、仓库守卫改完之前，不推 `v*` tag、不手动触发 release；不要配置或复用上游的 npm Trusted Publisher / `NPM_TOKEN`。CI 中的旧版本矩阵（`verify-dual`、typecheck 矩阵）在收窄 `engines.dsh` 后一起调整；`edge-tts-probe` 等不再需要的 workflow 可停用。保留 `LICENSE`、`NOTICE`、`ACKNOWLEDGMENTS.md` 的上游归属。
- 建议顺序：先完成底座的安全/身份/CI 迁移，再在 Hotline 身份下实现语音改造；新设置键（如 `asrBackend`、`kws` 相关字段、`backgroundListening`）与改名一次定稿，避免第二次配置迁移。

## 4. 实施阶段与验收

每一阶段结束都必须保持可构建、可回滚；不得把未验收的云端路径设为唯一可用路径。实现提交前先跑当前基线测试并记录结果，失败视为阻塞（不要降低断言）。

### Phase 0：基线与安全边界

- 动作：确认 DSH Web profile 已启用官方 voice-input/read-aloud bundle 并有 DeepSeek 账号或 API key；只在本地记录，不输出密钥。备份/保护现有的 `voice-mode.settings.json`（旧设置不迁移）；冻结上游基线；确认 release workflow 不会被触发（不推 `v*` tag，不手动 dispatch）。
- 验收：当前 `plugin/dsh-hotline` 的基线测试、构建、类型检查结果已记录；没有新增敏感文件；没有触发任何 npm/GitHub Release 动作。

### Phase 1：身份、构建、CI 与发布安全

- 动作：按 3.7 与基建审计完成包名、仓库 URL、插件目录、Cordis row id、host/client 标识、HTTP 前缀、设置/缓存/localStorage 路径的映射；收窄 `engines.dsh` 和 CI 版本矩阵到实际验证版本；修复/停用错误的 release 触发；更新依赖声明和类型依赖；卸载或禁用上游包。
- 验收：`pnpm install --frozen-lockfile`、`pnpm run build`、`pnpm test`、类型检查、`check:lib-drift`、`check:doc-anchors`、`check:root-manifest`、`check:engines`/`check:release-sync`（按改名后的实际脚本入口）通过；仓库内无应改未改的旧项目标识（兼容/归属说明除外）；release workflow 在目标未确认前无法发布旧包名；安装后的插件 row/client 模块加载正常。

### Phase 2：DSH 语音服务适配层（先不切换默认）

- 动作：加入可选注入的 `speechToText`/`textToSpeech` 可用性探测；实现 host 侧的 DeepSeek ASR 适配（PCM/Float32 → 规范 WAV、`resolve`/`transcribe`、错误分类、取消、限制检查）和 DeepSeek TTS 适配（PCM 流 → 可播放容器、音色/可用性、计费错误；取消与不重试）；用设置开关选择旧路径或新路径，默认暂不变；补充结构化错误和状态条提示；测试全部使用假服务/本地 stub，不访问真实 DeepSeek API。
- 验收：新单元测试覆盖 Provider 未注册/未登录/拒绝/限流/超时/取消、WAV 头与采样率、ASR 幂等缓存、TTS 采样率与 WAV 封装、无重复提交；默认路径未切换，旧测试仍通过；运行时无密钥日志。

### Phase 3：本地 KWS 与非流式 ASR 管线

- 动作：接入 `sherpa-onnx-node` `KeywordSpotter`（worker、模型缓存/校验/许可、关键词文件、阈值/patience）；改造 host 运行时为“KWS 唤醒 + VAD 整段 + DeepSeek ASR”；改造 client 的 `AsrEngine` 状态与唤醒事件协议，去掉对 partial 文本唤醒匹配的依赖，保留 `stripWakePrefix` 和自动提交；更新状态条/字幕/UI 文案，去掉“边说边出字”的默认承诺；补充模型状态与下载提示。把新 ASR 路径设为一个可切换的候选；在 Phase 3 验收通过后，下一阶段再切默认。
- 验收：用可控音频 fixture 验证 KWS 命中/未命中、唤醒词和指令连说、只说唤醒词、纯静音、长段、端点、取消/切换会话；host 日志/网络桩证明没有调用重模型；假 `speechToText` 返回时写回草稿/自动发送仅一次；barge-in/detect 路径回归；KWS 模型许可和校验记录在文档/列表；不访问真实 API 的测试全部通过。

### Phase 4：DeepSeek 成为默认语音后端

- 动作：默认 `asrBackend=deepseek`、默认 TTS 使用 DeepSeek 服务；`senseVoice` 关闭并移除默认预热/下载；禁止云端模式下回退到本地重模型；更新设置 schema、默认值和设置页；清理/隐藏不再需要的模型下载进度和本地引擎入口（保留显式实验选项）；更新 `models` 路由、预取脚本和文档；验证账号/API key 两种 DSH 凭据路径。
- 验收：新安装/无模型缓存启动时不出现 160 MB/228 MB/本地 TTS 模型下载，只有 KWS/VAD 小模型（按 Phase 3 选型）；DeepSeek TTS 默认播放；Provider 不可用时显示错误且不自动下载/切换；原有非 DeepSeek 选项的新旧测试按保留策略通过；设置页不再要求用户理解 36 项旧配置才能完成首次使用。

### Phase 5：背景监听、连续追问与真机闭环

- 动作：实现 `backgroundListening`（默认开启/可关闭），修改 `src/client.tsx`（历史时点：符号已移除） 的 `onVisibility`、`pausedForHiddenRef` 隐藏停麦逻辑、隐藏期间焦点上报/SSE 重连和 host owner 让出逻辑；按当前用户目标评估“一次唤醒后在一段时间内可连续追问”的 follow-up 窗口（先做可配置项，默认值由真机确认）；验证打断、空闲退出、切会话让出、自动发送。
- 验收：在用户 Firefox 上完成 5.2 的手工清单；页面打开但失焦/隐藏时仍能用唤醒词完成一次追问并听到回答；关闭页面或退出语音模式后释放麦克风；不出现跨会话文本或音频；若 Firefox 后台失败，记录证据并转入 host 采集 fallback 的独立设计评审，不在本阶段偷偷加系统级监听。

### Phase 6：文档、清理与最终回归

- 动作：根 README 改写成“能做什么/三步开始/前提/限制/费用/致谢”的短文档；保留上游详细文档的参考入口；更新 `ACKNOWLEDGMENTS.md`、`NOTICE`、许可证引用（已由基建工作处理部分，不重复回退）；删除或明确标记已废弃的重模型/本地 TTS 默认路径；补齐状态条错误说明、设置项释义和已知限制；运行完整检查。
- 验收：新读者按 README 能从安装到发出第一条语音追问；文档不使用旧的 36 项设置作为入门要求；仓库无秘密/临时产物/无关文件；完整自动化门禁与 5.2 手工清单通过；列出未验证项（其他浏览器、其他 DSH 版本、账号以外的凭据路径）。

## 5. 测试与验收细节

### 5.1 自动化与回归范围

- 复用现有入口：在插件目录执行 `pnpm install --frozen-lockfile`、`pnpm run build`、`pnpm test`、`pnpm run typecheck`，以及仓库已有的 `check:lib-drift`、`check:doc-anchors`、`check:root-manifest`、`check:engines`、`check:release-sync`、安装形态脚本。改名的同时更新路径和清单；不要为了让改名通过而删除断言。
- 现有受影响测试类别必须显式回归：`asr-host`/`asr-lifecycle`/`asr-deep-audit`、`endpoint*`/`finalize*`/`partial-*`、`autosend-*`、`focus-*`、`barge-in-*`、`tts-*`、`host-security-behavior`、`package-install`。与删除的流式/本地模型行为对应的测试要改成“云端模式无 partial/无模型下载”的新断言，不能简单删除。
- 新增（计划中）测试文件建议：DSH 语音服务适配（Provider 可用性、错误码、幂等、WAV 封装、无密钥日志）、KWS 唤醒门与协议（fixture 音频、单句/连说/仅唤醒、取消、会话切换）、背景可见性状态机（检查 `visibilitychange` 后不再停麦；host 不会误让出）、改名身份一致性（包名/row id/路径无残留）、TTS 不重复计费。测试用可注入的假 `speechToText`/`textToSpeech`，CI 不调用真实 DeepSeek 接口。
- 真实服务只做手工/受控 smoke：由用户提供 DSH 凭据，日志和截图不得包含密钥；核对一次 ASR/TTS 成功路径、一次未登录/拒绝/失败路径。不要用真实付费接口做常规单测。

### 5.2 手工验收（用户实际场景）

1. 打开那个写过代码的 DSH 会话；启用 Hotline 语音模式；权限与 KWS 模型准备完成。确认 Cursor/其他编辑器获得焦点、DSH 页面仍在后台可见时，不点麦克风说唤醒词，再问“这块为什么这样写”；验证语音消息进入**同一个会话**，Agent 回答按原上下文朗读。
2. 对同一会话继续追问（若 follow-up 窗口已实现，不重复唤醒；否则每次叫醒），确认消息串行、无重复、无误发；验证 TTS 播放中打断、停止、再次说话能恢复。
3. 切到另一标签页/最小化 DSH 页面（页面仍打开）重复一次，记录麦克风指示、状态条、SSE、是否继续监听。只有在该步骤失败时才进入 host 采集评估。
4. 观察模型缓存和依赖：默认云端模式没有下载/加载 zipformer2、SenseVoice、本地 VITS/Kokoro 模型；KWS/VAD 小模型存在且可追溯；关闭语音模式后麦克风与 KWS 资源释放。
5. 错误路径：未登录、API key 被拒、额度不足、限流、断网、ASR/TTS 超时；检查状态条提示、无自动本地重试/私有回退、无密钥出现在日志或设置导出。
6. 会话边界：切到另一会话/新建会话时语音模式让出；退出后回复不会发到旧会话；不产生新会话；如果需求涉及子 Agent，记录为当前不支持的边界。

## 6. 风险、边界与未决问题

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| DeepSeek ASR 非流式、按音频时长计费 | 字幕不再实时；延迟和费用随使用增长；长段/超时可能失败 | 保留 VAD 端点；不做伪流式；限制段长；final 幂等缓存；不重试已提交请求；真机测延迟和失败 |
| KWS 词/模型效果与许可 | 误唤醒、漏唤醒，或模型不可再分发 | Phase 3 先做模型 spike 与 fixture/噪声评估；保留 VAD 兜底；记录 SHA 与许可；不要写死未验证唤醒词 |
| 依赖 DSH 可选语音 bundle / 版本 | 用户禁用 bundle、升级 DSH 或 Provider 变更后失败 | 可选注入并显示原因；收窄 `engines.dsh`；README 写前置条件；不静默回退重模型 |
| TTS 计费与重试 | `TtsQueue` 重试或取消导致重复计费 | DeepSeek 引擎禁用自动重试；取消边界文档化；监控错误提示；不让自动重试跨付费请求 |
| 浏览器后台节流/回收 | 隐藏页不能持续收音或播放 | 先改停麦逻辑并真机测；失败才做 host 采集 fallback；README 明示页面保持打开 |
| 改名与发布 workflow | 误发上游 npm 包、路径/测试/文档锚点失配、旧设置或缓存丢失 | 先冻结/禁用发布触发；身份、CI、设置/cache/localStorage 一次性映射；保留归属与迁移说明；检查旧标识残留 |
| 上游 fork 漂移与兼容债务 | 后续跟随上游更新困难；旧兼容代码误导 | 明确 Hotline 自用定位；删除或隔离旧版本兼容层的工作单独评估；记录上游基线版本和许可 |
| 用户期待“小爱同学”式连续对话 | 需要理解“KWS 唤醒 + 云端整段 ASR”的语义；每句唤醒 vs follow-up 窗口 | Phase 5 把 follow-up 窗口做成可配置行为并真机体验后定默认；README 写明 |

未决问题（进入对应阶段前由维护者确认；除非另有决定，采用“建议”列）：

1. **默认唤醒词与 KWS 模型**：建议先验证“你好小D”一类中文 3–4 字词，候选模型通过 spike 后再定；`DeepSeek` 作为候选需额外听取证据。  
2. **旧本地 ASR/TTS 是否保留**：建议热路径只保留 KWS/VAD；旧本地模型代码先留在显式 debug 选项后，Cloud 路径稳定后删除，避免默认下载。  
3. **follow-up 连续对话**：建议提供配置窗口，进入一次唤醒后的一定时间/空闲窗口内可直接追问；窗口默认值在 Phase 5 真机确定，不在计划阶段写死。  
4. **内部标识是否全量改名**：建议以 `hotline`/`dsh-hotline` 全量映射为新身份，并接受旧设置不自动迁移；若必须兼容旧设置，另列迁移实现和测试，不要静默丢失。  
5. **DSH 兼容范围**：建议只承诺实际验证的 0.3.x 版本，并同步收窄 CI 矩阵；放弃旧版本兼容的代价要写进 README。  
6. **直连 API 备选落地时机**：建议主方案稳定后再实现，且默认只在 DSH 服务不可用时由用户显式启用；凭据只允许复用 DSH 或环境引用，不入设置文件。  
7. **浏览器失焦失败的 fallback**：先按 3.6 做 Firefox 实测；只有实测失败才投入 host 采集，并先评估麦克风权限、回声消除与设备选择。

## 7. 核心证据索引

- Hotline 基线：`plugin/dsh-hotline/src/index.ts`（`inject`、`BASE_PATH`、`activeVoiceSession`、`/toggle`、`/focus`、`/asr`、`/stream`、`llm/stream`、`TtsQueue`）；`src/asr-host.ts`（`createAsrRuntime`、`handleAsrRequest`、`MODEL_REPO`、`VAD_REPO`、`SENSE_REPO`）；`src/asr.ts`（`createAsrEngine`、`AsrState`、`AsrEngine`）；`src/wakeword.ts`（`matchWakeWord`、`stripWakePrefix`）；`src/tts-queue.ts`（`TtsEngine`、`TtsQueue`、`TtsChunkFrame`）；`src/client.tsx`（`onVisibility`、`onVisibilityChange`、`onBlur`、`pausedForHiddenRef`、`createVoiceBus`、`setFocusedSession`）；`src/settings-store.ts`（`SETTINGS_FILE_NAME`、`settingsFilePath`）；`build.mjs`（`PKG_ID`、`INDEX_DTS`）；`cordis.patch.yml`（row id `hotline`）。
- DSH 服务：`@deepseek-ai/dsh-experimental-speech-to-text`（`SpeechToText.resolve`、`transcribe`、`snapshot`）；`@deepseek-ai/dsh-speech-to-text-deepseek`（Provider `deepseek-asr`、`/v1/tools/asr`、WAV/时长/费用限制、`deepseekAuth`）；`@deepseek-ai/dsh-text-to-speech`（`TextToSpeech.resolve`、`synthesize`、`snapshot`）；`@deepseek-ai/dsh-text-to-speech-deepseek`（Provider `deepseek-tts`、`/v1/tools/tts`、`stella`/`tide`、24 kHz PCM、5000 字符、计费）；`@deepseek-ai/dsh-deepseek-auth`（`ctx.deepseekAuth`、账号/API key 选择）。以上为安装版本的源码符号，不含任何密钥。
- 身份/发布：`docs/plan/2026-12-17-fork-infrastructure.md`、`docs/plan/2026-12-17-hotline-requirements.md`；`.github/workflows/release.yml`（发布目标已改为 `dsh-hotline`，npm 发布尚未处理）；`.github/workflows/ci.yml`；`scripts/check-root-manifest.mjs`；`scripts/check-doc-anchors.mjs`；`scripts/check-lib-drift.mjs`；`scripts/verify-install.sh`。
