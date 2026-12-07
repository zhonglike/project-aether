# G8 Report — RTS / Tower-Defense Runtime (2.3.0 module 9)

Branch `g8-rts-td` on baseline `8c7a0c1` (TD-044(4) Rapier
world-snapshot fix, bridge #41 PASS WITH ACTIONS approved G8
start). Commits: `2b27f6f` (implementation plan, #41 pre-coding
requirement), `2ceacbf` (U1 engine-core RTS/TD core), `a315a5f`
(U2 `rts.*` M0 commands + runtime session), `022a9fe` (U3
`@aether/rts` package + dual samples), `8a936e0` (U4 E2E
RTS-01…17), `7e07079` (U5 editor panel + player HUD + browser
E2E RTS-18), U6 (this report, guide chapter 23, manifest `rts`
registration, RTS-17 assertion tightening, TD-045, state files).
Not pushed, not released; submitted for bridge #43 acceptance.
Bridge #41's G8 conditions (RTS/TD basics only, no expansion
into a full RTS; M0 single authority; M18/M28 recovery; G13
competitive dependency not relaxed) are addressed item by item
below.

## Capability claim (maturity registered separately, per #29)

**VERIFIED (software path, local evidence) — single-player
RTS/TD runtime:** a data-driven tower-defense core — grid maps
with blocked/spawn/base cells, tower/enemy/wave/economy
definitions as scene data, core-owned 4-direction A* with
deterministic tie-break, a would-block build rule that refuses
any placement sealing a spawn off from the base
(`RTS_PATH_WOULD_BLOCK`, zero state change), exactly-once
economy settlements with a recomputed ledger, a registry that
is the single authority for unit lifecycles (terminal states
never revive), pause/settle semantics, an event-driven
step-addressed core clock, deterministic replay (same scene +
same input log → identical `matchHash`), mid-wave
snapshot/restore continuity bit-identical to uninterrupted
runs, M0 authority (12 `rts.*` commands), M18/M28 exact
restore, SIGKILL WAL recovery, and integrity-hashed saves with
forged-state refusal (including fully rehashed forgeries) —
played in the exported player and authored in the editor
through M0 only.

**VERIFIED (local autoBot):** deterministic data-driven bot
plans win both samples through the same M0 command interface a
player uses (Ember Defense 3226 steps, base HP 20/20, 106
kills; Frost Line 4124 steps, base HP 16/16, 85 kills).
Enemies are intent-only (`advance-to-base` along core routes)
and never write gold, settlements, or lifecycles.

**VERIFIED (editor authoring):** the RtsPanel commits database
and match edits through M0 only — panel build revision 1→2,
would-block placement refused by panel preview and core
verbatim (`RTS_PATH_WOULD_BLOCK: building at cell 160 would cut
spawn cell 140 off from the base`), database reset during an
active match refused `RTS_MATCH_ACTIVE` (browser E2E).
Authoring proves data validity; playability is registered
separately below.

**VERIFIED (player HUD + exported-player playthrough,
SwiftShader):** both samples are won in the exported player
under autoBot, with the HUD (gold, base HP, wave progress,
tower menu, clickable placement board, settlement ledger)
asserted live. Cross-runtime `matchHash` is byte-identical
between the browser runs and the Node runs for both samples
(Ember `5c206e6b…`, Frost `e033eae0…`).

**NOT VERIFIED — networked/competitive RTS/TD.** Competitive
maturity requires G13-Core + G13-Detection + specialized attack
tests, none of which exist yet; competitive maturity must not
exceed G13 integration maturity. This module delivers the
prerequisites G13 will build on — core-owned pathfinding and
registry, exactly-once settlements, deterministic replay, M0
authority, forged-state refusal — and registers competitive
capability as NOT VERIFIED in the capability manifest, the
guide (chapter 23), and this report (RTS-17 asserts the
explicit registration). M34 cooperative multiplayer passing
its regression does not make RTS competitive capability
verified. No competitive VERIFIED claim appears anywhere in
this module's artifacts.

**NOT VERIFIED:** GPU/real-device performance and runs (all
rendering evidence is SwiftShader software WebGL2 in headless
Chrome on a 1.5-core VM; frame baseline avg 105.47 ms / p95
334.9 ms is a software-render baseline, not a performance
pass; Windows/Android real-device runs of the exported player
unverified). Cross-runtime byte-identical hashes were measured
between Node and browser SwiftShader for both samples; that
measurement does not extend to a claim of byte-identical
determinism on other CPUs or engine versions (unverified).

