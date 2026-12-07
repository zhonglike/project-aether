# Review Bridge #33 — G2 2D Pipeline (PASS WITH ACTIONS)

- Date: 2026-12-07 16:20 CST
- Bridge conversation: 「AI游戏引擎功能规划 (7)」 https://chatgpt.com/c/6b151e7f-5cd8-83ec-81cb-12dea81d57bd
- Verdict: **PASS WITH ACTIONS** — merge and push approved; 2.3.0 proceeds to G1 RPG. Full text in the bridge conversation; binding rules below.

## Per-item verdicts

PASS: 2D coordinates/camera · sprites/sprite sheets · Tilemap · collision + controller (swept, anti-tunneling, input latch) · fixed-step simulation · G3 AnimatorRuntime reuse (no second state machine — explicitly endorsed as the correct architecture) · M0 authoritative writes (4 `twod.*` commands, deep validation, no bypass) · editor + player (real draw commit revision 8→9 cited as stronger evidence than screenshots) · reuse verification (second map + second sheet) · fault verification · M18/M28 · G3/M34 regressions. No new hard failures.

## Capability wording (binding)

2D base pipeline, Tilemap, sprite animation, fixed-step simulation, editor and player paths marked per the report's verified scope. GPU real-device path **NOT VERIFIED**. Circular static colliders carry an AABB-approximation limit. Undelivered features must not be advertised as supported.

## Actions

- **A01 TD-040 GPU real-device verification — OPEN.** SwiftShader baseline kept with its numbers (avg ≈16–24ms, p95 ≈70–78ms, 105 draws, 587 tile faces); real-GPU follow-up to cover frame time, sprite-count growth, tilemap draw cost, memory.
- **A02 TD-040 circular-collider approximation — OPEN.** Static circle colliders use AABB approximation; disclose in manifest + guide; never claim exact circle collision. A future exact implementation needs boundary/corner/dynamic/tunneling tests.
- **A03 TD-040 2D feature boundaries — OPEN.** 2D skeletal deformation, 2D lighting, isometric/hex grids, joint systems stay marked unsupported/unverified.
- **A04 failure records + async-sync governance — tracked.** Keep full records of the three fixed defects (collision float-dust misjudgment; ImageBitmap UNPACK_FLIP_Y; player syncScene async overlap). The syncScene in-flight guard must be re-examined under G1's heavier async load (save restore, scene switching) — not assumed permanently solved from one demo scene.
- **A05 TD-026 — OPEN.** No new closure evidence; G2's专项 passes do not close it.

## Merge + sequencing

Merge commit `01e428a` on main (2026-12-07; baseline `1b07651` confirmed current; 0 deletions; report/evidence/failure records preserved; no other TD closed). Merge note: the A05 evidence refresh (`a26e17c`) conflicted with the G2 branch's own M34 evidence regeneration; resolved by taking the G2 branch's fresher regression evidence. **2.3.0 enters G1 — RPG.** G1 must reuse G2 (where applicable), G3 AnimatorRuntime, M0, M18, M28; no second authoritative scene state, save/recovery, or animation state machine. G1 independent verification list: level/XP consistency; item acquire/equip/unequip + stat updates; inventory duplication/loss prevention; quest state + double-settlement prevention; save/restart/recovery consistency; reuse + fault injection; M0/WAL/permission integrity; VN, 3D adventure, and M34 LAN regressions. Save consistency and item uniqueness are day-one design cores, not late patches. G1 acceptance does not inherit G2/G3 PASS.
