# Hotline v1 实现设计

> 状态：2026-12-17 与用户确认后开始实现。需求以[需求规格](2026-12-17-hotline-requirements.md)为准；本文件记录实现边界、模块划分和 host/client 协议，供并行开发与验收使用。

## 1. 已确认的决定

- 进入语音模式（快捷键、输入框快捷键、点麦克风）即打开“直接说话”窗口：窗口内不需要唤醒词。窗口结束后，有唤醒词时回到待唤醒；没有唤醒词时保持可直接说。再次按快捷键或点麦克风退出语音模式。
- 打开“始终待机监听”时，未进入语音模式也可以由唤醒词发起对话并路由到绑定会话。
- `hotline_speak` 只要至少一个 DSH 页面保持打开就可以播放；默认不自动朗读只约束模型普通回复。
- 设置清单：
  - 删除：`mode`、`wakeWord`、`autoSend`、`autoResume`、`idleTimeoutMinutes`、`interruptLevel`、`bargeInMode`。
  - 新增：`wakeNames`、`defaultTargetSession`、`asrBackend`、`allowLocalFallback`、`backgroundListening`、`followUpWindowMs`、`previewMs`、`interruptMode`、`runningMessageMode`。
  - 默认：`ttsEngine=deepseek`、`readAloud=off`、`asrBackend=deepseek`、`allowLocalFallback=false`、`backgroundListening=false`、`followUpWindowMs=10000`、`previewMs=2000`、`interruptMode=open`、`runningMessageMode=steer`。
  - 保留：现有 TTS 引擎与模型、音色/语速、OpenAI/MiMo、字幕/状态条、纠错词、LLM 纠错、口语化提示、工具提示音、`echoGateDb`、`yieldMs`、`backchannelYield`、`bargeInSalvage`、快捷键、局域网、模型源/缓存、自动朗读、本地 ASR 的 `senseVoice`/`senseITN`（只服务本地后端，`senseVoice` 默认关）。
- 唤醒词模型从 ModelScope 作者仓库 `pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20` 固定 revision `541d04e28be57efc6fdf46a341da09e043a37b52` 逐文件下载，沿用现有 SHA-256 校验、断点续传、超时和下载状态；下载白名单增加 `modelscope.cn`。
- 兼容声明收窄到 DSH `>=0.3.0-rc.2 <0.4.0-0`；已验证 `0.3.0-rc.2`、`0.3.0-rc.4`、`0.3.0-rc.5`（rc.4 完成独立 profile 真实端到端验收，rc.5 完成锚点与双端类型补验）；历史 0.1/0.2 证据保留归档，不再作为受支持矩阵。

## 2. 总体结构

采用以 host 为中心的语音管线。浏览器只负责采集、回声处理、页面焦点/可见性上报、音频播放和界面；host 负责唤醒词、路由、整段 ASR、预览计时、发送策略、TTS 队列和播放回执。

```text
DSH 页面（任意数量）
  ├─ SSE /hotline/stream?tabId=...       ← state / collector / audio / preview / notice
  ├─ POST /hotline/presence              焦点、可见性、当前会话
  ├─ POST /hotline/audio                 f32le 16k 单声道 PCM（只有收音页发送）
  ├─ POST /hotline/control               ptt / interrupt / stop / preview-cancel / capture-error
  └─ POST /hotline/playback              播放完成回执（hotline_speak 阻塞用）
host 插件
  ├─ listener（状态机、收音页、VAD、分段、预览、后续窗口、打断/停止）
  ├─ KWS worker（sherpa-onnx KeywordSpotter；模型懒下载；关键词拼音校验）
  ├─ 唤醒词注册表 + 目标路由 + 发送（runningMessageMode）
  ├─ DSH speechToText / textToSpeech 适配（DeepSeek；可选本地回退）
  ├─ TTS 队列（全局一次一份）+ DeepSeek TTS 引擎 + 播放回执
  ├─ hotline_register / hotline_speak 工具
  └─ 设置、模型状态、试听、既有离线 TTS 引擎
```

### 2.1 复用与退役

复用：

