# G2 Report — 2D Pipeline (2.3.0 module 2)

- Module: G2 (2D pipeline), second game-type module of 2.3.0
- Branch: `g2-2d-pipeline`, base `1b07651`
- Commits: `5b006eb` (U1+U2), `f34bfa8` (U3), `0498375` (U4), `3159658` (U5), U6 (this report)
- Review: bridge #33 (pending at report time; parent agent sends it)
- Date: 2026-12-07

## Capability claim

**2D game pipeline: VERIFIED within the software-render scope.**
Sprite/sprite-sheet rendering with frame animation on the G3 state
machine, tilemaps with collision layers, swept 2D collision with
tunneling protection, a deterministic platformer runtime (gravity,
coyote time, jump buffering, moving platforms, patrol enemies,
touch pickups, follow camera), M0-authored level editing in the
editor, asset-pipeline sheet validation, a completable platformer
sample, a second-map/second-sheet reuse scene, and M18/M28
recovery of 2D state are all covered by reproducible tests below.

**GPU real-device rendering: NOT VERIFIED** (VM has no GPU; all
rendering evidence is SwiftShader software WebGL2 in headless
Chrome). Software-render verification is never presented as GPU
verification.

## What was built

### `@aether/two-d` (new package, zero DOM/Three)

- `coords`: pixel↔world (`pixelsPerUnit`), world↔tile (floor
  semantics incl. negatives), tile center/rect, frame/tile UV
  rects (frame 0 top-left, v up).
- `camera`: center + viewHeight + zoom; NDC↔world and
  pixel↔world exact inverses; bounds clamp (pins center when the
  view exceeds bounds); frame-rate-independent exponential follow.
- `sorting`: layer order → orderInLayer → Y-sort (lower Y on top)
  → id tiebreak; unknown layers sort after known ones by name.
- `sprite`: sheet inspection against real image dimensions with
  named defects; deterministic frame sampling (floor(t·fps),
  loop/clamp); `FrameAnimator` **reuses G3 `AnimatorRuntime`** —
  sheet animations become clips (duration = frames/fps), same
  parameters/conditions/exitTime/trigger semantics. Documented
  difference: discrete frames cannot crossfade, so the
  highest-weight blend entry's frame is displayed.
- `tilemap`: solidity from collision layers × tileset solid flags;
  out-of-bounds never solid.
- `collision`: swept AABB movement (axis-separated, analytic
  clamp — no tunneling at any speed; resting contact ≠ overlap),
  depenetration vs dynamic solids, circle movement (substeps
  bounded r/2 + closest-point push-out), ground probe.
- `controller`: platformer character (gravity, grounded, coyote
  0.1s, jump buffer 0.12s, variable jump cut, max fall speed,
  platform carry) + waypoint moving platforms with per-step
  velocity.
- `input-latch`: reset suppresses physically-held keys until
  release + fresh press; pressed edges last one frame; `clean`
  residue check.

### engine-core (zero DOM/Three preserved)

- Serializable 2D model + validation (`two-d.ts`): `TilesetDef`,
  `TilemapData`, `SpriteSheetDef`, validators naming layer /
  coordinate / tile defects; limits 1,000,000 cells/layer,
  dimension ≤ 4096, paint batch ≤ 100,000 edits.
- Components: `SpriteRenderer`, `Tilemap`, `Camera2D`,
  `Collider2D`, `CharacterController2D`, `MovingPlatform2D`.
- M0 commands (all `scene.edit`, DETERMINISTIC): `twod.setTilemap`
  (full replace, deep-validated), `twod.paintTiles` (atomic
  all-or-nothing), `twod.setSprite`, `twod.setCamera` (follow
  target must exist; `__player` allowed). `component.set`
  deep-validates the merged payload for all 2D components — no
  validation bypass.

### Runtime (`TwoDSession` in `@aether/runtime`)

Deterministic fixed-step platformer sim wired into `GameRuntime`
load/step/pause/resume/restart/save/loadSave: tilemaps + statics +
moving platforms + patrol enemies (touch → respawn) + touch
pickups + enter-edge triggers + animated props; player from
`PlayerStart` with physics-fed animator parameters (speed,
grounded, verticalVelocity, jump trigger); respawn on fall/enemy
with deaths counter; camera follow with bounds; quests/scripts/
saves at parity with the 3D path. Input latch resets on every
lifecycle transition — pause/resume/restart/save-load leave no
residue.

### Renderer (`TwoDRenderer` in `@aether/renderer`)

