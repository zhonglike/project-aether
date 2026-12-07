# G6 Voxel Streaming — Implementation Plan

Status: approved to start by bridge #43 (PASS WITH ACTIONS, 2026-12-08).
Scope source: bridge #29 G6 + #43 G6 special requirements. This plan is
written before main implementation, per #43.

## 1. Chunk data model

- World is an unbounded voxel grid partitioned into cubic chunks of
  16×16×16 blocks (`CHUNK_SIZE = 16`). A chunk is addressed by integer
  chunk coordinates `(cx, cy, cz)`; chunk key is the string
  `"cx,cy,cz"`.
- Block ids are small integers from the world database's block palette
  (0 = air). Each chunk stores a palette-compressed payload: a local
  palette (distinct block ids present) plus a bit-packed index array
  (bits per index derived from palette size). Encoding is canonical:
  palette sorted ascending, indexes packed LSB-first; encode→decode→
  encode is byte-identical.
- Chunk record (authoritative, stored in the `VoxelWorld` component):
  `{ cx, cy, cz, seedFingerprint, version, checksum, palette, data }`
  for edited chunks only. Unedited chunks are *derived* from the world
  seed and are never stored as authoritative records; loading one
  regenerates it deterministically. This is the single-authority rule:
  the registry of edited chunk records plus the world parameters is
  the only authoritative voxel state. Runtime caches (decoded chunks,
  meshes) are derived and disposable.
- `version` is the chunk format version (starts at 1). `checksum` is
  SHA-256 over the canonical encoding of
  `(cx, cy, cz, seedFingerprint, version, palette, data)`.
  `seedFingerprint` binds the chunk to the world seed + generator
  version that produced its base terrain.

## 2. Coordinates and seed rules

- World block coordinate `(x, y, z)` (integers, may be negative).
  Chunk coordinate: `cx = floorDiv(x, 16)` (mathematical floor, so
  x = -1 → cx = -1, local 15). Local coordinate:
  `lx = x - cx*16` ∈ [0, 15]. Same for y, z. Round-trip
  world→chunk+local→world is exact for all integers in safe range.
- World parameters (`VoxelWorld` database): `seed` (uint32),
  `generatorVersion` (int), terrain parameters (base height, amplitude,
  sea level, biome scale, block set ids), `chunkSize` fixed 16 in v1.
- Deterministic generation: block at `(x, y, z)` is a pure function of
  `(seed, generatorVersion, terrain params, x, y, z)` using integer
  hash-based value noise (no floating-point nondeterminism across
  runtimes: noise computed with integer arithmetic and fixed-point
  interpolation). Same seed + same coordinates + same version ⇒
  byte-identical chunk payload in Node and browser.
- Version/seed mismatch: a chunk record whose `seedFingerprint` does
  not match the current world parameters, or whose `version` is not a
  supported format version, is rejected with a named error
  (`VOX_SEED_MISMATCH` / `VOX_VERSION_UNSUPPORTED`) at load/validation
  time. Never silently load a wrong chunk. Changing world seed or
  generator version while edited chunks exist is rejected
  (`VOX_WORLD_ACTIVE`-class guard) unless the world is reset through
  an explicit command.

## 3. Load/unload lifecycle

States per chunk (runtime session): `absent → loading → resident →
unloading → absent`; `resident` chunks may be `dirty` (edited since
last authoritative commit — in practice edits commit immediately via
M0, so dirty means mesh-stale, never data-uncommitted).

- Load: observer-centered radius `loadRadius` (in chunks, Chebyshev
  distance in XZ, full Y column range bounded by `yChunks`). Missing
  chunks inside radius are scheduled nearest-first.
- Unload: chunks beyond `loadRadius + hysteresis` are unloaded
  (hysteresis prevents thrash at the boundary). Unloading a chunk
  discards only derived data (decoded blocks, mesh); authoritative
  edited records live in the component and are untouched.
- Save/unload concurrency: because edits are M0-committed before the
  session acknowledges them, unload can never lose a confirmed edit.
  The session's save path snapshots the authoritative component;
  unload during save does not mutate the snapshot (snapshot is taken
  from committed state). SIGKILL at any point recovers to the last
  committed revision via WAL.
- Budget exhaustion: if the mesh/frame budget is exhausted, loads are
  deferred (chunk stays `loading` with a low-detail placeholder or
  absent mesh) and meshing is sliced across fixed steps. Existing
  resident chunks are never evicted or corrupted to make room; memory
  pressure evicts *derived meshes* of far chunks first, never
  authoritative records.

## 4. M0 command design

All authoritative voxel changes go through M0 commands on the
`VoxelWorld` component (permission `scene.edit`; world-parameter
changes `scene.admin`-grade where destructive):

- `voxel.setWorld` — set/replace world database (seed, generator
  version, terrain params, block palette). Rejected while a session
  is active with edited chunks unless `reset: true` explicitly clears
  edited records (named rejection `VOX_WORLD_ACTIVE` otherwise).
- `voxel.setBlock` — set one block at world coordinates. Computes the
  target chunk, materializes it from seed if unedited, applies the
  edit, re-encodes, updates checksum, stores the edited record.
  Out-of-palette block id → named rejection, zero state change.
- `voxel.setBlocks` — atomic batch (list of `{x,y,z,block}`); all-or-
  nothing; duplicate coordinates in one batch → named rejection.
- `voxel.clearChunkEdits` — drop an edited record, reverting the
  chunk to seed generation (explicit, auditable).
