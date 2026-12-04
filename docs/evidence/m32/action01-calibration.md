# M32-ACTION-01 Calibration — qa-matrix-v2-external-load

Date: 2026-12-05. Review #21 required a quiet-environment rerun of the
7-suite matrix with VALID timing. Two reruns under the v1 gate
(2026-12-04 afternoon, 2026-12-05 03:10 CST, quiet VM) classified all
7 suites CONTAMINATED. This document records the root-cause analysis,
the v2 methodology, calibration data, and the final evidence runs.

## 1. Root cause of the v1 failures

The v1 matrix gate reused perf-lab's benchmark classification
(`classifyRun`), whose primary signal is the *measuring process's*
CPU availability across measured spans. That is sound for an
in-process frame loop. The matrix runner instead awaits a child
process tree: its own availability is ~0.00 by construction, and the
suite's CPU counts as "external". All 14 suite samples across the two
reruns show `measuredAvailability 0.00` — the gate measured the wrong
process and could never pass for child-process suites.

Preserved evidence (never deleted):
- `matrix-report-contaminated-2026-12-04.json` (15:02Z run)
- `matrix-report-contaminated-2026-12-05.json` (19:08Z run)
- `matrix-failures-contaminated-2026-12-05.jsonl`

## 2. v2 methodology (qa-matrix-v2-external-load)

Per suite, over the suite's wall window:

- `stealPct = stealDelta / totalDelta * 100` from the aggregate
  `/proc/stat` cpu line (host steal = VM throttled by host).
- `externalShare = max(0, busyDelta - treeBusy) / totalDelta`, where
  busyDelta excludes idle+iowait, totalDelta is all capacity ticks
  (4 vCPU), and treeBusy is the suite process tree's CPU.
- VALID iff stealPct < 3% and externalShare < 15% (calibrated, §4).
- Sampling failure (aggregate unreadable, tree accounting failed,
  non-positive tick delta) → INVALID, never silently VALID.
- Verdict semantics unchanged: failure under VALID = correctness;
  failure under CONTAMINATED/INVALID = contamination-suspect (rerun
  required); performance budgets judged only under VALID; timeout /
  spawn failure = infra.
- perf-lab's formal benchmark methodology is untouched
  (methodologyHash unchanged); the perf-lab LoadWindow is still
  recorded per suite as secondary data (`loadSummary`).

### Tree accounting: cgroup primary, /proc polling cross-check

First v2 implementation polled /proc every 250ms accumulating per-PID
utime+stime maxima. Calibration run (poll-based, quiet) still flagged
4/7 suites at 10.5–19.9% external share. Diagnosis (per-process delta
ranking during engine-core): of 647 "external" ticks, only 53 belonged
to identifiable external processes; ~594 were unattributed — suite
processes that spawned and died between polls (vitest forks a worker
per test file) plus suite-induced asynchronous kernel work. Idle
baseline external is only ~0.16 cores, so the poll undercount
(~0.3 cores) dominated.

Primary accounting is now cgroup v2 `cpu.stat usage_usec`: cumulative
and exact, includes dead descendants. The suite child is spawned via
a self-stopping `sh` wrapper (`kill -STOP $$; exec "$@"`) so it can
be moved into a dedicated cgroup before it can fork — race-free
placement; SIGCONT is always sent, even on placement failure.
/proc polling continues as cross-check (`procTreeBusyTicks`) and as
fallback when cgroup creation is unavailable; the method is recorded
per run (`treeAccounting`). A cgroup read failure after placement is
INVALID, never a silent downgrade.

Cgroup vs poll tree ticks (quiet run 1): engine-core 2476 vs 2284;
core-host 10441 vs 9075 (+1366 ticks recovered); scripting 540 vs 443.

## 3. Calibration data

VM class: 4 vCPU visible, ~1.5-core quota, CLK_TCK=100.

Idle baseline (15s, no suite): busy 4.1% of capacity, steal 0.30%;
attributed external ≈ hatch daemon + execd ≈ 0.05 cores, remainder
unattributed kernel baseline.

Quiet matrix runs (cgroup accounting):

| suite | run1 ext% | run2 ext% | final ext% | steal% range | duration s (r1/r2/final) |
|---|---|---|---|---|---|
| engine-core | 7.0 | 10.0 | 8.4 | 0.72–0.95 | 17.6 / 18 / 17 |
| runtime | 7.3 | 7.3 | 10.1 | 0.60–1.16 | 21.9 / 21 / 22 |
| scripting | 6.2 | 4.1 | 6.6 | 0.68–1.11 | 4.1 / 4 / 4 |
| preview | 5.7 | 7.7 | 6.4 | 0.59–1.18 | 10.2 / 11 / 11 |
| perf-lab | 6.3 | 10.9 | 8.9 | 0.81–1.18 | 32.4 / 34 / 33 |
| qa-lab | 9.6 | 6.5 | 6.1 | 0.87–1.88 | 4.4 / 4 / 4 |
| core-host | 6.9 | 6.9 | 6.8 | 0.78–0.95 | 95.6 / 95 / 95 |

