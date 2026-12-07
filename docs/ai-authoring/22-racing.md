# 22 · Racing Games (Raycast Vehicles, Ordered Checkpoints, Deterministic Races)

Aether makes complete single-player racing games: tracks and
vehicle tunings as scene data, a Rapier raycast-vehicle physics
runtime in fixed steps, ordered-checkpoint lap counting enforced
by the core (cutting a checkpoint is rejected, not silently
accepted), AI opponents that drive from their own isolated view,
and save/load + replay that reproduce a race exactly. Everything
authoritative is scene data changed only through M0 `racing.*`
commands; the runtime session is a presentation/physics layer
over an in-process command executor, so play and authoring share
one authority. Networked/competitive racing is **not** part of
this module's verified scope (see Verified scope & boundaries).

## Core model (binding)

- **Database.** `RacingDatabase` (in `settings.racing.database`)
  holds `tracks`, `vehicles`, and `rules`. A track has an `id`,
  `name`, an ordered `checkpoints` list (each `id`, `position`,
  trigger `radius` in metres, optional `name`), and
  `defaultLaps`. A vehicle has an `id`, `name`, and a `tuning`
  (see bounds below). Rules: `defaultLaps`, `countdownSteps`
  (fixed steps before the green light; 0 = immediate),
  `maxRacers`. Validation is total: duplicate track/vehicle/
  checkpoint ids, checkpoint counts outside 2..64, non-finite or
  out-of-bounds tuning values, and malformed rules are all
  refused by name before anything is stored.
- **Checkpoint order semantics.** `checkpoints[0]` is the
  start/finish line. A racer must pass checkpoints 1..n-1 in
  order, then 0, to complete a lap. The core tracks each racer's
  `nextCheckpoint` index; a pass for any other checkpoint is
  rejected with `RACING_CHECKPOINT_OUT_OF_ORDER` and leaves the
  state hash unchanged — there is no way to skip or cut a
  checkpoint through the command layer. A duplicate pass for the
  checkpoint just taken is idempotent (returns ok with
  `duplicate: true`, no second event, no lap double-count).
- **Vehicle tuning bounds.** Every tuning field is finite-checked
  and range-checked against `TUNING_BOUNDS` on database
  validation, in the editor, and on scene load:

  | Field | Min | Max | Unit/meaning |
  | --- | --- | --- | --- |
  | `mass` | 200 | 3000 | kg |
  | `engineForce` | 0 | 20000 | N at the contact patch |
  | `brakeForce` | 0 | 20000 | N per wheel (converted to a per-step impulse by the vehicle model) |
  | `reverseForce` | 0 | 10000 | N |
  | `maxSteerAngleDeg` | 5 | 60 | degrees |
  | `suspensionStiffness` | 1 | 200 | controller units |
  | `suspensionDampingRelaxation` | 0 | 20 | controller units |
  | `suspensionDampingCompression` | 0 | 20 | controller units |
  | `suspensionRestLength` | 0.05 | 2 | m |
  | `wheelRadius` | 0.1 | 1.5 | m |
  | `wheelBase` | 1 | 6 | m |
  | `trackWidth` | 0.8 | 3 | m |
  | `frictionSlip` | 0 | 10 | controller units |
  | `centerOfMassY` | -1 | 1 | m relative to chassis centre |

  Bounds deliberately allow degenerate-but-finite setups (0
  engine force for coast tests, 0 friction slip for ice tests);
  playability is a content concern. Aerodynamic drag is **not**
  a tuning field: it is a vehicle-model constant (quadratic,
  mass-scaled) so the raycast model has a bounded top speed.
- **Race state machine.** Phases `countdown` → `running` →
  `finished`, with `paused` reachable from countdown or running
  (`pausedFrom` remembers where to return). Per racer: current
  `lap` (1-based; a finished racer sits at lapsRequired+1),
  `nextCheckpoint`, append-only `lapTimesSteps` (completed lap
  durations in fixed steps, never rewritten), `bestLapSteps`,
  `totalSteps` (finish step), `finishPosition`, `respawnCount`.
  Settlement computes final positions (finishers by total steps,
  same-step photo-finishes by best-lap tie-break; unfinished
  racers by progress) and is idempotent. The race event log
  (checkpoint/lap/finish/respawn/start/pause/resume/settle) is
  capped at 512 entries with `prunedEvents` counting pruned
  entries — it is a race journal, not the audit chain; the M0
  WAL is the audit record.
