# 23 · RTS / Tower-Defense Games (Grid A*, Waves, Economy Ledger)

Aether makes complete single-player tower-defense games: maps,
towers, enemies, waves and economy as scene data; deterministic
4-direction A* pathfinding owned by the core; a build rule that
refuses any tower placement that would cut a spawn off from the
base; an economy ledger where gold only ever moves through
exactly-once settlements; and a fixed-step runtime session whose
every authoritative change travels through M0 `rts.*` commands.
Everything authoritative is scene data changed only through those
commands — the core registry is the single authority for unit
lifecycles, and the runtime session proposes movement/damage and
settles outcomes through commands, never writing gold or
lifecycles directly. Networked/competitive play is **not** part
of this module's verified scope (see Verified scope &
boundaries).

## Core model (binding)

- **Database.** `RtsDatabase` holds `map`, `towers`, `enemies`,
  `waves`, and `economy`, stored on the scene's `RtsMatch`
  anchor component. The map is a grid: `width`/`height` (each
  1..128), `blockedCells` (static obstacles, cell index =
  `y * width + x`), `spawnCells` (≥1), `baseCells` (≥1).
  Validation is total: duplicate ids/cells, spawns or bases on
  blocked cells, spawn equals base, non-finite or out-of-bounds
  values, and collections beyond the caps (`MAX_RTS_MAP_DIM`
  128, tower/enemy defs 128, waves 256, groups per wave 64,
  count per group 1000, tower levels 16) are all refused by
  name before anything is stored.
- **Tower definitions.** `id`, `name`, `cost` (integer > 0),
  `range` (cell units, finite > 0), `damage` (finite > 0),
  `fireIntervalSteps` (integer ≥ 1), `projectileSpeed` (cells
  per step, finite > 0), optional `levels` upgrade table
  (`levels[i]` is the upgrade **to** level i+1: its `cost` is
  charged, `damage`/`range`/`fireIntervalSteps` override the
  base stats, `projectileSpeed` overrides only when present;
  level 0 is the base fields), and `sellRefundRatio` (0..1 of
  invested gold refunded on sell). Towers are single-target:
  there is no splash, slow, chain, or area effect in this
  version (see boundaries).
- **Enemy definitions.** `id`, `hp` (finite > 0), `speed`
  (cells per step, finite > 0), `reward` (integer ≥ 0 gold on
  kill), `baseDamage` (integer ≥ 1 base HP removed on leak).
- **Waves.** Each wave is a list of groups: `enemyId`, `count`
  (≥1), `intervalSteps` between spawns (≥0), `spawnIndex`
  (index into `map.spawnCells`), optional `delaySteps` before
  the group starts. `startWave` expands the wave into a spawn
  plan the core validates spawn-by-spawn (`RTS_SPAWN_NOT_PLANNED`,
  `RTS_SPAWN_TOO_EARLY`, `RTS_SPAWN_DUPLICATE`).
- **Economy.** `startGold`, `waveClearBonus`, `baseHp`. Gold
  changes only through settlement entries — build, sell refund,
  upgrade, kill reward, wave bonus — each with a unique
  `settlementId`. Duplicate submissions settle exactly once
  (a reused id with different content is `RTS_SETTLEMENT_ID_REUSE`);
  the ledger is recomputed on load, so a forged balance is
  refused (`RTS_LEDGER_MISMATCH`). Invariant:
  startGold + rewards + refunds − spending = balance.
- **Pathfinding.** 4-direction A* (`findPath` / `findPathToBase`)
  with deterministic tie-break (f → h → cell index). A route is
  a list of cells, each step-adjacent and passable; when no
  route exists the result is the named failure `RTS_NO_PATH` —
  never a fake success. `pathVersion` increments whenever a
  tower is built or sold.
- **Would-block rule.** Building a tower that would leave any
  spawn cell without a route to the base is refused with
  `RTS_PATH_WOULD_BLOCK` and zero state change. This is checked
  by the core on every build, so a sealed map can never be
  constructed through the command layer.
- **Instances & registry.** Tower instances carry a globally
  unique `instanceId`, cell, definition, level and cooldown.
  Enemy instances carry `instanceId`, definition, hp, path
  progress, and a lifecycle `alive | killed | leaked`. One
  instance exists in exactly one state; terminal enemies never
  revive. `validateRtsMatchState` re-checks registry uniqueness,
  terminal consistency (a killed enemy has no leak record and
  vice versa), ledger arithmetic and base-HP accounting on
  every scene load/restore, so forged states are refused at
  the boundary.
