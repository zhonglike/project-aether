# 05 — UI, audio, animation

**When to use:** presenting game state to the player — HUD, objectives,
messages, sound cues, motion. **Inputs:** runtime events, flags, script
nodes. **Outputs:** a readable, audible, moving game.

## The shipped player HUD

The exported player (`apps/player`) renders a DOM HUD driven by runtime
state — no authoring needed for the basics:

| Element | Shows |
| --- | --- |
| `#quest-list` | Each quest title with progress/count; completed quests styled done |
| `#inventory` | Item counts (built-in names for `crystal`/`medal`; other items show their itemId) |
| `#prompt` | `E` + the current interact prompt when a target is in range |
| `#objective` | The current script objective (`rt.objective`), hidden when empty |
| `#toast` | Transient messages from `pickup`/`questComplete`/`message`/`npcTalk` events |
| `#status` | Scene name + runtime status line |
| `#help`, `#pause`, `#loading`, `#crosshair` | Controls help, pause menu (resume/save/load/restart/screenshot), loading state |

Drive it from scripts: `ui.setObjective` sets the objective line,
`ui.showMessage` posts a toast. Quest titles and prompts are
author-controlled strings on the `Quest`/`Interactable` components.

Honest limitations of the shell: the `npcTalk` toast text is a fixed demo
line regardless of which NPC you talk to — put real dialogue in
`ui.showMessage` from an `event.onNpcTalk` chain. Item display names
beyond the built-ins fall back to the raw `itemId`, so choose readable
item ids. Shell chrome text is built-in zh-CN; your quest/objective text
is yours.

## Custom shells: the GameUi model

For a custom frontend, `@aether/runtime` provides a widget model:
`GameUi` (`add`, `get`, `setText`, `setValue`, `setVisible`, `click`,
`list`, `onChange`) and `createHud(ui)`, which adds a `health` bar, a
`score` label, and an `objective` label. The shipped player does not use
`GameUi` — it renders DOM directly — so treat `GameUi` as the model for
your own shell, and mirror runtime state (`rt.objective`, quest progress,
inventory) into it each frame.

UI quality is machine-checked: the QA UI detector flags
`UI_BINDING_MISSING`, `UI_TEXT_OVERFLOW` (text width budget 420 by
default), and `UI_DUPLICATE_ID` (duplicate quest ids, dangling bindings).
Keep objective strings short and quest ids unique.

## Audio: procedural first

`AudioEngine` mixes four buses (`master`, `music`, `sfx`, `voice`) with
positional playback (`play(buffer, {bus, volume, loop, position,
reverb})`, HRTF panner) and `setBusVolume`/`getBusVolume`. In the
browser, `init()` must run from a user gesture.

No audio files? The runtime emits named cues and `playBlip(name)` renders
them procedurally: `pickup`, `questComplete`, `trigger`, `interact`,
`talk` (unknown names fall back to a default tone). Scripts request cues
with `audio.playSfx` (param `name`, capability `audio.play`). Every cue
the runtime emits is recorded in `rt.sfxRequests`, so headless tests can
assert "the pickup sound fired" without a sound card. For real audio
assets, import `wav`/`mp3`/`ogg` through the
[asset pipeline](03-asset-pipeline.md) and `decode` them into buffers.

## Animation: procedural, honestly scoped

What ships today:

- **Player avatar:** `animState` (`idle`, `walk`, `run`, `jump`, `fall`)
  derives from physics truth; `avatarBob()` adds walk/run bob (0.06/0.09
  amplitude); the avatar yaws with movement; third-person camera orbits
  with raycast pull-in (`cameraToggle` switches first/third person).
- **Interactable crystals spin** continuously (`rotation.y` advances with
  play time) — a free "this is collectible" signal.
- **Script-driven clips:** `anim.play` (params `entityId`, `clip`) and
  `anim.setSpeed` set the `Animation` component's clip/speed/playing
  state; `AnimationStateMachine` (`@aether/renderer`) sequences states
  for custom shells.
- **NPC motion:** patrol/chase movement with facing is itself the
  animation read; mode changes are observable in tests.

Not verified: skeletal GLTF animation playback. The shipped avatar is a
procedural capsule with bob; do not claim skeletal support in your game
until real-device evidence exists. Frame timing uses `performance.now()`
(no deprecated clock APIs).

## Success checks

- Headless: `rt.objective` follows your script's objective chain;
  `rt.sfxRequests` includes each expected cue at least once.
- Browser: `--dump-dom` of the served build contains the quest title,
  scene name, and objective text; a screenshot shows the HUD over the 3D
  scene (SwiftShader labeled as such).
- Animation: `animState` transitions idle→walk→run under input;
  `avatarBob()` > 0 while walking; a crystal's `rotation.y` changes
  between frames; an `anim.play` clip is reflected in the `Animation`
  component.
- QA UI detector: zero `UI_*` errors.

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Objective line empty | `ui.setObjective` never ran or text unwired | Wire `math.constString` → `text`; check `rt.objective` headlessly |
| No sound in browser | `AudioEngine.init()` before a user gesture | Init on first input; verify via `sfxRequests` in tests |
| Toast shows demo dialogue | Built-in `npcTalk` toast | Use `ui.showMessage` for real dialogue |
| `UI_TEXT_OVERFLOW` | Objective/prompt too long | Shorten strings; keep prompts to a phrase |
| Avatar frozen | Runtime not stepping, or `pause` latched | Step with `FIXED_DT`; check `rt.phase` |

## Platform limits

DOM HUD and procedural audio behave identically across browsers. WebGL2
rendering in headless CI runs on SwiftShader — visuals are representative,
performance is not (GPU performance NOT VERIFIED). Real-device checks
remain the owner's PC step.