Orthographic camera path inside the Three backend: sprite quads
with per-frame UV updates, flip via UV swap, pivot offsets,
`FrameAnimator` mirroring of component state; merged tilemap
geometry per layer (textured, or deterministic palette colors when
untextured); layer/orderInLayer/Y-sort ordering; editor camera
override + sprite preview (local-only). Failure honesty: missing
or undecodable texture → magenta quad + named error in
`twoDInfo`/`twoDStats`; out-of-range frame clamped + recorded;
missing tileset → named error, nothing rendered. Texture loading
flips at decode time (`imageOrientation: 'flipY'`, canvas
fallback) because WebGL ignores UNPACK_FLIP_Y for ImageBitmap
uploads.

### Asset pipeline

Sprite-sheet slicing validation at import against real image
dimensions (PNG IHDR CRC-checked; JPEG/WebP dims): ill-fitting
sheets and animations referencing missing frames are rejected with
the defect named; valid sheets record `metadata.spriteSheet`.
License gate unchanged.

### Editor

2D tab (`TwoDPanel`): scene 2D settings; tilemap creation;
tileset editor (tile px/columns/per-tile solid); layer management
(add/remove/collision); paint canvas (paint/erase/rect-fill, one
atomic `twod.paintTiles` per stroke, collision overlay, tile +
world coordinate readout); sprite sheet editor (texture, frame
grid, animation list, flip/layer/order/Y-sort/frame slider,
preview, platformer state-machine builder); Camera2D editing +
local viewport override (fit/pan/zoom). All author-state via M0.
Viewport: 2D scenes disable orbit; wheel zooms, Alt/middle-drag
pans. zh/en keys at parity (70 keys).

### Sample + reuse + perf

`samples/g2-twod/`: Meadow Dash platformer (44×14 two-layer
tilemap, 4 crystals, patrol enemy, moving platform over a pit,
goal flag; collect + reach quests), Night Yard reuse (30×10 map,
night tileset, 24px robot sheet), perf scene (200×60 tilemap, 300
animated sprites). Assets are original procedural pixel art
(`tools/generate-g2-assets.mts`, SHA-256 manifest); scenes from
`tools/build-g2-sample.mts`. Player auto-play: `autoScript`
segments or the `platformer` autoBot (run toward target, jump on
stall/enemy/coyote edge).

## Verification evidence

Unit tests (2026-12-07, this worktree):

| Suite | Result |
|---|---|
| `@aether/two-d` | 27/27 |
| `@aether/engine-core` | 269/269 (257 pre-G2 + 12) |
| `@aether/runtime` | 64/64 (incl. 10 G2 session tests) |
| `@aether/renderer` | 20/20 (incl. 7 G2 renderer tests) |
| `@aether/asset-pipeline` | 21/21 (incl. sheet validation) |
| `@aether/localization` | 18/18 (zh/en parity) |
| `@aether/animation` (G3 regression) | 18/18 |
| `@aether/multiplayer` (M34 regression) | 28/28 |
| `@aether/visual-novel` | 42/42 |

Typechecks exit 0: engine-core, two-d, runtime, renderer,
asset-pipeline, player, editor.

E2Es:

- `tests/e2e-g2-twod.mts` — **ALL PASS** (evidence
  `docs/evidence/g2/e2e-g2-twod.json`): M0 authoring + atomic
  paint + named rejections with hash unchanged; M18 restore exact
  (hash + tile coordinates); M28 backup/restore exact; bot
  playthroughs win (sample step 773, reuse step 256) with
  idle/run/jump/fall observed; determinism (identical trajectory
  on rerun); tunneling stops at 1000 u/s (mover) and 300 u/s
  (controller); coordinate round-trips exact; pause/resume/
  restart residue-free; fault injection (invalid tilemap named,
  missing texture magenta + errors, dispose clean); perf sim
  0.83 ms/step headless (200×60 map, 300 animated props).
- `tests/e2e-g2-browser.mts` — **PASS** (SwiftShader):
  exported player completes the sample (`g2-01-player-win.png`);
  perf baseline avg ≈16–24 ms / p95 ≈70–78 ms frame, 105 draws,
  587 tile quads, 300+ sprites (`perf-baseline.json`,
  `g2-02-perf.png`) — software rendering, **GPU NOT VERIFIED**;
  editor imports PNGs, authors tilemap/sprite/camera via M0,
  paints through the panel canvas (revision 8→9), sprite preview
  drives hero to run (`g2-03-editor-twod-panel.png`).
- Regressions: `tests/e2e-g3-animation.mts` ALL PASS;
  `tests/e2e-m34-multiplayer.mts` PASS.

## #29 G2 clauses, item by item

1. **2D core** (sprites/sheets, coordinates+units with tests,
   camera follow/bounds/zoom, sorting layers+order+Y-sort,
   tilemap load/save, AABB/circle collision + tile collision +
   tunneling protection with tests, platformer controller):
   implemented and tested as above. Coordinate conventions are
   binding and documented in `docs/G2_SCOPE.md` + guide ch. 18.