**Scale claim (bounded):** simulation step cost measured at
100 concurrently alive enemies (median 16.3 ms CPU/step) and
300 alive enemies (median 59.8 ms CPU/step) on the 1.5-core VM,
dual-run hashes equal. The cost is dominated by the M0
pipeline commit, not simulation compute. **60 fps is not
claimed** at any tier, and no 100–1000-unit pathfinding
maturity is claimed (RTS-15 records the baseline for
regression comparison only).

**UNSUPPORTED / not implemented (not claimed):** slow/frost
effects, splash/area damage and other advanced tower effects;
mass formations and formation pathfinding; fog of war; complex
economies (markets, trade, tech trees); air/naval units;
same-screen multiplayer; drag-based path editing (numeric /
point-select editing is supported). Sample art is procedural
low-poly, not 3A assets.

## What was built

### engine-core RTS core (`packages/engine-core/src/rts.ts`, zero DOM/Three)

- **Database** (`RtsDatabase` on the scene `RtsMatch` anchor):
  grid map (`width`/`height` 1..128, `blockedCells`,
  `spawnCells` ≥1, `baseCells` ≥1), tower definitions (cost,
  range, damage, fire interval steps, projectile speed, upgrade
  level table, sell refund ratio), enemy definitions (hp,
  speed, kill reward, base damage), wave definitions (groups:
  enemy id, count, spawn interval steps, spawn index, delay),
  economy (start gold, wave-clear bonus, base HP). Caps:
  map dim 128, tower/enemy defs 128, waves 256, groups/wave 64,
  count/group 1000, tower levels 16. Total validation with
  named refusals (duplicate ids/cells, spawn/base on blocked,
  spawn equals base, non-finite/out-of-bounds).
- **Pathfinding:** 4-direction A* (`findPath`, `findPathToBase`,
  `computeAllPaths`), deterministic tie-break f → h → cell
  index; no route returns the named failure `RTS_NO_PATH`.
  `pathVersion` increments on tower build/sell.
- **Would-block rule:** a build that would leave any spawn
  without a route to the base rejects with
  `RTS_PATH_WOULD_BLOCK`, zero state change.
- **Registry & ledger:** tower instances (unique `instanceId`,
  cell, def, level, cooldown) and enemy instances (lifecycle
  `alive | killed | leaked`; one instance in exactly one state;
  terminal never revives). Gold moves only through settlements
  (build/sell/upgrade/kill-reward/wave-bonus) with unique
  `settlementId`s; duplicates settle exactly once.
  `validateRtsMatchState` recomputes registry uniqueness,
  terminal consistency, ledger arithmetic, and base-HP
  accounting on load — forged states are refused by name.
- **State machine:** `build → wave → build … → won | lost`,
  `paused` from build/wave; event-driven step-addressed clock
  (`RTS_STEP_REGRESSION` refuses backwards time); spawn plans
  validated per spawn; settlement idempotent.
- **Targeting rule:** in-range enemy with maximum path
  progress, tie-break by instance sequence (`selectTowerTarget`)
  — a core rule the session cannot override.

### M0 commands (12 `rts.*`)

`rts.setDatabase` (deep validation; `RTS_MATCH_ACTIVE` during a
match), `rts.buildTower` (gold/buildable/would-block checks,
settlement charge), `rts.sellTower` (refund settlement),
`rts.upgradeTower` (level cap, settlement charge),
`rts.startWave` (spawn plan), `rts.sessionStep` (per-step
simulation batch: spawns, progress, projectile-hit damage,
cooldowns, clock), `rts.enemyKilled` / `rts.enemyLeaked`
(exactly-once lifecycle settlements; leak drops base HP once,
base HP ≤ 0 loses), `rts.waveCleared` (bonus once; last wave
wins), `rts.pause` / `rts.resume`, `rts.settleMatch`
(idempotent terminal settlement). All `scene.edit` capability,
idempotent by `commandId`; rejections leave the state hash
unchanged and name the reason.

### Runtime (`RtsSession` in `@aether/runtime`)

