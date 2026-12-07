# @aether/rts — G8 RTS / tower-defense runtime services

HUD view models, the save-slice codec, and the deterministic
autoBot for the G8 RTS/tower-defense framework (2.3.0).
Authoritative match state lives in engine-core (`rts.ts`) behind
the M0 command pipeline; the fixed-step simulation lives in the
runtime session (`RtsSession`). This package is pure derivation
and player-input proposal — zero DOM/Three dependencies.

## Enemy AI intent isolation (package contract)

Enemies only ever advance along their core-computed route toward
the base (intent `advance-to-base`); tower targeting follows the
core rule (in-range enemy with maximum path progress, instanceSeq
tie-break). Nothing in this package writes gold, settlements or
lifecycles: the autoBot proposes player inputs (build / upgrade /
startWave) through the session's M0 commands, the core validates
every one, and every rejection is recorded by name. The same
statement is exported as `RTS_AI_ISOLATION_STATEMENT` and carried
in every HUD view (`aiIsolation`).

## Modules

- `view.ts` — `buildRtsHudView(view, db, opts?)`: HUD model
  derived from the session `rtsView` (gold, base HP, wave
  progress, tower menu with costs + affordability, settlement
  screen accounting, path cells, tower range previews).
  `previewTowerPlacement` / `rangeCellsFor` expose the placement
  preview math (core pathfinding decides would-block verdicts).
  Wave counters and settlement accounting are exact when
  `opts.match` (the authoritative match state) is supplied;
  without it, core-only fields are `null`, never guessed.
- `save.ts` — `encodeRtsSaveSlice` / `decodeRtsSaveSlice`:
  SHA-256 integrity-hashed wrapper around the session snapshot.
  Decode never throws; every defect is a named `RTS_SAVE_*`
  refusal. Beyond the integrity hash, decode re-verifies the
  snapshot payload hash + `matchHash`, deep-validates the match
  state (ledger / baseHp / registry recomputation) and checks
  session–match coherence, so forged slices are rejected even
  with recomputed hashes. Hand `slice.snapshot` to
  `RtsSession.restore()` to install it.
- `bot.ts` — `runRtsAutoBot(session, db, plan)` +
  `validateRtsBotPlan(db, plan)`: deterministic, data-driven
  build strategy. Build phase drains the ordered build queue,
  then upgrades (towers addressed by cell), then starts the
  wave; during a wave it executes one pending action whenever
  gold reaches `waveBuildThreshold + cost`. Enemy-occupied build
  cells defer and retry; other refusals drop the entry and are
  recorded. Same plan + same database ⇒ same `matchHash`.

## Known core limitations (sample design notes)

The G8 core has no splash damage and no slow/debuff mechanic.
The Ember Defense sample therefore fields its cannon tower as
high single-target damage (no splash) and its frost tower as
low-damage high-frequency fire (no slow). Adding splash/slow is
a core-semantics change and is intentionally not done here.
