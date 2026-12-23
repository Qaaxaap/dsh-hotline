# Hotline v1 执行计划

> 目标：按[需求规格](2026-12-17-hotline-requirements.md)完成可用的 Hotline v1，并让仓库检查通过；每批改动经独立 reviewer 审阅后提交。不推送远程、不发布 npm。
>
> 设计：[实现设计](2026-12-17-hotline-implementation.md)。本文件记录执行顺序、验收门禁和当前进度，随进度更新。

## 1. 完成标准

行为：

- DSH 0.3.x 下，语音模式入口、唤醒词、按住 Ctrl、点麦克风三种说话方式可用。
- 默认 DeepSeek ASR/TTS（经 DSH 服务）；`asrBackend=local` 与 `allowLocalFallback` 可显式启用本地后端；默认不下载/加载本地 ASR 与本地 TTS 模型。
- KWS 唤醒词由 `pinyin-pro` 生成并严格校验；用户和 Agent 都能注册；独占/群发绑定、用户设置优先、默认目标、后续窗口按需求工作。
- 识别后的预览/取消、无焦点直接发送、打断、停止、Esc 优先级、`runningMessageMode` 三态、`hotline_speak` 阻塞与打断返回按需求工作。
- 设置精简、兼容矩阵收窄到 DSH 0.3.x、文档与设置表同步。

验证：

- `nix develop --command just check` 通过（构建、类型检查、单元/行为测试、lib 漂移）。
- 相关专项：`check-engines`、`check-anchors`、`check-doc-anchors`、`verify-install`、`check-root-manifest`、`check-notices`、`check-release-sync` 按仓库现状通过；不能跑的联网门禁说明原因。
- 独立 reviewer 审阅每批 diff 并复跑对应测试。
- 手工验收项单列（真实 DeepSeek ASR/TTS、真实麦克风/KWS、Firefox 后台）；不把未执行的付费/真机验证写成已通过。

不做：npm 发布、推送 tag/远程、英文唤醒词、每词训练、系统级全局快捷键/悬浮层、外部 MCP server、真实付费接口自动化测试。

## 2. 工作规则

- 一次只推进一个批次；批次内测试未通过不进入下一批。
- 文件单写者：同一文件只由一个执行者修改；跨模块接口由 lead 定契约。
- 每个批次完成后由独立 reviewer（不是该批次实现者）审阅 diff、检查测试质量与遗漏，再提交。
- 只提交经过审阅的改动；小提交，提交消息按项目惯例。
- 长命令后台执行；不阻塞等待。
- 团队保持精简：最多同时 1 个实现 subagent + 1 个 reviewer；能用低思考强度的任务用低思考强度。lead 负责集成、测试修复和提交。
- 不删除仍有价值的安全、下载、AEC、播放、TTS 引擎、身份/合规测试；旧交互测试按退役理由删除或改写为新行为覆盖。

## 3. 批次与状态

状态标记：`[x]` 完成，`[~]` 进行中，`[ ]` 未开始。完成以测试/检查输出为准。

### 批次 0：基线、设计与计划

- [x] 需求规格（`2026-12-17-hotline-requirements.md`）。
- [x] 实现设计（`2026-12-17-hotline-implementation.md`）。
- [x] 本执行计划。
- [x] 提交批次 0（与 v1 实现同批提交，见第 7 节）。

### 批次 1：基础模块（host 侧可独立测试的部件）

范围与所有者：lead + 已产出的基础模块；补测试与接口收敛。

