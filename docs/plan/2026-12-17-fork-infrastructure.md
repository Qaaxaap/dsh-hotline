# Hotline fork 基建审计与改名记录

日期：2026-12-17。仓库：Qaaxaap/dsh-hotline，基线来自 qishuilalala/dsh-voice-mode（MIT）。

2026-12-17 已完成项目身份与路径改名（映射见[需求规格第 2 节](2026-12-17-hotline-requirements.md)）：包名与根/插件 manifest 为 `dsh-hotline`，插件目录为 `plugin/dsh-hotline`，Cordis row id 与 host 导出 `name` 为 `hotline`，客户端构建 id 为 `dsh-hotline`，HTTP 前缀为 `/hotline`，设置命名空间与文件为 `hotline` / `hotline.settings.json`，模型缓存为 `~/.cache/dsh-hotline/models`（Windows `%LOCALAPPDATA%\dsh-hotline\models`）。旧 `dsh-voice-mode` 设置不迁移，旧设置文件不读取也不删除。本文最初记录改名前审计项，以下保留审计清单、已核对项和剩余风险。

## 可复用的上游基建

- CI：.github/workflows/ci.yml 已覆盖 lib 漂移检查、类型检查矩阵、构建、单测、锚点检查、文档锚点守卫、第三方声明、根 manifest 一致性、版本矩阵、发布声明同步、安装形态和依赖审计；fork 后继续沿用，路径与发布目标已随改名调整。
- 构建与测试：plugin/dsh-hotline/build.mjs 使用 esbuild 生成 host/client 产物；pnpm lock/workspace、脚本目录与测试套件继续使用。
- 守卫：check-doc-anchors、check-root-manifest、check-engines-matrix、check-release-sync、check-lib-drift、check-notices-versions、verify-install.sh 等继续复用；其中写死插件目录或包名的脚本已同步改名。
- 发布流程框架：release.yml 的标签、版本和 CHANGELOG 校验，构建测试，npm 发布与 GitHub Release 创建步骤保留；发布目标已改到 Hotline 自己的包和仓库，npm 发布尚未处理。
- 其他工作流：dsh-version-check.yml、edge-tts-probe.yml、hol-scanner.yml 继续可用，路径已改为 plugin/dsh-hotline。
- 文档体系：CONTEXT.md、docs/adr、docs/qa、docs/compat-contract.md 等历史文档保留为基线参考；文档锚点基线已存在，改名后已重新校验。

## 改名时已核对更新

- 两份 package.json：根部 package.json 和 plugin/dsh-hotline/package.json 已同步 name、version、repository、homepage、bugs 和 author；根清单检查要求两份的 name、version、license、description、author、homepage、bugs、repository、keywords、peerDependencies、engines.dsh、type 和 dsh.client.inject 一致。
- 插件目录与打包入口：插件目录改为 plugin/dsh-hotline；root package 的 main/types/exports/icon、plugin files/repository.directory、构建脚本中的 PKG_ID 和输出路径，以及 CI、release、hol-scanner、edge-tts-probe 等 workflow 的路径已同步。
- Cordis 与客户端标识：cordis.patch.yml 的 row id 为 `hotline`、name 为 `dsh-hotline`；host 导出 name 为 `hotline`；设置命名空间为 `hotline`；设置文件为 `hotline.settings.json`；HTTP 前缀为 `/hotline`；client 构建标识为 `dsh-hotline`。源码、测试与脚本中的旧标识已一并替换；`@voice-mode/core` 作为上游随包共享库保留原名。
- 用户状态与路径：模型缓存目录改为 `~/.cache/dsh-hotline/models`（Windows `%LOCALAPPDATA%\dsh-hotline\models`）；localStorage、fixture schema 与日志标签改为 `hotline` / `dsh-hotline` 前缀。旧 `dsh-voice-mode` 设置不迁移：`voice-mode.settings.json` 与旧 `settings.yaml` 的 `voice-mode` 段不读取、不删除；legacy 迁移逻辑只读取 `settings.yaml` 中的 `hotline` 段。旧模型缓存与旧 localStorage 键不读取，也不删除。
- 脚本与测试：check-root-manifest.mjs、check-doc-anchors.mjs、check-store-status.mjs、verify-install.sh、full-e2e.sh、smoke-runtime.sh、prefetch 与 bench 脚本、fixture schema、测试路径与环境变量已同步；`check-release-sync.mjs` 的版本同步机制保留。
- 文档：根 README、插件 README 与 README.en.md、docs/README、docs/CONTEXT、docs/qa、docs/plan 与锚点里的包名和路径已同步；上游归属说明（LICENSE、NOTICE、ACKNOWLEDGMENTS）和历史兼容记录（CHANGELOG、RELEASE-NOTES、docs/archive、docs/compat-contract 等）保留旧标识。
- 发布与元数据：release.yml 的 working-directory、npm 包名、GitHub Release 标题已改为 dsh-hotline，并加入仓库与包名守卫；npm 发布尚未处理，待确认 Trusted Publisher 或 NPM_TOKEN 后再启用。
- 商店与市场：根 manifest 被 dsh-plugin.org 用来识别插件；市场登记仍指向旧包名 `dsh-voice-mode`，尚未为新包名登记，后续需确认，避免继续把 fork 识别为旧包。