2. **2D animation**: frame animation reuses G3 `AnimatorRuntime`
   (same state machine/parameter/transition model); the single
   documented difference is dominant-frame display instead of
   crossfade. Animation state is authored via M0
   (`animation.setStateMachine`, `twod.setSprite`), serializable,
   permission-gated, undo/WAL-covered.
3. **Asset pipeline**: texture/sheet import with dimension/format
   validation + slicing metadata; license gate unchanged; tilemap
   data persists through scene/M18/M28 paths (hash-verified).
4. **Editor**: 2D level panel (paint, layers, sprite placement,
   collision-layer editing) with all author-state via M0; zh/en
   parity.
5. **Sample game**: completable platformer (idle/run/jump/fall
   state machine, two tilemap layers, collectibles + goal,
   patrol enemy + moving platform), playable to completion in
   the browser; original procedural assets, generator in-repo.
6. **Reuse**: second map + second (24px) sheet + second tileset
   complete on the same framework (headless + bot-verified).
7. **Fault verification**: illegal tilemap data (tile id out of
   range, layer size mismatch, unknown layer) rejected by name
   with state untouched; missing texture explicit error + magenta
   placeholder, no crash; coordinate round-trips exact; tunneling
   tests at 1000/300 u/s; input residue tests across
   pause/resume/restart; M18 snapshot + M28 backup/restore of 2D
   state hash-verified.
8. **Regression**: G3 animation (18/18 + e2e-g3 ALL PASS) and M34
   LAN (28/28 + e2e-m34 PASS) re-run on this branch.
9. **Performance baseline**: 200×60 tilemap + 300 sprites —
   headless sim 0.83 ms/step; browser frame avg ≈16–24 ms /
   p95 ≈70–78 ms under SwiftShader (labeled; GPU NOT VERIFIED).

G2 hard failures — none present: coordinate conversions are
round-trip exact; collision tunneling/misjudgement not
reproducible (one float-dust misjudgement was found by test and
fixed with a regression test, see below); tilemap save/load is
hash-exact (M18/M28); input residue is latch-tested. HF-01…HF-10:
all 2D writes go through M0 (no second writer), restarts/replays
are deterministic, persisted data is hash-verified, no silent
error swallowing (named errors recorded), no unverified capability
labeled VERIFIED.

## Failure records (kept, not hidden)

1. **Collision float-dust misjudgement (fixed).** A mover resting
   on a floor with `cy−hy = 0.9999999999999999` (1.4−0.4) treated
   floor tiles as walls at every tile boundary (enemy patrol
   oscillated in place). Root cause: perpendicular sweep ranges
   included the resting-contact row. Fix: EPS-shrunk perpendicular
   ranges in `sweepX`/`sweepY`/`moveCircle`; regression test
   "resting mover with float-dust bottom edge crosses tile
   boundaries freely" (two-d 27/27).
2. **Upside-down textures (fixed).** ImageBitmap uploads ignore
   UNPACK_FLIP_Y in WebGL, so sprites/tiles rendered inverted.
   Found by screenshot inspection. Fix: flip at decode
   (`imageOrientation: 'flipY'`) with canvas fallback; re-verified
   visually.
3. **Player sync pileup (fixed).** The player launched an async
   `syncScene` every frame without a guard; overlapping syncs
   delayed first complete sync (browser E2E initially observed
   partial render state). Fix: in-flight guard + render every
   frame.
4. **Test-expectation corrections (implementation was correct).**
   Three early two-d/runtime test failures were wrong test
   expectations (coyote window timing, platform-carry relative
   offset, jump-buffer fall time) and two sample-geometry tunings
   (crystal placement on bot jump arcs, reuse gap placement).
   Assertions were corrected to the documented semantics, never
   weakened to hide defects; the playthrough bot is state-driven
   so geometry, not timing luck, decides outcomes.
5. **Environment flakes (recorded).** Asset-pipeline thumbnail
   test fails without `CHROME`/`AETHER_CHROME` env
   (`spawn google-chrome ENOENT`); passes 21/21 with env set.
   VM restart mid-browser-E2E lost pnpm (reinstalled) and one
   editor-selection flake required a retry loop in the E2E.
   TD-026 remains OPEN; no full-suite-green claim is made.

## Residuals (TD-040)

- GPU real-device rendering NOT VERIFIED (SwiftShader only).
- Static circle colliders approximated by AABB bounds in the
  session static set (circle *movers* use true circle collision).
- Renderer mirrors runtime frame animation with its own
  `FrameAnimator` (same deterministic model; preview overrides are
  local-only) — presentation duplication, not a second authority.
- Out of scope, not claimed: 2D skeletal/mesh deformation, 2D
  lighting/shadows, isometric/hex tilemaps, physics joints,
  in-world text rendering.
- Editor gizmo (TransformControls) remains perspective-based;
  2D entity positioning is via inspector/panel + pan/zoom
  navigation (no ortho gizmo in this module).
