# G5 Report — Racing Runtime (2.3.0 module 6)

Branch `g5-racing` on baseline `9d22b25` (G14 bridge #39 PASS
WITH ACTIONS archive, merged to `main` 2026-12-07). Commits:
`e7c2d1e` (U1 racing pure core), `31590d0` + `b219307` + `f2d3706`
(U2 step-addressed core ops + M0 commands, Rapier raycast
vehicle, RacingSession), `1fa87cc` + `1bbbd1c` + `a9dd850` (U3
@aether/racing AI/view/save, GameRuntime wiring, Harbor Loop +
Dune Sprint samples), `bee1199` (U4 RACE-01…16 E2E + fault
injection + regressions), `381dc12` + `db47870` + `b9670b5` +
`571182b` (U5 player HUD, editor RacingPanel, screenshot-found
camera/material fixes, browser E2E), U6 (this report, guide
chapter 22, manifest racing registration, state files). Not
pushed, not released; submitted for bridge #41 acceptance.
Bridge #29's G5 clauses (four G5 hard failures; single-player
may complete first, competitive security acceptance closes only
after G13-Core) are addressed clause by clause below.

## Capability claim (maturity registered separately, per #29)

**VERIFIED (software path, local evidence) — single-player
racing runtime:** a data-driven racing core — tracks with
ordered checkpoints and vehicles with bounded tuning as scene
data, core-enforced checkpoint order (cutting a checkpoint is
rejected by name, never silently accepted), append-only lap
times, pause/respawn/settle semantics, an event-driven
step-addressed core clock so the WAL alone determines lap
timing, deterministic replay (same scene + same input log →
identical raceHash and per-vehicle hashes), M0 authority (7
`racing.*` commands), M18/M28 exact restore, and
integrity-hashed saves with forged-state refusal — driven by a
Rapier raycast four-wheel vehicle in fixed 1/60 steps, played
in the exported player, and authored in the editor through M0
only.

**VERIFIED (local AI opponents):** AI racers drive from an
`AiView` containing only their own vehicle state, their own
race progress, and the public track definition. Rival state is
structurally absent from the view: teleporting a rival leaves
the view and the AI's output byte-identical (RACE-15). AI
racers finish legally in both samples (winners ai-mira /
ai-rune) with zero core rejections across all evidence runs.

**VERIFIED (editor authoring):** the RacingPanel commits
database and entry edits through M0 only — panel tuning edit
revision 5→6 with mirror update, out-of-bounds tuning
red-marked with save blocked and the core rejection shown
verbatim, startRace 6→7, save during an active race rejected
`RACING_RACE_ACTIVE` with revision unchanged (browser E2E).
Authoring proves data validity; playability is registered
separately below.

**VERIFIED (player HUD + exported-player playthrough,
SwiftShader):** both samples settle legally in the exported
player under autoBot, with the HUD (countdown, speed, live
standings, next-checkpoint arrow, settlement table) asserted
live. Cross-runtime raceHash is byte-identical between the
browser runs and the Node same-seed references for both
samples (Harbor `4ff54a4a…`, Dune `5c6da464…`, max lap delta
0 steps).

**NOT VERIFIED — networked/competitive racing.** Competitive
maturity requires G13-Core + G13-Detection + specialized attack
tests, none of which exist yet; competitive maturity must not
exceed G13 integration maturity. This module delivers the
prerequisites G13 will build on — core-enforced checkpoint
order, deterministic replay, M0 authority, forged-state
refusal — and registers competitive capability as NOT VERIFIED
in the capability manifest, the guide (chapter 22), and this
report (RACE-16 asserts the explicit registration). M34
cooperative multiplayer passing its regression does not make
racing competitive capability verified. No competitive
VERIFIED claim appears anywhere in this module's artifacts.

**NOT VERIFIED:** GPU/real-device performance and runs (all
rendering evidence is SwiftShader software WebGL2 in headless
Chrome on a 1.5-core VM; Windows/Android real-device runs of
the exported player unverified). Cross-runtime byte-identical
hashes were measured between Node and browser SwiftShader for
both samples; that measurement does not extend to a claim of
byte-identical determinism on other CPUs or engine versions
(unverified).

**UNSUPPORTED / not implemented (not claimed):** tire wear,
vehicle damage, nitro/items, dynamic weather, replay
spectator cameras, same-screen multiplayer, visual drag
editing of tracks (numeric editing is supported). Sample
vehicles/tracks are procedural low-poly, not 3A assets.

## What was built

### engine-core racing core (`packages/engine-core/src/racing.ts`, zero DOM/Three)

