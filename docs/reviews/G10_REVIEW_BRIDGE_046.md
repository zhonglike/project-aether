# Bridge #46 — G10 Music & Rhythm Acceptance

- Date: 2026-12-08 21:49 CST
- Window: (9) https://chatgpt.com/c/6b17934a-7088-83ee-96e3-892f35fd8eb4
- Branch: g10-rhythm, tip 9fbd66d, baseline 27a7362
- Decision: **PASS WITH ACTIONS**
- Next: G15-A Native Kernel design-first

## Verdict summary

G10 approved for merge. Recognized: integer-microsecond timeline with BigInt rational beat conversion (Node/browser verbatim), judgement as a pure function of chart+rules+input log separated from the WebAudio playback clock, targeted tests for speed changes/pauses/tap/hold/windows/early-late direction, deterministic settlementId with load-time recomputation rejecting forgeries, RhythmSession snapshots carrying pending inputs across M18/M28/SIGKILL recovery, editor invalid-draft save blocking, HUD/authority isolation, and parent independent re-runs (rhythm 11/11, RHY E2E ALL PASS, screenshot inspected).

## Maturity accepted

- VERIFIED (software path): single-player rhythm runtime, local autoBot, editor authoring, player HUD + exported-player clear.
- NOT VERIFIED: online/competitive rhythm (requires its own G13 integration sample; G4/G5 evidence must not be borrowed), GPU/real-device performance, real-device latency calibration (calibrationUs determinism passes, but must not be marketed as real-device compensation).
- UNSUPPORTED: recorded-audio charts, hold-midpoint judgement, mine/scratch notes, intra-segment BPM ramps.
- SwiftShader evidence must not be presented as GPU verification; procedural music must stay labeled procedural-synth.

## Actions

1. TD-048 six items accepted, all OPEN. CONTAMINATED perf data must not become a formal baseline; future perf work records environment/load/pre-registered sample counts/validity. sessionStep must not be optimized by reducing M0 commands, skipping WAL, or weakening hash checks.
2. Merge-consistency correction (mandatory): G13-Detection mainline registration synchronized to PARTIAL per #45 (G13-Core VERIFIED software path retained; TD-047 eight items OPEN; manifest/verification area/MCP catalog/reports/assertions consistent; G13 historical reports not rewritten). The G10 branch already carries this correction; merging G10 applies it to mainline. This does not reopen G13 acceptance.
3. Global constraints reaffirmed: no bypass or weakening of M0/WAL/Core Host single-writer/idempotent settlement/M18-M28 semantics/license gates/G13 boundary; audio playback clock is presentation-only, never the authority judgement clock.

## G15-A authorization

G15-A design-first formally approved. Approved now: technical design, architecture, implementation plan, acceptance matrix, risk/rollback plan, design review. Not yet approved: large-scale native kernel implementation. Must follow #42: Rust+wgpu+winit+Rapier Rust, no parallel C++ Engine Core, no second authority writer, M0/WAL/permission/hash-chain semantics unchanged, TS↔Rust layered golden tests, IPC auth/authorization/anti-replay/audit, restricted script runtime (WASM Component preferred), Windows/Linux/Android verification states registered separately, three slices (3D adventure, G5 Harbor Loop, VN Letters of the Tide), HF-11…24 in force. Design review must pass before main implementation admission.

Design submission must include: overall architecture; Rust workspace/crate division; TS Core vs Rust backend responsibility boundary; M0/WAL cross-runtime command & transaction protocol; Core Host ↔ Native Preview IPC; scene/asset/resource lifecycle and save/restore; Rapier physics snapshot restore; WASM/Rhai script security boundary; three-slice implementation plan; platform verification matrix; performance targets, test plan, failure handling and rollback; HF-11…24 per-item defenses.

## Final order

G10 PASS WITH ACTIONS → merge (with G13 registration correction) → G15-A design-first → 2.3.0 release gate (unified review of module states, open debts, cross-runtime consistency, platform boundaries, release evidence). This verdict does not make 2.3.0 release-eligible.
