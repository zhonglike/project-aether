# 14 · Visual Novels

Aether ships a complete 2D visual-novel (galgame) path: a JSON story
format, a validator, a deterministic runtime, a player mode, an editor
panel, and a static-web exporter. Use it when the game is dialogue- and
choice-driven rather than a 3D world. The sample game
`samples/vn-letters-of-the-tide/` （《潮汐信 / Letters of the Tide》) is a
complete, playable reference: 16 scenes, 2 endings, zh/en text, voiced
lines.

## 1. Story format (v1)

A story is one JSON document. Text never lives in the story — lines and
choices reference localization keys (`textKey`), and each locale file
maps keys to strings.

```jsonc
{
  "formatVersion": 1,
  "id": "my-vn",
  "titleKey": "vn.my.title",
  "version": "1.0.0",
  "startScene": "scene1",
  "characters": [
    { "id": "hero", "nameKey": "vn.my.hero",
      "expressions": { "normal": "art/hero-normal.webp", "smile": "art/hero-smile.webp" } }
  ],
  "scenes": [
    {
      "id": "scene1",
      "background": "art/bg-room.webp",
      "bgm": "tide-day",
      "sprites": [{ "character": "hero", "expression": "normal", "position": "center" }],
      "lines": [
        { "speaker": null, "textKey": "vn.my.scene1.0" },
        { "speaker": "hero", "textKey": "vn.my.scene1.1",
          "voice": { "zh-CN": "voice/scene1-1-zh.ogg", "en": "voice/scene1-1-en.ogg" } }
      ],
      "choices": [
        { "textKey": "vn.my.scene1.c0", "target": "scene2",
          "effects": [{ "flag": "trusted", "op": "set", "value": true }] },
        { "textKey": "vn.my.scene1.c1", "target": "scene3" }
      ]
    },
    { "id": "scene2", "lines": [{ "speaker": "hero", "textKey": "vn.my.scene2.0" }],
      "unlockCg": "cg1", "ending": "good" }
  ],
  "endings": [{ "id": "good", "titleKey": "vn.my.end.good", "kind": "good" }],
  "cgs": [{ "id": "cg1", "asset": "art/cg1.webp", "titleKey": "vn.my.cg1" }]
}
```

Rules the validator enforces (`validateStory` from
`@aether/visual-novel`):

- Scene, character, ending and CG ids are unique; every jump target,
  choice target, ending and CG reference resolves.
- Every scene must exit somewhere: `next`, `choices`, or `ending`.
  Dead ends and unreachable scenes are rejected with located issues
  (`scenes[3].choices[0].target` style paths).
- Size caps apply (see `VN_CAPS` in the capability manifest): scenes,
  lines per scene, choices, characters, flags.
- Unknown fields are preserved, never stripped — the format can grow
  without breaking older tools.
- With locale tables supplied, missing text keys are errors; without
  them they are warnings. Unreferenced asset files are warnings.

Flag conditions (`condition` on choices, `when` on lines) use the same
comparison truth table as visual scripting (`eq`, `ne`, `gt`, `gte`,
`lt`, `lte`, `exists`, plus `and`/`or`/`not`), with one documented
difference: equality is strict-typed (`1` never equals `"1"`), because
story flags are authored data, not live runtime values.

### Presentation and scripting extensions

The format carries the mainstream Kirikiri2/KAG feature surface
(full mapping: `docs/VN_KIRIKIRI_PARITY.md`). All fields are optional;
a minimal story needs none of them.

- **Transitions** per scene: `transition: { method, durationMs }`
  with `crossfade`, `universal` (grayscale rule image: built-in
  patterns `gradient-down`, `gradient-right`, `blinds`, `circle`, or
  a custom rule asset, plus `vague` softness), `scroll`
  (`direction`), and `mosaic`.
- **Sprite motion & filters**: `motion` (translate/zoom/rotate/fade
  with easing), `filter` (grayscale/sepia/blur/brightness/tint).
  Line-level `quake` and `flash` shake/flash the stage.
- **Layered characters**: a character may declare
  `layered: { base, dress?, faces, blinkEveryMs? }`; expression swaps
  change only the face layer, and a `blink` face toggles on a timer.
- **Particles & movie**: scene `particles: { kind: snow|rain|petals,
  count, speed }`; scene `movie: { src }` plays a video layer that
  blocks advance until it ends or the player skips it.
- **Clickable regions**: scene `regions: [{ id, rect, target }]`
  jump to a scene or a `scene:label` target.
- **Labels, call/return**: lines may carry `label`; `jump` and
  `call` target `sceneId` or `sceneId:label`; `return` pops the call
  stack (persisted in saves).
- **Conditional lines**: `when` gates a line on flags; `elseOf`
  pairs an else-branch line with its gated sibling.
- **Macros**: top-level `macros` define named line sequences with
  `${param}` substitution; a line `{ "macro": "name", "params": {...} }`
  expands them (depth cap 8).
- **Image-button choices**: a choice may carry per-locale
  `images: { normal, hover, pressed }` (per locale) to render as an
  image button instead of a text button.
