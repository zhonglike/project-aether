# 07 — Performance

**When to use:** before claiming a game is fast, smooth, or shippable;
when a scene grows. **Inputs:** a playable scene. **Outputs:** measured
numbers with honest evidence classes.

## What to measure

- **World generation time** — `generateWorld` reports timings; a demo-size
  world (256m, ~140 entities) generates in a few seconds on this VM.
- **Diagnostics time** — `diagnoseScene` + `diagnoseQa` over your scene;
  budget them into your edit loop.
- **Runtime step throughput** — steps per second of `rt.step(FIXED_DT)`
  with your scene loaded (physics + NPCs + scripts). The fixed step is
  60 Hz; frame time is clamped to 0.25s, so a slow frame never spirals.
- **Build time + cache behavior** — `buildProject` reports `cacheHits` /
  `cacheMisses`; repeat builds should mostly hit.

Report P50/P95/P99/max and sample counts, not single best runs.

## The perf lab

`runBenchmark(opts)` runs one measured pass; `runFormalBenchmark(opts)` +
`aggregateFormalRuns` produce formal claims. Quality presets (`low`,
`medium`, `high`, `ultra`; default `medium`) resolve via
`presetSettings`/`resolveQuality`/`qualityFromSceneSettings` and cover
render scale, shadow, and LOD knobs.

Evidence classes are strict:

- `VALID` — clean environment, usable for claims.
- `CONTAMINATED` — external load detected; retained in the record but
  excluded from baselines and pass claims.
- `INVALID` — unusable; investigate, do not average away.

Formal performance claims require ≥3 independent-process `VALID` runs.
Functional invariants (hashes, quest outcomes, repair convergence) must
hold even in contaminated runs — load is never an excuse for a functional
failure, and tolerance-widening to make a budget pass is forbidden.
(M26-ACTION-02 tracks assertion hardening; treat budget verdicts from
contaminated samples as unproven.)

## Authoring for performance

- **Terrain resolution is the big lever.** `cellSize` 2 with 129×129
  vertices covers 256m; halving `cellSize` quadruples vertices and
  heightfield cost. Match resolution to gameplay need.
- **Entity count drives physics + diagnostics.** Vegetation scatter is
  the usual multiplier; density and radius are blueprint knobs. Keep POI
  clearance so repairs stay rare.
- **Colliders:** box/sphere/capsule are cheap; `mesh` colliders are the
  expensive option — reserve them for hero geometry.
- **Scripts:** `event.onTick` chains run every step; keep them narrow
  (branch early, avoid per-tick graph-wide work). Executor budgets will
  cut runaway loops and report them — treat budget hits as bugs.
- **Assets:** texture size and GLB triangle counts pass through the
  quality gate but not a performance gate; measure draw cost on target
  hardware.

## Success checks

- Benchmarks recorded with environment fingerprint and evidence class.
- Formal claims backed by ≥3 `VALID` independent runs.
- No functional assertion depends on a contaminated sample.
- Budgets (`evaluateRun` in `@aether/qa-lab`) pass without tolerance
  changes; budget changes go through `validateBudgetChange`.

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Wildly varying timings | Shared/contaminated VM | Classify honestly; re-run in a clean window; never cherry-pick |
| Step throughput collapses after edits | Entity/collider explosion | Count entities; prune scatter; re-measure |
| Budget "passes" after tolerance edit | Goalpost moving | Revert; fix the workload or record a budget change with rationale |
| Headless FPS looks great/awful | SwiftShader software rendering | Label it; GPU performance is NOT VERIFIED until real-device runs |

## Platform limits

This VM has no GPU: WebGL2 runs on SwiftShader, WebGPU is unavailable.
CPU-side numbers (generation, diagnostics, stepping, builds) are
meaningful; rendering frame rates are not evidence of real-device
performance. Windows performance is unmeasured (EXPERIMENTAL platform).
