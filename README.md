# Hotline

给 DeepSeek Harness（DSH）当前会话的语音热线。

## 它解决什么

Review 代码时，你通常知道是哪个 DSH 会话写的。Hotline 让 DSH 页面留在后台，用唤醒词、按住 `Ctrl` 或点麦克风问一句“这块为什么这样写”，语音消息进入对应会话，回复再朗读出来；后续追问留在同一个上下文里，不需要切回 DSH 窗口。

## 当前是什么状态

Hotline v1 已按[需求规格](docs/plan/2026-12-17-hotline-requirements.md)实现，代码与测试在 `main` 工作区；实现记录见[执行计划](docs/plan/2026-12-17-hotline-execution.md)。项目身份为 `dsh-hotline`：根包与插件包名 `dsh-hotline`，插件目录 `plugin/dsh-hotline/`，Cordis row id 与 host 导出 `name` 为 `hotline`，客户端构建 id `dsh-hotline`，HTTP 前缀 `/hotline`，设置文件 `hotline.settings.json`，模型缓存 `~/.cache/dsh-hotline/models`。

v1 只支持 DSH 0.3.x（`>=0.3.0-rc.2 <0.4.0-0`），Node `^24.22.3 || >=26.13.1`。旧 `dsh-voice-mode` 设置不迁移、不读取，按全新插件处理；上游归属、LICENSE、NOTICE、AGENTS 保留。

已发布版本：v0.7.55（上游 dsh-voice-mode 基线；v1 改造尚未发布到 npm，也不推 tag）

## v1 能做什么

- **语音入口**：`Ctrl+Shift+V`、输入框 `Alt+Enter`、麦克风按钮进入/退出；进入后可说唤醒词、按住 `Ctrl` 说话或直接说话；再按一次、双击 `Esc` 或再点麦克风退出。
- **唤醒词与路由**：小型本地 KWS（sherpa-onnx zh-en 3M）识别中文唤醒词；`pinyin-pro` 生成 token 并按 `tokens.txt` 校验；支持独占/群发绑定、用户设置优先、默认目标、Agent `hotline_register`。唤醒词与命令连说时整句保留；只说唤醒词时发送固定中文文案。唤醒后默认 10 秒后续追问窗口。
- **识别**：默认 DeepSeek ASR（DSH `deepseek-asr`，整段、120 秒/8MiB 上限、语言自动）；本地流式 ASR 或失败回退需显式选择 `asrBackend=local` 或打开 `allowLocalFallback`。有焦点页先预览约 2 秒（`Esc` 取消），无焦点页直接发送。
- **朗读**：默认 DeepSeek TTS（DSH `deepseek-tts`，音色跟随 DSH，按字符计费、不重试）；Edge、本地 VITS/Kokoro、OpenAI 兼容与 MiMo 保留为可选引擎。默认不自动朗读，Agent 调用 `hotline_speak` 时朗读；可选 `readAloud=voice|always`。全局串行队列，多个调用排队；打断时返回“被用户打断”，不重复朗读。
- **打断与停止**：`interruptMode=open|hold|off`（默认 `open`）。开口打断会停播并从预录环起录下一句，新话发给刚才朗读的会话；`Esc` 优先取消预览、其次停止朗读、最后双击退出。朗读中后台可开口或唤醒词停止；停止需要焦点页。
- **后台监听**：默认进入语音模式才监听；打开“始终待机监听”（`backgroundListening`）且配置唤醒词后，未进语音模式也响应唤醒词。一个 DSH 页面作为收音页；关闭后自动换页，全部关闭后停止。支持多标签页与后台音频继续播放（受浏览器自动播放策略约束）。
- **Agent 运行中插话**：`runningMessageMode=steer|queue|cancel`，默认 `steer`；通过 `sessionController.prompt` 携带幂等 `requestId` 与 `AbortSignal`，`cancel` 保留排队消息（`keepInbox`）。
- **设置**：默认 `ttsEngine=deepseek`、`readAloud=off`、`asrBackend=deepseek`、`previewMs=2000`、`followUpWindowMs=10000`、`interruptMode=open`、`runningMessageMode=steer`；删除旧 `mode/wakeWord/autoSend/autoResume/idleTimeoutMinutes/interruptLevel/bargeInMode`；所有设置保存后即时生效，本地模型按需懒加载。完整表见[插件说明](plugin/dsh-hotline/README.md)与 [CONTEXT.md](CONTEXT.md)。

