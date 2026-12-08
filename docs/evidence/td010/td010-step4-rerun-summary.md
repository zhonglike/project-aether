# TD-010 Step 4 Re-run — PASS (tongyong, 2026-12-09)

Host: Azure Windows Server tongyong (Windows Server 2025, NT 10.0.26100.0), Node v22.12.0.
Fix commits (branch g15-native-design): `dbd44cc` (worker-thread async bridge transport + fileURLToPath candidates), `0a6812a` (epoch REBIND for takeover order), `bafa5e6` (fixture fixes ported into repo). Fixed files transferred by scp with SHA256 verified on server before running (wal-lock.ts `babe21e3…`, store.ts `1cde6a1b…`, winlock-helper.ps1 `299a7c3f…`).

## Step-4 chain result: PASS

- health 200 → project/scene create → open status: `walLockMechanism: "win32-lockfile"`, `walHelperPid: 10280` alive, fencingEpoch 1.
- entity.create #1 committed rev 1.
- Helper force-killed → entity.create rejected `AUTHORITY_LOCK_LOST` ("authority lock lost during commit; not committed"), revision stays 1, stateHash unchanged, writeBlocked=true. Zero bytes from the refused commit.
- Close → reopen: fencingEpoch 2, new helper pid 5372, revision/hash continuity preserved; entity.create after restart committed rev 2. Entities: Step4Entity, AfterRestart (the killed-helper commit correctly absent).

## Helper-level suites re-run with the fixed helper + repo fixture

- PowerShell W1–W6: allPass=true (W1 contention, W2 force-kill takeover, W3 host-crash/IPC-disconnect, W4 crash disqualify + epoch change, W5 linearization hash chain 8/8 + PID-reuse identity, W6 Job Object orphan prevention).
- Node verify-winlock.mjs: allPass=true (W1 mutual exclusion LOCK_FAILED 33, W2 crash release, W4 takeover, W3 allocation no-duplicate, W5 fencing staleEpoch 1 vs current 2).

## Fixes applied (root causes from the first step-4 FAIL)

1. **Transport**: `trySpawnWin32` drove helper stdio pipes via numeric fds; Windows pipe handles have none (fd=-1) → always degraded. Replaced with a worker-thread async bridge: the worker owns the helper child + stdio (async IO), the main thread keeps the synchronous op protocol via SharedArrayBuffer + Atomics.wait. Helper death surfaces via worker-set DEAD state + pidAlive polling between wait slices; every wait deadline-bounded. Fencing order unchanged.
2. **Epoch binding vs takeover order**: WAL section is acquired before epoch++ (review #5), so win32 acquire bound the predecessor/missing epoch and the first real open failed with "authority epoch unreadable at win32 acquire". Acquire now binds the readable epoch (-1 when the file is missing), and `SceneStore.setAuthorityEpoch` rebinds via a new helper `REBIND` command after epoch++ — gated on STATUS HELD + handshake identity + epoch-file equality + monotonic advance, so a stale Host cannot rebind back in.
3. **Candidate path**: `new URL(import.meta.url).pathname` produced `C:\C:\...` on win32; now `fileURLToPath`.
4. **Fixture script bugs** (previously fixed only in a server copy): `$pid` param name (read-only automatic variable), epoch-file read retry, W5 chain regex parsing, Job Object nested-struct LimitFlags round-trip, longer timeouts — ported into the repo fixture; W5 additionally requires raw non-empty line count == 8 so malformed frames cannot be filtered away.

## Linux regression

engine-core 532/532 + 1 new test (WL-W13 takeover rebind; WL-W11 bridge timeout, WL-W12 candidates added in fix 1) — wal-lock-win32 13/13, wal-lock + wal-epoch + store suites green, tsc clean. Linux mechanisms (python-fcntl/flock-cli) unchanged.

## Remaining honest boundaries

- Authority flock on Windows still reports `lockMechanism: "oxcl-fallback"` (the authority watchdog lock is a separate mechanism from the WAL LockFileEx helper; TD-010 covers the WAL lock). Windows platform status stays EXPERIMENTAL overall.
- win-fixture F2 (true remote-client rejection) and F6 (sleep/resume) remain PARTIAL by design on an Azure VM.
- TD-010 closure is requested via bridge #52, not self-approved.

## Evidence files

- `rerun-td010-step4-results.json` — step-4 chain checks + log (PASS)
- `rerun-backend-step4.log` — backend log
- `rerun-winlock-w1w6.json` — PowerShell W1–W6 (allPass=true)
- `rerun-winlock-node.json` — Node verify-winlock (allPass=true)
- First-run FAIL evidence retained: `td010-step4-summary.md`, `td010-step4-results.json`, `diag1.log`, `diag2.log`
