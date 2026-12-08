# 24 · Voxel Streaming Games (Seeded Chunks, Budgeted Streaming, Mine/Place)

Aether makes complete single-player voxel sandbox games: an
unbounded block world partitioned into 16×16×16 chunks, terrain
generated deterministically from a world seed, chunks streamed
in and out around the observer under explicit load/mesh/memory
budgets, face-culled greedy meshing with cross-chunk neighbor
lookup, and mine/place gameplay whose every authoritative change
travels through M0 `voxel.*` commands. The single authority is
the `VoxelWorld` component: world parameters (seed, generator
version, terrain parameters, block palette) plus the registry of
*edited* chunk records. Unedited chunks are never stored — they
are re-derived from the seed on load, byte-identically, in Node
and in the browser. Runtime caches (decoded blocks, meshes) are
derived and disposable; they can never become a second
authority. Networked/competitive play is **not** part of this
module's verified scope (see Verified scope & boundaries).

## Core model (binding)

- **Chunks.** The world is an unbounded integer voxel grid
  partitioned into cubic chunks of 16×16×16 blocks
  (`CHUNK_SIZE = 16`, `CHUNK_VOLUME = 4096`). A chunk is
  addressed by integer chunk coordinates `(cx, cy, cz)`; its key
  is the string `"cx,cy,cz"`. Block ids are small integers from
  the world database's block palette (`0` = air).
- **Coordinates.** World block coordinate `(x, y, z)` (integers,
  may be negative, bounded by `MAX_WORLD_COORD`). Chunk
  coordinate uses mathematical floor division:
  `cx = floorDiv(x, 16)` (so `x = -1` → `cx = -1`, local 15);
  local coordinate `lx = x - cx*16` ∈ [0, 15]. Same for y, z.
  Round-trip world → chunk+local → world is exact for all
  integers in safe range (`worldToChunk`, `chunkLocal`,
  `localIndex`).
- **Chunk records.** An edited chunk is stored as a
  palette-compressed record
  `{ cx, cy, cz, seedFingerprint, version, checksum, palette, data }`:
  a local palette (distinct block ids present, sorted ascending)
  plus a bit-packed index array (bits per index derived from
  palette size, packed LSB-first). Encoding is canonical:
  encode → decode → encode is byte-identical. `version` is the
  chunk format version (1). `checksum` is SHA-256 over the
  canonical encoding of
  `(cx, cy, cz, seedFingerprint, version, palette, data)`;
  `seedFingerprint` binds the record to the world seed +
  generator version that produced its base terrain. A fully
  edited 16³ chunk packs to ≤ ~2KB; registry growth is bounded
  by edited chunks only.
- **World database.** `VoxelWorldDatabase`: `seed` (uint32),
  `generatorVersion` (int), terrain parameters (`baseHeight`,
  `amplitude`, `seaLevel`, `biomeScale`), and `blocks` (block
  definitions: `id`, `name`, `solid`, optional `transparent`,
  `color`). Validation is total — duplicate ids, out-of-range
  parameters, and malformed definitions are refused by name
  (`VOX_INVALID_DATABASE`, `VOX_DUPLICATE_ID`) before anything
  is stored. Exactly one `VoxelWorld` anchor per scene; a
  second anchor is refused (`VOX_DUPLICATE_WORLD`).
- **Deterministic generation.** The block at `(x, y, z)` is a
  pure function of `(seed, generatorVersion, terrain params,
  x, y, z)` using integer hash-based value noise (integer
  arithmetic and fixed-point interpolation only — no
  floating-point nondeterminism across runtimes). Same seed +
  same coordinates + same version ⇒ byte-identical chunk
  payload in Node and browser (verified: cross-runtime
  `worldHash` equality on both samples). A different seed
  produces different terrain on every terrain-intersecting
  chunk; pure-sky chunks are all air under any seed (correct,
  and asserted as such rather than counted as seed evidence).
