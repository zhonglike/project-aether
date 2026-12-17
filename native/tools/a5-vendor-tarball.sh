#!/usr/bin/env bash
# TD-049(6) vendor tarball channel live test (docs/g15a/VENDOR_POLICY.md §3):
# build tarball (name carries Cargo.lock hash prefix) -> extract to a clean
# copy of native/ (no target, no vendor) -> offline build from extracted
# vendor only. Nothing is published externally; tarball stays in .tmp/.
set -uo pipefail
cd "$(dirname "$0")/.."   # native/
export PATH="$HOME/.cargo/bin:$PATH"
export TMPDIR="${TMPDIR:-$PWD/../.tmp}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
mkdir -p "$TMPDIR"
LOCK_HASH=$(sha256sum Cargo.lock | cut -c1-12)
TARBALL="$TMPDIR/aether-native-vendor-$LOCK_HASH.tar.gz"
echo "lock hash prefix: $LOCK_HASH"
echo "tarball: $TARBALL"
start=$(date +%s)
timeout 1800 tar -I 'gzip -1' -cf "$TARBALL" vendor || { echo "TAR FAIL"; exit 1; }
echo "tar seconds: $(( $(date +%s) - start ))"
ls -lh "$TARBALL"
sha256sum "$TARBALL"

CLEAN="$TMPDIR/a5-vendor-clean"
rm -rf "$CLEAN"
mkdir -p "$CLEAN"
# Clean native tree: sources + lock + cargo config, no target/vendor.
tar --exclude=target --exclude=vendor --exclude=.tmp -cf - . | (cd "$CLEAN" && tar -xf -)
echo "extracting tarball into clean tree..."
start=$(date +%s)
timeout 1800 tar -xzf "$TARBALL" -C "$CLEAN" || { echo "EXTRACT FAIL"; exit 1; }
echo "extract seconds: $(( $(date +%s) - start ))"
du -sh "$CLEAN/vendor"
cd "$CLEAN"
echo "offline build from extracted vendor (aether-core-types + aether-scene + aether-authority)..."
start=$(date +%s)
timeout 1800 cargo build --offline -p aether-core-types -p aether-scene -p aether-authority \
  || { echo "OFFLINE BUILD FAIL"; exit 1; }
echo "offline build seconds: $(( $(date +%s) - start ))"
ls target/debug/libaether*.rlib
echo "VENDOR TARBALL CHANNEL: PASS"