## 发布工作流风险（改名后仍需处理）

release.yml 由 push tag v* 或 workflow_dispatch 触发；改名后发布目标、工作目录与 Release 标题已改为 dsh-hotline，并加入仓库与包名守卫，不会再直接发布旧包名 dsh-voice-mode。npm 发布尚未处理，正式启用前不要推送 `v*` tag，也不要手动触发 release，不要配置或复用上游的 NPM_TOKEN / Trusted Publisher。启用发布前应确认新包的 npm 权限与 Trusted Publisher 绑定，并复核守卫与发布声明面。

## 留待后续阶段

1. 身份与路径已按需求规格第 2 节定稿为 `dsh-hotline` / `hotline`；后续语音改造沿用同一映射。
2. 旧状态策略已定：旧 `dsh-voice-mode` 设置、模型缓存与 localStorage 键不读取、不迁移、不删除；首次启动使用默认配置。
3. 后续语音改造（DeepSeek 云端 ASR/TTS、小型本地唤醒模型、浏览器失焦监听与文档重写）会新增或调整设置键、宿主服务依赖和代码路径；应在改名后一次性更新配置 schema、测试和文档，避免两次迁移。
4. 改名后运行完整 CI 门禁；check-doc-anchors 需基于新文件和新行号重新核对，基线文件只能在确认无欠账后更新。
5. 仓库层面：确认 fork 的 Issues 与私密漏洞报告设置（当前 API 显示 Issues 关闭），再依赖 .github/ISSUE_TEMPLATE 和 SECURITY 中的报告入口。
6. 发布与商店：npm 发布、Trusted Publisher/NPM_TOKEN 配置和 dsh-plugin.org 商店登记尚未处理。

## 本地开发基建（2026-12-17 补充）

已补充以下维护者共用设施，用法见 [CONTRIBUTING.md](../../CONTRIBUTING.md)：

- Nix devShell（[flake.nix](../../flake.nix) 与 `flake.lock`）：提供 Node.js 22、pnpm 11、Just、Git、direnv 和 shellcheck；用 `nix develop` 进入，或由 direnv 加载 `.envrc`。
- [justfile](../../justfile)：安装、构建、类型检查、测试、快速检查、联网检查、安装形态验证和 Git 钩子入口。
- `.githooks/`：`pre-commit` 运行快速检查，`pre-push` 运行快速检查、`lib/` 漂移检查和类型检查；`just hooks` 或 devShell 配置 `core.hooksPath`。
- `flake.lock` 由 Nix 生成的锁文件