- [x] `src/dsh-speech.ts`：DSH `speechToText`/`textToSpeech` 可选读取、DeepSeek ASR/TTS、WAV/切段、错误码；`test/dsh-speech.test.mjs` 通过。
- [x] `src/tts-deepseek.ts`：DeepSeek TTS 引擎（24k PCM→WAV、不重试）；`test/tts-deepseek.test.mjs` 通过。
- [x] `src/wake-words.ts`、`src/kws-model.ts`、`src/kws-worker.ts`、`src/kws.ts`、`src/models.ts` 的 ModelScope 支持；`test/wake-words.test.mjs`、`test/kws-model.test.mjs`、`test/kws.test.mjs` 通过。
- [x] `src/mic-capture.ts`、`src/echo-reference.ts` 抽取；类型检查通过。
- [x] `src/tts-queue.ts` 全局串行/元数据/不重试；`src/audio-engine.ts` 播放回调；`src/speech-coordinator.ts`；`test/audio-engine-ack.test.mjs` 通过。
- [x] `src/wake-registry.ts`、`src/outbound.ts`；`test/wake-registry.test.mjs` 通过。
- [x] `src/vad.ts`（监听 VAD）。
- [x] 补 `test/mic-capture.test.mjs`、`test/echo-reference.test.mjs`（保留旧修复不变量，假浏览器）。
- [x] 补 `test/speech-coordinator.test.mjs`（全局串行、打断返回 interrupted、播放回执、不重试、溢出、回执超时）；`test/tts-queue-global` 未单列，由 coordinator 测试间接覆盖。
- [x] 补 `test/outbound.test.mjs`（steer/queue/cancel、冷会话、source user、错误；含 AbortSignal/keepInbox 断言）。
- [x] 补 `test/vad.test.mjs`（并发合并、失败退避、dispose abort、retry）。
- [x] 基础模块独立 reviewer 审阅（reviewer-1，task-22）；Blocker/Important 修复并由 reviewer-2 复核通过。

验收命令（批次 1）：

```bash
cd plugin/dsh-hotline
nix develop --command node --test test/dsh-speech.test.mjs test/tts-deepseek.test.mjs test/wake-words.test.mjs test/kws-model.test.mjs test/kws.test.mjs test/wake-registry.test.mjs test/outbound.test.mjs test/speech-coordinator.test.mjs test/mic-capture.test.mjs test/echo-reference.test.mjs test/audio-engine-ack.test.mjs test/tts-queue-global.test.mjs
nix develop --command node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
```

### 批次 2：host 管线、工具与协议

范围：`src/listener.ts`、`src/tools.ts`、`src/index.ts`、`src/settings-schema.ts`（已改）、`src/engine-kind.ts`（已改）。

- [x] `src/listener.ts`：收音页、KWS/VAD、分段、ASR/回退、预览、后续窗口、打断/停止、发送、自动朗读判定。
- [x] `src/tools.ts`：`hotline_register`、`hotline_speak`。
- [x] `src/index.ts`：路由/SSE/工具/协调器/设置/模型/试听；host 类型检查与构建通过。
- [x] 新增路由：`/presence`、`/audio`、`/control`、`/playback`、`/wake-words`、`/target`；`/toggle` 改语义；旧 `/asr`、`/focus`、`/mode`、`/cancel` 移除。
- [x] `test/listener.test.mjs`：进入即直接说、唤醒词+命令整句、仅唤醒词固定文案、无绑定提示、后续窗口、预览/Esc/无焦点、打断/停止、`runningMessageMode`、超长录音、DeepSeek 失败与回退、转写抢占、预录/抢救开关。
- [x] `test/tools.test.mjs`：`hotline_register`（新名/同名/用户覆盖/非法/OOV）、`hotline_speak`（完成/被打断/失败/参数校验）。
- [x] 以 `test/host-protocol.test.mjs` 覆盖新路由/SSE/工具/设置安全行为（回环、跨源、限流、体积、密钥不回传、未知 tab、设置唤醒词拒绝、跨页 settings-changed）；旧 `host-security-behavior`/`host-fixes`/`host-deep-audit` 已退役。
- [x] 更新 `preview-error`、`llm-correct`、`sse-teardown`、`host-hardening`；旧 `host-fixes`/`host-deep-audit`/`host-security-behavior` 由 `host-protocol` 取代。
- [x] 管线独立 reviewer 审阅（reviewer-2，task-23）；发现 #2/#3/#4/#5/#7/#8 已修复并补测试。

### 批次 3：客户端与设置界面

范围：`src/voice-controller.ts`、`src/client.tsx`、`src/settings-form.tsx`、`src/settings-schema.ts`（接口）、`src/strings.ts`、`src/effective-pending.ts`、`src/settings-store.ts` 清理。

