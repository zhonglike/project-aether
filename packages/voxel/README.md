# @aether/voxel — G6 voxel streaming runtime services

Objective system, HUD view models, the save-slice codec, and
the deterministic objective-driven autoBot for the G6 voxel
streaming framework (2.3.0). Authoritative voxel state lives
in engine-core (`voxel.ts`) behind the M0 command pipeline;
the streaming fixed-step session lives in the runtime
(`VoxelSession`). This package is pure derivation and
player-input proposal — zero DOM/Three dependencies.

## Modules

- `objectives.ts` — `VoxelObjectiveTracker` +
  `validateVoxelObjectives` / `validateVoxelObjectiveState`:
  mine/place/reach goals judged read-only from committed
  session events + observer position. Every counted edit is
  receipted by editId (exactly-once counting), completions
  latch, and the all-objectives settlement fires exactly
  once. Progress is recomputable from the countedEdits
  ledger, so forged progress is detectable.
- `view.ts` — `buildVoxelHudView(view, db, opts?)`: HUD model
  derived from the session `voxelView` (observer + chunk,
  resident/loading/meshing chunk counts, selected block +
  palette, raycast target, budget statistics, objective
  progress). Isolation contract: no chunk checksums/payloads,
  no seed fingerprints, no exactly-once ledger, no worldHash.
- `save.ts` — `encodeVoxelSaveSlice` / `decodeVoxelSaveSlice`:
  SHA-256 integrity-hashed wrapper around the session
  snapshot + objective state. Decode never throws; every
  defect is a named `VOX_SAVE_*` refusal. Beyond integrity,
  decode re-verifies the snapshot payload hash + `worldHash`,
  deep-validates the world (chunk checksums/fingerprints),
  checks session/world ledger coherence and objective-state
  coherence, so forged slices are rejected even with
  recomputed hashes. Absent optional fields from older slices
  are normalized to defaults. Hand `slice.snapshot` to
  `VoxelSession.restore()` and `slice.objectives` to
  `VoxelObjectiveTracker.restoreState()` to install it.
- `bot.ts` — `runVoxelObjectiveBot(session, defs, opts?)`:
  deterministic objective-driven player. Mine objectives scan
  deterministically for the nearest target block; place
  objectives lay a surface row; reach objectives fly to the
  beacon. Same scene + same objectives ⇒ same steps and
  `worldHash`. Every rejection is recorded by name.