- **Mismatch refusal.** A chunk record whose `seedFingerprint`
  does not match the current world parameters, or whose
  `version` is unsupported, is rejected at load/validation with
  a named error (`VOX_SEED_MISMATCH` / `VOX_VERSION_UNSUPPORTED`)
  — never silently loaded. Changing seed or generator version
  while edited chunks exist is rejected (`VOX_WORLD_ACTIVE`)
  unless the world is reset through the explicit reset path.
  Scene load deep-validates every edited record (coordinates in
  range, palette ids within the world palette, payload length
  exact, checksum matches, fingerprint matches, version
  supported); forged records fail the load closed.

## Commands (M0)

All authoritative voxel changes are commands; rejected commands
leave the state hash unchanged and name the reason (named `VOX_ERR`
error codes). Commands are idempotent by `commandId`.

| Command | Capability | Params | Notes |
| --- | --- | --- | --- |
| `voxel.setWorld` | `scene.admin` | `database` (+ explicit reset flag) | Creates/replaces the world database on the `VoxelWorld` anchor (created on first use). Deep-validates the database. Rejected `VOX_WORLD_ACTIVE` while edited chunks exist unless reset explicitly clears edited records. |
| `voxel.setBlock` | `scene.edit` | `x`, `y`, `z`, `block` | Sets one block at world coordinates: materializes the chunk from seed if unedited, applies the edit, re-encodes, updates checksum, stores the edited record. Out-of-palette block → `VOX_BLOCK_NOT_IN_PALETTE`, zero state change. |
| `voxel.setBlocks` | `scene.edit` | `edits` (list of `{x,y,z,block}`) | Atomic batch: all-or-nothing. Duplicate coordinates in one batch → `VOX_DUPLICATE_COORDINATE`. |
| `voxel.clearChunkEdits` | `scene.edit` | `cx`, `cy`, `cz` | Drops an edited record, reverting the chunk to seed generation (explicit, auditable). |
| `voxel.sessionStep` | `scene.edit` | `step`, `edits` (mine/place intents with `editId`s) | The session's per-step batch commit: intents are validated and applied by the core; each `editId` receipts exactly once in the world's `appliedEdits` ledger; rejections are recorded per intent, never swallowed. A batch receipts the step clock (`lastSessionStep`) even when every intent is rejected. |

Edits commit through M0 (WAL append → fsync → apply → ACK)
before the session acknowledges them, so unloading a chunk can
never lose a confirmed edit, and SIGKILL at any point recovers
to the last committed revision.

## Streaming session & budgets

A scene with a `VoxelWorld` anchor runs a `VoxelSession` in
`GameRuntime`. Simulation runs in fixed 1/60 steps
(`stepOnce`). Per chunk, the runtime lifecycle is
`absent → loading → resident → unloading → absent`; resident
chunks may be mesh-stale (an edit committed, mesh not yet
rebuilt) — data is never uncommitted, only meshes lag.

- **Load/unload.** Chunks within `loadRadius` of the observer
  chunk (Chebyshev distance, full Y column range) are scheduled
  nearest-first; chunks beyond `loadRadius + hysteresis` unload.
  Hysteresis prevents boundary thrash. Unloading discards only
  derived data (decoded blocks, mesh); authoritative edited
  records are untouched.
- **Budgets** (session options, defaults in parentheses):
  `loadRadius` (2), `hysteresis` (1), `maxResidentChunks` (512,
  derived-data cap), `loadPerStep` (16, max chunk loads started
  per step), `meshBudgetMsPerStep` (8, meshing slice per fixed
  step). Meshing is sliced nearest-first across steps.
- **Budget exhaustion: defer, never destroy.** If budgets are
  exhausted, loads defer and meshing slices thinner; existing
  resident chunk data and edited records are never evicted or
  corrupted to make room, and edits still commit. Memory
  pressure evicts derived meshes of far chunks first, never
  authoritative records. This is fault-injected in the E2E
  (near-zero budgets: all previously resident data intact,
  edits still commit).