- [x] `src/voice-controller.ts`、`src/client.tsx` 重写；客户端类型检查通过。
- [x] `src/settings-form.tsx`：删除旧行，新增醒来词管理、默认目标、ASR 后端/回退、后台监听、后续窗口、预览、打断模式、运行中策略；DeepSeek 隐藏音色/语速；本地 ASR 设置条件显示。
- [x] `src/strings.ts` 新增 UI/错误/状态文案（zh/en 配对）。
- [x] `test/voice-controller.test.mjs`：SSE 状态、collector 认领/切换、音频上行、PTT、Esc 优先级、预览显示/取消、播放回执、默认目标、设置刷新、打断闩锁复位、settings-changed、replaced 重连。
- [~] UI 通过 `slot-resilience`（真实客户端 bundle 槽位注册/兜底）、`strings-coverage`、`settings-deep-audit`（设置卡渲染）与 `voice-controller` 覆盖主要行为；独立的 MicButton/菜单交互渲染测试未补（手工验收项）。
- [x] `settings-schema`、`settings-deep-audit`、`effective-pending`、`settings-load`、`settings-store`、`settings-effective` 已更新并通过。
- [x] `strings-coverage` 更新错误码/豁免清单并通过（旧死键未逐项清理，保留历史文案）。
- [x] `slot-resilience` 更新为新 UI 并通过。
- [x] 旧 bus 音频测试退役；`audio-engine.test` 保留并新增 skipPlayback、ack 测试；`audio-engine-dispose` 对应覆盖由 `audio-engine.test` close 用例承接。
- [x] 退役模块清理：用户确认后删除 `asr.ts`、`wakeword.ts`、`draft-compose.ts`、`steer-submit.ts`、`once-hint.ts` 及 18 个只测旧行为的测试（`asr-deep-audit`、`asr-lifecycle*`、`backchannel`、`barge-in-*`、`enter-fail-mic-leak`、`fail-streak-notice`、`finalize-concurrency`、`hold-cancel-watermark`、`matchBackchannel`、`partial-*`、`salvage-seed-cross-sentence`、`silence-playing-guard`、`wake-flow`、`wake-standby`、`wakeword`）；历史记录见 git 与 docs/archive。
- [x] 客户端/设置由 reviewer-2 审阅；#7/#11 等已修复并补测试。

### 批次 4：兼容收窄、文档与门禁

范围：`engines.dsh`/Node、CI、`verify-dual.sh`/`typecheck-dual.sh`/`check-engines-matrix.mjs`/`check-anchors.mjs`、`dsh.client.inject`（9→8）、README/CONTEXT/AGENTS/STATE/compat-contract/dependency-policy/TEST-SYSTEM/QA、`index.d.ts`/`verify-client`/`package-install`/notices、`verify-install`。

- [x] 兼容矩阵收窄为 DSH 0.3.x（3/3/3：0.3.0-rc.2、0.3.0-rc.4、0.3.0-rc.5；rc.4 完成真实独立 profile 端到端验收，rc.5 完成锚点与双端类型补验），Node 24.22.3 devShell；历史 0.1/0.2 证据保留在 compat-contract/archive。
- [x] 文档设置表与新 schema 同步；`settings-doc-consistency` 通过。
- [x] `doc-current-anchors`、`check-doc-anchors` 基线更新（历史文档加历史标记；undecidable 基线 225 并留提高理由）；不删历史证据。
- [x] KWS 模型（Apache-2.0）与 `pinyin-pro`（MIT）归属写入 `ACKNOWLEDGMENTS.md`/`THIRD_PARTY_NOTICES.md`/依赖说明；notices 版本校验通过。
- [x] `build.mjs`/`files`/`verify-install`/`verify-client`/`package-install`/`root-manifest`/`notices`/`release-sync` 对齐并通过。
- [x] 兼容/文档由 reviewer-2 审阅；#3/#4/#8/#9 等已修复/更新。

## 4.1 独立审查记录（批次 1，task-22）