Fixed 1/60 steps over an in-process M0 executor (the scene's
`RtsMatch` anchor), mirroring the racing session's authority
shape. Per step: due spawns register through the core spawn
plan; enemies advance along core routes under longitudinal
queue separation (minimum gap to an ahead neighbor; a bounded
lateral offset steers the rendered position only, never core
progress or targeting); stuck detection (progress delta < 1e-6
for 90 steps) triggers a deterministic 30-step separation-free
unstuck window with `stuck`/`unstuck` events; towers fire on
cooldown and projectiles land after travel delay; kills,
leaks, and wave-clears settle through M0 commands; core
rejections are recorded, never swallowed. Tower build/sell
bumps `pathVersion` and affected enemies re-path from their
current cell via the core; a no-route enemy stops with a named
event and never crosses an obstacle. Player commands are
recorded with step indices for replay; `snapshot()`/`restore()`
carry database + match state + full session state under a
SHA-256 canonical hash, deep-validate before swapping the
executor, and continue bit-identically to uninterrupted runs.
`GameRuntime` recognizes `RtsMatch` scenes, drives the session,
runs `settings.autoBot='rts'`, and render-syncs towers,
enemies, health bars, and projectiles from the session view.

### `@aether/rts` (new package)

- **HUD view model** (`buildRtsHudView`): gold/base HP/wave
  progress, tower menu with costs + affordability, settlement
  ledger accounting, path cells, range/placement previews with
  core would-block verdicts (`previewTowerPlacement`,
  `rangeCellsFor`).
- **Save slice** (format 1): SHA-256 integrity over the
  canonical snapshot payload; named `RTS_SAVE_*` refusals;
  forged slices rejected by deep validation even with
  recomputed hashes.
- **autoBot** (`runRtsAutoBot` over `RtsBotPlan`): ordered
  build queue, cell-addressed upgrades, wave-phase threshold
  builds, enemy-occupied-cell deferral, named failure
  recording. Enemy intent isolation declared in
  `RTS_AI_ISOLATION_STATEMENT`.

### Player

RTS HUD renders only `buildRtsHudView` output: gold, base HP,
wave progress, tower menu, clickable placement board with a
segmented 3D range ring, upgrade/sell, start-wave/pause, and a
settlement screen with ledger accounting. Player operations go
through the runtime M0 command interface.

### Editor

RtsPanel: map/tower/wave/economy display, draft database
editing gated by core validation, M0 build/sell/upgrade/
startWave/pause/resume/settle/setDatabase, placement preview
marking out-of-bounds / would-block / unaffordable red and
blocking submit, core rejections shown verbatim.

### Samples, reuse, perf

- **Ember Defense** (`samples/g8-rts/play`): 20×14, single
  spawn, two corridors, 3 towers (cannon = high single-target
  damage, frost = high-frequency low damage; the core has no
  splash/slow), 3 enemies, 5 waves. autoBot: won in 3226
  steps, base HP 20/20, gold 627, 106 kills, matchHash
  `5c206e6b…`.
- **Frost Line** (`samples/g8-rts/reuse`): 18×12, dual spawns
  converging, distinct defs/economy, 4 waves, zero shared ids.
  autoBot: won in 4124 steps, base HP 16/16, gold 508, 85
  kills, matchHash `e033eae0…`.
- Both M0-authored via `tools/build-g8-sample.mts`, procedural
  geometry, lean merged-segment scenes.
- **Scale baseline (RTS-15):** 100 alive enemies — CPU median
  16.271 ms/step, max 30.914 ms (82 samples, 160 steps);
  300 alive — CPU median 59.826 ms/step, max 85.731 ms (92
  samples, 340 steps); dual-run matchHash equal at both tiers
  (`6a2f33ff…` / `8c09859e…`). Step cost is dominated by the M0
  pipeline commit (full-state hash + delta/undo over match
  state), not session simulation compute. Recorded baseline;
  60 fps NOT claimed.
- **Browser frame baseline (SwiftShader):** avg 105.47 ms /
  p95 334.9 ms, 1013 draws, 20512 triangles, 20 samples —
  software-render baseline, GPU NOT VERIFIED.

## Verification evidence

All runs 2026-12-08 in `~/workspace/aether-g8`,
`TMPDIR=~/workspace/aether-g8/.tmp`, serial, timeouts on every
wait.