- **Database.** `RacingDatabase` in `settings.racing`:
  `tracks` (id, name, ordered checkpoints with position +
  trigger radius, defaultLaps), `vehicles` (id, name,
  `VehicleTuning`), `rules` (defaultLaps, countdownSteps,
  maxRacers). `TUNING_BOUNDS` bounds all 14 tuning fields
  (mass 200..3000 kg, engineForce 0..20000 N, brakeForce
  0..20000, reverseForce 0..10000, maxSteerAngleDeg 5..60,
  suspension stiffness 1..200, dampings 0..20, rest length
  0.05..2 m, wheelRadius 0.1..1.5, wheelBase 1..6, trackWidth
  0.8..3, frictionSlip 0..10, centerOfMassY -1..1); NaN and
  out-of-bounds values are refused by name. Validation is
  total (duplicate ids, checkpoint count 2..64, entry vehicle
  references).
- **Checkpoint order semantics.** `checkpoints[0]` is
  start/finish; a racer must pass 1..n-1 in order, then 0, to
  complete a lap. `recordCheckpointPass` rejects any other
  checkpoint with `RACING_CHECKPOINT_OUT_OF_ORDER`, state
  untouched. A duplicate pass for the checkpoint just taken is
  idempotent (`ok{duplicate:true}`, no event); addressed at a
  later `atStep` it advances only `race.step` (the clock
  advance commits before the duplicate check) — progress, lap
  times, and event log untouched; a same-step duplicate is
  byte-identical (recorded in evidence notes).
- **Race state machine.** Phases countdown/running/paused/
  finished (`pausedFrom` remembers the return phase).
  `lapTimesSteps` is append-only; `bestLapSteps` and
  `totalSteps` derive from it. Settlement (`settleRace`) is
  idempotent, writes finish positions back (same-step
  photo-finishes decided by best-lap tie-break agree with the
  live finish order), and orders unfinished racers by
  `progressKey`. Event log capped at 512 (`MAX_RACE_EVENTS`)
  with `prunedEvents` counting pruned entries — a race
  journal, not the audit chain (the WAL is).
- **Event-driven clock.** Step-addressed ops (`*At`) advance
  the core clock to `atStep` inside the command (countdown
  burns first; the green light lands exactly at step 0), so
  the WAL alone determines lap timing. `RACING_STEP_REGRESSION`
  refuses backwards time; while paused, advancing to a
  different step is refused. A rejected `*At` op leaves state
  byte-identical (advance rehearsed on a clone, committed
  only on success).
- **Forged-state refusal.** `validateRaceState` recomputes lap
  arithmetic (lap vs lap-times count, lapStartStep vs sum of
  lap times, best lap vs min) and settlement ordering;
  `validateRacingWorld` runs on scene load/restore and on
  wholesale settings replacement, so crafted progress is
  refused at the boundary (RACE-09: forged slice refused with
  the three arithmetic violations named).
- **Respawn core op.** `recordRespawn` increments
  `respawnCount`, logs the event, and returns the target
  checkpoint id (the last checkpoint passed); running races
  only, finished racers refused.

### M0 commands (7 `racing.*`)

`racing.setDatabase` (validates database + RacingEntry vehicle
references; `RACING_RACE_ACTIVE` during an active race; clears
finished race), `racing.startRace` (`trackId`, `laps?`;
racers from `RacingEntry` components), `racing.checkpointPass`
(`racerId`, `checkpointId`, `atStep`), `racing.pause` /
`racing.resume` / `racing.settle` (`atStep`),
`racing.respawn` (`racerId`). All capability `scene.edit`,
determinism DETERMINISTIC, footprint = `settings.racing` +
entity collection read. Validate dry-runs the pure op on a
clone; apply re-runs on the draft; rejections name a
`RACING_*` code and leave the state hash unchanged.
`RacingEntry` component registered
(racerId/vehicleId/isAi/displayName). Capability manifest
regenerated at U2 (94 commands) and again at U6 with the
racing section + verification registrations.

### Physics vehicle (`packages/physics/src/vehicle.ts`)

Rapier `DynamicRayCastVehicleController` driven by
`VehicleTuning`: four raycast wheels, CCD, input clamping
(non-finite inputs clamped and counted, never propagated).
Conventions were probe-verified against rapier3d-compat 0.21
(local forward +Z, steer sign for chase camera). Brake force
is converted to a per-step impulse (`brakeForce × brake × dt`)
— passing the raw force flips the car. A supplementary chassis
impulse covers Rapier's reverse-from-standstill dead zone
(negative engine force yields zero impulse at standstill at
moderate frictionSlip). Aerodynamic drag is a vehicle-model
constant (quadratic, mass-scaled) — without it the model
accelerates without bound (~165 m/s measured); it is not a
tuning field (TD-044). `PhysicsWorld.stepFixed` + ground plane
added for fixed-step driving.

