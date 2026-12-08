# TD-010 Step 4 — Engine walLockMechanism on tongyong (2026-12-09)

Host: Azure Windows Server tongyong (Windows Server 2025, NT 10.0.26100.0), Node v22.12.0, pnpm 12.25.1 (install log), Python 3.12.8.
Engine source: `aether-g15` HEAD git archive zip, SHA256 `98d23a2d48671f5d32ab3aeb398bea5325e5ea013cd3bb1821b3e42b3d4dd1c4` (verified on server before extract), installed at `C:\aether-td010\repo` (pnpm install --frozen-lockfile exit 0; backend venv pinned FastAPI set exit 0).

## Verdict: FAIL

Engine runs the full chain on Windows (health 200 → project/scene create → scene open → `entity.create` committed rev 1 → close → reopen epoch 2 → create committed rev 3), but Core Host status reports:

- `walLockMechanism: "none-degraded"`, `walHelperPid: null`, `lockMechanism: "oxcl-fallback"`
- Expected for TD-010 step 4: `win32-lockfile` with a live helper.

Because no helper was running, the helper-kill disqualification check could not pass: the second `entity.create` committed normally (rev 2), and the "rejected" entity is present in state. Reopen hash continuity vs the post-create hash differs only because that second commit legitimately landed (reopen hash == post-kill hash `8befa842…`, epoch incremented 1→2).

## Root cause (engine bug, real-Windows only)

`packages/engine-core/src/wal-lock.ts` `trySpawnWin32` drives the helper's stdio pipes synchronously via numeric file descriptors (`pipeFd()` reads `stream.fd` / `stream._handle.fd`, then `fs.readSync`/`writeSync` polling). On Windows, Node/libuv pipe handles expose **no numeric fd**: diag on tongyong shows `stdin fd -1, stdout fd -1` (`_handle` keys: `['reading']`). `trySpawnWin32` therefore throws `helper pipe fds unavailable`, kills the helper, returns null, and `WalLock.create` degrades to `none-degraded`. Linux mock tests (WL-W01..W10) pass because POSIX pipes do have fds; the failure is invisible off Windows.

Secondary bug: `winHelperScriptCandidates()` first candidate is `C:\C:\aether-td010\repo\tools\winlock\winlock-helper.ps1` (double drive letter from `new URL(import.meta.url).pathname` on win32). Harmless here because the `process.cwd()` candidate resolves, but it would break when cwd is not the repo root.

The helper itself is fine: spawned directly with async stream IO it answers `READY 11044 639323611643215845`, `ACQUIRE 5 1` → `OK 1`, `STATUS` → `OK HELD 1 11044 …`, `RELEASE`/`QUIT` → `OK` (diag2.log). Probe also passes (`probeWinHelper` available=true). Only the engine-side synchronous fd transport is broken.

## Fix direction (not applied — record only)

Replace the fd-based sync pipe transport on win32 with a transport that works on Windows: e.g. loopback TCP or a Named Pipe with an async-to-sync bridge (worker thread + Atomics.wait, mirroring the existing sync protocol), or restructure WalLock win32 ops to async with the same fencing order. Also fix the candidate-path drive-letter bug (`fileURLToPath` instead of `.pathname`). After the fix, re-run this step-4 chain on tongyong (`C:\aether-td010` retained with deps installed; re-transfer fixed source, re-run step4.py).

## Evidence files

- `td010-step4-results.json` — full chain results (checks + log)
- `backend-step4.log` — uvicorn log
- `diag1.log` — probe/candidates/pipe-fd diagnosis (`WalLock mechanism none-degraded`)
- `diag2.log` — helper standalone protocol OK via async streams

TD-010 stays NOT VERIFIED for the engine-integrated path. W1–W6 helper-level results remain PASS (separate evidence in this directory).
