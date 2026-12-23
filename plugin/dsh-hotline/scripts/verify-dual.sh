#!/usr/bin/env bash
# 支持矩阵验证：仅支持并验证 DSH 0.3.x（当前实证 0.3.0-rc.2、0.3.0-rc.4、0.3.0-rc.5）。
# 默认 3 版锚点 + 3 版 host/client typecheck；旧隔离核心 runtime 冒烟默认跳过（v1 以真实 profile E2E 验收），
# 需旧冒烟时加 --legacy-runtime 或 HOTLINE_LEGACY_SMOKE=1。
# 历史 0.1/0.2 实证保留在 docs/compat-contract.md §1-§39 与 docs/archive/，不再纳入支持承诺或默认矩阵。
# 用法（插件目录）：
#   bash scripts/verify-dual.sh                    # 现行支持集（锚点 + 双 typecheck）
#   bash scripts/verify-dual.sh --legacy-runtime   # 另跑旧隔离核心 runtime 冒烟（v1 已不默认执行）
#   bash scripts/verify-dual.sh --full             # 支持集全量（当前与现行集相同；保留参数兼容）
#   bash scripts/verify-dual.sh 0.3.0-rc.3 [...]   # 显式版本；重复项去重
#   bash scripts/verify-dual.sh --list [--full]    # 只列版本，供 CI / 巡检读取
# 核心预先用 bash scripts/ensure-core.sh <版本> 准备；默认在 /tmp/dshcore。
# HOTLINE_CORE_ROOT 可覆盖隔离核心根目录，子目录仍为 dsh-<版本中点换横线>。
# HOTLINE_SMOKE_PORT 可指定起始端口（默认 3135），各核心串行运行、端口依次递增。
set -euo pipefail
cd "$(dirname "$0")/.."

DEFAULT_VERSIONS=(0.3.0-rc.2 0.3.0-rc.4 0.3.0-rc.5)
FULL_VERSIONS=(0.3.0-rc.2 0.3.0-rc.4 0.3.0-rc.5)

full=0
list=0
legacy_runtime=0
[ "${HOTLINE_LEGACY_SMOKE:-}" = "1" ] && legacy_runtime=1
VERSIONS=()
for arg in "$@"; do
  case "$arg" in
    --full) full=1 ;;
    --list) list=1 ;;
    --legacy-runtime) legacy_runtime=1 ;;
    [0-9]*.[0-9]*.[0-9]*) VERSIONS+=("$arg") ;;
    *) echo "未知参数: ${arg}（使用 --full、--list 或版本号）" >&2; exit 2 ;;
  esac
done
if [ "$full" -eq 1 ]; then
  [ "${#VERSIONS[@]}" -eq 0 ] || { echo '--full 不能与显式版本混用' >&2; exit 2; }
  VERSIONS=("${FULL_VERSIONS[@]}")
elif [ "${#VERSIONS[@]}" -eq 0 ]; then
  VERSIONS=("${DEFAULT_VERSIONS[@]}")
fi
# bash 3.2 兼容，不依赖关联数组；--list 和实际执行使用同一个去重结果。
UNIQUE=()
for v in "${VERSIONS[@]}"; do
  case " ${UNIQUE[*]:-} " in *" $v "*) ;; *) UNIQUE+=("$v") ;; esac
done
VERSIONS=("${UNIQUE[@]}")
if [ "$list" -eq 1 ]; then
  printf '%s\n' "${VERSIONS[@]}"
  exit 0
fi

echo "======== 锚点检查（${#VERSIONS[@]} 版）========"
node scripts/check-anchors.mjs "${VERSIONS[@]}"
echo "======== host/client typecheck（${#VERSIONS[@]} 版）========"
bash scripts/typecheck-dual.sh "${VERSIONS[@]}"

cores=0
if [ "$legacy_runtime" -eq 1 ]; then
  port="${HOTLINE_SMOKE_PORT:-3135}"
  for v in "${VERSIONS[@]}"; do
    core="${HOTLINE_CORE_ROOT:-/tmp/dshcore}/dsh-${v//./-}/node_modules/@deepseek-ai/dsh/lib/bin.js"
    echo "======== runtime 冒烟 $v（legacy）========"
    bash scripts/smoke-runtime.sh "$core" "$port"
    cores=$((cores + 1))
    port=$((port + 1))
  done
  echo "✓ 验证通过：${#VERSIONS[@]} 版锚点 + ${#VERSIONS[@]} 版双 typecheck + $cores 核心 runtime（legacy）"
else
  echo '跳过旧隔离核心 runtime 冒烟（v1 以真实 profile + 浏览器 E2E 验收；需要时加 --legacy-runtime 或 HOTLINE_LEGACY_SMOKE=1）'
  echo "✓ 验证通过：${#VERSIONS[@]} 版锚点 + ${#VERSIONS[@]} 版双 typecheck"
fi
echo '真 LLM 流程另用真实 DSH profile + 浏览器验收（v1 验收见 docs/compat-contract.md §40）。'