- 采集：`audio-worklet.ts`、`resample.ts`，从 `asr.ts` 抽取 `getUserMedia`、AudioWorklet/ScriptProcessor 回退、启动/停止竞态守卫、电平。
- 回声处理：`aec.ts`（NLMS、bulk delay 估计、双讲冻结）与 `client.tsx` 的回声参考池、残差地板/峰值门控；`echoGateDb`、`bargeInSalvage` 继续生效。
- 播放：`audio-engine.ts` 的 Web Audio 句级调度、`<audio>` 降级、挂起恢复、字幕；扩展播放结束/失败回执。
- TTS：`tts-queue.ts` 的分句、SSE 帧、取消、空音频过滤、退避与关闭守卫；扩展全局串行、utterance 元数据、禁止 DeepSeek 重试、播放回执关联。
- 设置：`settings-schema.ts` 的 schema/Config 双层结构、`settings-store.ts`、`settings-http-scope.ts`、设置表单控件、i18n。
- 本地 ASR：`asr-host.ts`（zipformer2、Silero VAD、SenseVoice）保留为 `asrBackend=local` 或回退路径，只在被选择或回退时下载/加载。
- 文本：`asr-replacements.ts`、`llm-correct.ts`、`prompts.ts`、`segmenter.ts`、`engine-kind.ts`、`redact.ts`、`security.ts`。

退役：

- 客户端 `toggle/hold/once` 状态机、文本唤醒匹配（`wakeword.ts`）、草稿回填与自动发送、`draft-compose.ts`、客户端 `steer-submit.ts`、`once-hint.ts` 的模式分键、空闲自动退出、实时 partial 字幕、旧 `bargeInMode` 三档语义。
- 旧 HTTP 路由 `/asr`、`/focus`、`/mode`、`/cancel` 由新协议替代；`/toggle` 保留名称但改为“语音模式开关”。
- 旧客户端 `asr.ts` 的交互状态机退役并已删除（连同 `wakeword.ts`、`draft-compose.ts`、`steer-submit.ts`、`once-hint.ts` 及只测这些旧行为的 18 个测试；用户确认删除）。采集与回声代码迁移到新模块并由新测试覆盖其历史不变量。

## 3. host 模块

| 模块 | 责任 | 主要接口 |
|---|---|---|
| `src/dsh-speech.ts` | 可选读取 DSH `speechToText`/`textToSpeech`；Provider 可用性；DeepSeek ASR/TTS；错误码映射；PCM→WAV；文本切段；不重试 | `createSpeechAdapter(ctx)`、`status()`、`transcribe(wav, signal)`、`synthesize(text, signal)` |
| `src/tts-deepseek.ts` | `TtsEngine` 实现的 DeepSeek 引擎；24k PCM 封 WAV；不重试；忽略 Hotline 音色/语速 | `new DeepSeekTtsEngine(adapter, status)` |
| `src/wake-words.ts` | `pinyin-pro` 转 token；`tokens.txt` 校验；关键词行生成；拒绝原因 | `generateWakeTokens(name, tokens)`、`validateWakeName(name, tokens)` |
| `src/kws-model.ts` | KWS 模型清单、下载、缓存、SHA；ModelScope 白名单；状态 | `ensureKwsModel(opts)` |
| `src/kws-worker.ts` | 独立 worker：加载 `KeywordSpotter`，喂 PCM，返回命中；`numThreads:1` | worker 消息协议 |
| `src/kws.ts` | KWS 运行时：模型/关键词变化时重启 worker；可注入假 backend；状态 | `createKwsRuntime({backend})` |
| `src/wake-registry.ts` | 唤醒词列表 CRUD、Agent 注册、用户优先、绑定、默认目标、路由解析 | `createWakeRegistry({get, set, validate})` |
| `src/outbound.ts` | 发送到任意会话：`runningMessageMode` 三态；冷会话恢复；错误映射 | `createOutbound(ctx)`、`deliver(targets, text, mode, signal)` |
| `src/listener.ts` | 收音页、KWS/VAD、分段、ASR、预览、后续窗口、打断/停止、状态广播 | `createListener(deps)` |
| `src/speech-coordinator.ts` | 全局 TTS 队列封装：自动朗读与工具朗读串行；utterance 统计；播放回执；停止/打断时返回 interrupted | `speakTool(...)`、`enqueueAutoRead(...)`、`ack(...)`、`stop(...)`、`interrupt(...)` |
| `src/tools.ts` | `hotline_register`、`hotline_speak` 工具定义；参数校验；调用 registry/coordinator | `registerTools(ctx, deps)` |
| `src/index.ts` | 装配、路由、SSE、设置、既有 TTS 引擎、模型状态、口语化提示、llm tap | — |