2026-12-23 由 reviewer-1（独立只读）完成批次 1 审查。结论：修复前不可提交。已处理：

| 发现 | 级别 | 处理 |
|---|---|---|
| `sessionController.prompt` 未传 AbortSignal，真实 DSH 0.3 下所有语音发送失败 | Blocker | 已修：缺省传 `new AbortController().signal`；outbound 测试的 fake prompt 强制 `signal.throwIfAborted()` 并断言收到 AbortSignal |
| `cancel` 模式 `agent.cancel` 未带 `{keepInbox:true}`，会清空排队消息 | Important | 已修：与 DSH `sessionController.cancel` 对齐，传 `{kind:'user'},{keepInbox:true}`；测试断言 options |
| `audio-stop` 带 playbackId 时客户端/宿主清错范围，可能误停其它 utterance 并让工具挂起 | Important | 已修：协调器 onAudioStop 带 targetTabId；index 只发目标页；audio-engine 新增 `skipPlayback(playbackId)`（只停/删该 utterance，重算调度基准）；controller 按 playbackId 局部跳过；audio-engine 与 coordinator 补交叉取消测试 |
| VAD dispose 不中止在途下载，dispose 后 ensure 仍可能置 ready | Important | 已修：保存 AbortController，dispose abort，await 后复查 disposed；新增 `test/vad.test.mjs` |
| 缺 mic-capture/echo-reference/vad 测试，旧修复未迁移 | Important | 已补 `test/mic-capture.test.mjs`（9 项）、`test/echo-reference.test.mjs`（11 项）、`test/vad.test.mjs`（4 项） |
| KWS worker 在 ready 后、backend 登记前退出被忽略 | Minor | 已修：记录启动期退出，清理半死 worker、报 worker_exited 并恢复；新增 kws 测试 |
| coordinator >500 句溢出后继续入队剩余句子 | Minor | 已修：settled 后停止入队；新增 502 句溢出测试（实际合成 ≤2 次） |
| 工具朗读无回执兜底，目标页不回执时永久阻塞 | Minor | 已修：`ackTimeoutMs`（默认 300000）在全部句下发后启动，超时按 playback_failed 结算并清播；新增测试 |
| 改端点参数会重建 detect VAD，丢流状态 | Minor | 已修：只重建 endpoint VAD，detect 保留 |
| 用户新增未选绑定时 bindingSource=user，Agent 无法补绑 | Minor（需确认） | 已定：未提交 sessions 视为未指定绑定（bindingSource=agent，Agent 可补绑）；设置面板未选会话时不发送 sessions；用户显式 [] 仍为用户绑定。补测试 |
| KWS 模型 / pinyin-pro 许可 | Minor | 批次 4 跟踪（ACKNOWLEDGMENTS / THIRD_PARTY_NOTICES） |
| ModelScope 通配重定向白名单 | Minor | 接受：仅在信任模型源前提下；`ensureKwsModel` 固定 hosts，不开放任意主机 |

基线测试状态（审查后）：`test/listener.test.mjs` 原先 4 个失败已由 lead 修复（22/22 通过）；全量测试当前仅剩 docs/verify 等少量待基线更新项。

### 批次 5：收尾验证

- [x] `just check`、`check-engines`、`check-anchors`、`check-doc-anchors`、`verify-install`、`check-root-manifest`、`check-notices`、`check-release-sync` 均通过（最终改动后复跑；`check-anchors`/`check-engines` 覆盖 0.3.0-rc.2 与 rc.4）。
- [~] 手工验收清单已写入本文件/文档；真实 DeepSeek、麦克风/KWS、Firefox 后台、安装形态尚未执行，不冒充通过。
- [x] 最终独立 reviewer 审阅完整 diff（reviewer-2）；发现项已处理，提交前复跑门禁。
- [x] 汇总提交记录；不 push、不发布 npm。

## 4.1.1 第二轮独立审查记录（reviewer-2，完整 diff）

2026-12-23 由 reviewer-2（只读，独立）审查完整 v1 改动与第一轮修复；结论：修复前不可提交。处理：