- **Save/unload concurrency.** The save path snapshots
  committed authoritative state; unload during save cannot
  mutate the snapshot. M18 `scene.restoreVersion` and M28
  restore-new reproduce edited chunks byte-identically (hash-
  verified in the E2E), as does WAL reopen after SIGKILL.
- **Movement & interaction.** The observer flies (look +
  move, sprint, jump-up; speed 7 blocks/s, sprint 14) — there
  is **no block collision** for the observer in this version
  (see boundaries). Mine/place target a deterministic
  Amanatides–Woo DDA raycast from the eye (`VOXEL_REACH` = 8
  blocks; water is pass-through for targeting). Mine/place
  intents travel as one `voxel.sessionStep` batch per step;
  core rejections (e.g. `VOX_NOTHING_TO_MINE`,
  `VOX_CELL_OCCUPIED`) are recorded in the session's rejection
  list and surfaced as events.
- **Determinism contract.** Same scene + same input log →
  identical `worldHash`. Session `snapshot()`/`restore()` carry
  the authoritative component state hash + observer + counters;
  restore re-derives resident chunks from seed + edited records
  and must reproduce the same world hash; the same snapshot
  restored twice yields identical futures.

## Meshing & rendering

- **Face culling with cross-chunk neighbors.** A block face is
  emitted iff the neighboring block (possibly in an adjacent
  chunk) is air/transparent. An edit on a chunk border marks
  the edited chunk *and* affected neighbors mesh-stale
  (`meshStaleChunkKeys`), so both sides' meshes reflect the
  edit. Border seamlessness is verified by data: the streamed
  unit-face set equals an independent non-streamed reference
  meshing of the same region, before and after border edits.
- **Greedy merging + atlas.** Same-block unit faces merge into
  rectangles within a chunk face plane; per-block-type UVs map
  into a procedural texture atlas (original generated textures,
  hash-manifested). **UV tradeoff:** a merged rectangle's UVs
  span the block's atlas tile — textures *stretch* over merged
  quads rather than repeat per block. This is a deliberate
  vertex-count tradeoff, registered as a limitation.
- **Memory shape.** Derived memory = decoded block arrays
  (Uint16 per block, cached per resident + face-neighbor chunk)
  + mesh arrays (positions/normals/uvs/indices + quad records)
  + atlas pixels. Measured (Node, Ember Isles): radius 2
  (125 resident) ≈ 4.97 MiB derived; radius 4 (729) ≈ 9.37 MiB;
  radius 6 (2197) ≈ 21.44 MiB. Mesh arrays are plain JS number
  arrays in this version (see boundaries).

## Objectives, autoBot & saves

- **Objectives** (`@aether/voxel`): data-driven objective
  definitions of kinds `mine` (mine N of a block), `place`
  (place N blocks), and `reach` (reach a beacon point).
  `VoxelObjectiveTracker` consumes session edit events +
  observer positions incrementally and settles exactly once;
  objective state is deep-validated on load
  (`validateVoxelObjectiveState` recomputes counted edits
  against the `appliedEdits` ledger). The `appliedEdits` ledger
  grows by one receipt per applied session edit for the life of
  the world (see boundaries).
- **autoBot.** `runVoxelObjectiveBot` plays objectives
  deterministically: it navigates to target blocks, mines/places
  through the same session intent path a player uses, and
  records named failures instead of hiding them.
  `settings.autoBot='voxel'` runs it in the player (demo/test
  bot). Fixed scene + objectives ⇒ byte-identical `worldHash`,
  settled step, and mined/placed counts across runs and across
  Node/browser.
- **Saves.** Saves carry a voxel save slice (format 1):
  SHA-256 integrity over the canonical slice; tampered/forged
  slices are refused by name (the `VOXEL_SAVE_ERR` family, e.g. `VOX_SAVE_INTEGRITY_MISMATCH`) with live
  state untouched. M18 snapshots and M28 backups restore edited
  chunks byte-identically; WAL reopen after SIGKILL recovers
  the exact pre-kill world hash.

## Authoring (editor)

