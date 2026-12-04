#!/usr/bin/env bash
# P2 review #5 final regression (bridge #6 evidence). Every step bounded.
set -u
cd ~/workspace/project-aether
LOG=docs/evidence/p2-remediation/regression-final-006.log
mkdir -p docs/evidence/p2-remediation
FAIL=0
run() {
  local name="$1"; shift
  local tmo="$1"; shift
  echo "=== $name ===" >> "$LOG"
  echo "\$ $*" >> "$LOG"
  local start=$SECONDS
  timeout "$tmo" "$@" >> "$LOG" 2>&1
  local code=$?
  echo "--- $name exit=$code duration=$((SECONDS-start))s" >> "$LOG"
  if [ "$code" -ne 0 ]; then FAIL=1; echo "STEP FAILED: $name (exit $code)"; fi
}
{
  echo "P2 review #5 final regression $(date -u +%FT%TZ) node=$(node --version) pnpm=$(pnpm --version)"
  echo "loadavg: $(cat /proc/loadavg)"
  echo "environment: VM Ubuntu 24.04.5, ~1.5 CPU cores, ~6GB RAM, no GPU, WebGL2=SwiftShader (real-GPU perf NOT VERIFIED)"
} > "$LOG"

for pkg in engine-core terrain asset-pipeline physics runtime renderer core-host; do
  run "test @aether/$pkg" 900 pnpm --filter "@aether/$pkg" test
done
run "IT-02 (WB-T09) explicit re-run" 300 pnpm --filter @aether/engine-core exec vitest run test/world.test.ts -t "WB-T09"
run "LOCK-T17..T20 explicit re-run" 600 pnpm --filter @aether/core-host exec vitest run test/lock-supplement.test.ts -t "LOCK-T17|LOCK-T18|LOCK-T19|LOCK-T20"
run "backend pytest" 600 bash -c "cd services/backend && .venv/bin/python -m pytest tests/ -q"
for pkg in engine-core terrain asset-pipeline physics runtime renderer core-host editor player; do
  run "tsc @aether/$pkg" 300 pnpm --filter "@aether/$pkg" exec tsc --noEmit -p tsconfig.json
done
run "player build" 600 pnpm --filter @aether/player build

echo "=== starting backend (AETHER_DEV=1 AETHER_DATA_DIR=/tmp/aether-e2e-data) ===" >> "$LOG"
rm -rf /tmp/aether-e2e-data
AETHER_DEV=1 AETHER_DATA_DIR=/tmp/aether-e2e-data services/backend/.venv/bin/uvicorn app.main:app --app-dir services/backend --host 127.0.0.1 --port 8000 >> "$LOG" 2>&1 &
BPID=$!
echo "backend pid=$BPID" >> "$LOG"
HEALTHY=0
for i in $(seq 1 60); do
  if curl -s -m 2 http://127.0.0.1:8000/health >/dev/null 2>&1 || curl -s -m 2 http://127.0.0.1:8000/api/health >/dev/null 2>&1; then HEALTHY=1; break; fi
  sleep 1
done
echo "backend health-check done healthy=$HEALTHY" >> "$LOG"
if [ "$HEALTHY" -ne 1 ]; then FAIL=1; echo "BACKEND FAILED TO START"; fi

for e in e2e-editor e2e-assets e2e-materials e2e-terrain e2e-world; do
  run "$e" 600 npx tsx "tests/$e.mts"
done
run "IT-01 (it01-terrain-recovery)" 600 env AETHER_DATA_DIR=/tmp/aether-e2e-data npx tsx tests/it01-terrain-recovery.mts
run "IT-03/IT-04 (it03-it04-game)" 600 npx tsx tests/it03-it04-game.mts

kill "$BPID" 2>/dev/null
sleep 1
kill -9 "$BPID" 2>/dev/null
echo "=== backend stopped ===" >> "$LOG"
echo "OVERALL FAIL=$FAIL" >> "$LOG"
echo "regression done FAIL=$FAIL log=$LOG"
exit $FAIL
