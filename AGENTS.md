# Hotline 项目指南

Hotline 为 DeepSeek Harness（DSH）的当前会话提供语音入口：review 代码时，用语音追问写这段代码的会话，并听它回答。仓库是 [qishuilalala/dsh-voice-mode](https://github.com/qishuilalala/dsh-voice-mode) v0.7.55 的 MIT fork；v1 改造已按需求实现，待发布。

本文件（AGENTS.md）是项目级协作说明，供维护者和贡献者使用，也写给在本仓库工作的 coding agent。文件随仓库提交，不要加入 `.gitignore`。开发与提交流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，当前架构见 [CONTEXT.md](CONTEXT.md)，实现见[实现设计](docs/plan/2026-12-17-hotline-implementation.md)，批次与审查见[执行计划](docs/plan/2026-12-17-hotline-execution.md)，用户确认的需求见[需求规格](docs/plan/2026-12-17-hotline-requirements.md)。

## 当前状态

- 版本仍为 `0.7.55`（最新已发布基线）；v1 改造在工作区实现，尚未发布 npm 或推 tag。项目身份为 `dsh-hotline`：根与插件包名 `dsh-hotline`，插件目录 `plugin/dsh-hotline/`，Cordis row id 与 host 导出 `name` 为 `hotline`，客户端构建 id 为 `dsh-hotline`，HTTP 前缀 `/hotline`，设置命名空间与文件为 `hotline` / `hotline.settings.json`，模型缓存为 `~/.cache/dsh-hotline/models`。
- v1 行为：默认 DeepSeek ASR/TTS（DSH `speechToText`/`textToSpeech`），本地 KWS 中文唤醒词（`pinyin-pro` + ModelScope 固定 revision 模型），host 中心监听（一个收音页、后台监听、唤醒词/按住 Ctrl/直接说话、预览/Esc、打断/停止、后续窗口、全局串行 TTS 与 `hotline_speak`），以及新浏览器控制器/UI 与设置面板。旧流式识别/草稿发送/toggle-hold-once/文本唤醒词/文本匹配已退役。
- 默认不自动朗读；`hotline_speak` 按需朗读。只支持 DSH 0.3.x 与 Node `^24.22.3 || >=26.13.1`；旧 `dsh-voice-mode` 设置不迁移、不读取、不删除。历史 0.1/0.2 证据保留在 `docs/compat-contract.md` 与 `docs/archive/`。
- 真实 DeepSeek 计费/效果、真实麦克风/KWS/Firefox 后台等尚未真机验收，见[执行计划](docs/plan/2026-12-17-hotline-execution.md)。

## 先读这些

- [README.md](README.md)：当前能做什么、怎么用、限制在哪里。
- [CONTRIBUTING.md](CONTRIBUTING.md)：环境要求、构建、检查、提交和发布流程。
- [Hotline 改造计划](docs/plan/2026-12-17-hotline-plan.md)：证据基线、目标架构、阶段和未决问题。
- [Fork 基建审计](docs/plan/2026-12-17-fork-infrastructure.md)：改名影响面与发布风险。
- [CONTEXT.md](CONTEXT.md)：v1 运行链路、不变量与设置语义。
- [实现设计](docs/plan/2026-12-17-hotline-implementation.md) 与 [执行计划](docs/plan/2026-12-17-hotline-execution.md)：模块契约、批次和审查记录。
- [plugin/dsh-hotline/README.md](plugin/dsh-hotline/README.md) 与 [README.en.md](plugin/dsh-hotline/README.en.md)：当前基线面向使用者的说明，基于上游文档并已同步 Hotline 身份与路径。

## 仓库结构

- `plugin/dsh-hotline/`：插件本体。宿主入口是 [src/index.ts](plugin/dsh-hotline/src/index.ts)，浏览器客户端是 [src/client.tsx](plugin/dsh-hotline/src/client.tsx)。采集、识别、朗读和设置模块在 `src/`。构建脚本 [build.mjs](plugin/dsh-hotline/build.mjs) 生成入库的 `lib/`。测试和检查脚本在 `test/` 与 `scripts/`。
- [cordis.patch.yml](plugin/dsh-hotline/cordis.patch.yml)：DSH 插件行配置。
- `docs/`：上游设计记录、ADR、QA、兼容记录，以及 Hotline 计划。`docs/plan/` 存放当前计划。
- 根目录：[package.json](package.json)、README、贡献指南、许可证、`test/` 和 `.github/workflows/`。
- 本地开发基建：[flake.nix](flake.nix) 与 [flake.lock](flake.lock) 提供 Nix devShell，[.envrc](.envrc) 供 direnv 加载，[justfile](justfile) 定义常用任务，[.githooks/](.githooks/) 存放 Git 钩子。
- [CONTEXT.md](CONTEXT.md) 与 [docs/CONTEXT.md](docs/CONTEXT.md) 记录基线架构和历史索引。Hotline 改造后的目标以计划为准。

## v1 已确定的设计（已实现，待发布）

- 识别与朗读默认使用 DSH 的 `speechToText`（`deepseek-asr`）与 `textToSpeech`（`deepseek-tts`），复用 DSH 登录/API key；不新增独立密钥设置、不读取凭据文件。
- 本地只保留小型 KWS 唤醒模型（sherpa-onnx zh-en 3M，ModelScope 固定 revision/SHA）与可选 Silero VAD；本地流式 ASR 与本地 TTS 只在显式选择或打开回退时下载/加载。
- DeepSeek ASR 为整段 WAV、非流式，120 秒 / 8MiB 上限；识别期间只显示“正在收音”和波形，完成后有焦点页约 2 秒预览（Esc 取消），无焦点页直接发送。
- 唤醒词先由 `pinyin-pro` 转 token 并对照模型 `tokens.txt` 严格校验；只支持中文词，不支持英文名或每词训练。用户设置优先于 Agent 注册；独占/群发绑定、默认目标、10 秒后续窗口。
- 语音消息发给当前目标/唤醒词绑定会话/刚才朗读的会话；`runningMessageMode=steer|queue|cancel`（默认 steer）；取消只停止尚未提交的句子，已提交的 DeepSeek 请求不重试、不中止。
- 朗读默认关闭（`readAloud=off`），`hotline_speak` 阻塞到播放结束或被用户打断；`voice` 朗读语音会话，`always` 朗读全部会话；全局串行队列。
- 浏览器页面保持打开时失焦/隐藏仍可收音与播放（受浏览器自动播放/后台策略限制）；一个页面作为收音页，关闭后自动换页；后台停止播放用开口打断或唤醒词。
- 只支持 DSH 0.3.x 与 Node `^24.22.3 || >=26.13.1`；旧 `dsh-voice-mode` 设置不迁移、不读取。真实 DeepSeek 计费、真实麦克风/KWS/Firefox 后台为手工验收项。

## 开发与验证

项目提供 Nix devShell、direnv、Just 任务和 Git 钩子，完整说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。开发测试使用 Node.js `^24.22.3 || >=26.13.1` 和 pnpm 11。运行时声明以根目录与插件的包清单为准。

进入 devShell 或加载 direnv 后，从仓库根目录运行 Just 任务。首次执行 `just setup`，它会安装依赖并启用钩子；`just check` 运行完整本地检查。

```bash
nix develop    # 或者用 direnv allow 加载 .envrc
just setup
just check
```

- `just check` 覆盖快速检查、shellcheck、`lib/` 漂移、类型检查、构建和单元测试，会重建 `lib/`。`just test` 需要先构建。联网检查和安装形态验证用 `just check-anchors`、`just check-engines`、`just verify-install`。不用 Just 时的命令见 CONTRIBUTING。
- `just test` 和 `pnpm test` 通过 Node 内置 `node --test` 自动发现 `test/*.test.mjs` 并行执行。未设置 `DSH_TEST_JOBS` 时，并发数沿用 Node 的默认值 `os.availableParallelism() - 1`；可用 `DSH_TEST_JOBS` 覆盖。`DSH_TEST_VERBOSE=1` 显示完整输出，单文件超时 60 秒。需要凭据的 L4 脚本不进入默认套件，用 `pnpm run verify:l4` 手动运行。
- 新增或修改的测试使用 `node:test`，行为测试优先于源码字符串锁。源码锁只保留无法行为验证且对应明确安全或架构后果的不变量。不要用真实等待验证重试或超时。
- Nix 配置以 [flake.nix](flake.nix) 和由 Nix 生成的 [flake.lock](flake.lock) 为准。不要手写或手改锁文件；更新时用 `nix flake lock` 或 `nix flake update`，再验证 `nix develop`。
- `lib/` 是入库产物。修改 `src/`、`build.mjs` 或内联依赖后要重建并提交 `lib/` 差异。在执行会覆盖 `lib/` 的构建前运行 `just check-lib-drift`，以便发现已有漂移。
- CI 还运行安装形态、第三方声明版本、`engines` 与已验证矩阵一致性、发布声明同步和依赖审计。无法运行的检查在 PR 中写明原因。
- 涉及真实麦克风、KWS 模型、浏览器后台行为或 DSH 语音服务的改动，需要真机或手工验收记录。真实音频、模型缓存和凭据不要提交。
- 单元测试用假服务或本地 stub 验证 DSH 语音适配，不调用真实 DeepSeek 付费接口。真实服务只做受控 smoke。
- 修 bug 先复现，再加能捕获该问题的针对性验证。不要只断言源码里存在某个字符串。

## 修改规则

- 请以长远的可维护性为准，不要为了某一个小功能/MVP就打补丁式写作。从根源解决问题才是目标，而不是最小化改动。
- 一个 PR 解决一个具体问题。开始前读相关源码和文档。公共接口、设置默认值、语音供应商和模型选择的改动，先与维护者确认方案。包身份、依赖和发布流程的改动也按这个流程处理。
- 项目身份已统一为 `dsh-hotline` / `hotline`：包名、插件目录、Cordis row id 与 host 导出 name、客户端构建 id、HTTP 前缀、设置文件、模型缓存、localStorage、fixture schema、测试、CI 和文档使用同一映射。不要只改显示名，也不要先改一部分；新增标识沿用这套映射。
- 不要增加默认安装负担：新的默认路径不引入大体积模型、重依赖或隐藏下载。新增依赖要说明必要性、许可、体积和下载源。本地 KWS 模型选型要核对许可、来源、大小和 SHA-256。
- 用户可见文案只通过 [strings.ts](plugin/dsh-hotline/src/strings.ts) 词典和现有 i18n 入口维护。host 只发送稳定错误码，由客户端映射文案。日志使用英文。不要新增中文字面量绕过词典，测试会检查这一点。
- 不记录、打印或提交 API key、录音、转写文本、个人会话和其他敏感信息。涉及付费请求时，不自动重试已提交的请求。不要把可能重复计费的行为放在后台重试里。
- 不绕过或放宽已有检查，也不把历史基线当成可以新增债务的空间。不要用 `--no-verify` 跳过 Git 钩子；确需跳过时在 PR 中说明原因。无法执行的验证和未覆盖的平台要写清楚。
- 临时脚本、下载、录音和调查草稿放在 `.gitignore` 覆盖的目录。不要放进仓库根目录，也不要提交。
- 多个 agent 并行时，按文件或目录划分写入范围。合并前由负责整合的一方检查完整 diff，并运行相关检查。agent 不推送分支、不打 tag、不触发发布，除非维护者明确授权。

## 兼容、发布与归属

- 当前 v1 只支持 DSH 0.3.x：`engines.dsh >=0.3.0-rc.2 <0.4.0-0`，Node `^24.22.3 || >=26.13.1`；支持矩阵 3/3/3（`0.3.0-rc.2`、`0.3.0-rc.4`、`0.3.0-rc.5`，2026-12-23 起；rc.4 完成真实 DSH profile 端到端验收，rc.5 完成锚点与双端类型补验）。0.1/0.2 历史证据保留在 `docs/compat-contract.md` 与 `docs/archive/`，不要删减兼容证据来让检查变绿。
- [.github/workflows/release.yml](.github/workflows/release.yml) 的发布目标、工作目录与 Release 标题已改为 `dsh-hotline`。npm 发布尚未处理；在发布目标、包名和仓库守卫确认前，不推送 `v*` tag，也不手动触发 release。不要复用上游的 npm 令牌或 Trusted Publisher。
- 正式发布前按 CONTRIBUTING 的流程校验构建标签、版本、CHANGELOG、发布声明和安装形态。
- `LICENSE` 保留上游 MIT 原文，不改写。上游和本 fork 的版权、派生关系与第三方许可记录在 [NOTICE](NOTICE)、[ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) 和 [THIRD_PARTY_NOTICES.md](plugin/dsh-hotline/THIRD_PARTY_NOTICES.md)。不要删除上游归属。

## 文档

- 根 README 面向使用者，先讲当前能做什么、怎么开始和限制。计划中的能力单独放在“改造后的目标”一类位置，不能写成已经支持。不要要求新读者先理解上游的 36 项设置。
- 行为、设置、兼容范围或默认值变化时，同步更新用户文档和 [CHANGELOG.md](CHANGELOG.md)。需要改动的文件包括根 README、插件 README 和 README.en.md。历史审计和 ADR 保留原貌，确需修正时注明原因。
- [改造计划](docs/plan/2026-12-17-hotline-plan.md)和[基建审计](docs/plan/2026-12-17-fork-infrastructure.md)是改造期间的依据。计划或状态变化时更新对应文档，不要在多处维护相互矛盾的事实。
- 文档里的 `file:line` 锚点会随代码漂移，优先写符号名或相对路径。`check:doc-anchors` 有历史基线。新增文档或改动源码后要运行，不要把新增的无法判定锚点当成可接受。
- 中文文档和中文提交、PR 文案按简明技术中文写。要求是一句一事、术语统一、避免套话。英文文档和英文文案按 ASD-STE100。引用路径、命令和字段时原样保留。
- README 顶部的 Vibe-Scale 徽章保留，不要删除。
- 本文件由维护者共同维护，修改原因写在 PR 中，经审阅后再合并。

## 遇到不确定

- 需求、默认行为、架构、依赖或版本支持有歧义时，先在讨论或 PR 中提出问题。不要自行选定默认值并写进代码和文档。
- 本文件与 CONTRIBUTING 冲突时，流程以 CONTRIBUTING 为准。产品与架构方向以现行计划为准。发现文档与代码不一致时，先记录证据，再决定改文档还是改代码。