### 3.1 状态机

host 维护：

- `voiceMode`: 显式语音模式是否开启；`activeSessionId`（进入时的会话）；`defaultTargetSession` 持久化设置。
- `currentTargets`: 最近一次语音消息的目标会话集合；来源 `wake | speaking | default | followup`。
- `awakeUntil`: 后续窗口截止时间。进入语音模式、唤醒命中、消息发送、朗读开始/结束时重新计时（`followUpWindowMs`）。没有唤醒词时，只要监听开启就保持可直接说。
- `speakingSessionIds`: 当前或最近朗读的来源会话（自动朗读的会话或 `hotline_speak` 的调用会话）；用于“打断后发给刚才正在朗读的 Agent”。
- `phase`: `off | standby | awake | recording | transcribing | preview | speaking`（UI 主状态；`awakeUntil` 单独给出）。
- 收音页：`collectorTabId` 与 `captureId`。需要监听的条件：`voiceMode` 或（`backgroundListening` 且存在唤醒词）。有监听需求时从已连接 SSE 页面选择：语音模式优先进入语音模式的页面，其次有焦点的页面，再其次第一个页面；关闭页面时立即切换或停止。全部页面关闭时停止采集；语音模式同时退出。
- 唤醒后：`currentTargets` = 唤醒词绑定的会话；`wakeName` 记录；清除 `speakingSessionIds` 的打断归属。没有绑定时只提示，不发送、不切换目标。
- 后续窗口内直接说话：发给 `currentTargets`（无则默认目标）。窗口结束回到待唤醒（有唤醒词时）。
- 打断：停止当前朗读并清空队列；目标取 `speakingSessionIds`（没有则默认目标）；立即开始录下一句。唤醒词打断时目标取唤醒绑定。
- 停止：只停止朗读并清空队列；不录音；后续 auto-read 句子不再朗读（按回合静音到下一个回合），`hotline_speak` 返回 interrupted。
- 预览：识别完成且 `previewMs > 0` 且存在有焦点的页面时，创建预览并在 `previewMs` 后发送；焦点变化或丢失时立即发送；`Esc` 发取消。无焦点或 `previewMs=0` 时直接发送。
- 超过 120 秒或 8 MiB 的录音不提交 ASR，提示 `audio_too_long`。

### 3.2 音频分段

- 客户端上传 f32le 16k 单声道 PCM；host 转成 `Float32Array`。
- host 维护最近约 2 秒 PCM 的预录环，以及一个持续运行的 Silero VAD。
- 唤醒词命中、按住 `Ctrl`、或已醒着检测到语音时，从预录环起点开始组段；端点由 VAD 静音（`silenceMs`）或 `Ctrl` 松开触发。
- 唤醒词与命令连说时，段落包含唤醒词；整句原样发送。只听到唤醒词（最终文本为空、或规范化后等于唤醒词）时发送固定文案：
  `（用户只说了唤醒词“A”，没有说具体内容，可能希望你继续）`
- 语音系统提示另注入 `hotline:voice-wake` 节：只要本会话绑定了唤醒词，每一步 system prompt 都列出这些唤醒词并说明消息开头的唤醒词只是呼叫口令、需要忽略；用户消息本身不改写。该节不依赖 `spokenFormat` 与后续窗口状态，由 `wakePrompt` 生成。
- 录音在 120 秒时停止并报错；不自动切分或重试计费请求。
- ASR 完成后的处理顺序：`asrReplacements` →（可选）`llmCorrect` → 决定消息 → 预览/发送。

### 3.3 VAD 与打断

- VAD 使用 Silero（复用现有模型与下载器）。host 在 `/hotline/audio` 响应中返回当前帧 `isSpeech`。
- `interruptMode=open`：播放期间客户端用 host 返回的 `isSpeech` 做连续帧确认，并用既有回声地板/峰值门控（`echoGateDb`）确认后发 `interrupt`；host 停止朗读、清空队列、从预录环组段并开始录音。
- `interruptMode=hold`：只有按住 `Ctrl` 发 `ptt-start` 才打断（且只在 DSH 页面有焦点时生效）。
- `interruptMode=off`：开口不打断；`Ctrl` 说话和唤醒词仍可打断。
- 唤醒词命中时无论哪种模式都停止当前朗读（若绑定存在），并从预录环开始新段。
- `bargeInSalvage=false` 时，打断后的新段不带打断前的预录音频；默认带上。

