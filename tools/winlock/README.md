# TD-010 Windows LockFileEx verification kit

Design (GPT review #22, binding): the Windows helper **only holds
the OS LockFileEx lock**. It never executes WAL mutations or writes
authoritative state — unlike the Linux holder==writer helper. The
TS Core Host submits write intent, validates the epoch, and appends
itself only while the helper is alive, the lock-held attestation
matches (pid+starttime identity, epoch binding), and fencing checks
pass before AND after the append. Helper death/disconnect
immediately disqualifies the Host; there is no unlocked fallback.

- `winlock-helper.ps1` — lock-only helper (PowerShell + .NET
  `FileStream.Lock`). Protocol: `READY <pid> <startTimeTicks>`,
  `ACQUIRE <deadlineSec> <epoch>` → `OK <epoch>`, `STATUS` →
  `OK HELD <epoch> <pid> <startTimeTicks>`, `RELEASE`, `QUIT`.
  `packages/engine-core/src/wal-lock.ts` spawns it on win32 as
  mechanism `win32-lockfile`; unavailable → `none-degraded`.
- `run-winlock-tests.ps1` — TD-010 acceptance runner (W1–W6, below).
- `winlock-holder.ps1` + `verify-winlock.mjs` — the earlier M8
  allocation-holder kit (standalone lock holder checks).

## Owner-PC verification (TD-010 gate)

Run on the owner's Windows PC (PowerShell 5.1+; Node >= 20 for the
second command):

```
powershell -NoProfile -ExecutionPolicy Bypass -File .\run-winlock-tests.ps1
node verify-winlock.mjs
```

Send back both `winlock-results.json` outputs (the PowerShell runner
overwrites the same filename — rename or copy the first one before
running the second). The runner covers: W1 single acquire + dual
contention exactly one winner; W2 helper normal exit + force-kill
takeover; W3 Host crash (no residual authority) + IPC disconnect;
W4 helper crash immediate disqualification + epoch change; W5 WAL
concurrent commit linearization (hash chain intact) + PID-reuse
identity; W6 Job Object orphan prevention (KILL_ON_JOB_CLOSE).

Until all tests pass on a real Windows machine, TD-010 stays
NOT VERIFIED and Windows concurrent export allocation fails closed
by design. Linux-side mock protocol tests (WL-W01..W10 in
`packages/engine-core/test/wal-lock-win32.test.ts`) encode the same
semantics but do not substitute for this run.
