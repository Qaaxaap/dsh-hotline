# Hotline

给 DeepSeek Harness（DSH）当前会话的语音热线。

[![Vibe-Scale 3.0(V2|U1|T1): Significant AI with gaps](https://img.shields.io/badge/Vibe--Scale%203.0(V2%7CU1%7CT1)-Significant%20AI%20with%20gaps-ffe066)](https://github.com/vibesdk/vibe-scale/blob/main/scale/vibe-3.md#v2-u1-t1-score-30--significant-ai-with-gaps)

## 它解决什么

Review 代码时，你通常知道是哪个 DSH 会话写的。Hotline 的目标是：不切回 DSH 页面，也不点语音按钮，直接叫醒那个会话，问一句“这块为什么这样写”，然后听它回答；后面的追问继续留在同一个会话的上下文里。

## 当前是什么状态

**Hotline 目前仍是上游 [dsh-voice-mode](https://github.com/qishuilalala/dsh-voice-mode) v0.7.55 的 fork，语音功能改造尚未开始。** 项目身份已改为 `dsh-hotline`：根包与插件包名为 `dsh-hotline`，插件目录为 `plugin/dsh-hotline/`，Cordis row id 与 host 导出 `name` 为 `hotline`，客户端构建 id 为 `dsh-hotline`，HTTP 前缀为 `/hotline`，设置命名空间与文件为 `hotline` / `hotline.settings.json`，模型缓存为 `~/.cache/dsh-hotline/models`。旧 `dsh-voice-mode` 设置不迁移，按全新插件处理。当前语音识别仍是本地流式 ASR（zipformer2 加可选的 SenseVoice），朗读支持 Edge 在线、本地 VITS / Kokoro 和其他在线引擎，唤醒词靠识别文本匹配。

改造计划（都还没实现）：

- 语音识别和朗读改走 DeepSeek 云端语音服务，复用 DSH 已有的 DeepSeek 凭据；
- 唤醒词改用小型本地 KWS 模型，不再加载大体积的本地流式 ASR；
- 浏览器失焦后继续监听；
- 继续把文档精简成面向使用者的说明。

已发布版本：v0.7.55（上游 dsh-voice-mode 基线）

## 当前基线支持什么

以下功能在当前 fork 的 `dsh-hotline` 基线里可用，来源于上游插件：

- 在当前 DSH 会话中进入语音模式：`Ctrl+Shift+V` 或输入框旁的麦克风按钮；支持持续聆听、按住说话、说完就关三种交互方式。
- 本地流式识别（模型在电脑上运行，边说边出字；zipformer2 模型，可选 SenseVoice 定稿）：文字写进草稿，停顿后自动发送（可关闭）；支持识别纠错词表、发送前用大模型轻量纠错、快捷键和设置面板。
- 回复朗读：默认 Edge 在线；也可选本地离线的 VITS（中文）或 Kokoro（中英混读），以及 OpenAI 兼容在线服务和小米 MiMo；支持逐句播放、实时字幕、开口打断、回放上一句和上一轮。
- 可选唤醒词：只在持续聆听模式生效，靠识别出的文字匹配，不是独立的唤醒词模型。
- 当前绑定进入语音模式时所在的 DSH 会话；同一时间只保留一个语音会话。

已知边界见下面的“现在还不能做什么”。

## 当前基线怎么用

当前基线尚未发布到 npm，安装方式仍按[插件详细说明](plugin/dsh-hotline/README.md)（基于上游 v0.7.55 的文档，身份与路径已同步为 Hotline）；完整设置项和故障排查也见该文档。

1. 在当前 DSH 会话里按 `Ctrl+Shift+V`（macOS 为 Control+Shift+V），或点输入框旁的麦克风，进入语音模式并允许麦克风权限。
2. 首次进入会自动下载本地识别模型（约 160 MB 的流式模型，另可选约 228 MB 的 SenseVoice 定稿模型），下载完成前需要等待。
3. 在 `设置（Settings）→ 语音模式（Voice Mode）` 里可以改交互模式、是否自动发送、朗读引擎等。待机唤醒词字段是 `wakeWord`，默认关闭；填“你好小D”这类三四个字即可。
4. 唤醒词只在 `toggle`（持续聆听）模式的空闲待机时生效，可以跟指令连说；说完一句或打断后会回到待机，需要再叫一次。
5. 朗读期间可以开口打断；按 `Esc` 停止朗读。

设置生效时机分四档（即时、下次识别、下一段话、下次进入语音模式）；面板会标出尚未生效的项及其当前生效值。

当前基线的兼容声明沿用上游：dsh 0.1.1-rc.2 至 `0.3.0-rc.3`（矩阵 11/34/31），完整证据见[兼容契约](docs/compat-contract.md)。

## 改造后的目标用法（计划中）

看代码时把 DSH 会话留在后台。叫一声唤醒词，直接问“这块为什么这样写？”，Hotline 把这句话送进**同一个 DSH 会话**，让写这段代码的 Agent 带着上下文回答，并把回复朗读出来；你可以接着追问，不需要切回 DSH 标签页。监听不应依赖浏览器当前是否聚焦。

## 现在还不能做什么

- 现在仍以上游的本地流式识别为主，TTS 默认是 Edge 在线朗读；DeepSeek 云端 ASR/TTS 还没有接。
- `wakeWord` 是转写文本匹配，不是专用唤醒词模型；嘈杂环境可能漏唤醒或误唤醒。
- 需要先手动进入语音模式，浏览器页面也必须保持打开。切换 DSH 会话或关闭页面会中断；浏览器失焦后能否继续工作当前不保证，正在计划改进。
- 语音模式绑定当前 DSH 会话，不能直接选另一个会话或子 Agent。
- 上游详细文档很长；当前基线的 36 项设置与故障排查仍以上游文档为准。

## 开发与计划

- 本地开发：[CONTRIBUTING.md](CONTRIBUTING.md) 说明 Nix devShell、direnv、Just 任务和 Git 钩子的使用方式。
- [Hotline 改造计划](docs/plan/2026-12-17-hotline-plan.md)：DeepSeek 云端语音、小型本地 KWS、失焦监听与改造顺序。
- [插件详细说明](plugin/dsh-hotline/README.md)：当前基线的完整配置、快捷键与故障排查（基于上游文档）。
- [开发者上下文](CONTEXT.md) 与 [文档索引](docs/README.md)：上游代码架构、ADR、测试与兼容矩阵。
- 上游的 GitHub 流程、ADR 与历史文档仍保留在仓库内，便于对照。

## 许可、版权与归属

Hotline 以 [MIT 许可](LICENSE) 发布；`LICENSE` 保留上游原文，未改写。Hotline 是 [qishuilalala/dsh-voice-mode](https://github.com/qishuilalala/dsh-voice-mode) 的 fork，该上游又派生自 [haoku123/dsh-voice](https://github.com/haoku123/dsh-voice)。

- 上游版权：dsh-voice-mode contributors（2026）；更早上游：haoku123（2026）。
- 本 fork 的归属与派生关系：dsh-hotline contributors（2026），详见 [NOTICE](NOTICE)。

## 致谢

上游作者、社区贡献、第三方组件与完整版权说明见 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)；内联第三方包的许可全文见 [THIRD_PARTY_NOTICES.md](plugin/dsh-hotline/THIRD_PARTY_NOTICES.md)。
