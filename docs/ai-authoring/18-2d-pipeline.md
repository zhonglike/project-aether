# 18 · 2D Pipeline (Sprites, Tilemaps, Platformer Runtime)

Aether makes complete 2D games: sprite sheets with frame animation,
tilemap levels with collision layers, a deterministic platformer
runtime (gravity, coyote time, jump buffering, moving platforms,
patrol enemies, touch pickups), a follow camera, and an editor
level panel. All authored 2D state is scene data changed only
through M0 commands; the runtime simulation is deterministic and
replayable.

## Coordinate conventions (binding)

- 2D world: **X right, Y up, 1 unit = 1 meter**. An entity's 2D
  position is `Transform.position.x/y`; `z` is unused by 2D logic.
- Tilemap: the entity position is the **bottom-left corner of tile
  (0,0)**. Tile `(tx, ty)` with `ty=0` the bottom row; cell index
  `tiles[ty*width+tx]`; `0` = empty, otherwise a tileset tile id.
  Tile center = origin + `((tx+0.5)*tileSize, (ty+0.5)*tileSize)`.
- Sprites: image pixels convert through the scene setting
  `settings.twoD.pixelsPerUnit` (default 32). A sprite's pivot
  (0..1, default center horizontally, bottom for characters) anchors
  the quad at the entity position.
- Camera2D: center + `viewHeight` (world units visible vertically
  at zoom 1) + `zoom`. Screen↔world transforms are exact inverses
  (verified by round-trip tests).
- Sprite sheets: frame 0 is the top-left frame, row-major; texture
  space is u-right / v-up.

## Enabling 2D in a scene

Set `settings.twoD` (via `scene.setSetting`):

```json
{ "enabled": true, "pixelsPerUnit": 32,
  "layers": ["Background", "Default", "Foreground", "UI"],
  "background": "#87b5d9" }
```

A scene is treated as 2D when `twoD.enabled` is true or any entity
has a `Tilemap`/`Camera2D` component. `layers` is the draw-order
list (earlier = behind); unknown layers sort after known ones by
name.

## Components

| Component | Purpose |
|---|---|
| `SpriteRenderer` | texture + optional sheet, animation/frame, flipX/flipY, sort layer, orderInLayer, ySort, pivot, playing, speed, color |
| `Tilemap` | tileset + optional texture, width/height/tileSize, layers `[{name, collision, tiles[]}]` |
| `Camera2D` | zoom, viewHeight, followEntityId (`__player` = runtime avatar), smoothing, bounds, offset |
| `Collider2D` | shape aabb/circle, sizeX/sizeY, radius, offsets, isTrigger |
| `CharacterController2D` | moveSpeed, jumpSpeed, gravity, maxFallSpeed, coyoteTime, jumpBufferTime |
| `MovingPlatform2D` | points (waypoints), speed, pingpong |

A tileset is `{name, tileWidth, tileHeight, columns, tiles:[{id,
solid, name?}]}`. A cell is solid when any **collision** layer
holds a non-empty tile whose tileset entry is solid (default
true). Out-of-bounds cells are never solid.

## M0 commands

| Command | Params |
|---|---|
| `twod.setTilemap` | `entityId, tileset, texture?, width, height, tileSize, layers` — full replace, deep-validated (layer sizes, tile ids, limits) |
| `twod.paintTiles` | `entityId, edits:[{layer,x,y,tile}]` — **atomic**: one bad edit rejects the whole batch |
| `twod.setSprite` | merged `SpriteRenderer` fields (`texture, sheet, animation, frame, flipX, flipY, layer, orderInLayer, ySort, pivotX, pivotY, playing, speed, color`) |
| `twod.setCamera` | merged `Camera2D` fields; follow target must exist (`__player` allowed) |

`component.set` deep-validates these components too — there is no
validation bypass. Invalid tilemap data (wrong layer length, tile
id outside the tileset, unknown layer, out-of-bounds paint) is
rejected with the defect named and the scene hash unchanged.

## Frame animation on the G3 state machine

2D frame animation **reuses the skeletal `AnimatorRuntime`**: each
sheet animation becomes a clip (duration = frames / fps) and the
same parameters, conditions, exit-time and trigger semantics drive
it. Attach an `Animator` component with a state machine whose
states reference sheet animation names. The one documented
difference: discrete frames cannot crossfade, so the
highest-weight blend entry's frame is displayed.