### Runtime (`RacingSession` in `@aether/runtime`)

In-process M0 executor over a scene clone (grants
`{player:['scene.edit']}`). Fixed 1/60 steps: apply inputs,
step physics, detect checkpoint entries **edge-triggered**
(entering a radius reports one `racing.checkpointPass` at the
mirror step; staying inside does not re-fire). Core rejections
are recorded in `rejections[]` and surfaced as
`commandRejected` events — never swallowed. Countdown zeroes
inputs and disables detection; pause freezes physics and the
core clock together. Auto-respawn: fall below y=-5, or
sustained inverted/beached state (up vector below horizontal,
or zero grounded wheels at speed <0.5 m/s) for 90 steps →
respawn at last checkpoint through the same core op as manual
respawn. All racers finished → automatic settle. Input log
records per-step inputs + controls (pause/resume/respawn/
settle); `RacingSession.replay` re-executes a log and must
reproduce the original raceHash + per-vehicle hashes.
Snapshot/restore: validated executor swap + fresh physics
world; two restores of one snapshot with identical subsequent
inputs agree exactly; float-level divergence from an
uninterrupted run (Rapier contact caches not restored) is a
registered limitation. A revision-keyed race-state cache
avoids deep-cloning the whole scene per read (321-entity
sample scenes; ~40 ms/step before the cache). `GameRuntime`
wires the racing branch (load/auto-start, fixed-step + AI
drivers + event translation, `racingView()` HUD API, save
slice in `SaveData`, all-or-nothing load with sync named
refusal + async physics rebuild, chase camera entity with a
Camera component, render sync). AI driver provisioning: seed
= FNV-1a(`raceSeq:racerId`), skill stable per racerId
(FNV-1a(`skill:racerId`) → 0.62..0.98); `autoBot='racing'`
drives the human racer at skill 0.9.

### `@aether/racing` (new package)

- **AI** (`ai.ts`): `createAiDriver(track, {skill, seed})` —
  pure pursuit over a checkpoint-interpolated waypoint
  polyline (~9 m spacing), speed-scaled lookahead, corner
  speeds from turn angles scanned over a braking lookahead,
  stuck recovery (timed reverse-out, escalating with
  line-seeking when progress does not resume). Input is
  `AiView` only (own position/heading/velocity, own
  next-checkpoint/lap/finished, race step) + the public track.
  Deterministic mulberry32 micro-perturbation (lateral offset
  re-rolled every 25 steps, amplitude grows as skill drops);
  driver state serializable via `snapshot()`/`restore()`.
- **View model** (`view.ts`): `buildRacingView` — speed, lap,
  live position via `progressKey`, lap timing, countdown,
  driver-relative next-checkpoint bearing/distance, standings,
  results. The player HUD renders only this view.
- **Save codec** (`save.ts`): `RacingSaveSlice {format:1,
  snapshot, inputsLog, integrity}` — SHA-256 over canonical
  payload; decode checks format → integrity → deep validation
  (`validateRacingWorld` + `validateRaceState` vs scene
  database) → snapshot/log coherence; any defect is a named
  `RACING_SAVE_*` refusal with live state untouched.

### Player

`racing-ui` DOM overlay rendered exclusively from
`racingView()`: countdown big number / GO, speed readout, lap
and position, lap timing, next-checkpoint direction arrow
(rotated live), live standings, settlement table, pause/
respawn buttons driving the same session M0 paths as the
keyboard. HUD buttons were moved clear of the multiplayer
join panel after screenshot visual inspection found the
overlap. i18n `racing.*` keys at parity in game en/zh-CN/de.

### Editor

`RacingPanel` (tab `racing`): DatabaseSection (track list with
id/name/laps/checkpoint count, checkpoint add/remove +
radius/XYZ numeric editing, vehicle list + `TUNING_BOUNDS`-
bounded tuning inputs with immediate red marking and save
blocked while invalid, rules), EntrySection (`RacingEntry`
rows via `component.set`, create racer via `entity.create` +
`component.set`), PreviewSection (mirror race state,
standings/results read-only, startRace with chosen track/
laps, pause/resume/settle via M0). All changes go through M0
`racing.setDatabase`/`component.set`; core rejections shown
verbatim (toast + inline). No networked-racing entry
(local-only note, G13 pending). Editor authoring capability
(data validity through M0) and player runtime capability
(playability) are registered separately here and in the
manifest, per #29's separate-maturity requirement. Editor
i18n `racing.*` at en/zh-CN parity (1601 keys).