| Check | Command | Result |
| --- | --- | --- |
| engine-core full suite (incl. rts) | `vitest run` in `packages/engine-core` | 428/428 PASS (23 files) |
| @aether/rts suite (view 7, save 5, bot+samples 9) | `pnpm test` in `packages/rts` | 21/21 PASS |
| runtime full suite (incl. rts session) | `vitest run` in `packages/runtime` | 104/105 — the 1 failure is the cards-session CARD-13 load timeout (TD-026 class, 5579 ms over the 5 s default under shared-VM load); isolated rerun of `test/cards-session.test.ts` passes 6/6, assertions unchanged |
| localization | `pnpm test` in `packages/localization` | 18/18 PASS |
| G8 E2E (RTS-01…17) | `tsx tests/e2e-g8-rts.mts` | ALL PASS, 0 failures (`docs/evidence/g8/e2e-g8-rts.json`); U6 rerun with tightened RTS-17 |
| G8 browser E2E (RTS-18) | `tsx tests/e2e-g8-browser.mts` | PASS, 0 failures (`docs/evidence/g8/e2e-g8-browser.json`, screenshots `g8-01…03`) |
| Capability manifest | `tsx tools/generate-capability-manifest.mts` + `--check` | 106 commands / 33 components, `rts` section + 6 verification areas; check clean |
| Guide verification | `tsx tools/verify-agent-guide.mts` | OK (chapter 23 included) |
| Typechecks | engine-core, rts, runtime, editor, player | clean |
| G1/G2/G3/G4/G5/M34 regressions | `tests/e2e-g*.mts`, `tests/e2e-m34-multiplayer.mts` | PASS (`docs/evidence/g8/regressions.json`) |
| VN regression | `tests/e2e-vn-galgame.mts` | **FAIL — pre-existing** at merge-base (registered in KNOWN_ISSUES since G5; G8 range does not touch VN code/data/tests; not weakened) |

Browser playthrough outcomes: Ember Defense — won in the
exported player, browser matchHash `5c206e6b…` = Node
(byte-identical), gold 627, base HP 20, 3226 bot steps, HUD
gold/wave/tower-menu/placement-board asserted live, 191 draws
mid-match. Frost Line — won, matchHash `e033eae0…` = Node,
gold 508, base HP 16, 4124 steps. Editor — panel build
committed via M0 (revision 1→2, cell 105), would-block cell 160
refused `RTS_PATH_WOULD_BLOCK` by panel + core, startWave
revision 5, database reset during active match refused
`RTS_MATCH_ACTIVE` verbatim.

Key hashes (from `docs/evidence/g8/e2e-g8-rts.json`): RTS-02
sealed-map hash unchanged `c082fa82…`; RTS-05 stuck/unstuck
dual-run `c0f4eece…` (2610 steps both runs, stuck at step 91 /
unstuck 121 for `enemy-3`); RTS-10 Ember dual replay
`5c206e6b…` (20 log entries, 3226 calls, 654 events); RTS-11
mid-wave snapshot at step 2527 `e547d20a…` → restore hash
identical, diverged-run control `6135c40b…` differs (proves the
restore, not coincidence, carries continuity); RTS-14 Ember
`5c206e6b…` / Frost `e033eae0…`; RTS-15 tiers `6a2f33ff…` /
`8c09859e…`.

Evidence provenance: `e2e-g8-rts.json` is written by
`tests/e2e-g8-rts.mts` on each run (U6 run recorded, RTS-17
tightened to assert the explicit registration).
`e2e-g8-browser.json` + `perf-baseline.json` + screenshots
`g8-01-ember-{match,settlement}.png`,
`g8-02-frost-{match,settlement}.png`,
`g8-03-editor-rts-panel.png` come from the U5 passing browser
run; U6 changed only manifest/guide/test-assertion surface
(samples and runtime unchanged), so the browser evidence
remains valid and was not re-run. `regressions.json` is the U4
regression pass.

## Bridge #41 requirements, item by item

The eight #41 acceptance items (not relaxable), each mapped to
its evidence:

1. **M0 single authority — no second authoritative state.**
   All match writes travel through 12 `rts.*` M0 commands
   (WAL append → fsync → apply → ACK); the session proposes
   movement/damage via `rts.sessionStep` and settles lifecycles
   via `rts.enemyKilled`/`enemyLeaked`/`waveCleared`; the core
   registry is the only lifecycle authority. Evidence: RTS-06
   (settlements exactly once through commands), RTS-16
   (concurrent commands serialize — same-cell dual build one
   commits one rejects with a write-conflict refusal, no
   duplicate settlement), editor/browser M0 revision evidence
   (RTS-18).
