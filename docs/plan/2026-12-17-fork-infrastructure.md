# Hotline fork 基建审计与改名待办

日期：2026-12-17。仓库：Qaaxaap/dsh-hotline，基线来自 qishuilalala/dsh-voice-mode（MIT）。

现阶段只处理 fork 身份链接、文档索引和审计记录。当前仍是上游基线：包名 dsh-voice-mode、插件目录 plugin/dsh-voice-mode、Cordis 名称 voice-mode、HTTP 前缀 /voice-mode、设置文件 voice-mode.settings.json、模型缓存目录 ~/.cache/dsh-voice-mode/models（Windows 为 %LOCALAPPDATA%\dsh-voice-mode\models）都未改名。代码、package、workflow、README/ACKNOWLEDGMENTS/NOTICE 不在现阶段写入范围。

## 可复用的上游基建

- CI：.github/workflows/ci.yml 已覆盖 lib 漂移检查、类型检查矩阵、构建、单测、锚点检查、文档锚点守卫、第三方声明、根 manifest 一致性、版本矩阵、发布声明同步、安装形态和依赖审计；fork 后可以继续沿用，但路径与发布目标需要随改名调整。
- 构建与测试：plugin/dsh-voice-mode/build.mjs 使用 esbuild 生成 host/client 产物；pnpm lock/workspace、脚本目录与测试套件可继续使用。
- 守卫：check-doc-anchors、check-root-manifest、check-engines-matrix、check-release-sync、check-lib-drift、check-notices-versions、verify-install.sh 等都可以复用；其中多个脚本写死插件目录或包名，见下节。
- 发布流程框架：release.yml 的标签、版本和 CHANGELOG 校验，构建测试，npm 发布与 GitHub Release 创建步骤可以保留，但发布目标必须换到 Hotline 自己的包和仓库，不能直接沿用上游 npm 名。
- 其他工作流：dsh-version-check.yml、edge-tts-probe.yml、hol-scanner.yml 继续可用，但都引用 plugin/dsh-voice-mode 路径。
- 文档体系：CONTEXT.md、docs/adr、docs/qa、docs/compat-contract.md 等历史文档保留为基线参考；文档锚点基线已存在，改名时要重新生成和校验。

## 改名或改造时必须更新

- 两份 package.json：根部 package.json 和 plugin/dsh-voice-mode/package.json 都必须同步 name、实际版本、repository、homepage、bugs 和 author；根清单检查要求两份的 name、version、license、description、author、homepage、bugs、repository、keywords、peerDependencies、engines.dsh、type 和 dsh.client.inject 一致。
- 插件目录与打包入口：plugin/dsh-voice-mode 目录名、root package 的 main/types/exports/icon、plugin files/repository.directory、构建脚本中的 PKG_ID 和输出路径，以及 CI、release、hol-scanner、edge-tts-probe 等 workflow 的路径。
- Cordis 与客户端标识：cordis.patch.yml 的 row id（voice-mode）和 name（dsh-voice-mode）、host 导出 name（voice-mode）、设置命名空间 voice-mode、设置文件 voice-mode.settings.json、HTTP 前缀 /voice-mode、client 构建标识 dsh-voice-mode。客户端与宿主都引用这些字符串，改名需要一次性全链路替换。
- 用户状态与路径：模型缓存目录（Linux ~/.cache/dsh-voice-mode/models，Windows %LOCALAPPDATA%\dsh-voice-mode\models）、localStorage 的 dsh-voice-mode.telemetry、旧 settings.yaml 的 voice-mode 段迁移逻辑。要明确保留旧路径、兼容迁移还是允许用户重新配置；不能悄悄导致旧设置或缓存丢失。
- 脚本与测试：check-root-manifest.mjs 固定检查 plugin/dsh-voice-mode 与 package 名；check-doc-anchors.mjs、check-release-sync.mjs、check-engines-matrix.mjs、check-store-status.mjs、verify-install.sh、full-e2e.sh、smoke-runtime.sh、prefetch、bench 脚本等写死了目录、包名、fixture schema 或缓存路径；测试与 fixture 也会随标识改名失败。
- 文档：根 README、插件 README 与 README.en.md、locale 的 meta.title 和 meta.description、docs/README 与锚点里的包名和路径；文档锚点基线是精确值，任何 src 行号或文件路径变化都可能让 file:line 锚点漂移，改名后需要运行 check-doc-anchors 并评审基线变更，不能把新增债务直接当成可接受。
- 发布与元数据：release.yml 的 working-directory、npm 包名、GitHub Release 标题；check-release-sync 检查的 README/STATE 版本同步；npm Trusted Publisher 或 NPM_TOKEN 绑定到新包名；locale 元数据与商店预览的登记。
- 商店与市场：根 manifest 被 dsh-plugin.org 用来识别插件；改名后要确认市场登记与 npm 新包名一致，避免继续把 fork 识别为 dsh-voice-mode。

## 发布工作流风险（需在改名前处理）

release.yml 目前由 push tag v* 或 workflow_dispatch 触发，发布步骤仍直接对 npm 上的 dsh-voice-mode 执行 publish，并创建标题为 dsh-voice-mode TAG 的 GitHub Release。fork 后如果推送 v 开头的 tag 或手动触发该 workflow，它会尝试发布上游包名；有凭据或 Trusted Publisher 配置时可能误发布，没有权限时至少会产生失败记录。

现阶段按任务要求不改 release.yml。最小安全建议：在完成改名和 npm 目标确认前，不要推 v* tag 或手动运行 release workflow；改名时把发布包名、工作目录和 Release 标题改成 Hotline 目标，并考虑在 workflow 加仓库和包名守卫，或先禁用发布触发。不要复用上游的 NPM_TOKEN 或 Trusted Publisher。

## 留待代码阶段的阻塞项

1. 先定最终包名、插件目录名、Cordis row id、设置命名空间、HTTP 前缀和缓存目录名；这几项会同时影响源码、测试、文档、用户迁移和发布，必须一起决定。
2. 决定旧状态兼容策略：voice-mode.settings.json、旧 settings.yaml 的 voice-mode 段、模型缓存、localStorage 键是否继续读取或迁移。
3. 后续语音改造（DeepSeek 云端 ASR/TTS、小型本地唤醒模型、浏览器失焦监听与文档重写）会新增或调整设置键、宿主服务依赖和代码路径；应在改名后一次性更新配置 schema、测试和文档，避免两次迁移。
4. 改名后运行完整 CI 门禁；check-doc-anchors 需基于新文件和新行号重新核对，基线文件只能在确认无欠账后更新。
5. 仓库层面：确认 fork 的 Issues 与私密漏洞报告设置（当前 API 显示 Issues 关闭），再依赖 .github/ISSUE_TEMPLATE 和 SECURITY 中的报告入口。

## 本地开发基建（2026-12-17 补充）

已补充以下维护者共用设施，用法见 [CONTRIBUTING.md](../../CONTRIBUTING.md)：

- Nix devShell（[flake.nix](../../flake.nix) 与 `flake.lock`）：提供 Node.js 22、pnpm 11、Just、Git、direnv 和 shellcheck；用 `nix develop` 进入，或由 direnv 加载 `.envrc`。
- [justfile](../../justfile)：安装、构建、类型检查、测试、快速检查、联网检查、安装形态验证和 Git 钩子入口。
- `.githooks/`：`pre-commit` 运行快速检查，`pre-push` 运行快速检查、`lib/` 漂移检查和类型检查；`just hooks` 或 devShell 配置 `core.hooksPath`。
- `flake.lock` 由 Nix 生成的锁文件