- **Forged-state refusal.** `validateRaceState` recomputes lap
  arithmetic (lap vs lap-times count, lapStartStep vs sum of lap
  times, best lap vs min lap time) and settlement ordering on
  every scene load/restore, so hand-crafted progress that does
  not add up is refused at the boundary.

## Commands (M0)

All race operations are commands with capability `scene.edit`,
determinism DETERMINISTIC, idempotent by `commandId`; rejected
commands leave the state hash unchanged and name the reason
(named racing error codes). Event commands carry `atStep`
(race steps since the green light): the core advances its clock
to `atStep` inside the command, so the WAL alone determines lap
timing and the core clock never free-runs.

| Command | Params | Notes |
| --- | --- | --- |
| `racing.setDatabase` | `database`, `enabled?` | Validates the whole database + RacingEntry vehicle references. Rejected with `RACING_RACE_ACTIVE` during an active race; clears any finished race. |
| `racing.startRace` | `trackId`, `laps?` | Racers come from `RacingEntry` components. `laps` defaults to the track's `defaultLaps` (1..99). |
| `racing.checkpointPass` | `racerId`, `checkpointId`, `atStep` | Order enforced by the core; out-of-order → `RACING_CHECKPOINT_OUT_OF_ORDER`. |
| `racing.pause` | `atStep` | Freezes the core clock; pausing at step 0 during countdown lands paused exactly at the green light. |
| `racing.resume` | `atStep` | While paused, `atStep` must equal the frozen race step. |
| `racing.respawn` | `racerId` | Records the respawn and returns the target checkpoint id (the last checkpoint passed). Running races only. |
| `racing.settle` | `atStep` | Computes results and finishes the race. Idempotent once settled. |

Racers are authored as entities with a `RacingEntry` component
(`racerId`, `vehicleId`, `isAi`, `displayName`) via
`component.set`. Step-addressed operations refuse to move the
clock backwards (`RACING_STEP_REGRESSION`); a rejected
step-addressed operation leaves the state byte-identical (the
clock advance is rehearsed on a clone and committed only on
success).

## Runtime & determinism

A scene with `settings.racing.enabled` + a database runs a
`RacingSession` in `GameRuntime`. Physics runs in fixed 1/60
steps (Rapier raycast vehicles built from each entry's tuning;
track geometry is scene entities with static colliders). The
grid spawns at checkpoint 0 facing checkpoint 1. Checkpoint
triggers are **edge-triggered**: entering a checkpoint radius
reports one `racing.checkpointPass` at the current mirror step;
staying inside does not re-fire. During countdown inputs are
zeroed and detection is off. Core rejections (out-of-order
triggers, etc.) are recorded in the session's `rejections` list
and surfaced as events — never swallowed.

- **Determinism contract.** Same scene + same input log (per-step
  driver inputs plus recorded controls: pause/resume/manual
  respawn/settle) → identical `raceHash` and per-vehicle hashes.
  `RacingSession.replay` re-executes an input log and must
  reproduce the original race's final hash; divergence is a
  hard failure.
- **Snapshot/restore contract.** `snapshot()` captures the
  authoritative world, per-vehicle body state, step counters,
  log lengths, session edge-detection state, and a Rapier world
  snapshot (bodies, colliders, contact graph, solver state).
  `restore` validates the scene, installs the physics world
  from those bytes, rebinds vehicle controllers to the
  restored bodies, and swaps the executor — all-or-nothing. A
  restored run continues **bit-identically** to an
  uninterrupted run with the same subsequent inputs
  (checkpoint events, lap times, finishing positions, winner,
  and `raceHash`; verified by `tests/e2e-g5-continuity.mts`).
  Restore refuses by name (`RACING_RESTORE_PHYSICS_INVALID`,
  `RACING_RESTORE_VEHICLE_STATE_MISMATCH`) when the physics
  bytes are unusable or disagree with the snapshot's declared
  vehicle states. Snapshots without physics bytes (legacy
  saves, or snapshots deliberately edited for fault injection)
  restore through the named `legacy-rebuild` mode (fresh world
  + teleports; `session.lastRestoreMode` reports which mode
  ran) and carry no continuity guarantee.