The platformer runtime feeds the machine from physics truth every
step: `speed` = |vx|, `grounded`, `verticalVelocity`, and the
`jump` trigger on jump. A standard machine:

- states `idle`, `run`, `jump`, `fall` (clips = sheet animations)
- `idle→run`: speed > 0.1 and grounded; `run→idle`: speed ≤ 0.1
- `*→jump`: jump trigger; `jump→fall`: verticalVelocity ≤ 0.5 and
  not grounded; `fall→idle` / `jump→idle`: grounded

Without a state machine, `SpriteRenderer.animation` plays one
sheet animation directly. The editor's 2D panel builds the
platformer machine for you.

## The platformer runtime

When a scene is 2D, `GameRuntime` runs a deterministic fixed-step
simulation instead of the 3D controller:

- Player spawns at the `PlayerStart` entity (feet at its position),
  with `CharacterController2D` tuning and `Collider2D` half
  extents. Movement uses swept AABB collision — **no tunneling at
  any speed** — plus coyote time, jump buffering and variable jump
  height.
- `Npc` entities patrol between their `patrolPoints` x-range with
  gravity and wall flips; touching one respawns the player.
  Falling below the map respawns too. Deaths are counted
  (`playerRespawn` event).
- `Interactable` pickups collect on touch (no interact key);
  `Trigger` entities fire on enter-edge. Quests (collect/reach),
  scripts, saves and scene switches work as in 3D.
- `MovingPlatform2D` entities carry the player.
- The camera follows the player with frame-rate-independent
  smoothing, clamped to the authored bounds or the union of
  tilemap bounds.
- Input state is residue-free: pause, resume, restart and
  save/load reset the input latch, so a key held across a pause
  does not leak into the next run.

Saves store the 2D position; loading teleports the session and
resets input. Snapshots (chapter 15) and backups (chapter 16)
cover tilemap/sprite state exactly — restore is hash-verified.

## Asset import

Import PNG/JPEG/WebP through the normal pipeline (chapter 03).
Pass sprite-sheet metadata at import to validate slicing against
the real image dimensions:

```json
{ "frameWidth": 32, "frameHeight": 32, "columns": 4, "rows": 2,
  "animations": [{ "name": "run", "frames": [2,3,4,5], "fps": 9, "loop": true }] }
```

A sheet that does not fit the image, or an animation referencing a
missing frame, is rejected with the defect named. Valid sheets
record `metadata.spriteSheet` (frame count, rows, animations).
The license gate is unchanged. A missing texture at render time
shows a magenta placeholder and records a named error — it never
crashes the game or silently substitutes art.

## Editor

The **2D** tab provides: scene 2D settings; tilemap creation;
tileset editor (tile pixel size, columns, per-tile solid flags);
layer add/remove/collision toggle; a paint canvas (paint / erase /
rect-fill, one atomic `twod.paintTiles` per stroke, collision
overlay, tile + world coordinate readout); a sprite sheet editor
with animation list and preview; a platformer state-machine
builder; and Camera2D editing. In the viewport, 2D scenes use the
orthographic camera: mouse wheel zooms, Alt/middle-drag pans
(local only, never scene data).

## Sample

`samples/g2-twod/` contains a completable platformer
(`play/` — two-layer tilemap, four crystals, patrol enemy, moving
platform over a pit, goal flag), a reuse scene (`reuse/` — second
map and a 24px robot sheet on the same framework), and a perf
scene (`perf/` — 200×60 tilemap, 300 animated sprites). Assets are
procedurally generated by `tools/generate-g2-assets.mts`; scenes by
`tools/build-g2-sample.mts`. `settings.autoBot: "platformer"` makes
the exported player auto-play the level (demo/testing aid).

## Limits (honest)

- GPU real-device performance is **NOT VERIFIED**; perf numbers in
  `docs/evidence/g2/` are SwiftShader software rendering.
- No 2D skeletal/mesh deformation, 2D lighting/shadows,
  isometric/hex tilemaps, physics joints, or in-world text
  rendering in this module.
- Circle colliders move with bounded-substep circle collision;
  static circle colliders are approximated by their AABB bounds in
  the session's static set.