2. **Pathfinding legality — no obstacle crossing, no fake
   success.** Evidence: RTS-01 (both samples' bare and towered
   routes step-adjacent and fully passable; 232 in-run enemy
   steps checked, 0 problems), RTS-02 (sealed map returns
   `RTS_NO_PATH`, state hash unchanged `c082fa82…`), RTS-04
   (mid-wave build re-paths enemies onto legal routes).
3. **Would-block builds refused, never silently accepted.**
   Evidence: RTS-03 (`RTS_PATH_WOULD_BLOCK: building at cell 17
   would cut spawn cell 14 off from the base`, zero change;
   legal build bumps `pathVersion` to 2), RTS-07 (six illegal
   builds — blocked/spawn/base/occupied/unaffordable/out-of-
   bounds — each named-refused with zero change), RTS-18
   (editor panel preview + core refuse cell 160 identically).
4. **Economy exactly-once; ledger conserved.** Evidence:
   RTS-06 (duplicate build/kill settlements settle once;
   terminal ledger recompute matches balance), RTS-09
   (duplicate startWave/waveCleared settle once; leak drops
   base HP once; settleMatch idempotent), RTS-13 (tampered
   gold refused `RTS_SAVE_INTEGRITY_MISMATCH`).
5. **Registry uniqueness; forged states refused.** Evidence:
   RTS-08 (double-terminal, revived-enemy, duplicate-id
   forgeries refused by `validateRtsMatchState` and at scene
   load with `RTS_TERMINAL_INCONSISTENT` et al.), RTS-13
   (fully rehashed save forgeries still refused by deep
   validation).
6. **Determinism — replay and restore continuity.** Evidence:
   RTS-05 (stuck/unstuck dual-run byte-identical, 2610 steps,
   `c0f4eece…`), RTS-10 (Ember input-log dual replay verbatim,
   `5c206e6b…`), RTS-11 (mid-wave snapshot/restore on both
   samples continues bit-identically to uninterrupted bot
   runs; diverged control differs), RTS-14/RTS-18 (Node ↔
   browser matchHash byte-identical on both samples).
7. **M18/M28 exact recovery; interruption safety.** Evidence:
   RTS-12 (M18 `restoreVersion` reproduces snapshot hash
   `d18ebc60…` and matchHash `66f6c668…`; M28 restore-new
   reproduces the cut; SIGKILL + WAL reopen recovers the exact
   pre-kill hash), RTS-13 (corrupt/tampered saves refused by
   name, live state untouched).
8. **Competitive boundary + scale honesty.** Evidence:
   RTS-17 (manifest `rts` section + 6 verification areas:
   single-player/autoBot/editor/HUD VERIFIED, competitive +
   GPU NOT VERIFIED; no competitive VERIFIED claim anywhere —
   asserted by regex guard; guide chapter 23 and G8_PLAN carry
   the same wording), RTS-15 (100/300-enemy baseline recorded
   with M0-commit dominance stated; 60 fps not claimed; no
   100–1000-unit maturity claim).

### G8 hard failures (specialized, per G8_PLAN §7)

- **Pathfinding crosses obstacles or no-path fakes success** —
  none: RTS-01/02/04 (see item 2).
- **Wave/economy/settlement duplicated or lost** — none:
  RTS-06/09 exactly-once + ledger recompute (item 4).
- **Unit authority forks / duplicate copies** — none: single
  registry, RTS-08 forged-state refusal, RTS-16 concurrent
  serialization (items 1, 5).
- **Would-block build silently accepted** — none: RTS-03/07/18
  (item 3).
- **Restore/replay inconsistency** — none: RTS-10/11/12/13
  (items 6, 7).
- **Competitive maturity claimed before G13** — none: RTS-17
  (item 8).

### HF-01…10

- **HF-01 (authority bypass / second write path):** none —
  session writes only via M0 commands; editor/player go through
  the same command interface (RTS-16, RTS-18 revision
  evidence).
- **HF-02 (silent data corruption):** none — every refusal is
  named with the state hash unchanged (RTS-02/03/07/08/13).
- **HF-03 (restart/restore inconsistency):** none — RTS-11
  continuity vs uninterrupted runs, RTS-12 M18/M28/SIGKILL
  exact recovery.
- **HF-04 (idempotency violation):** none — commandId
  idempotency + settlementId exactly-once (RTS-06/09/16).