### Samples, reuse, perf

- **Harbor Loop** (`samples/g5-racing/play`): rounded-rect
  harbor circuit, 8 checkpoints, 3 laps, player + 3 AI,
  balanced/speed tunings. Procedural primitive geometry,
  mitered offset walls, authored through `racing.setDatabase`
  M0 validation. 321-entity scene.
- **Dune Sprint** (`samples/g5-racing/reuse`): S-bend +
  hairpin, 10 checkpoints, 2 laps, off-road tunings, player +
  2 AI — zero shared track/vehicle ids with Harbor Loop; same
  runtime, no code changes (RACE-14).
- **Perf baselines** (SwiftShader, GPU NOT VERIFIED): sim-only
  Harbor 4 cars, 2946 steps, mean **3.584 ms/step**, p95
  **5.305 ms** (final evidence run; earlier runs 3.762/4.817
  and 4.8/6.8 — VM load variance; AI driver compute excluded);
  browser frame avg **74.92 ms**, p95 **131.4 ms**, 132 draw
  calls, 2540 triangles, 40 samples (software-render baseline,
  not a performance pass).

## Verification evidence

All runs 2026-12-07 in `~/workspace/aether-g5`,
`TMPDIR=~/workspace/aether-g5/.tmp`, serial, timeouts on every
wait.

| Check | Command | Result |
| --- | --- | --- |
| engine-core racing suite | `pnpm test` in `packages/engine-core` (`test/racing.test.ts`) | 61/61 PASS |
| physics vehicle suite | `pnpm test` in `packages/physics` | 9/9 vehicle tests PASS |
| @aether/racing suite (AI isolation, view, save codec) | `pnpm test` in `packages/racing` | 16/16 PASS |
| runtime racing session suite | `pnpm test` in `packages/runtime` | 11/11 session tests PASS (+4/4 U3 sample/save tests); full runtime suite 92/94 — the 2 failures are cards-session 5 s test timeouts under shared-VM load 6.88 (TD-026 class); isolated rerun with raised timeout 6/6 PASS, assertions unchanged |
| localization | `pnpm test` in `packages/localization` | PASS (editor 1601 keys zh/en parity) |
| G5 E2E (RACE-01…16, fault injection, M18/M28, replay, perf sim) | `tsx tests/e2e-g5-racing.mts` | ALL PASS, 287 assertions (`docs/evidence/g5/e2e-g5-racing.json`) |
| G5 browser E2E (Harbor + Dune playthroughs, HUD, perf, editor panel) | `tsx tests/e2e-g5-browser.mts` | PASS, 50 checks (`docs/evidence/g5/e2e-g5-browser.json`, screenshots `g5-01…03`) |
| Capability manifest | `tsx tools/generate-capability-manifest.mts` + `--check` | 94 commands / 32 components, `racing` section + 6 verification areas; check clean |
| Guide verification | `tsx tools/verify-agent-guide.mts` | OK: 24 files, 94 commands, 64 nodes, 110 routes |
| Typechecks | engine-core, physics, racing, runtime, editor, player | clean |
| G1 regression | `tests/e2e-g1-rpg.mts` | PASS |
| G2 regression | `tests/e2e-g2-twod.mts` | PASS |
| G3 regression | `tests/e2e-g3-animation.mts` | PASS |
| G4 regression | `tests/e2e-g4-cards.mts` | PASS |
| M34 regression | `tests/e2e-m34-multiplayer.mts` | PASS |
| VN regression | `tests/e2e-vn-galgame.mts` | **FAIL — pre-existing**, identical assertion failure (`universal transition completed (crossfade)`, `tests/e2e-vn-galgame.mts:220`) reproduced at merge-base `1a096d3` in a clean worktree; G5 range does not touch `apps/player/src/vn.ts`, VN data, or the test. Recorded in `docs/evidence/g5/regressions.json` + KNOWN_ISSUES; not weakened |

Browser playthrough outcomes: Harbor Loop — settled in 4147
mirror steps, winner ai-mira, browser raceHash `4ff54a4a…` =
Node reference (byte-identical), all lap deltas 0 steps,
zero core rejections, no session errors. Dune Sprint —
settled in 2892 mirror steps, winner ai-rune, raceHash
`5c6da464…` = Node reference, lap deltas 0. Editor — panel
tuning edit committed via M0 (revision 5→6, mirror
engineForce=3500), out-of-bounds 99999 red-marked + save
blocked + core rejection verbatim, startRace 6→7, save during
active race rejected `RACING_RACE_ACTIVE` (revision unchanged
at 7).