### 3.4 发送策略

目标会话按 `runningMessageMode`：

- `steer`：运行中 `agent.steer`；空闲 `agent.followup`。
- `queue`：`agent.followup`。
- `cancel`：运行中先 `agent.cancel({kind:'user'})`，再发新消息。
- 优先使用 `ctx.get('sessionController').prompt({requestId, sessionId, mode, content}, signal)`（可恢复冷会话、按 requestId 幂等、source 为 user）；Web 组合没有 `sessionController` 时，退回 `ctx.get('agents')` + 手工构造 `UserMessage`（`source: {kind:'user'}`）。
- 群发名对每个绑定会话发送一次；发送失败要提示，不要静默。
- 发送结果决定预览结束状态；`hotline_speak` 的打断不经过 `exec.signal`，保证返回“被用户打断”而不是工具错误。

### 3.5 唤醒词注册表

- 字段：`wakeNames: Array<{name, type:'exclusive'|'group', sessions:string[], typeSource:'user'|'agent', bindingSource:'user'|'agent'}>`。
- Agent 注册：名字不存在则创建并绑定当前会话；存在时，`typeSource=user` 保留类型，`bindingSource=user` 保留绑定；否则按类型更新（独占替换为新会话，群发追加当前会话）。
- 用户新增/修改：`typeSource` 与/或 `bindingSource` 置 `user`；删除直接移除。
- 用户和 Agent 共用同一注册表并持久化到 `hotline.settings.json`。唤醒词变更触发 KWS 关键词重建与模型准备；没有唤醒词时 KWS 不工作。
- 默认目标：`defaultTargetSession` 设置；进入语音模式时设为进入的会话并持久化；菜单/设置可改。切换可见页面不改变默认目标。

### 3.6 工具

- `hotline_register({name, type})`：校验中文唤醒词与 token；无效立即报错；成功返回绑定结果和 KWS 状态提示。
- `hotline_speak({text})`：校验非空；按当前 Hotline TTS 引擎入全局队列；阻塞到播放完成或被打断；成功返回完成，用户打断/停止返回“被用户打断”；TTS 不可用、无页面、播放失败返回工具错误；不自动重试已提交请求。
- 工具输出为英文简短文本，便于模型处理；用户可见提示由宿主事件和词典提供。工具描述说明计费、打断语义和“不要重复朗读”。

## 4. host/client 协议

### 4.1 HTTP

| 方法与路径 | 请求 | 响应/说明 |
|---|---|---|
| `GET /hotline/config` | — | 客户端引导配置：`previewMs`、`followUpWindowMs`、`interruptMode`、`runningMessageMode`、`backgroundListening`、`readAloud`、显示设置、快捷键、`wakeNames`、`defaultTargetSession`、`ttsEngine`、`asrBackend`、`allowLocalFallback`、`echoGateDb`、`silenceMs`、`yieldMs`、`bargeInSalvage`、`backchannelYield`、`ttsStatus`、`kwsStatus` 等 |
| `POST /hotline/toggle` | `{on, sessionId?, tabId, lang?}` | 进入/退出语音模式；进入时设置默认目标为 `sessionId`；返回状态摘要 |
| `POST /hotline/presence` | `{tabId, focused, visible, sessionId?}` | 上报页面焦点/可见性；预览期间焦点丢失立即发送；返回 `{ok}` |
| `POST /hotline/audio?captureId=...&tabId=...` | f32le PCM 正文（单帧或少量帧） | 仅收音页；返回 `{ok, isSpeech}`；captureId 失效返回 409 |
| `POST /hotline/control` | `{action:'ptt-start'|'ptt-end'|'ptt-cancel'|'interrupt'|'stop'|'preview-cancel'|'capture-error', tabId, id?, code?}` | 控制意图；`stop` 与 `preview-cancel` 要求当前有焦点页面；`ptt-start/end` 要求主叫标签页有焦点 |
| `POST /hotline/playback` | `{tabId, playbackId, sentenceId?, event:'done'|'failed'}` | 播放回执；用于 `hotline_speak` 完成判定 |
| `POST /hotline/wake-words` | `{action:'add'|'update'|'delete', name, type?, sessions?, originalName?}` | 用户管理唤醒词；校验并持久化；返回列表与 KWS 状态 |
| `GET /hotline/wake-words` | — | 列表、KWS 状态、模型状态 |
| `POST /hotline/target` | `{sessionId}` | 设置默认目标并持久化；`sessionId=''` 清除 |
| 既有 `/settings`、`/preview`、`/presets`、`/models/*`、`/voices` | 保留 | 模型状态补充 KWS；试听支持 deepseek 引擎；设置写入触发 KWS 重建 |