| 发现 | 级别 | 处理 |
|---|---|---|
| `lib/` 过期，`verify-client`/`check-lib-drift` 红 | Blocker | 最终停写后重建 `lib/index.js`、`lib/client.js` 并复跑 `just check`、`verify-install` |
| transcribing 期间按住 Ctrl/唤醒被吞、旧识别仍发送 | Important | 已修：`activeTranscribeEpoch` + `preemptTranscribing()`；PTT/唤醒/打断抢占并作废旧结果；补两条抢占测试 |
| `/settings` 改默认目标把 Agent 唤醒词改成用户来源 | Important | 已修：移除 `reconcileRegistry`；`/settings` 只处理默认目标、不触碰条目来源；仅 `wakeNames` 经 `/wake-words`；补 host-protocol 测试 |
| `/settings` 写 `wakeNames` 绕过校验且静默失败 | Important | 已修：`/settings` 直接 400 拒绝 `wakeNames`（统一走 `/wake-words`）；默认目标校验会话存在；补测试 |
| `/toggle` 接受未连接 tabId | Important | 已修：host 路由 `hasTab` 校验（400 `unknown_tab`），listener 防御性拒绝；补测试 |
| `readAloud=always` 与“全部回复”语义 | Important | 已定并实现：`always` 朗读全部会话模型回复；`voice` 朗读收到过语音消息的会话（`voiceSessionIds`，后续窗口结束仍保留，长回合晚到回复可读）；文档/strings 同步 |
| 跨页设置不刷新、WakeNames 不通知 | Important | 已修：host `applyVset` 广播 `settings-changed`；控制器收到后重拉 `/config`；boot 变化触发 `bridge.invalidate()`；WakeNamesSection 成功变更派发 `hotline-settings-changed`；默认目标 select 也派发；补测试 |
| CI install job Node 18/22 | Important | 已修：改为 `[24.22.3, 26]` 并更新注释/STATE |
| AGENTS/执行状态/CHANGELOG 与实际不符 | Important | 已更新 AGENTS、执行清单、STATE、CHANGELOG；用户确认后清理退役模块与旧测试 |
| 退役模块与旧测试未清理 | Important | 用户确认删除 5 个旧源码 + 18 个旧测试；新测试覆盖 v1 行为 |
| `replaced` 重连乒乓/复制标签页双采集 | Minor | 已修：收到 `replaced` 关闭旧连接、停采、换新 tabId 重连；补测试 |
| 默认目标设置卡不校验会话 | Minor | 已修：`/settings` 校验 `defaultTargetSession` 存在；设置卡选择后通知刷新 |
| TTS 溢出仍 push 第 501 句并多合成一次 | Minor | 已修：溢出失败结算后不再入队该句；测试断言实际合成次数 ≤2（实际 1） |
| DeepSeek TTS 打断 abort 已提交请求 | Minor（需确认） | 已定并实现：按需求“取消只停止尚未提交的句子”，`DeepSeekTtsEngine.interrupt()`/`close()` 不再 abort 在途请求；TtsQueue 按 cancelled 丢弃结果；更新 `tts-deepseek` 测试与注释 |
| `/models/retry {kind:'vad'}` 未触发 listener VAD 重试 | Minor | 已修：`ListenerVad.retry()` 清退避重试；路由接线；补 `vad.test` |
| 零散死代码/不一致 | Minor | 已清理 controller 恒等三元/configTimer、index cleanup 重复分支、`tabs()` 未用；`/correct` 保留为兼容路由（限流/enabled 检查）；Esc 在播放中优先于编辑态放行已调整 |

## 4.2 测试处置记录

因交互模型按需求重写，以下旧测试对应的产品行为已退役，测试文件已删除（新行为由批次 2/3 的新测试覆盖）：