Key hashes (from `docs/evidence/g5/e2e-g5-racing.json`): M0
authoring entries `f3fabc08…`, after start `77a91ce0…`;
dual-replay raceHash `7a65831f…` (2946 log entries, winner
ai-mira, 2611 steps); snapshot at mirror step 1348
`3c5eb591…` → twin-restore final `7ff2d937…`; M18 snapshot
`23fd89da…` (race `eb91f3a0…`); M28 backup `b1-c62a38f0` cut
`49909dfe…`, cut raceHash `2b4f58b1…`; Harbor settlement
`4ff54a4a…` (4267 steps; ai-mira 3866 / best 1255, ai-koda
4014 / 1294, you 4026 / 1234, ai-vex 4147 / 1321); Dune
settlement `5c6da464…` (2982 steps; ai-rune 2787 / 1366, you
2802 / 1367, ai-sable 2892 / 1408). Fault injection:
fallRespawns 1, flipRespawns 1, nanClampCount 3.

Evidence provenance: `e2e-g5-racing.json` is written by
`tests/e2e-g5-racing.mts` on each run (U6 run recorded,
RACE-16 updated to assert the explicit registration).
`e2e-g5-browser.json` + `perf-baseline.json` + screenshots
`g5-01-harbor-{race,results}.png`, `g5-02-dune-{race,results}.png`,
`g5-03-editor-racing-panel.png` come from the U5 passing
browser run; U6 changed only manifest/guide/test-assertion
surface (samples and runtime unchanged), so the browser
evidence remains valid and was not re-run. `regressions.json`
is the U4 regression pass.

## Bridge #29 requirements, item by item

### G5 hard failures (four)

- **Nondeterministic vehicle sim** — none found: dual replay
  of the same input log produces identical raceHash and
  per-vehicle hashes (RACE-02); replay reproduces the
  original race's final hash (RACE-03); browser runs reproduce
  Node hashes byte-identically on both samples. The one
  registered nondeterminism boundary is snapshot-restore vs
  uninterrupted-run float divergence (contact caches), with
  twin-restore exactness proven (RACE-08) — documented, not
  hidden.
- **Checkpoint bypass** — none: out-of-order passes reject at
  command level (RACE-04, hash unchanged, code
  `RACING_CHECKPOINT_OUT_OF_ORDER`) and at session level (a
  scripted shortcut car triggering a future checkpoint is
  rejected and recorded, RACE-04-session); duplicate triggers
  are idempotent (RACE-05); forged progress in saves is
  refused by arithmetic revalidation (RACE-09).
- **Lap double/lost/overwritten** — none: lap times are
  append-only in the core (RACE-06: two laps recorded
  [800, 700] steps, never rewritten across settle); duplicate
  checkpoint triggers cannot double-count a lap (RACE-05);
  pause/resume preserves lap-time continuity (RACE-07);
  M18/M28 restores preserve lap records exactly (RACE-10/11).
- **Pause/restart corruption** — none: pause freezes physics
  and the core clock at mirror step 580 and resume completes
  with continuous lap times (RACE-07); SceneStore reopen
  recovers the exact hash via WAL replay and
  `scene.restoreVersion` restores race state exactly
  (RACE-10); M28 restore-new reproduces cut hash + raceHash
  (RACE-11); snapshot twin-restore is deterministic (RACE-08).

### #29 competitive clause

Single-player completes first; competitive security acceptance
closes only after G13-Core (with G13-Detection + specialized
attack tests). Competitive capability is registered NOT
VERIFIED in manifest + guide + this report, with RACE-16
asserting the explicit registration and scanning for any
positive competitive claim. Editor authoring vs player runtime
capability are registered separately (manifest verification
areas + guide chapter 22).

### HF-01…10

- **HF-01 bypass M0** — all race writes are `racing.*`
  commands; session/AI/UI submit commands or driver inputs
  only; editor edits go through `racing.setDatabase` /
  `component.set` (revision evidence).
- **HF-02 second authoritative writer** — single executor per
  session; core ops are pure functions over the draft state;
  physics is presentation-side and reports events as
  commands.
- **HF-03 restart/recovery/replay inconsistency** —
  RACE-02/03/08/10/11 (replay, twin-restore, WAL reopen,
  M18/M28 exactness).
- **HF-04 confirmed persisted data lost** — M18/M28/save
  restores exact; event-log pruning keeps the pruned count
  (`prunedEvents`); input log is part of the save slice.