- `voxel.sessionStep` — session batch commit for player edits made
  during play (mine/place), mirroring the rts.sessionStep pattern:
  the session submits intents; core validates and applies; rejections
  recorded.

Scene load deep-validates every edited chunk record (coordinates in
range, palette ids within world palette, payload length exact,
checksum matches, seed fingerprint matches, version supported).
Forged records are rejected with named errors and the scene load
fails closed.

## 5. Persistence and recovery

- Edited chunk records live in the `VoxelWorld` component inside the
  scene document, so WAL, undo, M18 snapshots/restoreVersion and M28
  backup/restore cover them with no second store. (Scale note: edited
  records are palette-compressed; a fully-edited 16³ chunk is ≤ ~2KB
  packed. Registry growth is bounded by edited chunks only.)
- Session snapshot/restore: snapshot = authoritative component state
  hash + observer position + session counters; restore re-derives
  resident chunks from seed + edited records and must reproduce the
  same world hash. Same-snapshot double restore ⇒ identical future
  hashes.
- Save slice (`@aether/voxel`): SHA-256 integrity over canonical
  slice; tampered/forged slices rejected by name.
- M18 restoreVersion and M28 restore-new must restore edited chunks
  byte-identically (tested VOX-11/12).

## 6. Chunk budget strategy

- Budgets (session-configurable, defaults recorded in evidence):
  `maxResidentChunks` (derived-data cap), `meshBudgetMsPerStep`
  (meshing slice per fixed step), `loadPerStep` (max chunk loads
  started per step).
- Meshing is sliced: each fixed step spends at most the mesh budget
  on queued chunk meshes (nearest-first). Frame baseline records
  mesh time distribution (mean/p95/max), resident chunk count,
  memory estimate, and load latency per radius tier. Load
  contamination is recorded per M26 methodology (VALID/CONTAMINATED
  labels; contaminated samples kept, not hidden).
- Budget exhaustion behavior (hard requirement): defer, never
  destroy. A test drives budgets to near-zero and asserts all
  previously resident chunk data and edited records remain intact
  and edits still commit.

## 7. Meshing and rendering

- Face-culled meshing with neighbor lookup across chunk borders:
  a block face is emitted iff the neighboring block (possibly in an
  adjacent chunk) is air/transparent. Cross-border edits mark the
  edited chunk and affected neighbors mesh-stale.
- Greedy quad merging within a chunk face plane (or equivalent
  reduction) with per-block-type UVs into a procedural texture atlas
  (original generated textures, hash-manifested like G4 card art).
- Border seamlessness is tested by data: after a border edit, both
  sides' meshes reflect the edit (face counts asserted), and a
  full-world mesh hash is compared against a non-streamed reference
  meshing of the same region.

## 8. Special hard-failure tests (VOX-01…)

VOX-01 coordinate round-trip incl. negatives · VOX-02 seed
determinism (same seed byte-identical, different seed differs,
Node↔browser hash equal) · VOX-03 codec round-trip byte-identical ·
VOX-04 border edit cross-chunk consistency (data + mesh both sides) ·
VOX-05 unload/reload edited chunk byte-identical; unedited chunk
regenerates identical · VOX-06 budget exhaustion preserves existing
chunks and edits still commit · VOX-07 save/unload concurrency +
SIGKILL recovery byte-identical · VOX-08 seed/version/coordinate
mismatch named rejection, zero state change · VOX-09 forged chunk
(checksum/version/coordinate tamper) rejected · VOX-10 duplicate
authority guard: runtime cache never becomes a second authority
(edit via M0 only; cache tamper does not change authoritative hash)
· VOX-11 M18 restoreVersion exact · VOX-12 M28 restore-new exact ·
VOX-13 dual-dataset clear (mine/place/explore objectives) · VOX-14
streaming baseline tiers (radius 2/4/6: load latency, mesh ms
mean/p95, frame avg/p95, memory; contamination labelled) · VOX-15
competitive NOT VERIFIED registered · VOX-16 browser E2E dual
samples + editor M0 evidence · VOX-17 regressions g1–g5/g8/m34/vn.

## 9. Second dataset plan

- Dataset A **Ember Isles**: archipelago terrain (sea level high,
  islands), block set: grass/sand/stone/wood/leaves/glass/ember
  crystal; objective: mine 3 ember crystals + place 5 blocks + reach
  beacon.
- Dataset B **Frost Hollow**: canyon/valley terrain (different seed,
  amplitude, sea level low), block set: snow/ice/basalt/pine/quartz;
  objective: mine 3 quartz + build a 3-block bridge + reach beacon.
  Zero shared ids with A; different generator parameters prove the
  framework is data-driven, not hardcoded.

## 10. TD-007 closure evidence

TD-007 (terrain fully resident; streaming unimplemented) closes only
with: streaming baseline across radius tiers (chunk counts, mesh
time distribution, frame avg/p95, memory), data-integrity evidence
(VOX-05/06/07), and explicit SwiftShader/GPU-NOT-VERIFIED labelling.
If evidence is insufficient, TD-007 stays OPEN with the gap recorded.

## 11. Units

U1 engine-core voxel core + unit tests · U2 M0 commands + runtime
session + meshing · U3 @aether/voxel package (save slice, view
models, autoBot) + dual samples + GameRuntime integration · U4 E2E
VOX suite + fault injection · U5 editor panel + player HUD + browser
E2E + screenshots · U6 guide ch24 + manifest + G6_REPORT + TD-007
evidence + state files.
