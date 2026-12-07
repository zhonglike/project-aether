# 17 · Skeletal Animation (glTF)

Aether plays glTF skeletal animation as an engine capability: skinned
meshes with joints and inverse bind matrices, multiple clips,
crossfade blending, a parameter-driven state machine, and root
motion. Authored animation state is scene data changed only through
M0 commands; playback clocks are presentation state.

## Importing an animated model

Import a `.glb`/`.gltf` through the normal asset pipeline (chapter
03). Import validation deep-checks the skin and clips and rejects
corrupt assets with the concrete defect — for example an
inverse-bind-matrix count that does not match the joint count, joint
indices outside the skin, vertex weights that do not sum to 1, or an
animation channel targeting a missing node. A rejected asset never
reaches the renderer as a silently deformed mesh.

The asset record's metadata gains:

- `animationClips`: `[{name, duration, hasRootMotion}]`
- `skinsDetail`: `[{joints, jointNames, hasInverseBindMatrices}]`
- `skinnedPrimitives`, `jointCount`, `hasRootMotion`

The license gate is unchanged: animation assets go through the same
staging → validation → license → publish path as every other asset.

## The Animator component

Attach an `Animator` component to an entity whose `MeshRenderer`
references a skinned model asset:

| Field | Meaning |
|---|---|
| `stateMachine` | State-machine definition (below) or `null` |
| `clip` | Direct clip name when no state machine is set |
| `currentState` | Authored current state |
| `parameters` | Parameter values by name |
| `playing` | Playback on/off |
| `speed` | Global speed multiplier (≥ 0) |
| `rootMotion` | Extract and apply root-bone motion |

## State machines

```json
{
  "initialState": "idle",
  "parameters": [
    { "name": "speed", "type": "float", "default": 0 },
    { "name": "grounded", "type": "bool", "default": true },
    { "name": "jump", "type": "trigger", "default": false }
  ],
  "states": [
    { "name": "idle", "clip": "idle", "loop": true, "blendIn": 0.15 },
    { "name": "walk", "clip": "walk", "loop": true, "blendIn": 0.15 },
    { "name": "jump", "clip": "jump", "loop": false, "blendIn": 0.05 }
  ],
  "transitions": [
    { "from": "idle", "to": "walk",
      "conditions": [{ "param": "speed", "op": ">", "value": 0.1 }] },
    { "from": "*", "to": "jump",
      "conditions": [{ "param": "jump", "op": "==", "value": true }] },
    { "from": "jump", "to": "idle", "exitTime": 0.8,
      "conditions": [{ "param": "grounded", "op": "==", "value": true }] }
  ]
}
```

- Parameters are `float`, `bool`, or `trigger`. A trigger fires its
  transition once and is consumed.
- Conditions are AND-ed; operators `> >= < <= == !=` (`==`/`!=` only
  for bool/trigger). `from: "*"` matches any state.
- `exitTime` (0–1) delays a transition until the current state has
  played that fraction of its clip.
- Entering a state crossfades over `blendIn` seconds (or the
  transition's `duration`); blend weights always sum to 1.
- Non-looping states clamp at the clip end and report `finished`.
- Invalid definitions — duplicate states, unknown clips, unknown
  parameters, type-mismatched conditions — are rejected with the
  defect named. Nothing is guessed or silently repaired.

## M0 commands

All authored animation changes go through the command pipeline
(capability `scene.edit`, WAL-committed, undoable):

- `animation.setStateMachine` — `{entityId, stateMachine}` installs
  a validated definition (or `null` to clear it) and resets
  parameters/current state to the machine's defaults.
- `animation.setState` — `{entityId, state}` commands a state (or a
  direct clip when no machine is set). Unknown states are rejected.
- `animation.setParameter` — `{entityId, name, value}` sets an
  authored parameter; type-checked against the definition.
- `animation.setPlayback` — `{entityId, playing?, speed?,
  rootMotion?, clip?}` updates playback flags.

## Runtime behavior

In the player, `GameRuntime` owns a deterministic animator per
animated entity and feeds parameters from physics truth every fixed
step:

- Player avatar: `speed` (current horizontal speed), `grounded`,
  `verticalVelocity`, and the `jump` trigger on leaving the ground.
- NPCs: `speed` from actual movement, `grounded: true`.

The player avatar model comes from the `PlayerStart` entity: give it
a `MeshRenderer` with the character asset and an `Animator`, and the
runtime uses that model instead of the capsule stand-in.

**Root motion.** When a clip carries a root-joint translation track
and the Animator has `rootMotion: true`, the runtime extracts the
per-step root delta (loop-aware). With scene setting
`rootMotionDrive: true`, the player's commanded speed follows the
clip's root speed so feet and displacement agree. Author clips so
root speed matches your `walkSpeed`/sprint settings for the cleanest
result (the sample's walk clip moves 1.76 m per 0.8 s cycle = the
2.2 m/s walk speed).

Each entity gets its own skeleton clone and mixer: two entities
sharing one asset animate independently, and destroying an entity or
unloading an asset disposes its mixer and clone completely — no
dangling skeleton references.

Animation failures are explicit: a state machine referencing a
missing clip, or an entity whose asset has no registered clip
metadata, records an error (runtime `animationErrors`, editor panel
error list, backend `animationInfo().errors`) instead of silently
freezing or deforming.

## Editor

The Animation tab (select an entity with a model asset) shows clips,
joints, current state, blend weights and parameters; preview
controls (play/pause, speed, force state, parameter sliders) are
local-only, while "Set state", playback toggles and "Build state
machine from clips" write through M0.

## Sample

`samples/g3-animation/` contains a playable sample (collect 3
crystals, reach the goal) with an original procedurally generated
hero (16 joints; idle/walk/run/jump/fall), a reuse scene where a
quadruped robot (12 joints) is the player avatar, and a 24-hero
performance scene. Regenerate the characters with
`tools/generate-g3-characters.mts` and the scenes with
`tools/build-g3-sample.mts`.

## Limits

- Verified on the software-rendering path (SwiftShader); GPU
  real-device performance is NOT VERIFIED.
- No retargeting, facial animation, IK, or animation compression.
- Morph-target (`weights`) animation channels are validated for
  structure but not blended by the state machine.
- One skin per model is fully supported; multi-skin assets load but
  root-motion extraction uses the first skin's root track.