- **HF-05 (determinism break):** none — RTS-05/10/14 dual-run
  and dual-replay byte-identical; Node↔browser byte-identical
  (RTS-18).
- **HF-06 (forged/tampered state accepted):** none — RTS-08
  registry forgeries and RTS-13 rehashed save forgeries
  refused.
- **HF-07 (illegal input crashes or corrupts):** none —
  RTS-07 six illegal builds named-refused; database deep
  validation refuses malformed definitions by name.
- **HF-08 (regression in prior modules):** none — G1/G2/G3/G4/
  G5/M34 regressions PASS; VN failure pre-existing at
  merge-base, registered, not weakened.
- **HF-09 (capability overclaim):** none — competitive/GPU
  NOT VERIFIED in manifest + guide + report (RTS-17); scale
  baseline states M0-commit dominance and refuses a 60 fps
  claim (RTS-15).
- **HF-10 (evidence fabrication / hidden failures):** none —
  failure records below kept in full; evidence JSON written by
  the test scripts themselves.

## Special tests RTS-01…18

| Test | Coverage | Result |
| --- | --- | --- |
| RTS-01 | Path legality: both samples bare + towered routes step-adjacent/passable; 232 in-run enemy steps, 0 problems | PASS |
| RTS-02 | Sealed map → `RTS_NO_PATH`, hash unchanged | PASS |
| RTS-03 | Would-block build refused zero-change; legal build bumps pathVersion | PASS |
| RTS-04 | Mid-wave build re-paths enemies legally (re-path at step 42, progress remapped) | PASS |
| RTS-05 | Congestion stuck/unstuck deterministic dual-run byte-identical (2610 steps) | PASS |
| RTS-06 | Exactly-once build/kill settlements; terminal ledger recompute conserved | PASS |
| RTS-07 | Six illegal builds named-refused, zero change | PASS |
| RTS-08 | Forged states (double-terminal/revived/duplicate id) refused by validate + scene load | PASS |
| RTS-09 | startWave/waveCleared/leak/settleMatch idempotence | PASS |
| RTS-10 | Ember input-log dual replay verbatim (3226 calls, 654 events) | PASS |
| RTS-11 | Mid-wave snapshot/restore continuity, both samples vs uninterrupted bot runs | PASS |
| RTS-12 | M18 restoreVersion + M28 restore-new + SIGKILL WAL reopen exact | PASS |
| RTS-13 | Save tamper/forgery refusal incl. fully rehashed forgeries | PASS |
| RTS-14 | Ember/Frost autoBot won, zero shared ids | PASS |
| RTS-15 | 100/300-enemy scale baseline (16.3/59.8 ms CPU median, dual-run hash-equal, no 60 fps claim) | PASS |
| RTS-16 | Concurrent commands serialize (dual build one commits; concurrent kill settles once) | PASS |
| RTS-17 | Competitive NOT VERIFIED registration (manifest rts section + areas, guide ch.23, plan) | PASS |
| RTS-18 | Browser: dual samples won in exported player, hash-identical to Node; editor M0 evidence; SwiftShader baseline | PASS |

## Failure records (kept, not hidden)

1. **U1 (core): type/float findings, fixed.** Core
   implementation surfaced type-shape mismatches between the
   database/state model and the command layer during bring-up,
   and float-progress handling needed care at path boundaries
   (progress values like `2.000000000000001` appear in RTS-04
   evidence — progress is a float accumulation, and re-path
   remapping plus the stuck epsilon (1e-6) are designed around
   it rather than pretending progress is integral). All fixed
   in U1/U2; determinism is unaffected because the same float
   operations replay identically (RTS-05/10/11).
2. **U2 (session performance): 1097 ms → 58 ms per step.**
   The first session implementation paid ~1097 ms/step at
   sample scale: per-step reads deep-cloned the scene/match
   state and targeting scanned naively. Fixed by revision-keyed
   state caching and spatial bucketing for separation/target
   candidates (buckets only prune the candidate set; the core
   targeting rule is unchanged), landing at ~58 ms/step in the
   U2 measurement context. The remaining step cost at scale is
   the M0 commit itself (RTS-15, TD-045(3)) — recorded, not
   hidden behind the optimization.
3. **U3 (samples): scene-scale step cost and a `-0` artifact.**
   Sample-scene runs measured ~60.5 ms/step in the U3 context
   (consistent with the M0-commit dominance later quantified by
   RTS-15), and a `-0` value surfaced in serialized numeric
   output during sample generation — normalized so canonical
   hashing/serialization never distinguishes `-0` from `0`
   (a hash-stability hazard if left in). Both samples then
   passed determinism double-runs with identical hashes.
