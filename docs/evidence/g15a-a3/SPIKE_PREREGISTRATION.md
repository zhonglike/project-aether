# G15-A A3 Rapier TS/Rust Float-Divergence Spike — Pre-Registration

Registered: 2026-12-09, BEFORE any spike run (this file is committed before spike results exist; tolerances below must not be widened after seeing results — failures are root-caused, not re-toleranced).

## Builds under comparison

- TS side: `@dimforge/rapier3d-compat` 0.21.0 (installed, package.json `^0.21.0`), driven via `@aether/physics` PhysicsWorld/RaycastVehicle, fixed step 1/60, gravity (0,-9.81,0).
- Rust side: `rapier3d` crate (f32) — version selected at A3 start from crates.io latest stable (0.36.1 at registration time; final locked version recorded in the A3 report with build fingerprint). Version skew vs the TS build's underlying Rapier is itself a candidate root cause and must be stated in the conclusion, not hidden.

## Scenarios (identical scene spec + input sequence both sides)

- S1 Free-fall stack: ground plane y=0 (friction 1.0), 5 unit boxes (half-extent 0.5, density default) dropped from y=1.6..5.6 staggered x offsets ±0.05, 600 steps. Sample every 60 steps + final.
- S2 Vehicle straight-line: flat ground, Harbor Loop vehicle tuning, spawn at origin facing +Z, throttle=1 for 600 steps, then brake=1 for 120 steps. Sample every 30 steps + final. (Steering variant S2b: steer=0.5 constant during steps 120..360.)
- S3 Collision events: ground + 3 spheres (r=0.4) dropped onto a static box platform edge so they bounce/roll off, 600 steps. Record full collision event sequence (pair, started/stopped, step index).
- S4 Long-run drift: S1 stack continued to 3600 steps; sample every 600 steps.

## Comparison layers

- L0 (discrete outcomes, must match exactly): final resting contact-pair set (S1/S4), final box vertical ordering (S1/S4), vehicle grounded-wheel count at sample points (S2), collision event pair sequence ignoring step index (S3: same pairs in same order; step index may differ by ≤2 steps), vehicle checkpoint-crossing order derived from position vs two checkpoint planes (S2).
- L1 (continuous quantities, pre-registered tolerances):
  - S1/S4 box positions: ≤ 0.02 m per axis at every sample; linear velocity ≤ 0.05 m/s; orientation angle ≤ 1.0°.
  - S2 vehicle position: ≤ 0.5 m per axis at every sample; speed ≤ 0.5 m/s; heading ≤ 2.0°.
  - S3 sphere positions: ≤ 0.05 m per axis at every sample.
  - S4 drift growth: S1 tolerances apply at step 3600 as well (no separate looser bound).
- L2 (physics internals, recorded independently, no equality claim): contact manifold counts, solver iteration counts where exposed, island/sleep state counts, per-step wall time (informational only, VM software environment).

## Failure disposition

Any L0 mismatch or L1 tolerance breach = spike finding: record magnitude, first-divergence step, and root-cause analysis (version skew / solver change / controller difference / harness bug). Harness bugs are fixed and re-run with the SAME tolerances; genuine engine divergence is reported as the conclusion (bitwise-equal / within-tolerance / diverged + root cause) with an R-04 disposition recommendation. Tolerances in this file are never edited after the first spike run; corrections require a new dated addendum that keeps the original table visible.

## Sample counts

Each scenario runs 3 times per side (determinism self-check: same-side runs must be bitwise identical in sampled outputs; if not, that itself is a finding). Cross-side comparison uses run 1 traces; runs 2–3 prove same-side determinism.
