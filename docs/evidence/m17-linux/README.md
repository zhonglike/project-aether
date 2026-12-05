# M17 Linux Platform Evidence

- Date: 2026-12-05
- Runner: `tests/m17-linux-evidence.mts`
- Machine-readable results: [summary.json](summary.json)
- Environment fingerprint (from summary.json): Ubuntu 24.04.5 LTS, kernel 7.0.0-44-generic, x64, AMD EPYC 9D25 (4 vCPU visible, ~1.5-core quota), ~8.3 GB RAM visible (~6 GB quota), Node v24.22.1, pnpm 12.25.1, Chrome for Testing 159.0.8154.6, repo HEAD recorded in summary.json.
- **Rendering label: SOFTWARE-RENDERING (SwiftShader) — GPU NOT VERIFIED.** Linux functional behavior is verified on this real Linux machine; GPU rendering performance is not claimed.

## Suites run (all exit 0)

| Suite | Command | Result | Log |
|---|---|---|---|
| Core Host lock suite | `pnpm --filter @aether/core-host test` | 41/41 passed (5 files: host, LOCK-T01..T20 single-writer/fencing/zombie suite, fsync, transport) | [core-host-lock.log](core-host-lock.log) |
| Engine-core WAL suites | `vitest run test/wal-epoch.test.ts test/wal-lock.test.ts test/wal-lock-win32.test.ts` | 30/30 passed | [engine-core-wal.log](engine-core-wal.log) |
| Preview crash matrix | `pnpm --filter @aether/preview test` | 24/24 passed (real worker_threads exits: startup/execution/preCommit/postCommit crash + checkpoint recovery) | [preview-crash-matrix.log](preview-crash-matrix.log) |
| Backend pytest | `cd services/backend && .venv/bin/python -m pytest tests/ -q` | 17 passed (incl. backend-restart single-authority and IPC-transport token tests) | [backend-pytest.log](backend-pytest.log) |
| IT-01 terrain crash recovery | `tsx tests/it01-terrain-recovery.mts` (matching `AETHER_DATA_DIR`) | IT01_PASS: SIGKILL host → WAL recovery, revision 5==5, state hash identical, fencing epoch 1→2, post-recovery edit + undo restores exact pre-crash hash | [it01-terrain-recovery.log](it01-terrain-recovery.log) |
| Typecheck (platform-critical) | `pnpm --filter @aether/engine-core --filter @aether/core-host --filter @aether/preview --filter @aether/player --filter @aether/editor run typecheck` | exit 0 | [typecheck-core.log](typecheck-core.log) |

Preserved failure: [backend-pytest-attempt1-wrong-cwd.log](backend-pytest-attempt1-wrong-cwd.log) — first runner attempt invoked pytest from the repo root, collection failed with `ModuleNotFoundError: No module named 'app'` (tests must run with cwd `services/backend`). Runner fixed (cwd parameter) and the full suite set re-run green; the failed log is retained, not deleted.

## Per-domain judgment (10 domains, review #22)

| Domain | Verdict | Evidence |
|---|---|---|
| install/start | PASS | Pinned backend deps install and serve (uvicorn health/session 200 in Web + IT-01 runs); production editor/player builds succeed; typecheck exit 0. Ubuntu deploy package exists (`deploy/ubuntu/`, prior evidence). |
| IPC | PASS | Unix-socket transport default on Linux; core-host transport tests (5) + backend IPC-transport pytest (8: endpoint parsing, loopback-only TCP rejection, stale-token rejection after restart). |
| filesystem | PASS | LOCK-T06 (tmpfs scene dir works; unwritable dir fails cleanly), LOCK-T09 (write failure refuses commit, revision unchanged). |
| persistence (WAL/fsync/recovery) | PASS | WAL suites 30/30 (epoch fencing, wal-lock holder==writer on Linux); fsync tests (r+ handle, Linux fsync failure stays fatal); IT-01 real SIGKILL → hash-identical WAL recovery, epoch+1; LOCK-T02/T14–T20 crash/takeover/fencing-race matrix. |
| lifecycle | PASS | Backend restart reconnects to the same authority (no second writer) and simultaneous backend+host restart yields exactly one authority (pytest); preview crash matrix recovers from checkpoint after real worker exits; close/reopen preserves hash (Web evidence). |
| editor | PASS | Production editor driven in a real browser against the Linux backend: scene load, UI undo/redo hash-checked, preview play (docs/evidence/m17-web/). |
| runtime | PASS | Preview quest play + exported game play (Web evidence); runtime package green in full regression (53 tests, 2026-12-05 regression). |
| assets | PASS | Asset pipeline/library green in full regression (19 + 35 tests); exported bundle self-contained (Web evidence). |
| build | PASS | Production builds (player+editor), typecheck exit 0, Web export reaches PACKAGE_VERIFIED (Web evidence). |
| security | PASS | Single-writer lock + fencing epoch + permission revocation surviving takeover (LOCK-T12); IPC token auth with stale-token rejection; exported-bundle credential scan clean (Web evidence). |

## Status judgment

**Linux: SUPPORTED** — every one of the 10 acceptance domains has direct evidence from this run (plus the same-day full regression: 764 passed / 3 skipped). Explicit boundary: **GPU rendering performance is NOT VERIFIED** (SwiftShader software rendering only on this machine); SUPPORTED covers functional platform behavior on Ubuntu 24.04 x86_64, not GPU frame-rate claims. Other Linux distributions/architectures are not separately verified.
