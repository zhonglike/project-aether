# G6 Report — Voxel Streaming (2.3.0 module 10)

Branch `g6-voxel-streaming` on baseline `33ed5a0` (G8 merged,
bridge #43 PASS WITH ACTIONS approved G6 start). Commits:
`e01b163` (U1 engine-core voxel core), `01c078a` (U2 `voxel.*`
M0 commands + runtime session + meshing), `98a7c9d` (U3
`@aether/voxel` package + dual samples), `e59df83` (U4 VOX E2E
suite + streaming baseline), `609e924` (U5 editor panel +
player HUD + browser E2E), U6 (this report, guide chapter 24,
manifest `voxel` registration, VOX-15 assertion tightening,
TD-007 baseline rerun, TD-046, state files). Not pushed, not
released; submitted for bridge #44 acceptance. Bridge #43's G6
conditions (chunk model/coordinates/seed rules and load/unload
lifecycle defined before implementation; streaming baseline
across radius tiers; TD-007 closed only on evidence; G13
competitive dependency not relaxed) are addressed item by item
below. The pre-coding plan is `docs/G6_PLAN.md`.

## Capability claim (maturity registered separately, per #29)

**VERIFIED (software path, local evidence) — single-player
voxel streaming runtime:** a data-driven voxel core — unbounded
16×16×16 chunk grid with mathematical-floor coordinates
(negatives exact), integer-noise seeded terrain generation
(byte-identical across Node processes and browser), canonical
palette-compressed chunk codec (encode→decode→encode
byte-identical), edited-chunk records bound to the world seed
by fingerprint + SHA-256 checksum with forged-record refusal
at scene load, observer-centered streaming with hysteresis
under load/mesh/resident budgets (budget exhaustion defers,
never destroys), face-culled greedy meshing with cross-chunk
neighbor lookup (streamed unit-face set equal to an independent
non-streamed reference, before and after border edits),
unload/reload byte-identity, save/unload concurrency +
SIGKILL WAL recovery, M0 authority (5 `voxel.*` commands),
M18/M28 exact restore, and integrity-hashed saves — played in
the exported player and authored in the editor through M0 only.

**VERIFIED (local autoBot):** the deterministic objective bot
settles both samples through the same session intent path a
player uses (Ember Isles settled step 320, mined 3 / placed 5;
Frost Hollow settled step 310, mined 3 / placed 3), with an
independent objective tracker reproducing the bot's result
verbatim and settlement exactly once.

**VERIFIED (editor authoring):** the VoxelPanel commits world
and block edits through M0 only — panel `setBlock` revision
1→2 at cell (2,8,2), illegal draft refused with revision
unchanged, database change with edited chunks refused
`VOX_WORLD_ACTIVE` verbatim, explicit reset save revision 2→3
(browser E2E). Authoring proves data validity; playability is
registered separately below.

**VERIFIED (player HUD + exported-player playthrough,
SwiftShader):** both samples settle in the exported player
under autoBot, with the HUD (position, streaming readout,
palette hotbar, objectives, target panel, latched settlement)
asserted live across 74 checks. Cross-runtime `worldHash` is
byte-identical between the browser runs and the Node runs for
both samples (Ember `90850c32…`, Frost `37772448…`), as are
settled step and mined/placed counts.

**NOT VERIFIED — networked/competitive voxel play.** Competitive
maturity requires G13-Core + G13-Detection + specialized attack
tests, none of which exist yet; competitive maturity must not
exceed G13 integration maturity. This module delivers the
prerequisites G13 will build on — M0 single authority,
deterministic seeded generation, exactly-once edit receipts,
forged-record refusal — and registers competitive capability
as NOT VERIFIED in the capability manifest, the guide (chapter
24), and this report (VOX-15 asserts the explicit
registration). M34 cooperative multiplayer passing its
regression does not make voxel competitive capability verified.
No competitive VERIFIED claim appears anywhere in this module's
artifacts.

**NOT VERIFIED:** GPU/real-device performance and runs (all
rendering evidence is SwiftShader software WebGL2 in headless
Chrome on a 1.5-core VM; the Ember frame baseline avg 5.98 ms
/ p95 10.4 ms at 195 resident chunks is a software-render
baseline, not a performance pass; Windows/Android real-device
runs of the exported player unverified). Streaming *timing*
samples on this VM are CONTAMINATED under the M26
load-contamination methodology (see the TD-007 section) — no
clean frame-time claim is made from them. Cross-runtime
byte-identical hashes were measured between Node and browser
SwiftShader for both samples; that measurement does not extend
to a claim of byte-identical determinism on other CPUs or
engine versions (unverified).

**Scale claim (bounded):** streaming holds 125 / 729 / 2197
resident chunks at radius 2 / 4 / 6 with derived memory
4.97 / 9.37 / 21.44 MiB (Node measurement, documented formula);
per-chunk mesh generation mean 4.4–13.4 ms across attempts
(pre-decoded inputs). All timing attempts are
CONTAMINATED-labelled (M26); functional invariants held on
every attempt. No frame-rate claim is made at any tier.

**UNSUPPORTED / not implemented (not claimed):** fluid
simulation (water is a static transparent block); light
propagation; redstone-like logic/circuits; block physics
(gravity/falling blocks); entities/mobs and combat;
inventory/crafting; observer block collision (fly controls
pass through blocks); texture repeat on merged quads (UVs
stretch — registered tradeoff); 3D brush editing (numeric
edits only); same-screen multiplayer. Sample art is
procedural, not 3A assets.

## What was built

### engine-core voxel core (`packages/engine-core/src/voxel.ts`, zero DOM/Three)

- **Database** (`VoxelWorldDatabase` on the scene `VoxelWorld`
  anchor): `seed` (uint32), `generatorVersion`, terrain
  parameters (`baseHeight`, `amplitude`, `seaLevel`,
  `biomeScale`), block definitions (`id`, `name`, `solid`,
  optional `transparent`, `color`; id 0 = air). Total
  validation with named refusals (`VOX_INVALID_DATABASE`,
  `VOX_DUPLICATE_ID`, …). Exactly one anchor per scene
  (`VOX_DUPLICATE_WORLD`).
- **Coordinates & codec:** `floorDiv`-based chunk addressing
  (`worldToChunk`/`chunkLocal`/`localIndex`), exact for
  negatives and large coordinates (`MAX_WORLD_COORD` /
  `MAX_CHUNK_COORD` bounds named-refused). Chunk records are
  palette-compressed (sorted local palette + LSB-first
  bit-packed indices; bits derived from palette size) with
  canonical encoding; `seedFingerprint` + SHA-256 `checksum`
  bind each record to its world. `validateChunkRecord` /
  `validateVoxelWorld` deep-check coordinates, palette
  membership, payload length, checksum, fingerprint, and
  version on every load — forged records fail closed
  (`VOX_CHECKSUM_MISMATCH`, `VOX_SEED_MISMATCH`,
  `VOX_VERSION_UNSUPPORTED`, `VOX_BLOCK_NOT_IN_PALETTE`,
  `VOX_PAYLOAD_LENGTH`, `VOX_MALFORMED_PAYLOAD`).
- **Generation:** integer hash-based value noise with
  fixed-point interpolation (`generateBlockAt` /
  `generateChunk` / `voxelTerrainHeightAt`) — a pure function
  of (seed, generatorVersion, terrain params, x, y, z). No
  floating-point path exists in generation, so Node and
  browser payloads are byte-identical by construction (and
  measured equal, VOX-02/VOX-16).
- **World operations:** `createVoxelWorld`,
  `setVoxelWorldDatabase` (seed/generator change with edited
  chunks → `VOX_WORLD_ACTIVE` unless explicit reset),
  `getChunkBlocks`/`getBlock`/`getNeighborBlock` (seed-derived
  for unedited chunks), `setBlockInWorld` / `applyBlockEdits`
  (atomic batch, `VOX_DUPLICATE_COORDINATE`),
  `applyVoxelSessionStep` (per-intent validation with
  exactly-once `appliedEdits` receipts and `lastSessionStep`
  clock), `clearChunkEdits`, `worldHash`, `planStreaming` /
  `desiredChunkKeys` (radius + hysteresis, nearest-first,
  budget-capped), `meshStaleChunkKeys` (border edits stale the
  chunk and affected neighbors), `voxelAnchorOfScene`.

### M0 commands (5 `voxel.*`)

`voxel.setWorld` (`scene.admin`; creates the anchor on first
use; deep-validates the database; `VOX_WORLD_ACTIVE` guard),
`voxel.setBlock`, `voxel.setBlocks` (atomic batch),
`voxel.clearChunkEdits`, `voxel.sessionStep` (per-step
mine/place intent batch with exactly-once edit receipts;
rejections recorded per intent). All `scene.edit` except
`setWorld`; idempotent by `commandId`; rejections leave the
state hash unchanged and name the reason. Scene load
deep-validates the world (serialize layer), so forged chunk
records are refused before any session starts.

### Runtime (`VoxelSession` in `@aether/runtime`)

Fixed 1/60 steps over an in-process M0 executor (the scene's
`VoxelWorld` anchor). Per step: look/move the observer (fly
controls, sprint/jump; no block collision), collect mine/place
intents from input (DDA raycast, reach 8, water pass-through),
run the streaming plan (load nearest-first within
`loadPerStep`, unload beyond radius+hysteresis), commit the
intent batch as one `voxel.sessionStep`, then mesh stale/new
chunks within `meshBudgetMsPerStep`. Budget exhaustion defers
loads and slices meshing; resident data and edited records are
never evicted to make room. Core rejections are recorded,
never swallowed. `snapshot()`/`restore()` carry the
authoritative state hash + observer + counters; restore
re-derives residency from seed + edited records and reproduces
the same `worldHash`. `GameRuntime` recognizes `VoxelWorld`
scenes, drives the session, judges objectives from
`settings.voxelSample.objectives`, runs
`settings.autoBot='voxel'`, embeds the voxel save slice in
game saves, and render-syncs chunk meshes + HUD view.

### Meshing (`voxel-mesh.ts` + renderer `voxel-renderer.ts`)

Face-culled meshing (`meshChunkBlocks`) with sampler-based
cross-chunk neighbor lookup; greedy rectangle merging per face
plane; per-block UVs into a procedural atlas (UVs span the
tile — stretch, not repeat). `expandUnitFaces` expands merged
quads back to unit faces for the border-seamlessness proof
against an independent reference. Mesh arrays are plain JS
number arrays (positions/normals/uvs/indices + quad records);
the renderer uploads them as Three geometry per chunk.

### `@aether/voxel` (new package)

- **Objectives** (`VoxelObjectiveTracker`): `mine` / `place` /
  `reach` definitions validated against the world database;
  incremental event+observer feeding; exactly-once settlement;
  `validateVoxelObjectiveState` recomputes counted edits
  against the `appliedEdits` ledger (forged objective states
  refused).
- **HUD view model** (`buildVoxelHudView`): position, streaming
  stats, palette hotbar, objective progress, target panel —
  built from a structural view interface (no runtime import
  cycle).
- **Save slice** (format 1): SHA-256 integrity over the
  canonical payload; named `VOXEL_SAVE_*` refusals; forged
  slices rejected by deep validation.
- **autoBot** (`runVoxelObjectiveBot`): deterministic
  navigation to target blocks, mine/place through the player
  intent path, named failure recording (`VOXEL_BOT_*`).

### Player

Voxel HUD renders only `buildVoxelHudView` output: position
readout, streaming readout (resident/loading/meshing/meshed/
edited/faces), palette hotbar, objectives with progress,
target panel, and a latched settlement screen (exactly one
element, hash/settledStep stable after settling). Player
operations go through the runtime M0 command interface.

### Editor

VoxelPanel: world database display (seed, generator version,
terrain params, palette with colors), chunk statistics, draft
database editing gated by core validation, `voxel.setWorld`
commits, numeric `voxel.setBlock` edits; core rejections shown
verbatim (illegal draft and `VOX_WORLD_ACTIVE` refusals leave
the revision unchanged; explicit reset commits).

### Samples

- **Ember Isles** (`samples/g6-voxel/play`): archipelago
  (high sea level); blocks grass/sand/stone/wood/leaves/glass/
  ember crystal; objectives mine 3 ember crystals + place 5
  blocks + reach beacon. autoBot: settled step 320 (327 bot
  steps), mined 3, placed 5, 4 edited chunks, `worldHash`
  `90850c32…`.
- **Frost Hollow** (`samples/g6-voxel/reuse`): canyon/valley
  (different seed/amplitude, low sea level); blocks snow/ice/
  basalt/pine/quartz; zero shared block/entity/objective ids.
  Objectives mine 3 quartz + place 3 blocks + reach beacon.
  autoBot: settled step 310 (318 steps), mined 3, placed 3, 3
  edited chunks, `worldHash` `37772448…`.
- Both M0-authored via `tools/build-g6-sample.mts`, procedural
  atlas with SHA-256 manifest.

## Verification evidence

All runs 2026-12-08 in `~/workspace/aether-g6`,
`TMPDIR=~/workspace/aether-g6/.tmp`, serial, timeouts on every
wait.

| Check | Command | Result |
| --- | --- | --- |
| engine-core voxel suites | `vitest run test/voxel.test.ts test/voxel-commands.test.ts` in `packages/engine-core` | 71/71 PASS |
| @aether/voxel suite | `pnpm test` in `packages/voxel` | 21/21 PASS |
| runtime voxel suites | `vitest run` voxel mesh/objectives/session in `packages/runtime` | 31/31 PASS (incl. VOX_DUPLICATE_WORLD regression) |
| G6 E2E (VOX-01…15) | `tsx tests/e2e-g6-voxel.mts` | ALL PASS, 0 failures (`docs/evidence/g6/e2e-g6-voxel.json`); U4 run3: 715 assertions; U6 rerun (tightened VOX-15 explicit-registration assertions, VOX-14 append-only with `G6_VOX14_ATTEMPTS=1`): 668 checks, 0 failures, exit 0 |
| G6 browser E2E (VOX-16) | `tsx tests/e2e-g6-browser.mts` | PASS, 74 checks, 0 failures (`docs/evidence/g6/e2e-g6-browser.json`, screenshots `g6-01…06`) |
| Streaming baseline (VOX-14) | in E2E + `tsx tests/g6-baseline-rerun.mts` (U6) | functional invariants PASS on every attempt; timing classification per TD-007 section (`docs/evidence/g6/perf-baseline.json`, all attempts retained) |
| Capability manifest | `tsx tools/generate-capability-manifest.mts` + `--check` | 111 commands / 34 components, `voxel` section + 6 verification areas; check clean |
| MCP catalog (AI-12) | `tsx tools/generate-mcp-tools.mts` + `--check`; mcp-server tests | catalog regenerated to 111 commands; protocol count assertion now reads the manifest dynamically (see failure records); mcp-server suite PASS |
| Guide verification | `tsx tools/verify-agent-guide.mts` | OK (chapter 24 included) |
| Typechecks | engine-core, voxel, runtime, editor, player | clean |
| VOX-17 regressions | `tests/e2e-g*.mts`, `tests/e2e-m34-multiplayer.mts`, `tests/e2e-vn-galgame.mts` | g1/g2/g3/g4/g5/g8/m34 PASS; vn PASS after player build (first-run failure was missing player dist in this worktree, not a VN defect — see failure records) |

Browser playthrough outcomes: Ember Isles — settled in the
exported player, browser `worldHash` `90850c32…` = Node
(byte-identical), settledStep 320, mined 3 / placed 5, HUD
position/streaming/palette/objectives asserted live, settlement
latched. Frost Hollow — settled, `worldHash` `37772448…` =
Node, settledStep 310, mined 3 / placed 3. Editor — panel
setBlock committed via M0 (revision 1→2, cell (2,8,2), chunk
`0,0,0`), illegal draft refused (revision stays 2), database
change refused `VOX_WORLD_ACTIVE` (revision stays 2), reset
save commits (revision 3, seed 20261209).

Key hashes (from `docs/evidence/g6/e2e-g6-voxel.json`):
VOX-02 chunk hashes `0,0,0` `a2265a00…`, `-100,0,100`
`3e0dd752…` (dual-process identical; other seed differs on
1354 sampled cells); VOX-05 worldHash `b15e4538…` after
unload/reload; VOX-07 SIGKILL recovery stateHash `23018f18…` /
worldHash `0eb6bd0c…` with chunk checksums verbatim; VOX-11
M18 snapshot hash `78d0f1b7…`; VOX-12 M28 cut `13ae9e63…`;
VOX-13 Ember `90850c32…` / Frost `37772448…` (rerun identical).

Evidence provenance: `e2e-g6-voxel.json` is written by
`tests/e2e-g6-voxel.mts` on each run (U6 run recorded, VOX-15
tightened to assert the explicit registration).
`perf-baseline.json` is written by VOX-14 and appended to by
`tests/g6-baseline-rerun.mts` (U6; U4 attempts never removed).
`e2e-g6-browser.json` + screenshots come from the U5 passing
browser run; U6 changed only manifest/guide/test-assertion
surface (samples and runtime unchanged), so the browser
evidence remains valid and was not re-run.

## Bridge #43 G6 requirements, item by item

1. **Chunk model / coordinates / seed rules / lifecycle
   defined before implementation.** `docs/G6_PLAN.md` (written
   pre-coding per #43) §§1–3; implemented verbatim (VOX-01/02/03
   evidence below).
2. **M0 single authority — no second authoritative state.**
   All voxel writes travel through 5 `voxel.*` M0 commands;
   the `VoxelWorld` component (parameters + edited records) is
   the only authority; session caches are derived. Evidence:
   VOX-10 (cache tamper detected `VOX_HASH_MISMATCH` on next
   commit, executor authority untouched, input-log replay
   equality), VOX-09 (duplicate-authority scene refused
   `VOX_DUPLICATE_WORLD` by session construction), editor/
   browser M0 revision evidence (VOX-16).
3. **Border seamlessness by data, not screenshots.** VOX-04:
   streamed unit-face set equals the independent non-streamed
   reference at 2304 faces baseline and after border place
   (2308), twin place (2310), twin mine (2308), glass border
   (2316); border edits stale both neighboring chunks
   (`meshStaleChunkKeys` asserted); per-chunk mesh hashes equal
   reference meshes.
4. **Unload/reload + budget exhaustion preserve data.**
   VOX-05: edited chunks byte-identical after unload/reload
   (worldHash `b15e4538…`), unedited chunks regenerate
   identical and gain no edited record. VOX-06: near-zero
   budgets — resident data and edited records intact, edits
   still commit (starved meshed 0, capped resident 5, no data
   loss).
5. **Save/unload concurrency + interruption safety.** VOX-07:
   SIGKILL (process-group kill + store-quiescence assertion)
   recovers the exact pre-kill stateHash/worldHash and chunk
   checksums; prefix-atomicity variant (k=6) consistent.
   VOX-11/12: M18 `restoreVersion` and M28 restore-new
   reproduce edited chunks byte-identically.
6. **Mismatch/forgery refusal, zero state change.** VOX-08:
   seed/generator change with edited chunks →
   `VOX_WORLD_ACTIVE` verbatim; version-99 record →
   `VOX_VERSION_UNSUPPORTED`; seed-fingerprint mismatch →
   `VOX_SEED_MISMATCH`; coordinate overflow named-refused —
   scene+world hash unchanged in every case. VOX-09: checksum
   tamper, out-of-world palette id 999, truncated payload all
   refused at scene load by name.
7. **Determinism incl. cross-runtime.** VOX-02: dual-instance
   + dual-process chunk hashes identical; different seed
   differs (1354 cells); pure-sky chunk asserted all-air and
   seed-independent (not counted as seed evidence). VOX-13:
   dual-dataset playthroughs + reruns verbatim identical
   (hash/settledStep/mined/placed/countedEdits). VOX-14:
   dual-run residency/mesh/worldHash identical at every tier.
   VOX-16: Node↔browser `worldHash` byte-identical both
   samples.
8. **Streaming baseline + TD-007 evidence honesty.** VOX-14
   tiers 2/4/6 with M26 contamination classification, all
   attempts retained; TD-007 section below. Competitive
   boundary: VOX-15 (manifest `voxel` section + 6 areas;
   competitive + GPU NOT VERIFIED; regex guard; guide ch.24
   same wording).

### G6 hard failures (specialized, per G6_PLAN §8/§10)

- **Chunk border seams / cross-chunk inconsistency** — none:
  VOX-04 (item 3).
- **Unload loses edits / unedited chunk diverges** — none:
  VOX-05 (item 4).
- **Budget exhaustion corrupts or evicts authoritative data**
  — none: VOX-06 (item 4).
- **Save/unload race or SIGKILL loses confirmed edits** —
  none: VOX-07 (item 5).
- **Seed/version/coordinate mismatch silently loaded; forged
  chunk accepted** — none: VOX-08/09 (item 6).
- **Duplicate authority / cache becomes authority** — none:
  VOX-09/10 (item 2).
- **Competitive maturity claimed before G13** — none: VOX-15
  (item 8).

### HF-01…10

- **HF-01 (authority bypass / second write path):** none —
  session writes only via M0 commands; editor/player go
  through the same command interface (VOX-10, VOX-16 revision
  evidence).
- **HF-02 (silent data corruption):** none — every refusal is
  named with scene+world hash unchanged (VOX-08/09).
- **HF-03 (restart/restore inconsistency):** none — VOX-05/07
  byte-identity, VOX-11/12 M18/M28 exact restore.
- **HF-04 (idempotency violation):** none — commandId
  idempotency + `appliedEdits` exactly-once receipts (VOX-07
  appliedEdits {kill-e1:1, kill-e2:1}, VOX-13 countedEdits).
- **HF-05 (determinism break):** none — VOX-02/13/14 dual-run
  and VOX-16 cross-runtime byte-identical.
- **HF-06 (forged/tampered state accepted):** none — VOX-09
  record forgeries and save-slice forgeries refused; VOX-10
  cache tamper detected.
- **HF-07 (illegal input crashes or corrupts):** none —
  VOX-08 named refusals; database deep validation refuses
  malformed definitions by name.
- **HF-08 (regression in prior modules):** none — VOX-17:
  g1/g2/g3/g4/g5/g8/m34/vn all PASS (vn first-run failure was
  a missing player dist in this worktree; rebuilt and PASS,
  assertions unchanged).
- **HF-09 (capability overclaim):** none — competitive/GPU
  NOT VERIFIED in manifest + guide + report (VOX-15);
  streaming timing labelled CONTAMINATED with no clean
  frame-time claim (VOX-14/TD-007 section).
- **HF-10 (evidence fabrication / hidden failures):** none —
  failure records below kept in full (U4 run 1: 16 failed
  assertions; run 2 VM-restart interruption; run 3 green);
  evidence JSON written by the test scripts themselves;
  contaminated baseline attempts retained, never dropped.

## Special tests VOX-01…17

| Test | Coverage | Result |
| --- | --- | --- |
| VOX-01 | Coordinate round-trips incl. negatives (8883 small + 8000 large samples) | PASS |
| VOX-02 | Seed determinism: dual-instance + dual-process byte-identical; other seed differs (1354 cells); sky chunk seed-independent asserted separately | PASS |
| VOX-03 | Codec round-trips byte-identical at bit-width boundaries (palette [0,1,2,3,4,5,7], 3 bits) | PASS |
| VOX-04 | Border edits: stale-neighbor sets exact; streamed unit-face set == independent reference (2304→2308→2310→2308→2316) | PASS |
| VOX-05 | Unload/reload: edited chunks byte-identical; unedited regenerates identical, no edited record created | PASS |
| VOX-06 | Budget exhaustion (near-zero budgets): resident data + edited records intact, edits still commit | PASS |
| VOX-07 | Save/unload concurrency + SIGKILL WAL recovery byte-identical (process-group kill, quiescence asserted) | PASS |
| VOX-08 | Seed/version/coordinate mismatch named rejections, zero state change | PASS |
| VOX-09 | Forged chunks (checksum/palette/payload tamper) refused at load; duplicate authority refused | PASS |
| VOX-10 | Single authority: cache tamper detected, executor authority untouched, replay equality | PASS |
| VOX-11 | M18 restoreVersion exact (hash `78d0f1b7…`) | PASS |
| VOX-12 | M28 restore-new exact (cut `13ae9e63…`) | PASS |
| VOX-13 | Dual-dataset objective playthroughs + reruns verbatim; independent tracker equality; exactly-once settlement | PASS |
| VOX-14 | Streaming baseline tiers 2/4/6 (residency, mesh distribution, step avg/p95, memory; M26 classification; dual-run determinism) | PASS (functional); timing CONTAMINATED — see TD-007 section |
| VOX-15 | Competitive NOT VERIFIED registration (manifest voxel section + areas, guide ch.24, plan; regex guard) | PASS |
| VOX-16 | Browser: dual samples settle in exported player, hash-identical to Node; editor M0 evidence; SwiftShader baseline | PASS |
| VOX-17 | Regressions g1–g5/g8/m34/vn + unit suites | PASS |

## TD-007 closure evidence

TD-007 (terrain fully resident in memory; streaming
load/unload unimplemented) closes, per G6_PLAN §10, only with:
streaming baseline across radius tiers (chunk counts, mesh
time distribution, frame avg/p95, memory), data-integrity
evidence (VOX-05/06/07), and explicit SwiftShader/GPU
NOT VERIFIED labelling. U6 reran the VOX-14 baseline
(`tests/g6-baseline-rerun.mts`, `measureTier` verbatim from
the E2E; attempts appended to `perf-baseline.json`, U4
attempts retained) to seek at least one VALID timed sample
under the M26 classification (availability ≥ 0.70, worst span
≥ 0.60, mean external ≤ 0.40, free ≥ 256 MiB, pause frames
≤ 0.5%).

**Result: no VALID sample. TD-007 stays OPEN; the gap is
narrowed to timed evidence only.** Final baseline: 32
append-only attempts (radius 2: 11 = 8 full-cost + 3
budget-sliced; radius 4: 11 = 7 + 4; radius 6: 10 = 7 + 3),
every attempt CONTAMINATED under the unchanged M26
thresholds. No attempt was deleted; U4 attempts, U6 reruns
(including the budget-sliced profile at session-default
budgets `meshBudgetMsPerStep` 8 / `loadPerStep` 16), and the
U6 E2E validation run are all retained with per-attempt
classification reasons in `docs/evidence/g6/perf-baseline.json`.

| Tier | Desired chunks | Attempts | Availability (floor 0.70) | Mean external (ceiling 40%) | Pause frames (budget 0.5%) | Mesh mean (ms) | Mesh p95 (ms) | Step p95 (ms) | Derived memory |
|---|---|---|---|---|---|---|---|---|---|
| r2 | 125 | 11 | 0.18–0.33 | 42.2–62.5% | 3.75–30.0% | 4.43–14.90 | 4.37–75.97 | 2.7–73.6 | 4.97 MiB |
| r4 | 729 | 11 | 0.22–0.35 | 42.4–57.2% | 3.75–12.08% | 4.37–8.81 | 6.69–64.07 | 3.9–497.4 | 9.37 MiB |
| r6 | 2197 | 10 | 0.23–0.37 | 41.7–45.6% | 1.67–19.17% | 4.37–9.16 | 7.28–63.90 | 62.9–483.2 | 21.44 MiB |

Functional invariants passed in every full-cost attempt
(residency exact, streamed meshes == reference, dual-run
determinism). The budget-sliced profile produced 5 loose
step-bound failures (r4 a8–a10 step p95 349.52/408.67/
412.20 ms, r6 a7/a8 383.87/483.18 ms against the 250 ms
VOX-14 bound; r6 a9 225.69 ms passed) — recorded as
failures, assertions not weakened: at `loadPerStep` 16 the
generation cost lands on every drift step, so under
contention the default budget's step time is heavy at
radius 4/6. No data-integrity assertion failed in any
attempt.

Structural analysis (why VALID is unreachable in this VM
class, recorded in `docs/evidence/g6/failures.md` U6
addendum): (1) availability is own-CPU/wall over a measured
span that includes asynchronous yields (`stepOnce` awaits,
`setImmediate`), so it sits at 0.18–0.37 even at low load —
the M26 calibration's 0.83–0.88 came from a busy-loop frame
collector, a different measurement premise; (2) full-cost
boundary steps mesh a whole incoming slab (25–169 chunks)
in one step, so pause frames (> max(10×p50, 5 ms))
structurally reach 1.67–30.0%; (3) real external load
coexisted throughout (41.7–62.5%). Any one of the three
fails the M26 gates; all three held for every attempt,
including a sliced-profile run interrupted by a VM restart
(2026-12-08 ~04:02 CST, SIGTERM mid-attempt; persisted
attempts intact, rerun resumed with numbering continued).

**Conclusion (per G6_PLAN §10 and the no-VALID-no-closure
rule): TD-007 is NOT closed by G6.** Streaming is
implemented and functionally verified (residency exact at
125/729/2197, unload/reload byte-identity, budget
exhaustion preserves data, SIGKILL recovery, M18/M28 exact
restore); what remains open is the timed-evidence item.
Closure path (TD-046(3)): rerun the same append-only
baseline under quiet load or on the owner's PC until at
least one tier classifies VALID under the unchanged M26
thresholds, all attempts retained; the sliced-profile step
bound must also pass at the radius it is claimed for.
TD-007's register row is updated to exactly this state
(OPEN — streaming implemented + functionally verified;
VALID timed sample missing). TD-026 stays OPEN untouched.

Data-integrity evidence (independent of timing
classification): VOX-05 unload/reload byte-identity, VOX-06
budget-exhaustion preservation, VOX-07 SIGKILL recovery — all
PASS. GPU labelling: explicit in the baseline file
(`rendering: none (Node simulation only); GPU/real-device
performance NOT VERIFIED`), the browser evidence
(`local-real (SwiftShader headless Chrome; GPU NOT
VERIFIED)`), the manifest, guide ch.24, and this report.

## Failure records (kept, not hidden)

1. **U1 (core): no failure record.** Core + 910-line unit
   suite landed green; the suite is part of the 71/71
   engine-core voxel count re-verified at U4/U6. No U1 failure
   entries exist in-repo to retain.
2. **U2 (commands/session): mcp-server baseline failures
   (pre-existing, fixed at U6).** U2 recorded two mcp-server
   test failures caused by stale constants, not by voxel code:
   `protocol.test` hardcoded 87 manifest commands (the
   manifest had grown past 87 in G5/G8), and the AI-12 test
   pinned `MCP_CATALOG_MANIFEST_SHA256` to a pre-G6 manifest
   hash. U6 fix: the protocol test now reads the command count
   from the manifest on disk (same source the tool serves;
   the assertion still proves the tool returns real manifest
   data, and AI-12 still pins catalog↔manifest hash equality),
   and the MCP catalog was regenerated by
   `tools/generate-mcp-tools.mts` (111 commands). No assertion
   was weakened: the count check still fails on any real
   drift between tool output and manifest.
3. **U3 (package/samples): no failure record.** Package +
   dual samples landed with the 21/21 suite green; U3's
   commit message records the delivered scope. No U3 failure
   entries exist in-repo to retain.
4. **U4 (E2E): three runs, all retained**
   (`docs/evidence/g6/failures.md`). Run 1: 10/15 sections
   green, 16 failed assertions in 5 sections — five test bugs
   (sky-chunk seed sampling, stale-key expectation missing the
   −z neighbor, reference region excluding cz=1, edited chunk
   mistaken for the unedited witness, tracker fed
   non-incrementally) and **one real product defect**:
   `VoxelSession` construction rethrew `VOX_DUPLICATE_WORLD`
   as a bare `Error`, losing the named code — fixed minimally
   in `voxel-session.ts` with a regression test (runtime voxel
   31/31). Run 2: VM restart SIGTERM mid-VOX-14 (632
   assertions passed, 1 failure): VOX-07's `child.kill` killed
   only the tsx shell shim, leaving the real WAL writer as an
   orphan whose writes correctly tripped `SceneStore`'s
   `WAL_EXTERNAL_CHANGE` fail-closed guard — harness fixed to
   process-group SIGKILL + store-quiescence assertion (the
   product behavior was correct; the kill now matches the
   test's claim). Run 3: **ALL PASS**, 715 assertions.
   VOX-14 methodology was corrected between runs 1–2 (mesh
   timing now measures `meshChunkBlocks` over pre-decoded
   blocks with a decode counter, matching the session's real
   inputs; run 1's `buildChunkMesh` timing inflated per-chunk
   cost ~7×) — recorded as a measurement-object correction,
   not a threshold change; all run-1 numbers remain in
   failures.md. VOX-17: vn-galgame first run failed on a
   missing player dist in this worktree (precondition, not a
   VN defect); after `pnpm --filter @aether/player build` it
   passes with assertions unchanged.
5. **U5 (browser): clean pass.** 74 checks, 0 failures;
   screenshots `g6-01…06` inspected. No U5 failure entries
   exist in-repo to retain.
6. **U6:** VOX-15 was tightened to assert the explicit
   manifest registration (mirroring RTS-17). The
   competitive-claim regex guard (strip literal
   `NOT VERIFIED`, then scan for `competitive|networked …
   VERIFIED`) was kept unchanged; new manifest prose follows
   the G8 wording pattern (competitive described as "pending
   G13" without a VERIFIED token in guard range) rather than
   weakening the guard. Baseline rerun attempts and their
   classifications are retained in `perf-baseline.json`
   (append-only; see TD-007 section).

## Residuals (TD-046)

- **Competitive NOT VERIFIED** pending G13-Core +
  G13-Detection + specialized attack tests. M0 single
  authority, deterministic generation, exactly-once edit
  receipts, and forged-record refusal are the delivered
  prerequisites; competitive maturity must not exceed G13
  integration maturity.
- **GPU/real-device NOT VERIFIED** — SwiftShader baselines
  only (Ember frame avg 5.98 ms / p95 10.4 ms at 195 resident
  chunks; Node streaming timing CONTAMINATED-labelled).
  Owner-PC run still owed, as for G1–G5/G8.
- **Streaming timing evidence gap** — see the TD-007 section:
  no clean (VALID) frame-time sample exists on this VM class
  yet; closure path is a quiet-load or owner-PC baseline
  rerun.
- **UV stretch on merged quads** — greedy merging stretches
  the atlas tile over merged rectangles instead of repeating
  per block (vertex-count tradeoff). Per-block repeat needs
  either unmerged faces or shader-side tiling.
- **`appliedEdits` ledger growth** — one receipt per applied
  session edit is retained for the life of the world (the
  exactly-once + objective-recompute authority). Long-lived
  worlds grow the ledger linearly with edits; compaction
  (snapshot-anchored receipt pruning that preserves
  exactly-once semantics across restore) is future work. The
  ledger is authoritative state, not a diagnostic log — it
  must never be pruned silently.
- **Observer fly movement has no block collision** — the
  observer passes through blocks; mine/place targeting is
  raycast-correct, but there is no gravity/collision player
  controller in this version.
- **Mesh arrays are JS number arrays** — positions/normals/
  uvs/indices are plain arrays converted at upload; typed
  arrays + buffer reuse would cut GC pressure at radius 6+.
  Derived-memory figures exclude JS object overhead (formula
  recorded in the baseline).
- **Cross-build byte determinism** — generation is
  integer-only by construction and Node↔browser equality is
  measured on both samples; byte-identical determinism on
  other CPUs/engine versions is not claimed.
- **UNSUPPORTED systems** — fluids, light propagation,
  redstone-like logic, block physics, entities/combat,
  inventory/crafting (see capability claim).
- **Procedural art** — sample terrain/atlas are procedural,
  not 3A assets.

## Maturity registration recommendation

Register G6 as: single-player voxel streaming runtime
**VERIFIED** (software path), local autoBot **VERIFIED**,
editor authoring **VERIFIED**, player HUD + exported-player
playthrough **VERIFIED** (SwiftShader), networked/competitive
**NOT VERIFIED** (pending G13), GPU/real-device **NOT
VERIFIED**; fluids, light propagation, redstone-like logic,
block physics, entities/combat, inventory/crafting, observer
collision **UNSUPPORTED**. TD-046 sub-items all OPEN; TD-007
per the evidence section above. Awaiting bridge #44
adjudication; on PASS, merge per the 2.3.0 pipeline and
proceed to G13 (anti-cheat).