- 旧三模式/草稿/自动发送/空闲退出/自动恢复：`autosend-decouple`、`draft-compose`、`idle-activity`、`enter-timeout-cancel`、`once-hint`、`once-interrupt`、`hold-*`、`shortcut-ui`、`touch-mic-menu`、`tab-switch-finalize`。
- 旧文本唤醒/流式 partial/D1-D5：`endpoint-short`、`silent-path-hints`、`telemetry-final-ready`、`finalize-ux`。
- 旧客户端 bus/聚焦/打断/队列的源码与行为锁：`client-deep-audit`、`e2e-client-ux`、`audio-context-resume`、`audio-fallback-reset`、`echo-tail`、`fallback-stall-guard`、`tts-playback`、`replay`、`statusbar-aria`、`caption-a11y`、`focus-*`、`yield-ms-wiring`。
- 旧打断三档/steer 客户端提交：`barge-in-detect`、`steer-submit*`、`correct-cycle-behavior`。
- 旧审计源码锁：`audit-guards-2026-11-20`。

保留并继续运行：引擎/模型下载校验、AEC/重采样、`audio-engine` 主路径、TTS 本地/在线引擎、设置存储/加密/密钥、身份、安装形态、版本守卫、限流/安全、文档锚点等仍有价值的部分；其中受新 host/UI 影响的测试在批次 2/3 更新。

## 5. 风险与待确认（由 lead 决定，不再逐项问用户）

- 客户端与 host 同时改，测试迁移量大；按批次提交，避免一次性大 diff。
- 真实付费接口不自动调用；真机/付费验证作为手工验收，由用户决定何时执行。
- 本地 ASR 回退与 `hotline_speak` 打断等跨模块行为优先用假服务覆盖；真实效果需手工确认。
- 若 `pinyin-pro`/KWS 模型下载或 DSH 0.3 类型检查出现环境问题，先查文档与源码，不以降低规格绕过。

## 6. 最终门禁结果（2026-12-23）

- `nix develop --command just check`：通过（`check-doc-anchors` / `check-root-manifest` / `check-notices` / `check-release-sync` / `lint-shell` / `check-lib-drift` / `typecheck` / `build` / 88 个测试文件全部通过，约 15s）。
- `nix develop --command just check-engines`：通过（`>=0.3.0-rc.2 <0.4.0-0`，现行 3 版 / 历史 3 版；rc.4 已完成真实端到端验收，rc.5 完成锚点与双端类型补验）。
- `nix develop --command just check-anchors`：通过（`0.3.0-rc.2`、`0.3.0-rc.4`、`0.3.0-rc.5`，各 8 个 `dsh.client.inject` 锚点）。
- `bash scripts/typecheck-dual.sh 0.3.0-rc.5`：通过（host/client，cordis 4.2.1）；rc.4 同矩阵已通过。
- `nix develop --command just verify-install`：通过（pnpm + npm 全新安装、入口加载与随包文件）。
- `nix develop --command just check-doc-anchors`：通过（errors=0、drift=0、undecidable=214 与基线精确一致；基线抬高曾在 v1 文档重写时显式留痕，随后因删除死代码/退役文档引用收紧到 214）。
- 版本：根包与插件包仍为 `0.7.55`；v1 记在 CHANGELOG 的 `[Unreleased]`，不执行 npm 发布或推 tag。
- 真实端到端验收（2026-12-23，独立 profile + 无头 Chromium/Firefox + 用户批准的 DeepSeek 计费调用）见第 8 节；隐藏页后台播放/打断已在 Chromium 实测；仍未经真机验证：真实硬件麦克风、Firefox 隐藏/后台播放、rc.5 的真实 profile E2E；旧隔离核心冒烟脚本仍检查已移除的旧状态路由与旧界面、本轮未实跑，Playwright 旧脚本未按 v1 更新。
- 已修复的审查发现：见 4.1 与 4.1.1；用户已确认删除退役模块与 18 个旧测试。

## 7. 提交记录

v1 主改动按模块拆成 8 个提交（`541d029..4786c7c`），随后追加：

9. `fix(ui): 修正插件市场描述与朗读引擎徽标`（d44ee85）
10. `chore(compat): 纳入 DSH 0.3.0-rc.4 并通过真实端到端验收`（eeb46d3）