旧 `/asr`、`/focus`、`/mode`、`/cancel` 不再由新客户端使用；实现完成后删除对应旧逻辑。

### 4.2 SSE 事件（`GET /hotline/stream?tabId=...`）

| 事件 | 载荷 |
|---|---|
| `state` | `{voiceMode, activeSessionId, collectorTabId, captureId, phase, awakeUntil, currentTargets, targetSource, wakeName, speakingSessions, previewId, kws, tts}` |
| `collector` | `{tabId, active, captureId, reason?}`；只有 `tabId === 自己的 TAB_ID` 且 `active` 时开始采集 |
| `display` | 既有显示类设置 |
| `wake` | `{name, targetSessions}`；仅收音页播放短提示音 |
| `preview` | `{id, text, targetSessions, previewMs, expiresAt, kind:'command'|'wake-only'}`；有焦点的页面显示 |
| `preview-end` | `{id, status:'sent'|'cancelled'|'error', errorCode?}` |
| `notice` | `{code, scope, level:'info'|'warn'|'error'}`；客户端翻译；5 秒自动清除，持续状态另由 `state.kws/tts` 给出 |
| `audio` | 原有 `TtsChunkFrame`，扩展 `playbackId`、`sentenceIndex`、`sentenceCount`、`targetTabId`；只发给播放目标页 |
| `audio-stop` | `{reason:'interrupt'|'stop'|'wake'|'cancelled', playbackId?}`；目标页立即清空播放缓冲 |
| `tts-*` | 保留必要的错误/跳过提示；DeepSeek 不重试，不再产生 `tts-retry` |

初始连接时发送 `state`、`collector`、`display`。多标签页时，每个页面有自己的 SSE；音频只发给播放目标页（监听期间优先收音页，否则聚焦页或唯一页面）。

### 4.3 客户端职责

- 新 `src/mic-capture.ts`：采集、重采样、电平、AEC/NLMS、回声地板与峰值、预录环（如需）、启动/停止竞态守卫。
- 新 `src/voice-controller.ts`：SSE 状态、收音页认领、音频上传、PTT 键、Esc 优先级、预览展示、播放回执、提示与状态。
- `src/client.tsx`：保留槽位、设置、字幕、状态条、麦克风菜单、快捷键、播放引擎接入；重写交互状态和 UI；删除旧模式/草稿/发送分支。
- 设置卡片：新增唤醒词管理、默认目标、ASR 后端、预览/后续窗口、打断模式、运行中策略、后台监听；删除冲突旧项；DeepSeek 下隐藏不适用的音色/语速控件并说明跟随 DSH。
- 会话列表与标题从 DSH 客户端 `ctx.sessions.list` 读取，经 `VoiceSlotActions`/设置卡参数传给组件；不新增 host 会话列表端点。

### 4.4 Esc 与快捷键

- `Esc`：有待发送预览 → 取消预览；正在朗读 → 停止朗读；否则 600ms 内连按两次 → 退出语音模式。输入框/可编辑区域内不抢 Esc。
- `Ctrl` 按住：只在当前页面有焦点且正在监听时；按下发 `ptt-start`，松开发 `ptt-end`；播放中按下立即打断并开始录下一句。
- `Ctrl+Shift+V` 与输入框 `Alt+Enter`：沿用切换语音模式；再次触发退出。
- 麦克风点击：未在语音模式时进入并打开直接说话窗口；已在语音模式时退出。

## 5. 设置与文档