- **HF-05 unexplained nondeterminism** — none observed; all
  AI randomness flows from seeded mulberry32; the one float
  boundary (restore vs uninterrupted) is explained and
  registered (TD-044).
- **HF-06 unauthorized op modifies protected state** —
  capability gate (`scene.edit`) + named rejections with hash
  unchanged (RACE-01/04/12); database swap during an active
  race refused (RACE-12).
- **HF-07 dangling refs/state pollution** — load-time deep
  validation refuses crafted state (RACE-09); rejected
  step-addressed ops leave state byte-identical; NaN inputs
  clamped and counted (F-faults: nanClampCount 3).
- **HF-08 weakening assertions** — no assertion was weakened;
  one E2E script bug (key-order-sensitive JSON comparison in
  RACE-10) was fixed in the harness with field-wise
  comparison after scene/race hashes proved content equality;
  RACE-16 was *strengthened* in U6 (explicit registration
  asserted, not merely absence of false claims). Failure
  records preserved below.
- **HF-09 silently swallowed errors** — session records every
  core rejection in `rejections[]` + `commandRejected` events;
  save refusals are named; editor shows core rejections
  verbatim.
- **HF-10 unverified labeled VERIFIED** — competitive and GPU
  explicitly NOT VERIFIED everywhere (RACE-16); cross-runtime
  hash equality claimed only for the measured Node↔SwiftShader
  scope.

## Special tests RACE-01…16

| Test | Evidence |
| --- | --- |
| 01 M0 creation + illegal databases | empty-scene authoring path; NaN tuning, out-of-bounds tuning (mass 99999 outside 200..3000), duplicate track id, 1-checkpoint track all refused by name; hashes `f3fabc08…`→`77a91ce0…` |
| 02 dual-replay determinism | two replays of one input log → identical raceHash `7a65831f…` + identical per-vehicle hashes (2946 log entries) |
| 03 replay fidelity | replay reproduces original final raceHash + vehicle hashes; winner ai-mira, 2611 steps |
| 04 checkpoint bypass (command) | out-of-order pass → `RACING_CHECKPOINT_OUT_OF_ORDER`, hash unchanged (`967080f5…`) |
| 04-session checkpoint bypass (session) | scripted shortcut car triggers harbor-cp2 early → rejection recorded at step 155 ("must pass 'harbor-cp1' next") |
| 05 duplicate trigger idempotency | duplicate returns ok{duplicate:true}, no second event; later-atStep duplicate advances only race.step (→150); same-step duplicate byte-identical |
| 06 lap times append-only | two laps [800, 700] steps recorded once, unchanged across settle; raceHash `c5eceedf…` |
| 07 pause/resume freeze | mirror step frozen at 580 while paused; resume completes, winner ai-mira, lap times continuous |
| 08 snapshot twin-restore | snapshot at mirror 1348 (`3c5eb591…`); two restores + same inputs → identical final hash `7ff2d937…` |
| 09 tampered/forged save refusal | tamper → `RACING_SAVE_INTEGRITY_MISMATCH`; forged lap arithmetic → `RACING_SAVE_RACE_INVALID` naming 3 violations; live state untouched |
| 10 M18 restore exactness | SceneStore reopen recovers exact hash (WAL replay); restoreVersion restores raceHash `eb91f3a0…` exactly |
| 11 M28 backup restore-new | backup `b1-c62a38f0`, cut `49909dfe…`, cut raceHash `2b4f58b1…` reproduced after restore-new |
| 12 active-race database swap | setDatabase during active race → `RACING_RACE_ACTIVE`, hash `fe2d3339…` unchanged |
| 13 Harbor full playthrough | autoBot 3-lap settlement legal, 4267 steps, raceHash `4ff54a4a…`, winner ai-mira |
| 14 Dune reuse playthrough | zero shared dataset ids, 2-lap settlement legal, 2982 steps, raceHash `5c6da464…`, winner ai-rune |
| 15 AI isolation | AiView keys exactly {finished, headingDeg, lap, nextCheckpointIndex, position, step, velocity}; rival teleport → view + AI output byte-identical |
| 16 competitive registration | manifest racing section + 6 verification areas; competitive/networked area status NOT VERIFIED; positive-claim scan clean (U6: explicit registration asserted) |
| F-faults | fall auto-respawn 1, flip auto-respawn 1, NaN inputs clamped+counted 3; exit/re-enter checkpoint handling clean |

## Failure records (kept, not hidden)

1. **U1 (core): no failures.** 44 core tests green on first
   full run.