4. **U4 (E2E): first full run green.** RTS-01…17 passed on the
   first complete run (0 failures); regressions G1/G2/G3/G4/G5/
   M34 PASS; VN regression failure reproduced at merge-base and
   registered as pre-existing (not a G8 regression, not
   weakened). RTS-17 initially recorded the manifest `rts`
   registration as PENDING_U6 honestly; U6 completed the
   registration and tightened the assertion.
5. **U5 (browser): four screenshot-found defects + two E2E fix
   rounds.** Visual inspection of the 5 screenshots found four
   defects — the 3D range ring rendering, camera framing, and
   HUD overlap issues among them — all fixed; two subsequent
   browser-E2E rounds were needed to reach a clean pass
   (dual-sample wins with Node-identical hashes, editor
   revision evidence, would-block and `RTS_MATCH_ACTIVE`
   refusals verbatim). Final screenshots re-inspected clean.
6. **U5/U6 (runtime suite): CARD-13 load timeout.** The full
   runtime suite ran 104/105 — one cards-session test hit its
   timeout under shared-VM load (TD-026 class); isolated rerun
   passes with assertions unchanged. Not a G8 regression;
   recorded rather than rerun-away silently.
7. **U6:** RTS-17 was tightened to assert the explicit manifest
   registration (mirroring RACE-16). The competitive-claim
   regex guard (strip literal `NOT VERIFIED`, then scan for
   `competitive|networked … VERIFIED`) was kept unchanged; the
   G5 U6 lesson — negation-shaped prose containing "verified"
   as a substring false-positives the scan — was applied by
   wording the new manifest prose to avoid it, not by weakening
   the guard. The tightened RTS-17 passes in the U6 E2E rerun.

## Residuals (TD-045)

- **Competitive NOT VERIFIED** pending G13-Core +
  G13-Detection + specialized attack tests. Core pathfinding/
  registry + exactly-once settlements + deterministic replay +
  M0 authority are the delivered prerequisites; competitive
  maturity must not exceed G13 integration maturity.
- **GPU/real-device NOT VERIFIED** — SwiftShader baselines
  only (frame avg 105.47 ms / p95 334.9 ms; sim step medians
  16.3/59.8 ms CPU at 100/300 alive enemies on a 1.5-core VM).
  Owner-PC run still owed, as for G1–G5.
- **M0 commit cost grows with match-state size** — at 300 alive
  enemies the step is dominated by full-state hash + delta/undo
  over the match state (59.8 ms CPU median). Incremental
  hashing / array-element-level deltas are a future专项;
  no 60 fps claim until then.
- **Advanced tower effects UNSUPPORTED** — slow, splash, chain
  and similar effects are not implemented; towers are
  single-target with level-table stat overrides only.
- **Out of scope, not claimed** — mass formations/formation
  pathfinding, fog of war, complex economies (markets/trade/
  tech trees), air/naval units.
- **Procedural low-poly art** — sample towers/enemies/maps are
  primitive geometry, not 3A assets.
- **Session event journal** — the in-session event list is
  unbounded within a match (the HUD view exposes the last 50);
  it is a session journal, not the audit chain — the M0 WAL is
  the audit record, and the journal's growth does not affect
  WAL/audit/settlement data. Capping with a pruned count (the
  racing 512 precedent) is the registered closure path.
- **Separation model boundary** — longitudinal queue separation
  with a bounded lateral render offset; no lateral re-routing
  around a blocked ally; stuck recovery ignores separation for
  a bounded window. Formation-grade movement is out of scope.

## Maturity registration recommendation

Register G8 as: single-player RTS/TD runtime **VERIFIED**
(software path), local autoBot **VERIFIED**, editor authoring
**VERIFIED**, player HUD + exported-player playthrough
**VERIFIED** (SwiftShader), networked/competitive **NOT
VERIFIED** (pending G13), GPU/real-device **NOT VERIFIED**;
slow/splash/advanced tower effects, formations, fog of war,
complex economies, air/naval **UNSUPPORTED**. TD-045 sub-items
(1)–(8) all OPEN. Awaiting bridge #43 adjudication; on PASS,
merge per the 2.3.0 pipeline and proceed to G6 (voxel
streaming).
