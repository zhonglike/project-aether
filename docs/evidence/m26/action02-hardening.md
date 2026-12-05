# M26-ACTION-02 — Performance Assertion Hardening Evidence

- Date: 2026-12-05
- Source ruling: review #22 (docs/reviews/M8_REVIEW_BRIDGE_022.md), M26-ACTION-02
- Code: `packages/perf-lab/src/assertion-hardening.ts`, `preview-metrics.ts` (protocol), tests `M26-T11` + `ACTION-02-T01`
- Commit: 6723efc
- Status: EVIDENCE SUBMITTED (closure is the bridge's call)

## 1. Assertion classification (M26-T11 original five)

| ID | Assertion | Class | Rationale |
|---|---|---|---|
| T11-A1 | `terrainPatched === true` | functional invariant | Which code path ran (incremental patch). Load cannot change the path a correct implementation takes. |
| T11-A2 | `fullReload === false` | functional invariant | Semantic core of TD-021: no full reload occurred. Timing inflation cannot turn a patch into a reload. |
| T11-A3 | `statePreserved === true` | functional invariant | Game-state preservation across the patch is correctness, speed-independent. |
| T11-A4 | `|playerYAfter − expectedGroundY| < 0.8` | functional invariant | Physics re-grounding correctness. The 0.8m band is a character-controller settling tolerance, not a timing tolerance; settled height does not depend on machine load. |
| T11-A5 | `patchMs < legacyReloadMs` | performance budget | States the TD-021 benefit (patch faster than legacy save+load+restore). Wall-clock comparison; under CPU starvation either side inflates additively and the ordering can flip. |

**Is T11-A5 secretly a correctness assertion?** No. The correctness content of TD-021 ("patch applies incrementally without full reload and preserves state") is fully carried by A1–A4. A5 adds only the speed claim. The 2026-12-04 flip (patch 75.7ms vs legacy 68.4ms under contamination, all invariants green, VALID reruns 3/3 pass) is therefore correctly classified as a measurement-environment artifact, not a correctness failure. The load-flake classification stands — but the original min-of-five single-comparison form was too fragile to carry a budget claim, hence this hardening.

## 2. Hardened protocol (goal unchanged, measurement fixed)

- Fixed warmup: 2 iterations per path, full path executed, samples reported, excluded from statistics.
- Fixed measured window: 9 iterations per path, **interleaved** patch/legacy so slow drift affects both paths.
- No measured sample is discarded (no outlier removal); statistics are P50/P95/P99/max/count over all 9.
- Budget judged as **P50(patch) < P50(legacy)** — same goal as the original assertion (patch faster than legacy reload), stricter statistic than min-vs-min.
- Environment classified with the ACTION-01 methodology (`classifyRun` over a `LoadMonitor` window; measured spans wrap the synchronous `patchScene` calls; completeness gate = 18/18 samples). VALID → budget judged (pass/fail). CONTAMINATED → verdict `recorded-contaminated`: numbers retained in the run record, excluded from baselines, test asserts the recording happened (never a silent pass). INVALID (incomplete samples / missing telemetry) → test failure.
- Functional invariants A1–A4 and measurement-integrity invariants (exact sample counts, all samples finite > 0) are enforced under every classification.
- Every evidence run appends a JSONL record (`docs/evidence/m26/t11-runs.jsonl`, gated by `AETHER_T11_EVIDENCE=1`): protocol, classification, verdict, reasons, full stats + raw samples + warmup samples, invariant results, load summary. Records are append-only, never deleted.
- Forbidden techniques not used: no retries (single measurement pass), no outlier removal, no tolerance widening (P50<P50 is the original inequality on a robust statistic), no goal lowering (TD-021 speed claim unchanged).

## 3. Evidence runs

Run records: `docs/evidence/m26/t11-runs.jsonl` (append-only; see file for raw samples).

Two evidence runs (2026-12-05 06:47 UTC, `AETHER_T11_EVIDENCE=1`), plus one earlier high-load reproduction (2026-12-05 06:35 UTC, parallel agent load: CONTAMINATED/recorded-contaminated, patch P50 133.97 vs legacy P50 197.10, invariants green — retained in TEST_RESULTS):

| Run | Classification | Verdict | Patch P50/P95/P99/max (n=9) | Legacy P50/P95/P99/max (n=9) | Load (ext / avail / minAvail) |
|---|---|---|---|---|---|
| Quiet | VALID | **pass** (42.84 < 90.11, 2.10× P50) | 42.84 / 93.59 / 93.59 / 93.59 | 90.11 / 131.83 / 131.83 / 131.83 | 0.096 / 1.000 / 0.995 |
| 2 burners | CONTAMINATED | recorded-contaminated (not judged, excluded from baselines) | 103.79 / 201.85 / 201.85 / 201.85 | 169.27 / 220.43 / 220.43 / 220.43 | 0.250 / 0.561 / 0.395 |

Functional invariants held in both runs (terrainPatched=true, fullReload=false, statePreserved=true, playerYDelta=0.117 ≤ 0.8). The contaminated run's P50 ordering happened to stay patch<legacy; it is recorded as contaminated regardless — no pass claim is taken from it.

## 4. Unit evidence

- `ACTION-02-T01` (5 tests, synthetic load windows): VALID pass, VALID fail (goal not lowered), CONTAMINATED flip shape (75.7 vs 68.4) → recorded-contaminated, CONTAMINATED passing-order → still not a pass claim, incomplete/telemetry → invalid, record shape.
- `M26-T11` classification-table test: all five original assertions classified with rationale.
- perf-lab typecheck exit 0.

## 5. Boundaries

- perf-lab formal benchmark methodology/methodologyHash untouched (ACTION-01 gates unchanged).
- The budget remains a VM-class measurement (1.5-core quota); absolute millisecond values are environment-relative, the judged claim is the P50 ordering under VALID classification.
- Other perf-lab timing-adjacent assertions reviewed: M26-T10 compares deterministic byte counts (functional), M26-T12 `runtimeLoadMs > 0` is a liveness check (functional). No other single-sample wall-clock comparisons found in the suite.
