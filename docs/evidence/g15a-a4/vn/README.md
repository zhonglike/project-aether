# G15-A A4 Native VN Runtime — Evidence

Date: 2026-12-09 · Branch: g15-native-design · Baseline: 580f725
Rust crate: `native/crates/aether-vn` · TS counterpart: `packages/visual-novel` (unchanged)
Tools: `native/crates/aether-vn/src/bin/vn_tool.rs`, `native/tools/vn-golden.mts`

## What was proven

### TS/Rust story goldens (byte-identical)
Same auto-input driver on 《潮汐信》 (samples/vn-letters-of-the-tide, 16 scenes,
4 choice points, 2 endings, trust gate), per-step authoritative-state records
(scene/line/flags/visible choices/backlog/read/CGs/sprites/BGM intent/storyHash)
serialized canonically on both sides:

- `golden-good.jsonl` — 75 steps, ending `good`, final storyHash
  `1c397ec8b2f978d9defe2b0e5237682da3c491652d12e760587d224d2be45879`
  (`golden-good.rust.jsonl` == `golden-good.ts.jsonl`, `diff` clean)
- `golden-normal.jsonl` — 70 steps, ending `normal`, final storyHash
  `813d638fbc735653e542bae27b0e6057d40d937e02a5b5c8521b49fe077871ca`
  (`golden-normal.rust.jsonl` == `golden-normal.ts.jsonl`, `diff` clean)

Both runs include: movie blocking (`endMovie`), a region jump to
`ch2_evening:window`, `when`/`elseOf` conditional lines, macro `log_note`
expansion, trust-gated choice visibility, and a mid-run save→restore into a
fresh runtime (`save-restore` step) after which the run continues identically.

### Both endings actually run
- `ending-good.json` — input sequence + final state + hash. Path:
  open_now → tell (trust+1) → together (trust>=1 gate, visible) → `good`.
  Final flags: trust=2, read_together=true, truth_told=true.
- `ending-normal.json` — wait → secret → silent → alone; at trust=0 the
  `together` choice is hidden by the gate (visible indices [0,2]).
  Final flags: chenyu_hurt=true, truth_told=false.

### Save exchange (bidirectional)
- TS write → Rust read and Rust write → TS read at the first choice screen
  (`save-ts-at-choices.json` / `save-rust-at-choices.json`): identical
  integrity `5d23c46045d9df4acb2489d52bf0cb7bdce85643e9b49db128bb0cd605b35d38`
  and identical storyHash; both continue to ending `good` with final
  storyHash `1c397e…` (matches the golden).
- Final saves (`save-rust-final.json` / `save-ts-final.json`) are semantically
  identical, integrity `71948aa56d4ca765148c4a504fdc4518560d1ad33d4a28ae44c2e52f894affb3`;
  finished-state restore works cross-runtime both ways.
- Negative saves (`save-neg-*.json`, results in `save-negative-results.txt`):
  tampered flags → `SAVE_INTEGRITY`, formatVersion 2 → `SAVE_FORMAT`,
  wrong storyId → `SAVE_STORY_MISMATCH`, re-signed bad scene → `SAVE_SCENE`,
  re-signed lineIndex 99 / -2 → `SAVE_LINE` — same code and message on both
  runtimes, exit 2.
- Audio/story separation: Rust test `audio_playback_state_separated_from_story_hash`
  mutates device id, BGM position/pause and voice channel, then asserts the
  story hash and save integrity are unchanged and no audio fields appear in
  the save; the snapshot also round-trips through core `state_hash`
  (checkpoint embedding stability).

### Validation
- `validate-rust.json` / `validate-ts.json`: 《潮汐信》 validates clean on
  both sides; Rust additionally verifies every referenced asset file exists
  under the package root (`check_asset_files`, `ASSET_FILE_MISSING` named
  rejection).
- Rust unit tests cover named resource rejection: `LINE_SPEAKER`,
  `SPRITE_CHARACTER`, `SPRITE_EXPRESSION`, `SPRITE_POSITION`,
  `TARGET_SCENE`, `TARGET_LABEL`, `SCENE_ENDING`, `LINE_CG`, `MACRO`.

### Tests
- `cargo test -p aether-vn`: 16 passed, 0 failed
  (`native/crates/aether-vn/tests/vn_runtime.rs`).
- TS regression `packages/visual-novel` vitest: 42 passed, 0 failed
  (no TS product code changed).
- `native/tools/check-deps.py`: PASS (serde_json registered for aether-vn).

## Semantic subset alignment (TS → Rust)

Sample-exercised and golden-proven: scene/line state machine, `next` jumps,
`scene:label` targets, labels, choices with effects (set/add) and condition
gating (trust), `when`/`elseOf`/`condGroup`, macros with `${param}`
substitution, movie blocking + `endMovie`, clickable regions, sprite
placement state (scene + per-line, restore recompute), CG unlocks, backlog
(incl. choice records, cap 500), read-line tracking, multi-ending settlement
(`visitedEndings`), save snapshot/restore with SHA-256 canonical integrity,
mid-choice save re-presentation.

Implemented and unit-tested but not exercised by the sample (sample has no
such lines): `call`/`return` stack (cap 32, stuck on overflow/empty return),
skip modes off/read/all (incl. TS-faithful quirk: the skip loop does not
re-check `moviePending` mid-run), `startAt` recollection, BGM null-stop,
`voiceFor` locale fallback, `autoDelayMs`, `slotMeta`, condition combinators
all/any/not and the full flag truth table (strict eq, JS Number coercion).

## UNSUPPORTED (not claimed)

Native presentation/playback rendering is out of this package's scope and
NOT VERIFIED here; the data is carried through `view()`/raw fields exactly
like the TS core runtime: scene transitions (crossfade/universal/scroll/
mosaic), particles, sprite motion/filters, quake/flash, layered-character
blink animation, choice image buttons, typewriter speed, actual BGM/SE/voice
playback and movie decoding (device layer is the A4 audio/render packages).
Save-slot disk persistence (12 slots) remains player-layer, as in TS core
(`slotMeta` only). No TS story semantics are left unimplemented in the Rust
runtime; nothing above is presented as rendered or played.