- **Respawn rules.** Manual respawn (HUD/keyboard) and automatic
  respawn share one path: the core records the respawn
  (`respawnCount` +1, event logged) and the vehicle teleports
  to the last checkpoint passed, facing the next one. Automatic
  respawn triggers on falling below y=-5, or on a sustained
  inverted/beached state (up vector below horizontal, or no
  wheel contact at near-zero speed) for 90 fixed steps (1.5 s).
  Respawn never rewrites lap times or progress.
- **Pause.** Pause freezes physics and the core clock together;
  resume continues from the exact frozen step. Lap timing is
  step-based, so pausing cannot change a lap time.

## AI drivers

`createAiDriver(track, { skill, seed })` (in `@aether/racing`)
returns a driver whose **only** input is an `AiView`: its own
vehicle position/heading/velocity, its own next-checkpoint
index, lap, finished flag, and the race step — plus the public
track definition it was constructed with. No other racer's
physics or progress is present in the view, so teleporting a
rival cannot change the AI's output (tested byte-identical).
The driver is a pure-pursuit controller over a waypoint
polyline interpolated from the checkpoints (~9 m spacing) with
per-waypoint corner speeds from turn angles scanned over a
braking lookahead, plus a stuck-recovery reverse-out maneuver
that escalates when progress does not resume. `skill` (0..1)
scales target speeds, steering sharpness, and noise amplitude;
`seed` drives a mulberry32 micro-perturbation (lateral target
offset re-rolled every 25 steps). Fixed skill + seed + views →
identical input sequence; driver state is serializable
(`snapshot()`/`restore()` on the driver). In `GameRuntime`,
AI racers get seed = FNV-1a(`raceSeq:racerId`) and a stable
per-racer skill (FNV-1a(`skill:racerId`) mapped to 0.62..0.98),
so a named rival keeps its character across races while
replays reproduce exactly. The AI has no defensive or
overtaking strategy and no rubber-banding; its strength
ceiling is a registered limitation.

## Saves

Saves carry a `RacingSaveSlice` (format 1): the session
snapshot (world + vehicle states + counters + Rapier world
snapshot bytes) and the full input log, integrity-hashed with
SHA-256 over the canonical payload. Loading checks format → integrity → deep validation
(`validateRacingWorld` + `validateRaceState` against the scene
database) → snapshot/log coherence; any defect is a named
refusal (`RACING_SAVE_INTEGRITY_MISMATCH`,
`RACING_SAVE_RACE_INVALID`, `RACING_SAVE_INCOHERENT`, …) with
live state untouched. A restored race keeps its exact progress
and continues to settlement; the adopted input log keeps replay
available. M18 snapshots (`scene.restoreVersion`) and M28
backups restore race state exactly (hash-verified in the E2E),
and WAL reopen recovers the exact pre-restart hash.

## Authoring (editor)

The editor's Racing panel edits the database as a draft —
tracks (checkpoint add/remove, radius and XYZ numeric editing),
vehicles (tuning inputs bounded by `TUNING_BOUNDS` with
immediate red marking; save is blocked while any field is out
of bounds), rules — and saves through `racing.setDatabase`;
core rejections are shown verbatim. `RacingEntry` rows are
edited via `component.set`, and racers can be created from the
panel. The preview section shows the mirror race state and
standings/results read-only and can start/pause/resume/settle
through M0. Track editing is numeric; there is no visual
drag editing of track geometry in this version. Editor
authoring capability (data validity through M0) and player
runtime capability (playability) are registered separately.

## Player HUD

The player renders only `racingView()` (built by
`buildRacingView`): countdown/GO, speed, lap and live position,
current/last/best lap times, a next-checkpoint direction arrow
(driver-relative bearing + distance), live standings, and the
settlement table. HUD pause/respawn buttons drive the same
session M0 paths as the keyboard. `settings.autoBot='racing'`
drives the human racer with its AI driver (demo/test bot;
skill 0.9).

## Samples