- `settings-schema.ts` 同时更新 `VoiceSettingsValue`、`Config`、`VOICE_SETTINGS_DEFAULTS`、schema 和 `DESC`；`build.mjs` 的 `INDEX_DTS` 手工同步。
- `settings-form.tsx`、`strings.ts`、`effective-pending.ts`、`settings-view.ts` 同步；`CONTEXT.md`、插件 `README.md`/`README.en.md` 的设置表必须包含所有新键并删除旧键。
- 新增设置文档章节：`docs/plan/2026-12-17-hotline-settings.md`，逐项列出保留/删除/新增和迁移说明。
- `ttsEngine=deepseek` 启用：`engine-kind.ts` 将 `deepseek` 设为 enabled；其他引擎保留；默认值和 UI 同步。
- 兼容收窄：`engines.dsh`、Node 版本、CI 矩阵、`verify-dual.sh`、`check-engines-matrix.mjs`、`check-anchors`、`typecheck-dual.sh`、README/CONTEXT/compat-contract/STATE；历史证据归档保留。
- KWS 模型许可写入 `ACKNOWLEDGMENTS.md`、`THIRD_PARTY_NOTICES.md`（Apache-2.0，模型名、来源、SHA）；`pinyin-pro` 许可（MIT）写入依赖说明和 notices。

## 6. 测试与验收

- 假 `speechToText`/`textToSpeech`/KWS/`sessionController`/`agents`/浏览器音频；不调用真实付费接口。
- 新增行为测试：
  - 唤醒词 token 生成、拒绝、KWS 命中/未命中、多关键词、模型下载校验（stub fetch）。
  - 注册表：独占/群发、用户优先、删除、默认目标、路由。
  - 发送：steer/queue/cancel 三态、冷会话、source user、错误。
  - listener：进入即直接说、唤醒词+命令整句、仅唤醒词固定文案、无绑定提示、后续窗口、预览与 Esc 取消、无焦点直接发送、停止与打断、120 秒限制、DeepSeek 失败与本地回退开关。
  - 播放：`hotline_speak` 阻塞/打断返回、多 Agent 串行、不重试、DeepSeek 24k PCM→WAV、TTS 不可用不切换。
  - 客户端：收音页认领/切换、隐藏页继续采集、PTT、Esc 优先级、播放回执、预览显示。
- 旧测试按“旧行为退役 / 迁移到底层模块 / 改写为新行为”分类；不删除仍有价值的安全、下载、AEC、播放、TTS 引擎测试。
- 验证门：`just check`、`just check-engines`、`just check-anchors`、`just verify-install`、`just check-doc-anchors`；独立 reviewer 在提交前审阅改动并复跑。
- 手工验收（不列入默认自动化）：真实 DeepSeek ASR/TTS、多浏览器后台、真实麦克风与 KWS。未执行前明确标注未验证。

## 7. 并行分工与提交

第一波（互不依赖）：

- `speech`：DSH 语音适配、DeepSeek TTS 引擎与测试。
- `kws`：唤醒词 token、KWS 模型/worker/runtime 与测试。
- `capture`：客户端采集/AEC/回声参考抽取与迁移测试。
- `tts-playback`：TTS 队列扩展（全局串行、元数据、不重试、回执）与播放引擎回执测试。
- `routing`：唤醒词注册表、发送策略与测试。

第二波（依赖第一波契约）：host listener 装配、客户端 controller/UI、设置与词典、兼容与文档。

提交规则：每批改动由一个未参与该批实现的 agent 独立审阅；审阅通过并跑对应验证后再提交。不推远程、不推 tag、不执行 npm 发布。


## 现态符号锚点

以下符号是 v1 现态实现的关键入口，文档锚点检查以它们为准（历史 ADR 与归档文档保留原时点记录）：

- `createListener`（`src/listener.ts`）：host 监听管线工厂；`handleWakeHit` 处理唤醒命中；`finalizeRecording` 收尾识别并路由。
- `createSpeechCoordinator`、`ackTimeoutMs`（`src/speech-coordinator.ts`）：全局串行 TTS 协调器与回执兜底。
- `skipPlayback`（`src/audio-engine.ts`）：按 playbackId 局部清理播放缓冲。
- `createKwsRuntime`（`src/kws.ts`）、`createWakeRegistry`（`src/wake-registry.ts`）：唤醒词运行时与注册表。
- `handleSpeechResponse`（`src/voice-controller.ts`）：浏览器端打断确认与 `confirmCount` 双帧门槛。
- `createAsrReplacer`（`src/asr-replacements.ts`）、`OpenAiTtsEngine`（`src/tts-openai.ts`）：保留的既有能力。
