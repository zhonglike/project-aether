# Review Bridge #30 — M18 Version Management (PASS WITH ACTIONS)

- Date: 2026-12-07 11:31 CST
- Bridge conversation: 「AI游戏引擎功能规划 (7)」 https://chatgpt.com/c/6b151e7f-5cd8-83ec-81cb-12dea81d57bd
- Verdict: **PASS WITH ACTIONS** — merge `m18-versioning` and push approved; Phase 7 proceeds to M28. Full text in the bridge conversation; binding rules below.

## Per-item verdicts

PASS: four-domain registry · hash-chain audit · compatibility identification · rollback safety · migration-failure safety · idempotency · old-resource rejection · M0/WAL authority (no second writer) · M27 `scene.admin` default-deny reuse. Testing/regression: PASS WITH ACTIONS (TD-026 timing failure outstanding).

Approved capabilities: project/resource/engine/SDK registry; compatibility assessment + migration framework; hash-chain audit + tamper detection; snapshots, version diff, asset version index; `scene.restoreVersion` via M0; pre-rollback protection snapshot + `expectedCurrentHash` guard + undo; DB schema + file migration failure protection; `aether version` CLI; editor version panel (zh/en); M27 `scene.admin` constraint; version rules + capability manifest.

Designs to preserve in later modules: restore goes through M0; compatibility refusal beats misreading; pre-restore preservation of current version; default-deny restore permission. `expectedCurrentHash` guard and `compat.reject` audit become M28 design constraints.

## Actions

- **A01 (OPEN) TD-026 / M38-T11**: parallel 8011ms and serial 8590ms both exceed the 8000ms budget; "load pollution" not accepted as final cause on current evidence. Keep failure records + TD-026; do not weaken assertions or raise the budget; run same-environment comparison between pre-merge baseline and merged version; if baseline fails equally, register as pre-existing debt; if merge introduced regression, investigate. Until resolved, do not claim the full test suite passes. Does not block the M18 merge.
- **A02 (OPEN) TD-037 multi-scene rollback**: per-scene M0 commits accepted (not cross-scene atomic). Must: record each scene's restore result; on any failure report partial success + failed objects; never report partial as overall success; keep `pre-rollback` snapshots; provide traceable recovery path. Cross-scene atomic rollback needs separate design + acceptance. TD-037 must not be marked closed.
- **A03 boundaries in manifest/docs**: Windows real device NOT VERIFIED; GPU NOT VERIFIED; CLI snapshot/rollback requires closed scene; editor diff vs previous version only; asset logical names grouped by `originalName`; backend version-rule mirror of TS constants keeps consistency tests.

## Merge + sequencing

Merge commit `88a37c2` on main (2026-12-07), 0 deletions vs prior main. M18 status = PASS WITH ACTIONS; TD-026 and TD-037 remain OPEN. After merge: **M28 Disaster Recovery** starts. M28 must build on M18's version/snapshot/compatibility/recovery mechanisms (no second version authority) and verify: snapshot integrity + restore consistency; WAL vs scene-data recovery order; crash-interruption recovery; safe refusal on version incompatibility; restore idempotency; audit-chain integrity across restore; explicit state + recoverable path on partial failure.

Phase order: M18 → M28 → 2.3.0 → M22 → M23 → M10 → M12 → M29 → M11 → M20 → M21 → M19 → M24 → M25.
