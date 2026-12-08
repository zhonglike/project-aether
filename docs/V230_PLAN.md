# 2.3.0 Plan — Game-Type Expansion

Status: approved by bridge #29 (PASS WITH ACTIONS ×3 + PASS), 2026-12-07.
Amended by bridge #38 (2026-12-07): G14 Agent Integration added
(owner instruction 2026-12-07 18:39), placed G4 → G14 → G5;
archive `docs/reviews/G14_BRIDGE_038.md`.
Progress (2026-12-07): M18, M28, G3, G2, G1, G4 merged; **G14
PASS WITH ACTIONS (bridge #39), merged f6db542, maturity
PARTIALLY VERIFIED, TD-043-01…07 OPEN**; archive
`docs/reviews/G14_REVIEW_BRIDGE_039.md`. **G5 PASS WITH
ACTIONS (bridge #40), merged 16a478c, TD-044-01…08 OPEN**;
archive `docs/reviews/G5_REVIEW_BRIDGE_040.md`. **TD-044(4)
CLOSED (bridge #41, same-build/platform scope)**; archive
`docs/reviews/TD0444_G8_BRIDGE_041.md`. **G15-A Native Kernel
approved (bridge #42)**: Rust+wgpu native execution backend
after G10, before the release gate; G16 full parity in 2.4.0;
HF-11…24 added; archive `docs/reviews/G15_BRIDGE_042.md`.
**G8 RTS/TD PASS WITH ACTIONS (bridge #43)**, merged,
TD-045-01…08 OPEN (300-enemy scale PARTIAL); archive
`docs/reviews/G8_REVIEW_BRIDGE_043.md`. **G6 Voxel Streaming PASS WITH ACTIONS (bridge #44)**, merged
a805dbe; TD-046-01…10 OPEN; **TD-007 stays OPEN** (gap narrowed
to valid timing evidence; one VALID tier closes it under the four
#44 requirements; closing ≠ performance target met); archive
`docs/reviews/G6_REVIEW_BRIDGE_044.md`. **G13 Anti-Cheat PASS
WITH ACTIONS (bridge #45)**, merged; G13-Core VERIFIED (software
path), **G13-Detection PARTIAL** (synthetic metrics 20/20 vs 0/20
not extrapolable to real players); G4/G5 competitive LAN-host
integration verified, public NOT VERIFIED; G8/G6 competitive NOT
VERIFIED; TD-047-01…08 OPEN incl. #45 A–D (identity binding
`name:<name>` audit, real-player false-positive evidence, evidence
capacity governance, public/perf boundary); archive
`docs/reviews/G13_REVIEW_BRIDGE_045.md`. **G10 Rhythm
IMPLEMENTED+TESTED (2026-12-08, branch `g10-rhythm`,
`docs/G10_REPORT.md`, RHY-01…18 + RHY-17 browser ALL PASS,
cross-runtime judgement hashes verbatim, TD-048 OPEN) —
bridge #46 PASS WITH ACTIONS merged** (archive `docs/reviews/G10_REVIEW_BRIDGE_046.md`); G15-A design-first approved and started, then
the 2.3.0 release gate.
Bridge window (8) exhausted 2026-12-08; current continuation
(9) https://chatgpt.com/c/6b17934a-7088-83ee-96e3-892f35fd8eb4.
Owner authorized the full pipeline end-to-end (adjudication →
implementation → merge/push → release → preview → X post) without
per-step approval. Gates that remain: per-module GPT bridge review;
push deletion-count gate (>20 deletions needs owner authorization).

Versioning rule (owner): major update bumps the middle digit
(2.3.0), minor bumps the last (2.3.1).

## Order

1. **M18** Version Management (in progress, branch `m18-versioning`)
2. **M28** Disaster Recovery
3. **G3** Skeletal animation (glTF skinning, blending, state machine, ECS+M0 integration)
4. **G2** 2D pipeline (sprites, tilemaps, 2D physics, input/camera) — samples: platformer + top-down
5. **G1** RPG framework (stats/levels, inventory/equipment, skill trees, quests, dialogue trees, save progression)
6. **G4** Card/board framework (deterministic rules engine, deck/hand/turns, replay) — competitive mode gated on G13
7. **G14** Agent Integration (MCP server for DSH/Claude Code/Codex; manifest-generated tools via Host/M0; agent identity + scoped grants + audit; DSH independent exam ≥80/100; AI-01…AI-18 hard failures; no unconstrained Shell/scripts/filesystem before M29) — bridge #38; G5 does not start until G14 passes
8. **G5** Racing (raycast vehicle, tuning, laps/checkpoints) — competitive mode gated on G13
9. **G8** RTS/TD basics (grid A*, steering, waves/towers/economy; no mass-formation/fog-of-war acceptance)
10. **G6** Voxel streaming (chunk load/unload, mesh+frame budgets; closes TD-007 on evidence)
11. **G13** Anti-cheat (Core: authority recompute, input integrity, culling, evidence chain; Detection: anomaly scoring, honeypot-experimental, disposition/appeal) — AC-01…AC-28, T01–T28
12. **G10** Rhythm (audio clock, beatmap format, judgement)
13. **G15-A** Native Kernel foundation (Rust+wgpu+winit+Rapier Rust native execution backend; three slices: 3D adventure / G5 Harbor Loop / VN Letters of the Tide; layered TS↔Rust golden tests; native preview IPC security; HF-11…24) — bridge #42; design + implementation plan first, then A1→A5
14. **2.3.0 release gate**: 11 modules each independently accepted; VERIFIED claims evidenced; leftovers stated; core regression green → release + preview + X post.
15. Phase 7 resumes: M22 → M23 → M10 → M12 → M29 → M11 → M20 → M21 → M19 → M24 → M25.
16. 2.4.0: G7 FPS, G9 fighting, G11 MMO, G12 VR/AR — all hard-depend on G13; **G16** Native full parity (Rust ports of G1/G2/G4/G8/G10 cores, native preview bidirectional sync, mobile native + store packages, resource streaming, G13 deep integration) — bridge #42.

G4/G5 competitive security acceptance closes after G13-Core
(integration tests at G13 stage).

## Per-module gate (all modules)

Own branch + scope doc · reusable framework · playable-clear sample ·
unit + E2E + failure-path tests · **reuse verification** (second
scene/data/project) · **fault verification** (illegal input, missing
resources, corrupt saves, restart, interruption — no silent
corruption) · guide chapter · capability-manifest update ·
performance baseline · explicit limits/unverified items · independent
bridge review. Capability states: VERIFIED / PARTIAL / EXPERIMENTAL /
NOT VERIFIED. Hard failures HF-01…HF-10 + per-module lists + AC-*
(anti-cheat) per bridge #29 archive
(`docs/reviews/V230_BRIDGE_029.md`) — a hard failure marks the module
FAILED, never downgraded to PARTIAL; performance misses are judged
against their tier separately.

Competitive maturity ≤ G13 integration maturity; single-player and
competitive capability registered separately.

## Working rules

- Sequential heavy builds (VM 1.5 cores): one module coordinator at a
  time; each in its own worktree/branch from current main.
- Merge to main only after module bridge PASS (or PASS WITH ACTIONS
  with actions closed); push with branch-sync + deletion-count gate.
- Sample assets original or clearly licensed; license gate stays.
- New types must not break VN / 3D adventure / LAN co-op regression.
- All authoritative state changes via M0; Core Host sole writer;
  M27 permission gate reused; WAL/idempotency/recovery rules hold.