- **Match state machine.** Phases `build` → `wave` → `build` …
  → `won` | `lost`, with `paused` reachable from build/wave.
  The core clock is event-driven and step-addressed: operations
  carry their step, and moving time backwards is
  `RTS_STEP_REGRESSION`. Clearing the last wave wins; base HP
  reaching 0 loses. Settlement (`settleMatch`) is idempotent.

## Commands (M0)

All match operations are commands with capability `scene.edit`,
idempotent by `commandId`; rejected commands leave the state
hash unchanged and name the reason (named RTS error codes).

| Command | Params | Notes |
| --- | --- | --- |
| `rts.setDatabase` | `database` | Deep-validates the whole database. Rejected with `RTS_MATCH_ACTIVE` while a match is in progress. |
| `rts.buildTower` | `towerDefId`, `cell` | Gold, buildable cell (not blocked/spawn/base/occupied), would-block check; charges via settlement; bumps `pathVersion`. |
| `rts.sellTower` | `instanceId` | Refunds `sellRefundRatio` of invested gold via settlement; bumps `pathVersion`. |
| `rts.upgradeTower` | `instanceId` | Next level must exist (`RTS_MAX_LEVEL`); charges the level cost via settlement. |
| `rts.startWave` | — | Phase must be `build` with waves remaining; builds the spawn plan. Repeat submissions settle once. |
| `rts.sessionStep` | per-step batch | The session's per-step writes (spawn registrations, enemy progress, projectile-hit damage, tower cooldowns, clock advance) travel as one batch per fixed step. |
| `rts.enemyKilled` | `instanceId`, `settlementId` | Enemy must be alive; kill reward settles exactly once. |
| `rts.enemyLeaked` | `instanceId`, `settlementId` | Enemy must be alive; base HP drops exactly once; base HP ≤ 0 loses the match. |
| `rts.waveCleared` | — | All of the wave's enemies terminal; wave bonus settles once; last wave → `won`. |
| `rts.pause` / `rts.resume` | — | Freezes/continues the core clock and simulation together. |
| `rts.settleMatch` | — | Computes the terminal settlement (outcome, waves cleared, kills/leaks, ledger totals). Idempotent once settled. |

## Runtime & determinism

A scene with an `RtsMatch` anchor runs an `RtsSession` in
`GameRuntime`. Simulation runs in fixed 1/60 steps. Per step:
due spawns register through the core spawn plan; enemies advance
along their core-computed route; towers acquire targets by the
core rule (in-range enemy with maximum path progress, tie-break
by instance sequence — `selectTowerTarget`), fire on cooldown,
and projectiles land after a travel delay derived from distance
and `projectileSpeed`; damage is applied through the core, and
kills/leaks/wave-clears settle through their own M0 commands.
Core rejections are recorded in the session's `rejections` list
and surfaced as events — never swallowed.

- **Movement & separation.** Each alive enemy advances its path
  progress by its definition speed, subject to longitudinal
  separation: an enemy may not close within a minimum gap of an
  ahead neighbor, so queues form behind slower enemies instead
  of stacking. A bounded lateral offset steers the *rendered*
  position only; it never affects core progress or targeting,
  so targeting stays bit-identical to the core rule. This is a
  queue model, not formation pathfinding: there is no lateral
  re-routing around a blocked ally.
- **Stuck/unstuck.** Progress delta below 1e-6 for 90
  consecutive steps (`RTS_STUCK_STEPS`) triggers a deterministic
  30-step unstuck window (`RTS_UNSTUCK_STEPS`) that ignores
  separation, with `stuck`/`unstuck` session events. The same
  congestion reproduces the same events byte-identically.
- **Re-pathing.** When a tower build/sell bumps `pathVersion`,
  each affected enemy re-paths from its current cell via the
  core `findPathToBase` and its progress is mapped onto the new
  route. If no route exists (the would-block rule normally
  forbids this), the enemy stops and a named no-path event is
  recorded — it never crosses an obstacle.
- **Determinism contract.** Same scene + same input log (player
  commands recorded with their step index) → identical
  `matchHash`. `RtsSession.replay` re-executes an input log and
  must reproduce the original match's final hash.
- **Snapshot/restore contract.** `snapshot()` captures the core
  database + match state (with `matchHash`) plus full session
  state (step counters, separation offsets, stuck counters,
  projectile queue, input log, events, rejections) under a
  SHA-256 hash of the canonical payload. Restore verifies the
  hash and the `matchHash`, deep-validates the rebuilt scene,
  and only then swaps the executor — a tampered snapshot is
  refused by name with live state untouched. A restored run
  continues **bit-identically** to an uninterrupted run with
  the same subsequent inputs (the core is a pure deterministic
  model; verified mid-wave on both samples against
  uninterrupted bot runs).