- **Harbor Loop** (`samples/g5-racing/play`) — rounded-rectangle
  harbor circuit, 8 checkpoints, 3 laps, player + 3 AI,
  balanced and speed tunings. Procedural primitive geometry
  with mitered offset walls, authored through
  `racing.setDatabase` M0 validation.
- **Dune Sprint** (`samples/g5-racing/reuse`) — reuse dataset:
  S-bend + hairpin, 10 checkpoints, 2 laps, off-road tunings,
  player + 2 AI, zero shared track/vehicle ids with Harbor
  Loop. Same runtime, no code changes.
- Sample vehicles and tracks are procedural low-poly models,
  honestly labeled — not 3A assets.

## Fault semantics

Named rejections (state hash unchanged in every case):
`RACING_NOT_INITIALIZED` / `RACING_NO_RACE` (no database / no
race yet), `RACING_TRACK_NOT_FOUND`, `RACING_VEHICLE_NOT_FOUND`,
`RACING_RACER_NOT_FOUND`, `RACING_CHECKPOINT_NOT_FOUND`,
`RACING_CHECKPOINT_OUT_OF_ORDER` (checkpoint cutting),
`RACING_RACE_NOT_RUNNING`, `RACING_RACE_FINISHED`,
`RACING_RACER_FINISHED`, `RACING_INVALID_TUNING`,
`RACING_INVALID_DATABASE`, `RACING_DUPLICATE_RACER`,
`RACING_TOO_MANY_RACERS`, `RACING_INVALID_LAPS`,
`RACING_INVALID_PHASE`, `RACING_STEP_REGRESSION`,
`RACING_RACE_ACTIVE` (database replacement during a race),
`RACING_INVALID_ARGUMENT`. Driver inputs are clamped by the
vehicle model (non-finite inputs are clamped and counted, not
propagated into physics). A racer that falls off the track or
ends up inverted/beached auto-respawns at its last checkpoint
(see Respawn rules); a race where every racer has finished
settles automatically.

## Verified scope & boundaries

- **VERIFIED (software path):** single-player racing runtime
  (raycast vehicle + tuning bounds, ordered-checkpoint lap
  counting, append-only lap times, pause/respawn/settle,
  deterministic replay, M0 authority, M18/M28 exact restore,
  save integrity) — unit suites plus the RACE-01…16 headless
  E2E (illegal databases, dual-replay determinism, checkpoint
  bypass at command and session level, duplicate-trigger
  idempotency, pause freeze, snapshot twin-restore, tampered/
  forged save refusal, M18/M28 recovery, both samples settling
  legally, AI isolation).
- **VERIFIED:** local AI opponents (AiView isolation — rival
  state cannot change AI output; legal finishes in both
  samples).
- **VERIFIED:** editor authoring (panel edits committed through
  M0 with revision evidence; out-of-bounds tuning blocked in
  the panel and rejected by the core verbatim).
- **VERIFIED:** player HUD and exported-player playthroughs
  (both samples settle legally in the exported player under
  SwiftShader; cross-runtime raceHash byte-identical to the
  Node same-seed runs, max lap delta 0 steps).
- **NOT VERIFIED — networked/competitive racing.** It requires
  the anti-cheat module (G13-Core + G13-Detection) and
  dedicated attack tests; competitive maturity must not exceed
  G13 integration maturity. This runtime delivers the
  prerequisites (core-enforced checkpoint order, deterministic
  replay, M0 authority) and registers competitive capability
  as NOT VERIFIED. Cooperative multiplayer (M34) passing its
  regression does not make racing competitive capability
  verified.
- **NOT VERIFIED:** GPU/real-device performance and runs
  (all rendering evidence is SwiftShader software WebGL2;
  Windows/Android real-device runs unverified). Cross-runtime
  byte-identical hashes were measured between Node and browser
  SwiftShader for both samples; that measurement does not
  extend to a claim of byte-identical determinism on other
  CPUs or engine versions (unverified).
- **UNSUPPORTED / not implemented in this version:** tire wear,
  vehicle damage, nitro/items, dynamic weather, replay
  spectator cameras, same-screen multiplayer, visual drag
  editing of tracks (numeric editing is supported).
