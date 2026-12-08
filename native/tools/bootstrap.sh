#!/usr/bin/env bash
# G15-A A1 bootstrap：新 VM 一键恢复 Rust 工具链（幂等、版本检查、失败非零退出）。
# VM 替换会丢工具链（同 pnpm 前例）；本脚本从 rustup 官方源安装锁定版本。
# 离线重建：先在有网环境跑 `cargo vendor vendor` 并提交/备份 vendor/，
# 之后以 `cargo build --offline` 重建（.cargo/config.toml 指向 vendor）。
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
PINNED="$(grep -E '^channel' rust-toolchain.toml | cut -d'"' -f2)"
echo "pinned toolchain: $PINNED"
if ! command -v rustup >/dev/null 2>&1; then
  echo "installing rustup (official source https://sh.rustup.rs)..."
  curl -fsSL --max-time 120 https://sh.rustup.rs -o /tmp/rustup-init.sh
  timeout 900 sh /tmp/rustup-init.sh -y --profile minimal --default-toolchain "$PINNED"
fi
rustup toolchain install "$PINNED" --profile minimal
rustup component add rustfmt clippy --toolchain "$PINNED"
rustup override set "$PINNED" >/dev/null 2>&1 || true
echo "rustc: $(rustc --version)"
echo "cargo: $(cargo --version)"
rustc --version | grep -q "${PINNED#stable-}" || { echo "FAIL: rustc version mismatch vs pinned $PINNED"; exit 1; }
echo "bootstrap OK"
