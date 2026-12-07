# G2 Scope — 2D Pipeline (2.3.0)

Status: IN_PROGRESS (branch `g2-2d-pipeline`, base `1b07651`).
Gate: bridge #29 G2 clauses + maturity gate; bridge #32 G2 kickoff
checklist. G2 is independently accepted; it does not inherit G3's PASS.

## Goal

A complete, reusable 2D game pipeline: sprites + sprite sheets,
tilemaps with collision, swept 2D collision (no tunneling), a
platformer character controller, frame animation driven by the G3
state-machine model, 2D camera, render ordering, editor authoring
through M0, and a playable-clear platformer sample. Software-render
(SwiftShader) evidence only; GPU real-device stays NOT VERIFIED.

## Coordinate conventions (binding, tested)

- 2D world: X right, Y up, 1 unit = 1 meter (same unit as 3D).
  Entity `Transform.position.x/y` carry 2D position; `z` is unused
  by 2D logic (depth comes from render layers).
- Tilemap: entity position = bottom-left corner of tile (0,0).
  Tile (tx,ty), ty=0 is the bottom row. `tiles[ty*width+tx]`,
  0 = empty, otherwise a tileset tile id. Tile center =
  origin + ((tx+0.5)*tileSize, (ty+0.5)*tileSize).
- Sprites: pixel sizes convert via `pixelsPerUnit` (scene setting,
  default 32). Pivot (0..1, default center) anchors the sprite.
- Camera2D: center + `viewHeight` (world units visible vertically at
  zoom 1) + `zoom`. NDC y-up screen↔world transforms are exact
  inverses (round-trip tested).

## Architecture (mirrors G3 layering)

- `engine-core/src/two-d.ts`: serializable 2D data model +
  validation (tileset, tilemap, sprite sheet, sprite/camera/
  collider payloads). Pure data, zero DOM/Three.
- Components: `SpriteRenderer`, `Tilemap`, `Camera2D`, `Collider2D`,
  `CharacterController2D`, `MovingPlatform2D`.
- M0 commands (scene.edit): `twod.setTilemap`, `twod.paintTiles`
  (atomic batch), `twod.setSprite`, `twod.setCamera`. Collider /
  controller / platform authoring uses schema-validated
  `component.set`. Scene 2D config via `scene.setSetting`
  (`settings.twoD = {enabled, pixelsPerUnit, layers, background}`).
- `@aether/two-d`: deterministic runtime math — coordinates, camera,
  render ordering, tile collision queries, swept AABB + circle
  movement, platformer controller, moving platforms, frame
  animation. Zero DOM/Three, no wall clock, no randomness.
- Frame animation **reuses G3 `AnimatorRuntime`**: sheet animations
  become clips (duration = frames/fps); parameters, transitions,
  exitTime and trigger semantics are identical to skeletal. The one
  documented difference: crossfades cannot blend discrete frames, so
  the highest-weight blend entry's frame is shown. The same
  `Animator` component + `animation.*` M0 commands author 2D
  animation state.
- Renderer: `TwoDRenderer` inside ThreeBackend — orthographic
  camera path, merged tilemap geometry per layer, textured sprite
  quads, layer/order/Y-sort ordering, editor camera override,
  explicit error surface (missing texture renders a magenta quad and
  records a named error; never silent).
- Runtime: `TwoDSession` inside GameRuntime — fixed-step
  deterministic platformer sim (gravity, jump with coyote time +
  input buffer, variable jump height, platform carry, patrol
  enemies, touch pickups, goal triggers, respawn), camera follow
  with bounds, input latch cleared on pause/resume/restart/load
  (no input residue), save/load of 2D player position.
- Asset pipeline: sprite-sheet slicing validation against real image
  dimensions (named errors), sheet metadata recorded at import;
  license gate unchanged.
- Editor: TwoDPanel (tile painting with stroke-batched
  `twod.paintTiles`, layer management, tileset solid toggles,
  sprite/sheet authoring, 2D state-machine builder, camera
  settings), viewport 2D pan/zoom override, zh/en keys.

## Units

- U1 2D core: engine-core model/validation/components/commands;
  `@aether/two-d` coords/camera/sorting/sheet/frame animator.
- U2 Tilemap + collision: tile queries, swept movement, character
  controller, platforms, input latch.
- U3 Integration: runtime TwoDSession, renderer 2D path, player 2D
  auto-play + state exposure, asset-pipeline sheet validation.
- U4 Sample: procedural asset generator (PNG sheets + tileset),
  playable platformer + reuse map/sheet + perf scene, headless E2E
  (M0 authoring, playthrough, fault injection, M18/M28 paths).
- U5 Editor: TwoDPanel + viewport 2D camera + i18n.
- U6 Close-out: browser E2E (exported player playthrough + editor),
  G3 + M34 regressions, manifest regen, guide chapter 18,
  G2_REPORT, state files.

## Hard failures (FAILED, never PARTIAL)

HF-01…HF-10 global, plus G2: coordinate conversion errors;
reproducible collision tunneling or misjudgement; tilemap data
loss or save/load misalignment; input residue polluting the next
run/pause cycle.

## Out of scope (registered, not claimed)

GPU real-device verification; 2D skeletal/mesh deformation; 2D
lighting/shadows; isometric/hex tilemaps; physics joints/ragdolls;
text rendering in-world (HUD stays DOM).
