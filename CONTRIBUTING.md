# 贡献指南

欢迎提交缺陷报告、文档修正和代码贡献。参与讨论与提交贡献即表示同意遵守本项目的[社区行为准则](CODE_OF_CONDUCT.md)。回复时沿用议题或 PR 作者的语言。

本仓库是 **Hotline**（[Qaaxaap/dsh-hotline](https://github.com/Qaaxaap/dsh-hotline)），基于 qishuilalala/dsh-voice-mode 的 MIT 代码。项目身份已改为 `dsh-hotline` / `hotline`：包名、插件目录 `plugin/dsh-hotline`、设置命名空间与文件 `hotline` / `hotline.settings.json`、HTTP 前缀 `/hotline` 和模型缓存 `~/.cache/dsh-hotline/models` 均已同步。旧 `dsh-voice-mode` 设置不迁移。

## 报告问题

请提供插件与宿主版本、操作系统、浏览器或桌面端版本、复现步骤、期望结果和实际结果。插件版本可在宿主的已安装插件详情查看。进入语音模式后，输入框上方状态条的「复制诊断」可提供构建哈希和运行状态。日志请先删除令牌、对话内容和个人信息，录音或真实模型数据请留在本地。

安全漏洞请使用[私密报告入口](https://github.com/Qaaxaap/dsh-hotline/security/advisories/new)，不要在公开 issue 中发布可利用细节。

## 本地开发

项目提供 Nix devShell、direnv、Just 任务和 Git 钩子。开发测试与运行时支持 Node.js `^24.22.3 || >=26.13.1` 和 pnpm 11（DSH 0.3.x 的 engines 要求）；esbuild 0.28 的 macOS 构建环境要求 macOS 12 或以上。发布包的运行时支持范围以包声明为准；开发测试直接加载 TypeScript。

### 进入开发环境

仓库根目录提供 [flake.nix](flake.nix) 与 [.envrc](.envrc)。有 Nix 时，任选一种方式进入环境。

```bash
nix develop
```

或者用 direnv 加载 `.envrc`。`use flake` 需要支持 flakes 的 Nix；direnv 没有内置该命令时，可配合 nix-direnv。

```bash
direnv allow
```

devShell 提供 Node.js 24.22.3、pnpm 11、Just、Git、direnv 和 shellcheck。进入环境后运行以下命令，按锁文件安装依赖并启用钩子。

```bash
just setup
```

常用任务如下。完整任务列表可用 `just --list` 查看。

```bash
just build
just typecheck
just test
just check
```

`just check` 运行快速检查、shellcheck、`lib/` 漂移检查、类型检查、构建和单元测试，会重建 `lib/`。`just test` 需要先构建。涉及宿主兼容或安装包时，运行 `just check-anchors`、`just check-engines` 和 `just verify-install`。没有 Nix 的环境仍可直接使用 Node.js 和 pnpm，见下。

`just test` 和 `pnpm test` 使用 Node 内置测试运行器并行执行测试文件，自动发现 `test/*.test.mjs`，再追加 `scripts/test-files.txt` 中的额外入口。未设置 `DSH_TEST_JOBS` 时，并发数沿用 Node 的默认值 `os.availableParallelism() - 1`；用 `DSH_TEST_JOBS` 可显式覆盖。单文件超时 60 秒；设置 `DSH_TEST_VERBOSE=1` 可查看完整测试输出。通过时只打印汇总，失败时打印完整输出。

### 测试约定

- 新增或修改的测试使用 Node 内置 `node:test`，不要新写自写的 `t()` 断言器；存量测试可以按文件逐步迁移。
- 测试行为、边界和失败路径。源码字符串或结构锁只保留无法用行为测试覆盖且对应明确安全或架构后果的不变量，并写清它防止的具体用户可见故障或安全边界。
- 不要用真实等待计时器验证退避、重试或超时；用可注入时钟、deferred gate 或缩小预算。真实付费接口和需要本机凭据的脚本不进入默认套件，[l4-real-llm.mjs](plugin/dsh-hotline/test/l4-real-llm.mjs) 通过 `pnpm run verify:l4` 手动运行。
- 默认套件自动发现 `test/*.test.mjs`；需要显式执行的额外入口写在 `scripts/test-files.txt`。需要凭据或模型缓存的手动脚本不要命名为 `.test.mjs`。
- 测试不要依赖宿主 locale。需要中文或英文文案时，显式设置 `document.documentElement.lang` 或 stub `navigator.language`；Node 的 `navigator.language` 会跟随 `LANG`。

### Git 钩子

`just hooks` 将仓库的 `core.hooksPath` 设为 `.githooks`。进入 devShell 时，如果尚未配置 `core.hooksPath`，也会自动启用。钩子分两级。

- `pre-commit`：检查暂存区空白错误，并运行文档锚点、根 manifest、第三方声明版本和发布声明同步检查。
- `pre-push`：运行快速检查、`lib/` 漂移检查和类型检查；不重建 `lib/`。

钩子优先使用当前环境中的 Just、Node 和 pnpm；缺少这些命令时，会尝试通过 `nix develop` 运行。没有 Just 或 Nix 时，提交会被阻止。钩子通过时只打印一行结果；设置 `HOTLINE_HOOK_VERBOSE=1` 可以查看完整输出。不要用 `--no-verify` 绕过失败检查；确需跳过时，在 PR 中说明原因。

### 直接使用 pnpm

从仓库根目录进入插件目录，按锁文件安装并检查已有产物。

```bash
cd plugin/dsh-hotline
pnpm install --frozen-lockfile
pnpm run check:lib-drift
```

`check:lib-drift` 将临时构建和入库的 `lib/` 对比，只忽略产物开头的**构建标签**行（构建脚本以 banner 注入的 git 短哈希；归一化逻辑在 check-lib-drift 脚本内）。在执行会覆盖 `lib/` 的构建前运行，才能发现已提交的产物漂移。修改源码、`build.mjs` 或内联依赖后，先提交这些构建输入，再运行以下命令并提交生成的 `lib/` 差异。宿主与客户端产物都会记录构建时的提交。

```bash
pnpm run build
pnpm run check:lib-drift
pnpm run typecheck
pnpm test
pnpm run check:doc-anchors
pnpm run check:root-manifest
pnpm run check:engines
pnpm run check:release-sync
node scripts/check-notices-versions.mjs
```

`pnpm run check:doc-anchors` 默认只打印统计和错误。需要查看无法判定、历史时点、外部路径和调研档案的逐条明细时，在插件目录运行 `node scripts/check-doc-anchors.mjs --verbose`。

涉及宿主兼容或安装包时，还可执行以下联网检查。

```bash
pnpm run check:anchors
bash scripts/verify-install.sh
```

`verify-install.sh` 使用已生成的 `lib/` 打包并在空目录中安装。真实麦克风、原生模型与跨平台验收见[测试体系](docs/qa/TEST-SYSTEM.md)。提交时说明实际环境及覆盖范围。

## 提交改动

- 一个 PR 解决一个具体问题，说明触发条件、改动及用户可见结果。
- 缺陷修复先复现，再补能捕获该问题的聚焦验证；不要只检查源码包含某个字符串。
- 源码或构建输入变化时，检查并提交对应的 `lib/` 差异。
- 行为、设置或兼容范围变化应同步用户文档；内联依赖变化需更新第三方声明。
- 不为通过门禁放宽历史基线，不绕过失败检查；说明无法执行的验证与原因。
- 不提交凭据、模型缓存、录音或个人会话。

## 依赖升级与审核

大版本升级按兼容性迁移审核。相互依赖的原生运行时需一起验证，覆盖真实模型推理、安装形态及支持的平台；绿色单测不是真实模型兼容证据。

维护者会根据正确性、安全性、兼容性、测试证据和维护成本决定合并、要求修订或关闭。关闭升级申请表示该方案未被接纳，不表示相关迁移已经完成。

维护者从产物提交运行 `node scripts/check-build-tag.mjs`，通过后再为正式版本打标签。[发布工作流](.github/workflows/release.yml)校验标签、插件包版本和 `CHANGELOG.md`，再发布 npm 包和 GitHub Release。发布前同步首页与双语使用说明，标明已发布和未发布改动。线上问题通过后续修复版本或显式回滚提交处理。
