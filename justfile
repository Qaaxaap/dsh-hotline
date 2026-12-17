set shell := ["bash", "-euo", "pipefail", "-c"]

plugin := "plugin/dsh-voice-mode"

# 列出可用任务
default:
    @just --list

# 按锁文件安装依赖
install:
    cd {{plugin}} && pnpm install --frozen-lockfile

# 构建宿主与客户端产物
build:
    cd {{plugin}} && pnpm run build

# 类型检查
typecheck:
    cd {{plugin}} && pnpm run typecheck

# 运行单元测试（Node 内置运行器并发；测试前需要构建；just check 会先构建）
test:
    cd {{plugin}} && pnpm test

# 检查已入库的 lib 与临时重建结果是否一致
check-lib-drift:
    cd {{plugin}} && pnpm run check:lib-drift

# 检查文档锚点
check-doc-anchors:
    cd {{plugin}} && pnpm run check:doc-anchors

# 检查根 manifest 与插件 manifest
check-root-manifest:
    cd {{plugin}} && pnpm run check:root-manifest

# 检查第三方声明版本与锁文件
check-notices:
    cd {{plugin}} && node scripts/check-notices-versions.mjs

# 检查发布声明与版本同步
check-release-sync:
    cd {{plugin}} && pnpm run check:release-sync

# 联网检查 dsh.client.inject 锚点
check-anchors:
    cd {{plugin}} && pnpm run check:anchors

# 检查 engines 与已验证矩阵
check-engines:
    cd {{plugin}} && pnpm run check:engines

# 验证打包后的安装形态
verify-install:
    cd {{plugin}} && bash scripts/verify-install.sh

# 静态检查仓库内的 shell 脚本（需要 shellcheck；devShell 已提供）
lint-shell:
    @command -v shellcheck >/dev/null 2>&1 || { echo "lint-shell 需要 shellcheck：请先进入 nix develop（direnv 加载 .envrc）或安装 shellcheck" >&2; exit 1; }
    shellcheck -S warning .githooks/run .githooks/pre-commit .githooks/pre-push {{plugin}}/scripts/*.sh test/run-isolated.sh test/spoken-prompt-rpc.sh

# 提交前快速检查
check-fast: check-doc-anchors check-root-manifest check-notices check-release-sync

# 完整本地检查（不含联网检查；会重建 lib）
check:
    #!/usr/bin/env bash
    set -euo pipefail
    just check-fast
    just lint-shell
    just check-lib-drift
    just typecheck
    just build
    just test

# 提交前钩子
pre-commit: check-fast
    git diff --cached --check

# 推送前钩子：只读检查
pre-push:
    #!/usr/bin/env bash
    set -euo pipefail
    just check-fast
    just check-lib-drift
    just typecheck

# 安装 Git 钩子
hooks:
    git config --local core.hooksPath .githooks
    @echo "Git hooks enabled: core.hooksPath=.githooks"

# 首次准备：安装依赖并启用 Git 钩子
setup: install
    @just hooks