- **Pause.** Pause freezes simulation and the core clock
  together; resume continues from the exact frozen step.

## Enemy intent & autoBot

Enemy "AI" is intent-only: enemies advance along their
core-computed route toward the base (intent `advance-to-base`);
they never write gold, settlements, or lifecycles. The session
proposes movement/damage through core ops and settles outcomes
through M0 commands (`RTS_AI_ISOLATION_STATEMENT` in
`@aether/rts`).

`runRtsAutoBot` (in `@aether/rts`) plays a match from a
data-driven plan (`RtsBotPlan`: an ordered build queue with
cells, cell-addressed upgrades, wave-phase threshold builds):
it defers builds onto enemy-occupied cells, records named
action failures instead of hiding them, and drives the same M0
command interface a player uses. `settings.autoBot='rts'` runs
it in the player (demo/test bot). A fixed plan + scene produces
a byte-identical match every run.

## Saves

Saves carry an `RtsSaveSlice` (format 1): the session snapshot
(database, match state, session state, input log) integrity-
hashed with SHA-256 over the canonical payload. Loading checks
format → integrity → deep validation (database match + match
state revalidation against the scene database) → snapshot/log
coherence; any defect is a named refusal from the RTS_SAVE
error family (`RTS_SAVE_INTEGRITY_MISMATCH`, `RTS_SAVE_MATCH_INVALID`,
`RTS_SAVE_INCOHERENT`, …) with live state untouched. Forged
slices are refused by deep validation even when their integrity
hash has been recomputed. M18 snapshots (`scene.restoreVersion`)
and M28 backups restore match state exactly (hash-verified in
the E2E), and WAL reopen after SIGKILL recovers the exact
pre-restart hash.

## Authoring (editor)

The editor's RTS panel shows the map/tower/wave/economy
database, edits it as a draft gated by core validation, and
commits through `rts.setDatabase`; core rejections are shown
verbatim. Build/sell/upgrade/start-wave/pause/resume/settle run
through M0 from the panel, with a placement preview that uses
the same core verdicts as the build command — out-of-bounds,
would-block, and unaffordable cells are marked red and block
submission before the command is even sent. Resetting the
database during an active match is refused verbatim
(`RTS_MATCH_ACTIVE`). Editing is numeric/point-select; there is
no drag-based path editing in this version. Editor authoring
capability (data validity through M0) and player runtime
capability (playability) are registered separately.

## Player HUD

The player renders only `buildRtsHudView` output: gold, base HP,
wave progress, a tower menu with costs and affordability, a
clickable placement board with range/placement previews
(including the core would-block verdict), upgrade/sell actions,
start-wave/pause controls, and a settlement screen with full
ledger accounting (kill rewards, wave bonuses, spending,
refunds). Player operations go through the runtime's M0 command
interface; the 3D view syncs towers, enemies, health bars and
projectiles from the session view.

## Samples

- **Ember Defense** (`samples/g8-rts/play`) — 20×14 grid,
  single spawn, two corridors, 3 tower kinds (cannon: high
  single-target damage; frost: high-frequency low damage — the
  core has no splash/slow), 3 enemy kinds, 5 waves. autoBot:
  won in 3226 steps, base HP 20/20, 106 kills.
- **Frost Line** (`samples/g8-rts/reuse`) — reuse dataset:
  18×12 grid, dual spawns converging, distinct tower/enemy
  definitions and economy, 4 waves, zero shared ids with Ember
  Defense. Same runtime, no code changes. autoBot: won in 4124
  steps, base HP 16/16, 85 kills.
- Sample art is procedural low-poly geometry, honestly labeled
  — not 3A assets.

## Fault semantics