The editor's VoxelPanel shows the world database (seed,
generator version, terrain parameters, block palette with
colors), resident/edited chunk statistics, and commits edits
through M0 only: `voxel.setWorld` for database changes and
`voxel.setBlock` for numeric coordinate block edits. Core
rejections are shown verbatim (e.g. out-of-palette block,
`VOX_WORLD_ACTIVE` on a database change with edited chunks).
Editing is numeric; there is no 3D brush/paint tool in this
version. Editor authoring capability (data validity through
M0) and player runtime capability (playability) are registered
separately.

## Player HUD

The player renders only `buildVoxelHudView` output: observer
position, streaming readout (resident / loading / meshing /
meshed / edited chunk counts, total faces), block palette
hotbar, objective list with progress, target-block panel, and a
settlement screen when all objectives complete (latched —
exactly one settlement, stable after settling). Player
mine/place operations go through the runtime's M0 command
interface; the 3D view syncs chunk meshes from the session.

## Samples

- **Ember Isles** (`samples/g6-voxel/play`) — archipelago
  terrain (high sea level, islands); blocks grass/sand/stone/
  wood/leaves/glass/ember crystal (7 palette entries incl.
  air). Objectives: mine 3 ember crystals + place 5 blocks +
  reach the beacon. autoBot: settled at step 320 (327 bot
  steps), mined 3, placed 5, 4 edited chunks, `worldHash`
  `90850c32…` — byte-identical in Node and browser.
- **Frost Hollow** (`samples/g6-voxel/reuse`) — reuse dataset:
  canyon/valley terrain (different seed, amplitude, low sea
  level); blocks snow/ice/basalt/pine/quartz; zero shared
  block/entity/objective ids with Ember Isles. Objectives:
  mine 3 quartz + place 3 blocks (bridge) + reach the beacon.
  autoBot: settled at step 310 (318 bot steps), mined 3,
  placed 3, 3 edited chunks, `worldHash` `37772448…`.
- Both samples are M0-authored via `tools/build-g6-sample.mts`
  with a procedural texture atlas (hash-manifested). Sample art
  is procedural, honestly labeled — not 3A assets.

## Fault semantics

Named rejections (state hash unchanged in every case):
`VOX_SEED_MISMATCH` / `VOX_VERSION_UNSUPPORTED` (chunk record
bound to another seed/version), `VOX_CHECKSUM_MISMATCH`,
`VOX_COORDINATE_OUT_OF_RANGE`, `VOX_BLOCK_NOT_IN_PALETTE`,
`VOX_PAYLOAD_LENGTH`, `VOX_MALFORMED_PAYLOAD`,
`VOX_WORLD_ACTIVE` (seed/generator change with edited chunks),
`VOX_DUPLICATE_COORDINATE` (batch), `VOX_DUPLICATE_ID`,
`VOX_DUPLICATE_WORLD` (second anchor), `VOX_NOT_INITIALIZED`
(no world yet), `VOX_INVALID_DATABASE`, `VOX_INVALID_STATE`,
`VOX_INVALID_ARGUMENT`, `VOX_STALE_STEP` (session step not
advancing), `VOX_NOTHING_TO_MINE`, `VOX_CELL_OCCUPIED`; plus
the `VOXEL_SAVE_ERR` save-slice refusals (`VOX_SAVE_INTEGRITY_MISMATCH`,
`VOX_SAVE_SNAPSHOT_TAMPERED`, `VOX_SAVE_INCOHERENT`, …) and
the `VOXEL_OBJECTIVE_ERR` objective validation refusals
(`VOX_OBJ_STATE_FORGED`, `VOX_OBJ_UNKNOWN_BLOCK`, …). A tampered
runtime cache is detected as a hash mismatch on the next commit
and never reaches executor authority (proven by input-log
replay equality).

## Streaming baseline (read before quoting numbers)

