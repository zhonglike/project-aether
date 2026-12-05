# windows-fix mechanism selection summary (2026-12-05)

## Fix 5 — win32 never attempts mkfifo mechanisms
- `walLockMechanismPlan('win32')` = `['win32-lockfile', 'none-degraded']`
  (no `python-fcntl`, no `flock-cli`); Linux plan unchanged.
- `WalLock.create` win32 branch returns before any FIFO control-dir
  creation; WL-T08 asserts mechanism `none-degraded` (no helper on
  this VM), `helperPid === null`, and zero `.wal-lockctl-*` dirs.
- No crash/retry spam: win32 with no helper degrades in one step.

## Fix 6 — TD-010 lock-only helper (GPT review #22 design)
- Design correction recorded: the first draft (helper executes WAL
  mutations, mirroring Linux holder==writer) was reworked BEFORE
  commit to the #22 lock-only design. The Windows helper only holds
  the OS LockFileEx lock; the TS Host validates epoch + attestation
  and appends itself between STATUS fencing checks.
- Protocol: `READY <pid> <startTime>`; `ACQUIRE <sec> <epoch>` →
  `OK <epoch>`; `STATUS` → `OK HELD <epoch> <pid> <startTime>`;
  `RELEASE`; `QUIT`. Identity is pid+starttime (PID-reuse guard).
- Helper death / IPC disconnect / identity flip / epoch change →
  `LOCK_LOST`, write qualification revoked, NO unlocked fallback
  (WL-W04/W05/W06/W07). Host crash → helper EOF exit, no residual
  authority (WL-W08). Concurrent commits serialize under the lock
  with the WAL hash chain intact (WL-W09). The helper never receives
  write ops (WL-W02 oplog assertion).
- Probe: explicit helper command (tests) or `powershell.exe` probe +
  `tools/winlock/winlock-helper.ps1` presence; any miss →
  `none-degraded`, and build-export concurrent allocation stays
  fail-closed (TD-010 gate untouched, M8-T11).
- PowerShell helper + W1–W6 runner (`tools/winlock/`): static checks
  only on this VM (no pwsh). TD-010 remains **NOT VERIFIED**; owner
  PC run pending (steps in TECHNICAL_DEBT.md TD-010).

## Test counts (this VM)
- engine-core WAL suites (wal-lock + wal-lock-win32 + wal-epoch):
  30/30 — `protocol-tests.txt`.
- engine-core full suite: 228/228 on rerun (two earlier runs showed
  load-sensitive 5s timeouts in world.test.ts / WL-W08 under
  parallel load on the 1.5-core VM; both pass standalone; WL-W08
  given an explicit 60s budget for its tsx child process).
- renderer: 13/13 — `renderer-tests.txt`.
- Typecheck: engine-core + renderer exit 0.
- Fix 8 grep proof: zero `THREE.Clock` references — `grep-clock.txt`.
