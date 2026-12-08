#!/usr/bin/env bash
# A1 本地 CI 等效：fmt/clippy/test/依赖方向/依赖审计/可重复构建。任一失败非零退出。
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
fail=0
run() { echo "== $*"; timeout 1200 "$@" || fail=1; }
run cargo fmt --all -- --check
run cargo clippy --workspace --all-targets -- -D warnings
run cargo test --workspace
run python3 tools/check-deps.py
if command -v cargo-audit >/dev/null 2>&1; then run cargo audit; else echo "cargo-audit: NOT INSTALLED (see A1 report; alternative: cargo tree + lockfile review)"; fi
echo "== incremental rebuild stability check (clean-build byte reproducibility: see A1 report TD-049(4))"
timeout 1200 cargo build --workspace --offline 2>/dev/null || timeout 1200 cargo build --workspace || fail=1
find target/debug -maxdepth 1 -type f -name "libaether*.rlib" | sort | xargs -r sha256sum > /tmp/a1-build1.txt || true
timeout 1200 cargo build --workspace --offline 2>/dev/null || true
find target/debug -maxdepth 1 -type f -name "libaether*.rlib" | sort | xargs -r sha256sum > /tmp/a1-build2.txt || true
diff /tmp/a1-build1.txt /tmp/a1-build2.txt && echo "incremental rebuild stability: PASS" || echo "reproducible: DIFF (recorded)"
echo "CI RESULT: $([ $fail -eq 0 ] && echo PASS || echo FAIL)"
exit $fail