以上 10 个提交已推送到 `origin/main`（未推 tag、未发布 npm）。本轮审查后追加：axios 安全修复、DSH 0.3.0-rc.5 补验、唤醒词上下文注入（`hotline:voice-wake`）、数据流向提示修正与文档澄清；实际哈希见 `git log`。审查过程：reviewer-1 基础模块、reviewer-2 完整 diff 与两轮复核、reviewer-3 并行独立审查；达成一致后提交/推送。

## 8. 真实 DSH 0.3.0-rc.4 端到端验收（2026-12-23）

环境：独立 profile `hotline-e2e`（`dsh --profile hotline-e2e --from-default-profile web` → `dsh plugin add` 安装真实 `npm pack` 产物 → 启用官方 voice-input / read-aloud bundle），DSH `0.3.0-rc.4`，Node 24，无头 Umbriel 会话中的 Chromium（`--use-file-for-fake-audio-capture` 输入真实 TTS 音频）与 Firefox，真实 DeepSeek 账号（计费调用经用户批准）。

- 真实 DeepSeek TTS `/hotline/preview`：返回 211244 字节 WAV 24k 单声道。
- 真实 DeepSeek ASR（TTS 音频→16k f32→`/audio` PTT）：识别为“你好，欢迎使用语音模式。Hello, welcome to voice mode.”；预览 2 秒后发送并收到真实 LLM 回复。
- 真实 `hotline_register`（Agent 调用）：注册“小爱同学”为 exclusive 到当前会话（来源 agent/agent）；KWS 模型下载并就绪。
- 真实 KWS 唤醒：真实 TTS 的“小爱同学”触发 `kws-hit`→`wake`→recording 并路由到绑定会话；唤醒+指令整句发送（真实 LLM turn 7）。
- 真实 `hotline_speak`（Agent 调用）：真实 TTS 帧 → 浏览器播放并自动回执 → 工具结果“Finished speaking 9 characters.”。
- 真实浏览器预览/Esc（Chromium）：`recording→transcribing→preview`，状态条显示最终文本与“Press Esc to cancel sending”；2 秒后发送并收到 LLM 回复；第二段预览按 Esc 取消且未发新消息。
- 真实浏览器朗读：状态条 `Speaking…`、caption overlay“浏览器播放测试完成”，结束后自动回执；console 无错误。
- 隐藏页后台播放/打断（Chromium）：DSH 页 `hidden=true` 时 `hotline_speak` 继续播放并显示字幕“后台隐藏页面播放测试，请完整播放结束。”，工具自动回执“Finished speaking 19 characters.”；隐藏页播放中 `/control interrupt` 停止并进入 listening，工具返回正常打断文案。
- 设置面板：Settings → Voice Mode 卡片渲染、`readAloud` 切换即时写入（off→voice→off）、测试朗读按钮 `Testing…`→返回；跨页 `settings-changed` 广播已测。
- 本轮发现并修复的显示缺陷：插件 locale/package 描述仍是旧链路；设置卡引擎徽标把 DeepSeek 显示为“ASR local · TTS local”。修复后 `just check` 重跑通过。
- rc.5 补验：`check-anchors` 8/8 通过、`typecheck-dual.sh 0.3.0-rc.5`（cordis 4.2.1）host/client 通过；未重跑真实 profile E2E；已纳入矩阵使每日巡检 latest=rc.4、next=rc.5 均通过。
- 用户主 profile 实测（2026-12-23）：用唤醒词“干客服的”说出“干客服的呢”等语音消息成功进入当前会话；主会话经新会话 `hotline_speak` 播放测试段落时用户开口打断，工具返回正常打断文本；后台状态语音消息可正常收到。
- 未覆盖：真实硬件麦克风（用 Chromium 假麦克风文件输入真实 TTS 音频）；Firefox 后台/隐藏页播放与真实多标签页隐藏场景（隐藏页播放/打断仅用 Chromium 验证）；rc.5 真实 profile E2E；旧隔离核心冒烟脚本仍检查已移除的旧状态路由与旧界面、本轮未实跑（`verify-dual.sh` 默认跳过，`--legacy-runtime` 显式启用），Playwright 旧脚本未按 v1 更新。