- **Inline text markup** in locale strings: ruby `[base|reading]`,
  `[color=#hex]...[/color]`, `[size=...]`, `[b]`, `[shake]`,
  `[wait=ms]`, `[speed=n]`. Keep markup off voiced lines (it is
  stripped for display timing but voice text should stay clean).
- **Audio**: scene `bgm` (procedural id or file path) with
  `bgmFadeMs` crossfades and `bgmLoop: { startSec, endSec }` loop
  points for file tracks; line `se` / `seLoop` sound effects.

## 2. Runtime

`VnRuntime` is a deterministic state machine with zero DOM
dependencies:

- `start()` / `advance()` / `choose(i)` drive the story; each call
  returns events (`line`, `choices`, `scene`, `cg`, `ending`, `bgm`).
- `view()` gives the current presentation state (background, sprites,
  line, visible choices, flags).
- Backlog is a ring buffer (cap 500). Skip modes: `off`, `read`
  (skip lines already seen — judged against the read set as of the
  start of the advance, so skipping cannot eat its own tail), `all`.
- `snapshot()` / `restore()` save and load with a SHA-256 integrity
  hash over canonical JSON; tampered or foreign saves are rejected.
  Restoring does not re-apply line effects.
- `autoDelayMs(text, settings)` models auto-advance timing;
  `voiceFor(line, locale)` picks the per-locale voice file.

## 3. Playing

The player build runs a visual novel when the URL carries
`?vn=<storyId>`; it loads `vn/<storyId>/story.json` plus
`locales/<locale>.json` and the referenced art/voice files from the
same static hosting (exported packages inline the story data instead,
so they also run from `file://`). Features: title screen (new game /
continue / CG gallery / scene recollection / settings), typewriter
dialogue with a separate name window, click/Space/Enter/touch
advance, choice buttons (mouse, touch, keys 1–9, image-button
variant), auto mode (voice-aware: waits for the voice line to end),
skip modes with persisted read-text tracking and Ctrl-hold skip
(skip stops at choices), backlog (wheel-up or B) recording chosen
options with per-line voice replay, 12 save slots plus quick
save/load (F5/F9) with canvas thumbnails, chapter labels and
timestamps, an Esc/right-click system menu, CG gallery with
fullscreen view and scene recollection, hide-UI (H), settings (text
speed, auto delay, skip-unread toggle, BGM/SE/Voice volumes, message
window opacity, fullscreen, Chinese/English runtime switching), and
a procedural WebAudio ambient loop for `bgm` ids (`tide-day`,
`tide-dusk`, `tide-night`) — labeled procedural in settings, because
it is not recorded music. Voice files are optional: a missing voice
file falls back silently.

## 4. Authoring in the editor

The editor's **Visual Novel** tab edits a story directly: scene list,
per-scene background/music/next/ending selectors, line rows with
speaker picker and zh/en text fields bound to text keys, choice rows
with target pickers, a live validation report (the same validator the
player runs), an embedded runtime preview, and a one-click story
bundle download (`<id>.aether-vn.json`).

## 5. Exporting a game package

```sh
./node_modules/.bin/tsx tools/vn-export.mts [storyDir] [outRoot] [--platform web|windows|android] [--commercial]
```

The exporter validates the story, runs the license gate over every
referenced asset (commercial export is blocked by unverified assets,
exactly like 3D builds), allocates a governed output directory
(`aether_game_build/gameN`), builds a file-capable player bundle
(classic script + inlined story data), and writes `LICENSES.txt` and
`vn-package.json` (per-file SHA-256). The editor's Visual Novel tab
offers the same platform choice and shows the matching command.

- **web**: self-contained static build. Serve it from any static
  server, or open `index.html?vn=<storyId>` directly from local files
  (`file://`) — both are E2E-verified with the sample game.
- **windows**: the web payload plus a double-click launcher
  (`启动游戏.bat` + `launch.html`). Structure-verified; a real
  Windows run is NOT VERIFIED (prepared on Linux).
- **android**: the web payload plus a generated Kotlin WebView
  wrapper project (fullscreen, offline assets, saves persisted via
  WebView localStorage). Build with `./gradlew assembleDebug` on a
  machine with the Android SDK; the APK build is NOT VERIFIED until
  built and run there. See `docs/PLATFORM_MATRIX.md`.

## 6. Art and voice guidance (honest limits)

- Sprites: generate characters on a plain white background, then run
  `tools/vn-sprite-alpha.py` (border flood-fill keying, so white
  clothing inside the silhouette survives; 1px erode + feather edge;
  auto-crop). Non-white or busy backgrounds are not supported by this
  extractor. Layered characters (base + face layers) can be derived
  from same-size expression portraits with `tools/vn-layered-gen.py`
  (face ellipse extracted from each expression image; alignment is
  exact because all layers share the source canvas).
- Voice: any per-line audio file works (`voice` refs are per-locale).
  The sample voices were produced locally with espeak-ng
  (`tools/vn-voice-gen.py`) — intelligible but robotic; treat them as
  placeholders for real recordings.
- No Live2D/skeletal rigs: sprites are static images with CSS
  fade/slide transitions and expression swaps.
- Generated art carries unverified license terms and is quarantined
  by the license pipeline; the sample game is a non-commercial sample.
  Register real art through the asset library before any commercial
  export.
