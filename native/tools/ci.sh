#!/usr/bin/env bash
# A2 本地 CI 等效：fmt/clippy/test/依赖方向/依赖审计/协议漂移/金标对照/
# 命令矩阵/TS 金标自检/可重复构建。任一失败非零退出。
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
# /tmp 是 512M tmpfs，测试临时目录必须落在工作区（A2 实证：/tmp 满导致 17 个假失败）。
export TMPDIR="${TMPDIR:-$PWD/.tmp}"
mkdir -p "$TMPDIR"
fail=0
run() { echo "== $*"; timeout 1200 "$@" || fail=1; }
run cargo fmt --all -- --check
run cargo clippy --workspace --all-targets -- -D warnings
run cargo test --workspace --offline
run python3 tools/check-deps.py
# TD-050(1) 权威路径解析禁令：serde_json 文本解析对部分长尾数差 1 ulp，
# 权威/金标路径的 JSON 文本入口必须走 aether-core-types parse_json
# （JS 语义正确舍入）。grep 守卫：crates 源码不得出现 serde_json 文本解析入口。
echo "== TD-050(1) serde_json text-parse ban (authoritative paths)"
if grep -rn "serde_json::from_str\|serde_json::from_slice\|serde_json::from_reader" crates --include='*.rs'; then
  echo "serde_json text-parse ban: FAIL (use aether_core_types::parse_json)"
  fail=1
else
  echo "serde_json text-parse ban: PASS (no serde_json::from_str/from_slice/from_reader in crates/)"
fi
# --no-fetch: 使用本地 advisory-db 与索引缓存，避免 461 依赖的 yanked
# 联网核查超时把 CI 变成网络竞态（A4 实测：联网核查全超时 exit 非零，
# 本地缓存核查 exit 0，12 条 allowed warnings）。advisory-db 由
# bootstrap/首次 audit 拉取，CI 只做确定性核查。
if command -v cargo-audit >/dev/null 2>&1; then run cargo audit --no-fetch; else echo "cargo-audit: NOT INSTALLED (see A1 report; alternative: cargo tree + lockfile review)"; fi
# R-11 协议漂移防护：TS 协议表面 vs Rust（拒绝码/命令类型/哈希常量/矩阵/金标）。
if [ -x ../node_modules/.bin/tsx ]; then
  run ../node_modules/.bin/tsx tools/drift-check.mts
  run ../node_modules/.bin/tsx tools/command-matrix.mts --check
  run ../node_modules/.bin/tsx tools/golden/generate.mts --check
  run ../node_modules/.bin/tsx tools/golden/generate-td050.mts --check
  # A4 LOAD GAP: 六域加载深校验矩阵漂移（TS 新增校验项未更新矩阵/未移植即失败）
  # + 负向金标 TS 基线自检（Rust 双侧对照在 cargo test aether-golden）。
  run ../node_modules/.bin/tsx tools/check-validation-matrix.mts
  run ../node_modules/.bin/tsx tools/golden/generate-load-gap.mts --check
else
  echo "tsx: NOT INSTALLED (drift checks skipped; install workspace deps to enable)"
  fail=1
fi
# TD-049(4) 可重复构建：workspace profile 已定 incremental=false +
# codegen-units=1；双 clean build 哈希必须一致（dev 构型；release 于 A5 复验）。
echo "== reproducible double clean build (TD-049(4), dev profile)"
repro_hash() {
  cargo clean -p aether-core-types -p aether-scene -p aether-authority -p aether-ipc -p aether-golden >/dev/null 2>&1 || true
  timeout 1200 cargo build -p aether-core-types -p aether-scene -p aether-authority -p aether-ipc -p aether-golden --offline >/dev/null 2>&1 || return 1
  find target/debug -maxdepth 1 -type f -name "libaether*.rlib" | sort | xargs -r sha256sum | sha256sum | cut -d' ' -f1
}
h1=$(repro_hash) || h1="BUILD-FAIL"
h2=$(repro_hash) || h2="BUILD-FAIL"
echo "repro build1: $h1"
echo "repro build2: $h2"
if [ "$h1" = "$h2" ] && [ "$h1" != "BUILD-FAIL" ]; then echo "reproducible: PASS"; else echo "reproducible: FAIL"; fail=1; fi
echo "CI RESULT: $([ $fail -eq 0 ] && echo PASS || echo FAIL)"
exit $fail