Named rejections (state hash unchanged in every case):
`RTS_NOT_INITIALIZED` / `RTS_NO_MATCH` (no database / no match
yet), `RTS_INVALID_DATABASE`, `RTS_DUPLICATE_ID`,
`RTS_DUPLICATE_CELL`, `RTS_SPAWN_ON_BLOCKED`,
`RTS_BASE_ON_BLOCKED`, `RTS_SPAWN_EQUALS_BASE`,
`RTS_NO_PATH` (no route exists), `RTS_PATH_WOULD_BLOCK` (build
would seal a spawn), `RTS_CELL_OUT_OF_BOUNDS`,
`RTS_CELL_NOT_BUILDABLE` (blocked/spawn/base cell),
`RTS_CELL_OCCUPIED`, `RTS_INSUFFICIENT_GOLD`,
`RTS_TOWER_NOT_FOUND`, `RTS_UNKNOWN_TOWER_DEF`,
`RTS_MAX_LEVEL`, `RTS_MATCH_ACTIVE` (database replacement during
a match), `RTS_MATCH_FINISHED`, `RTS_MATCH_PAUSED`,
`RTS_NO_MORE_WAVES`, `RTS_NO_ACTIVE_WAVE`,
`RTS_ENEMY_NOT_FOUND`, `RTS_ENEMY_TERMINAL`,
`RTS_ENEMY_ALREADY_DEAD`, `RTS_ENEMY_NOT_DEAD`,
`RTS_SETTLEMENT_ID_REUSE`, `RTS_STEP_REGRESSION`,
`RTS_PROGRESS_REGRESSION`, `RTS_INVALID_DAMAGE`,
`RTS_INVALID_ARGUMENT`, and the load-time forged-state refusals
`RTS_DUPLICATE_INSTANCE`, `RTS_TERMINAL_INCONSISTENT`,
`RTS_LEDGER_MISMATCH`, `RTS_BASE_HP_MISMATCH`,
`RTS_STATE_INCONSISTENT`, `RTS_PATH_INVALID`,
`RTS_DATABASE_MISMATCH`.

## Scale baseline (read before quoting numbers)

Measured on the 1.5-shared-core VM, simulation-only (RTS-15,
`docs/evidence/g8/e2e-g8-rts.json`): at 100 concurrently alive
enemies the median step cost is 16.3 ms CPU (max 30.9 ms); at
300 alive enemies, 59.8 ms CPU (max 85.7 ms). Dual runs at both
tiers reproduce identical match hashes. The step cost at these
tiers is dominated by the M0 pipeline commit (full-state hash +
delta/undo over the match state), not by session simulation
compute, and it grows with match-state size. These numbers are
a recorded baseline for regression comparison — **60 fps is not
claimed** at any tier, and no 100–1000-unit pathfinding maturity
is claimed. Browser frame numbers are SwiftShader software
rendering (see below), not GPU performance.

## Verified scope & boundaries

- **VERIFIED (software path):** single-player RTS/TD runtime
  (grid A* with deterministic tie-break, would-block build
  refusal, tower build/sell/upgrade, waves, exactly-once
  economy settlements, registry-unique lifecycles, pause/settle,
  deterministic replay, mid-wave snapshot/restore continuity,
  M0 authority, M18/M28 exact restore, SIGKILL WAL recovery,
  save integrity incl. rehashed-forgery refusal) — unit suites
  plus the RTS-01…17 headless E2E.
- **VERIFIED:** local autoBot (deterministic data-driven plans
  win both samples through the same M0 interface as a player;
  enemy intent isolation — enemies only advance along core
  routes).
- **VERIFIED:** editor authoring (panel build committed through
  M0 with revision evidence; would-block placement refused by
  panel preview and core verbatim; database reset during an
  active match refused `RTS_MATCH_ACTIVE`).
- **VERIFIED:** player HUD and exported-player playthroughs
  (both samples won in the exported player under SwiftShader;
  cross-runtime matchHash byte-identical to the Node runs).
- **NOT VERIFIED — networked/competitive RTS/TD.** It requires
  the anti-cheat module (G13-Core + G13-Detection) and
  dedicated attack tests; competitive maturity must not exceed
  G13 integration maturity. This runtime delivers the
  prerequisites (core-owned pathfinding and registry,
  exactly-once settlements, deterministic replay, M0 authority)
  and registers competitive capability as NOT VERIFIED.
  Cooperative multiplayer (M34) passing its regression does not
  make RTS competitive capability verified.
- **NOT VERIFIED:** GPU/real-device performance and runs (all
  rendering evidence is SwiftShader software WebGL2; the frame
  baseline avg 105.47 ms / p95 334.9 ms is a software-render
  baseline, not a performance pass; Windows/Android real-device
  runs unverified). Cross-runtime byte-identical hashes were
  measured between Node and browser SwiftShader for both
  samples; that measurement does not extend to a claim of
  byte-identical determinism on other CPUs or engine versions
  (unverified).
- **UNSUPPORTED / not implemented in this version:** slow/frost
  effects, splash/area damage, chain lightning and other
  advanced tower effects; mass formations and formation
  pathfinding; fog of war; complex economies (markets, trade,
  tech trees); air/naval units; same-screen multiplayer;
  drag-based path editing (numeric/point-select editing is
  supported).