Measured on the 1.5-shared-core VM, Node simulation only
(VOX-14, `docs/evidence/g6/perf-baseline.json`): radius tiers
2/4/6 hold 125/729/2197 resident chunks; per-chunk mesh
generation (pre-decoded inputs, decode excluded and
counter-verified) mean ≈ 4.4–13.4 ms / p95 ≈ 4.4–69 ms across
attempts; derived memory 4.97 / 9.37 / 21.44 MiB. **Timing
classification:** every full-cost attempt to date is
CONTAMINATED under the M26 load-contamination methodology
(measured-window CPU availability 0.18–0.33 vs the 0.70 floor;
host-pause frames 3.75–14.58% vs the 0.5% budget) — the VM is
oversubscribed by parallel work, and full-cost boundary steps
(mesh slice budget 60000 ms) spike by design. Contaminated
samples are retained and labeled, never quoted as clean
performance. Functional invariants (full residency, dual-run
determinism, sampled mesh equality vs reference) held on every
attempt regardless of classification. TD-007 (terrain
streaming) closure therefore rests on the functional +
data-integrity evidence and the budget-sliced frame profile;
see `docs/G6_REPORT.md` for the TD-007 evidence section and
the current classification of each attempt. Browser frame
numbers are SwiftShader software rendering (Ember playthrough:
avg 5.98 ms / p95 10.4 ms at 195 resident chunks — a
software-render baseline, not a GPU performance pass).

## Verified scope & boundaries

- **VERIFIED (software path):** single-player voxel streaming
  runtime (seeded deterministic generation incl. negative
  coordinates, canonical chunk codec, border-consistent
  meshing vs independent reference, unload/reload
  byte-identity, budget-exhaustion defer-never-destroy,
  save/unload concurrency + SIGKILL WAL recovery, named
  mismatch/forgery refusals, single-authority cache-tamper
  detection, M18/M28 exact restore, dual-dataset objective
  playthroughs with exactly-once settlement) — unit suites
  plus the VOX-01…15 headless E2E.
- **VERIFIED:** local autoBot (deterministic objective bot
  settles both samples through the player intent path;
  cross-runtime `worldHash`/settled-step/mined/placed identical
  Node ↔ browser).
- **VERIFIED:** editor authoring (VoxelPanel commits world and
  block edits through M0 with revision evidence; core
  rejections shown verbatim).
- **VERIFIED:** player HUD and exported-player playthroughs
  (both samples settle in the exported player under
  SwiftShader; HUD position/streaming/palette/objectives
  asserted live; settlement latched exactly once).
- **NOT VERIFIED — networked/competitive voxel play.** It
  requires the anti-cheat module (G13-Core + G13-Detection)
  and dedicated attack tests; competitive maturity must not
  exceed G13 integration maturity. This runtime delivers the
  prerequisites (M0 single authority, deterministic seeded
  generation, exactly-once edit receipts, forged-record
  refusal) and registers competitive capability as NOT
  VERIFIED. Cooperative multiplayer (M34) passing its
  regression does not make voxel competitive capability
  verified.
- **NOT VERIFIED:** GPU/real-device performance and runs (all
  rendering evidence is SwiftShader software WebGL2; the
  browser frame baseline is a software-render baseline, not a
  performance pass; Windows/Android real-device runs
  unverified). Cross-runtime byte-identical hashes were
  measured between Node and browser SwiftShader for both
  samples; that measurement does not extend to a claim of
  byte-identical determinism on other CPUs or engine versions
  (unverified). Streaming *timing* samples are CONTAMINATED on
  this VM (see baseline section) — no clean frame-time claim
  is made from them.
- **UNSUPPORTED / not implemented in this version:** fluid
  simulation (water is a static transparent block, no flow);
  light propagation (no per-block lighting model — faces use
  flat per-block colors/atlas); redstone-like logic/circuits;
  block physics (gravity, falling blocks); entities/mobs and
  combat; inventory/crafting systems; observer block collision
  (fly controls pass through blocks); texture repeat on merged
  quads (UV stretch instead); 3D brush editing in the editor
  (numeric edits only); same-screen multiplayer.
