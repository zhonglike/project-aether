# Review Bridge #32 — G3 Skeletal Animation (PASS WITH ACTIONS)

- Date: 2026-12-07 15:13 CST
- Bridge conversation: 「AI游戏引擎功能规划 (7)」 https://chatgpt.com/c/6b151e7f-5cd8-83ec-81cb-12dea81d57bd
- Verdict: **PASS WITH ACTIONS** — merge and push approved; 2.3.0 proceeds to G2. Full text in the bridge conversation; binding rules below.

## Per-item verdicts

PASS: AnimatorRuntime · glTF skinning validation · bone-matrix/skinning numerics · M0 authoritative writes · render-layer lifecycle (per-entity clone+mixer, zero dangling on unload) · editor+player · reuse verification (16-joint biped vs 12-joint quadruped, cross-scene) · fault verification · M18/M28 integration. Conditional: pre-existing regressions (LAN evidence missing from report summary — A05). Bounded: platform verification (SwiftShader only).

Designs singled out to preserve: animation author-state via M0 only (preview never writes authoritative state; the preview-parameter-overwrite defect stays fixed); framework not hardcoded to one character; M18 snapshot + M28 backup recovery covering animation state; failure records kept.

## Capability wording (binding)

G3 software-render path **VERIFIED**; G3 GPU real-device path **NOT VERIFIED**. Unimplemented animation features must be marked as such in the capability manifest; no marketing expansion of the boundary.

## Actions

- **A01 TD-039 GPU real-device verification — OPEN.** SwiftShader 24-character results must never be presented as GPU performance verification. Later: real-GPU character counts, frame times, memory, resource-release data.
- **A02 TD-039 capability boundaries — OPEN.** Morph weights not in state-machine blending; multi-skin root track takes first detected; IK/retargeting/additive layers out of scope; root-motion drive clamped 0.25–3×; editor preview root offset resets on seek. These stay in manifest + docs; never rewritten as "future support" claims of present capability.
- **A03 24-character performance baseline — recorded, tracked.** avg 23.93ms, p95 69.8ms, 178 draws (SwiftShader, `docs/evidence/g3/perf-baseline.json`). Keep environment/character-count/scene with the numbers; report avg AND p95; future GPU verification uses the same count/scene for comparison; never presented as "performance passed" without an explicit threshold and target device.
- **A04 TD-026 — OPEN.** G3-era engine-core RPC failures (9, final 257/257) stay on record; never claim the full suite is stable/green.
- **A05 M34 LAN regression evidence — CLOSED 2026-12-07.** On merged HEAD `27b8d10`: `@aether/multiplayer` 28/28 PASS; `tests/e2e-m34-multiplayer.mts` PASS (incl. packet-flood containment). Honest note: first E2E attempt failed with `ERR_MODULE_NOT_FOUND @aether/animation` because workspace links in the merge worktree predated the new package; fixed by `pnpm install --frozen-lockfile`, rerun PASS. G3 did not break the multiplayer runtime.

## Merge + sequencing

Merge commit `27b8d10` on main (2026-12-07; 0 deletions; report, evidence, and failure records preserved; no other TD closed or modified by this merge). **2.3.0 enters G2 — 2D Pipeline.** G2 is independently accepted and cannot inherit G3's PASS. G2 kickoff checklist from the verdict: 2D asset import/sprite/texture/tilemap boundaries; 2D animation reuse relationship with G3's AnimatorRuntime; 2D render ordering, camera, collision, level loading; editor author-state fully via M0; M18/M28 recovery chain; G3 animation regression + M34 LAN regression. Standing constraints restated: single TS engine core, Core Host single-writer authority, all authoritative scene writes via M0, WAL append→fsync→apply→ACK, reuse M18/M28, no bypassing permission gates/WAL/audit/recovery, failure records kept, unverified platforms never VERIFIED.