Quiet band: external share 4.1–10.9% (21 samples), steal ≤1.88%.
Durations at the band top (~11%) varied ≤5% vs the same suite at
~6% — timing distortion inside the quiet band is small against the
3x budget headroom. One single-suite smoke sample taken seconds
after shell activity read 15.2% (post-activity, not a quiet matrix
sample; recorded here for completeness).

Burner positive control (2× `node -e "while(true){}"`, outside every
suite tree; pre-run busy 41.0% of capacity):

| suite | ext% (10% gate run) | ext% (final 15% gate run) | duration vs quiet |
|---|---|---|---|
| engine-core | 26.8 | 24.6 | 32–33s vs 17s |
| runtime | 34.1 | 26.3 | 43–46s vs 22s |
| scripting | 35.9 | 26.5 | 9s vs 4s |
| preview | 27.0 | 25.3 | 24–25s vs 11s |
| perf-lab | 24.9 | 25.6 | 66s vs 33s |
| qa-lab | 30.2 | 29.9 | 9s vs 4s |
| core-host | 28.7 | 29.3 | 187–189s vs 95s |

Burner band: external share 24.9–35.9%, durations ~2x — timing
evidence destroyed, exactly what the gate must catch. Steal stayed
0.61–1.19% (guest burners are not host steal; the steal gate
correctly does not fire).

## 4. Threshold decision

Initial v2 thresholds (steal <3%, external <10%) put the external
gate inside quiet-band noise: run2 perf-lab read 10.9% CONTAMINATED
while its duration (34s) matched run1 (32.4s) within 5%.

Final: **externalShare < 15%**, steal < 3% unchanged.
- Quiet max 10.9% → +4.1pt margin.
- Burner min 24.9% → −9.9pt margin.
- Distortion at ≤11% external: ≤5% duration change; at ≥25%:
  +85–130%. 15% keeps the gate far below distortion-relevant load.

No assertions were weakened, no timeouts raised, no tests removed.
The two v1 CONTAMINATED reports and both 10%-gate calibration runs
are retained as evidence.

## 5. Final evidence runs (15% gate)

- Quiet: `matrix-report.json` (sha256 f8f4c4a15ca249d9…) — 7/7 pass,
  all VALID, steal 0.68–1.23%, external 6.1–10.1%, cgroup accounting
  all suites, environment fingerprint 70c978c7d7c0643a….
- Burner control: `matrix-report-burner-control.json` (sha256
  2fe11eb0514a6cc5…) + `burner-control-meta.json` — 7/7 CONTAMINATED
  at the 15% gate,
  external 24.6–29.9%, steal 0.65–0.85%, durations ~2x quiet.
  (The earlier 10%-gate control run is superseded by this rerun;
  its numbers are in the table above.)
- Calibration runs at the 10% gate:
  `matrix-report-calibration-run1.json` (7/7 VALID),
  `matrix-report-calibration-run2.json` (6/7; perf-lab 10.9%).
- The undated `matrix-failures.jsonl` from calibration run2 was
  removed after the final clean run; its single record is preserved
  verbatim in `matrix-report-calibration-run2.json` (failures array)
  and the v1 failure records in
  `matrix-failures-contaminated-2026-12-05.jsonl`.

## 6. perf-lab M26-T11 observation

During the poll-based calibration run, perf-lab exited 1:
M26-T11 `patchMs (75.7) < legacyReloadMs (68.4)` failed — a
single-sample wall-clock comparison of two ~70ms operations. Under
the v2 semantics that run was CONTAMINATED, so the failure was
contamination-suspect, not a correctness verdict. In all three
cgroup-accounted quiet runs (run1, run2, final) perf-lab passed
under VALID (run2: passed, timing unusable at 10.9% external;
run1/final: pass + VALID). Conclusion: load-sensitive timing flake,
not a correctness regression. The assertion itself (single-sample
< comparison at ~70ms scale) remains inherently noise-prone on this
VM class; hardening it (median-of-N) is perf-lab scope, flagged for
bridge #22, not changed here.

## 7. Known limits

- Short windows (≤5s suites) carry ±~4pt external-share noise
  (qa-lab samples: 9.6 / 6.5 / 6.1%, smoke 15.2% post-activity).
  A short suite can still classify CONTAMINATED on a noisy window;
  the remedy is rerun, not threshold relief.
- Suite-induced asynchronous kernel work (writeback, reclaim) counts
  as external under both accounting methods; bounded well under the
  gate in calibration.
- proc-poll fallback (no cgroup) undercounts tree CPU by ~0.3 cores
  on this VM class; fallback runs are labeled `treeAccounting:
  proc-poll` and their external shares read high — treat VALID
  claims from fallback runs with corresponding care.
- Steal is measured at the guest; host-side scheduling detail beyond
  steal% is not visible (same boundary as M26-ACTION-01).
