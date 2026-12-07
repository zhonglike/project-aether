# Review Bridge #31 — M28 Disaster Recovery (PASS WITH ACTIONS)

- Date: 2026-12-07 13:06 CST
- Bridge conversation: 「AI游戏引擎功能规划 (7)」 https://chatgpt.com/c/6b151e7f-5cd8-83ec-81cb-12dea81d57bd
- Verdict: **PASS WITH ACTIONS** — merge and push approved; 2.3.0 proceeds to G3. Full text in the bridge conversation; binding rules below.

## Per-item verdicts

PASS: backup integrity (SHA-256 manifest, per-scene verified cut points, drill hash equality) · WAL/scene consistency · crash recovery (real SIGKILL, journal resume/rollback) · compatibility refusal · restore idempotency · audit chain (in-place extension, fresh-restore continuation) · partial-failure handling · permission tombstones (revoked grants never resurrect) · M0/M27 governance. Testing/regression PASS WITH ACTIONS (pre-existing RPC timeout class remains).

Designs singled out to preserve: permission tombstones + monotonic epoch; restore journal + trash preservation; automatic pre-restore point.

Approved scope: BackupStore content-addressed blobs + backup-layer dedup; per-file SHA-256 manifest + per-scene cut-point verification; M18 versionRef anchoring; WAL cut-point consistency; pre-restore points; journaled per-scene swap + trash; permission tombstones; per-scene partial-failure reports; interruption journal/resume/rollbackRestore; audit-chain extension/continuation; restore idempotency + commandId anti-double-write; verify/drill/prune + blob GC; CLI, backend endpoints, editor Backups tab; M0/M18/M27 governance.

## TD-037 partial closure (approved)

- CLOSED sub-item: backup-storage-layer content-addressed dedup only (blob addressing, reference protection, verification, safe GC — deleting one backup must never GC blobs other backups reference).
- OPEN sub-items (tracked independently, original number/history kept): M18 snapshot JSON full-copy storage; cross-scene atomic restore (per-scene journal/trash/recovery points ≠ atomic transaction).

## Actions (all OPEN)

- **A01 TD-037 cross-scene atomic restore**: partial restores keep reporting ok:false; per-scene successes never summed into atomic success; resume/rollback paths stay explicit; future cross-scene transactions need separate design + acceptance.
- **A02 TD-038 SQLite registry scope**: determine whether the backend SQLite registry is a rebuildable projection or holds irreplaceable authoritative metadata. If rebuildable: provide rebuild steps + recovery test. If authoritative: include in a later backup scope. Until then, public wording limited to covered data scope — no claim of whole-installation backup. (M28 note: restore-new rebuilds registry rows via endpoint; whole-machine DR still needs data-dir backup.)
- **A03 TD-038 checkpointed copy window**: backups must record actual cut point, revision, effective time, and lag vs current state; lagging backups never labeled latest; define an acceptable RPO later.
- **A04 TD-038 boundaries stay registered**: restore-new scene-id conflict → 409, no remapping; Windows NOT VERIFIED; no backup encryption; no off-site backup. No "enterprise-grade DR" claims.
- **TD-026 stays OPEN**: M38-T11 passed on both M18 baseline and merged runs (no M18 regression evidence); world-builder vitest RPC `onTaskUpdate` timeouts in full runs remain separately tracked; never claim the full suite passes.

## Merge + sequencing

Merge commit `42a032e` on main (2026-12-07; TEST_RESULTS conflict resolved by union, both records kept; 0 deletions). First-run failures, fixes, and rerun evidence preserved. M28 = PASS WITH ACTIONS. Phase 7's M28 complete; **2.3.0 enters G3 skeletal animation**. G3 must reuse M18/M28 version/snapshot/audit/recovery infrastructure; no recovery write path bypassing M0. 2.3.0 order unchanged: G3 → G2 → G1 → G4 → G5 → G8 → G6 → G13 → G10.