## 怎么用

当前从源码构建安装（npm 发布尚未处理）：

```sh
cd plugin/dsh-hotline
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add .
```

安装或升级后重启 DSH 宿主。Web profile 需启用官方 `voice-input` 与 `read-aloud` bundle，并登录 DeepSeek 或配置 API key。首次使用唤醒词才会下载约 5MB KWS 模型；本地 ASR/TTS 模型只在显式选择或打开回退时下载。详细操作、设置表与排障见[插件中文说明](plugin/dsh-hotline/README.md)（[English](plugin/dsh-hotline/README.en.md)）。

最小流程：

1. 保持一个 DSH 页面打开（可在后台），按 `Ctrl+Shift+V` 进入语音模式并允许麦克风。
2. 在 `设置 → 语音模式` 添加中文唤醒词并绑定会话，或直接对当前会话说话；也可以让 Agent 调用 `hotline_register`。
3. 说完后（有焦点页）在约 2 秒预览内按 `Esc` 可取消；无焦点页直接发送。
4. Agent 回复需要朗读时调用 `hotline_speak`；打开自动朗读后按 `readAloud` 设置朗读（`voice` 语音会话、`always` 全部会话）。朗读期间开口或按 `Esc` 打断/停止。

## 兼容与验证

- 兼容声明：已验证至 `0.3.0-rc.5`（`engines.dsh >=0.3.0-rc.2 <0.4.0-0`），当前支持矩阵 3/3/3（`0.3.0-rc.2`、`0.3.0-rc.4`、`0.3.0-rc.5`；rc.4 已完成独立 DSH profile + 无头浏览器真实端到端验收，rc.5 完成锚点与双端类型补验），完整证据与历史 0.1/0.2 归档见[兼容契约](docs/compat-contract.md)。
- 自动测试使用假 `speechToText`/`textToSpeech`、假 KWS 后端与假浏览器音频，不调用真实付费接口、不下载大模型。真实 DeepSeek ASR/TTS（计费）、真实麦克风/KWS、真实 Firefox 后台与真实 DSH 装配为手工验收项，见[执行计划](docs/plan/2026-12-17-hotline-execution.md)。
- 常用门禁：`just check`、`just check-engines`、`just check-anchors`、`just check-doc-anchors`、`just verify-install`。

## 开发与文档

- [CONTRIBUTING.md](CONTRIBUTING.md)：Nix devShell、direnv、Just 任务与 Git 钩子。
- [CONTEXT.md](CONTEXT.md)：v1 运行链路、关键不变量、设置语义与源文件。
- [需求规格](docs/plan/2026-12-17-hotline-requirements.md) · [实现设计](docs/plan/2026-12-17-hotline-implementation.md) · [执行计划](docs/plan/2026-12-17-hotline-execution.md)。
- [兼容契约](docs/compat-contract.md) · [STATE](docs/rules/STATE.md) · [文档索引](docs/README.md)。
- 上游的 GitHub 流程、ADR 与历史文档保留在仓库内，便于对照。

## 许可、版权与归属

Hotline 以 [MIT 许可](LICENSE) 发布；`LICENSE` 保留上游原文。Hotline 是 [qishuilalala/dsh-voice-mode](https://github.com/qishuilalala/dsh-voice-mode) 的 fork，该上游又派生自 [haoku123/dsh-voice](https://github.com/haoku123/dsh-voice)。

- 上游版权：dsh-voice-mode contributors（2026）；更早上游：haoku123（2026）。
- 本 fork 的归属与派生关系：dsh-hotline contributors（2026），详见 [NOTICE](NOTICE)。
- 第三方组件、KWS 模型（Apache-2.0）与 `pinyin-pro`（MIT）等声明见 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) 与 [THIRD_PARTY_NOTICES.md](plugin/dsh-hotline/THIRD_PARTY_NOTICES.md)。