2. **U2 vehicle probes + findings (F1–F4, all fixed):** three
   probes verified Rapier conventions (forward +Z / steer
   sign; brake is a max impulse per update, not a force;
   wheel internals not exposed for restore). Findings:
   (F1) raw brake force (6000) flips the car — converted to
   per-step impulse; (F2) reverse-from-standstill dead zone
   (negative engine force yields zero impulse at standstill) —
   supplementary chassis impulse in that zone only;
   (F3) unbounded acceleration without drag (~165 m/s
   measured) — quadratic drag model constant added (TD-044);
   (F4) snapshot restore is body-state exact only (wheel
   suspension/rotation internals unexposed) — registered as
   the restore float boundary (TD-044), twin-restore
   exactness proven instead.
3. **U3 integration (five issues, all fixed):** (a) race-state
   reads deep-cloned the 321-entity scene (~40 ms/step) —
   revision-keyed cache; (b) flipped/beached cars could not
   recover — sustained-state auto-respawn (90 steps) added;
   (c) physics rebuild disposed the world before clearing
   vehicles — rebuild now clears vehicles first; (d) AI stuck
   recovery looped without progress — escalation with
   line-seeking reverse; (e) save load needed all-or-nothing
   install — sync named refusal + async physics rebuild.
4. **U4 E2E:** one script bug (RACE-10 compared racers via raw
   JSON.stringify, key-order sensitive across
   serialize/deserialize; scene hash and raceHash both
   matched, proving content equality — replaced with
   field-wise comparison; no product defect). VN regression
   failure reproduced at merge-base `1a096d3` (pre-existing,
   recorded in regressions.json + KNOWN_ISSUES, not weakened).
   RACE-16 initially recorded the manifest registration as
   PENDING_U6 honestly; U6 completed the registration and
   strengthened the assertion.
5. **U5 (eight items, all fixed):** screenshot visual
   verification found two rendering defects — (a) the chase
   camera entity carried no Camera component, so the renderer
   ignored the chase transform and the view stayed at the
   default camera; (b) sample materials emitted bare `color`
   and rendered white — samples now emit full MaterialDef
   shape and `resolveMaterialDef` tolerates partial defs.
   Also fixed: (c) chase yaw offset +180 (renderer yaw 0 faces
   -Z, vehicle heading 0 faces +Z); (d) HUD pause/respawn
   buttons overlapped the multiplayer join panel (moved
   clear); (e) HUD view lacked driver-relative checkpoint
   bearing/distance (added, view tests 16/16); (f) player
   state hook did not expose racing view (wired); (g) editor
   panel initially lacked immediate out-of-bounds marking
   (red marking + save block added, core rejection verbatim);
   (h) e2e-g5-racing evidence regenerated after the sample
   material fix (perf + cutHash drift, cutRaceHash unchanged —
   race hashes Harbor `4ff54a4a…` / Dune `5c6da464…` stable
   across the fix).
6. **U6:** RACE-16's competitive-claim regex false-positived
   on two negation-shaped manifest sentences ("does not make
   racing competitive capability verified"; "absence of any
   competitive VERIFIED claim") — manifest prose reworded, the
   guard itself unchanged (same class as G4's CARD-16 fix).
   Also at U6 verification: the full runtime suite ran 92/94 —
   two cards-session tests hit the 5 s default timeout under
   shared-VM load (load average 6.88 on ~1.5 cores, plus a
   vitest RPC `onTaskUpdate` timeout); isolated rerun with a
   raised timeout passes 6/6 with assertions unchanged
   (TD-026 class, not a G5 regression; racing session tests
   11/11 + U3 4/4 green in the same run). The pnpm corepack
   shim also failed with EPERM in this VM session; package
   tests were run via `node_modules/.bin/vitest` directly
   (identical test scripts).

## Residuals (TD-044)

- **Competitive NOT VERIFIED** pending G13-Core +
  G13-Detection + specialized attack tests. Core checkpoint
  order + deterministic replay + M0 authority are the
  delivered prerequisites; competitive maturity must not
  exceed G13 integration maturity.
- **GPU/real-device NOT VERIFIED** — SwiftShader baselines
  only (frame avg 74.92 ms / p95 131.4 ms; sim step mean
  3.584 ms / p95 5.305 ms on a 1.5-core VM). Owner-PC run
  still owed, as for G1–G4.
- **Drag is a model constant**, not a tuning field (top-speed
  control is not authorable per vehicle).
- **Restore continuity (TD-044(4), closed 2026-12-08)**:
  world-snapshot restore is bit-exact vs uninterrupted runs
  (see the TD-044(4) section below); legacy snapshots without
  physics bytes restore via `legacy-rebuild` with no
  continuity guarantee.
- **AI ceiling**: pure pursuit + braking curve; no
  defensive/overtaking strategy, no rubber-banding.
- **Sample art**: procedural low-poly vehicles/tracks, not
  3A assets.
- **Event log cap 512** (pruned count kept; WAL is the audit
  record).
- **M0 submit cost in large scenes**: executor deep-clones
  per submit; session reads are cached, executor-layer
  optimization not done.
- TD-026 remains OPEN (full-suite vitest RPC flake class,
  pre-existing; per-package suites above are the G5
  evidence). The VN transition race (KNOWN_ISSUES) is
  pre-existing at merge-base `1a096d3`, not a G5 regression.

## TD-044(4) continuity verification + fix (2026-12-08, bridge #40 pre-G8)

**Pre-fix verification (negative result, preserved).**
`tests/e2e-g5-continuity.mts` ran path A (uninterrupted
AI-driven race, verbatim input recording) against path B
(same inputs replayed, snapshot+restore at two points per
track — lap-1 mid-race and 5 steps after a checkpoint event —
open-loop continuation, plus closed-loop AI continuation).
All 8 restore paths diverged authoritatively: checkpoint
event steps off by ±1–9, lap times off by 1–17 steps, every
raceHash different; Dune Sprint S2 open-loop flipped the
winner (A: ai-rune 2787 steps; B: you 2785); both S1
open-loop paths failed to settle within the recorded input
log (trajectory deviation 157.5 m / 168.2 m; max position
deviation 168.18 m, max velocity deviation 29.62 m/s).
Root cause: restore rebuilt a fresh Rapier world and
teleported bodies via `setState`; contact caches / warm-start
manifold state were lost, and the resulting float differences
amplified over thousands of steps. Pre-fix evidence is
preserved verbatim in `docs/evidence/g5/continuity-prefix.json`
(commit `55cf171`); the result triggered HF-03/HF-05
re-evaluation and paused G8.

**Fix: Rapier world-snapshot restore.**
`PhysicsWorld.takePhysicsSnapshot()` captures
`world.takeSnapshot()` bytes (bodies, colliders, contact
graph, solver state) plus handle bookkeeping;
`restorePhysicsSnapshot()` installs them via
`World.restoreSnapshot`, verifying every handle resolves
before swapping (any failure leaves the live world
untouched). `RaycastVehicle.rebind()` recreates the
(JS-side) vehicle controllers on the restored bodies —
Rapier 0.21 controllers are not serialized and recompute
per-step outputs from body state, which the probe and the
continuity retest prove sufficient for bit-exactness.
`RacingSession.snapshot()` stores the physics bytes (base64;
123–140 KB on the sample tracks), handle metadata, and the
session edge-detection state (`inside`, `strandedSteps`,
`cmdSeq`, `pendingControls`). Restore verifies the restored
body states against the snapshot's declared vehicle states
component-wise; a mismatch is refused by name
(`RACING_RESTORE_VEHICLE_STATE_MISMATCH`) with live state
untouched — physics bytes are the truth, never silently
teleported over. Snapshots without physics bytes (legacy
saves) restore via the explicitly named `legacy-rebuild`
mode (`session.lastRestoreMode` exposes which ran) with no
continuity guarantee. Save-slice SHA-256 integrity is
unchanged; the physics payload carries a 32 MiB cap checked
before integrity hashing.

**Retest (evidence `docs/evidence/g5/continuity.json`).**
All 8 restore paths (2 tracks × 2 snapshot points ×
open-loop/closed-loop) are now **verbatim identical** to the
uninterrupted run: checkpoint event steps, lap times,
positions, winner, and raceHash all equal; maximum position
and velocity deviation are **exactly 0** (not merely within
the 0.1 m / 0.25 m/s band). One harness correction was
needed for the closed-loop paths: driver states had been
sampled from up to 24 steps before the snapshot step; the
harness now advances drivers in lockstep during the feed
phase so driver state is exact at the snapshot step
(assertions unchanged).

**Boundaries.** Bit-exactness is scoped to the same Rapier
build/platform; byte-identical determinism across other
CPUs/engines remains not established. `legacy-rebuild`
restores carry no continuity guarantee. Physics-bytes
forgery with a recomputed slice hash is bounded by race
validation plus the vehicle-state equality check; no
anti-forgery property is claimed. TD-044(4) is closed; the
remaining TD-044 sub-items stay OPEN.
