# VN Report — Visual Novel Support + Sample Game (Engine 2.2.0)

Date: 2026-12-07 · Branch: `vn-galgame` · Status: ready for bridge review
(not pushed, no release published)

## 1. Boundary

What this unit delivers: a complete 2D visual-novel (galgame) path for
Project Aether — story format, validator, deterministic runtime, player
presentation, editor authoring panel, governed multi-platform export —
plus a complete original sample game. The feature surface targets
Kirikiri2/KAG parity (mapping in `docs/VN_KIRIKIRI_PARITY.md`):
transitions (crossfade/universal rule-image/scroll/mosaic), layer
motion/quake/flash/filters, layered characters with blink, weather
particles, movie layer, ruby + inline text effects, voice-aware
auto/skip with persisted read-tracking, BGM/SE/Voice channels, 12
save slots with thumbnails, persistent system variables, CG gallery +
scene recollection, image buttons and clickable regions, and
scripting (variables, conditionals, labels, call/return, macros).
What it does not deliver: TJS2 VM, XP3/TLG formats, native plugins,
Live2D/E-mote rigs, recorded music, studio voice acting, multi-story
packages, or any commercial-use clearance for the sample art.

## 2. Implemented

### 2.1 `@aether/visual-novel` (new package, zero DOM dependencies)

- `src/model.ts` — story format v1: scenes (background, bgm, sprite
  placements [character/expression/left-center-right], lines
  [speaker/textKey/per-locale voice/sfx], choices [textKey/target/
  condition/effects], `next` jumps, `ending` markers, `unlockCg`),
  characters with expression maps, endings, CGs. Size caps in
  `VN_CAPS`.
- `src/validate.ts` — located issues (`scenes[3].choices[0].target`);
  dangling targets, duplicate ids, dead ends and unreachable scenes
  are errors; unknown fields are preserved; missing locale keys are
  errors when locale tables are supplied, warnings otherwise.
- `src/flags.ts` — condition evaluation mirroring the visual-scripting
  comparison truth table (`eq/ne/gt/gte/lt/lte/exists/and/or/not`).
  Documented difference: equality is strict-typed (story flags are
  authored data, not live runtime values).
- `src/hash.ts` — pure-TS SHA-256 (verified against the FIPS vector)
  and canonical JSON that matches JSON round-trip semantics exactly
  (undefined object values dropped). This mattered: the first E2E run
  caught saves failing integrity after a localStorage round-trip.
- `src/runtime.ts` — deterministic `VnRuntime`: events from actions,
  backlog ring (cap 500, records chosen options), skip off/read/all
  (read judged against a snapshot taken at advance start — a live-set
  bug was found and fixed by tests), save snapshot/restore with
  integrity hash (restore never re-applies line effects; sprites
  recomputed from the scene; mid-choice saves restore the pending
  choices with exact flags), `voiceFor`, `autoDelayMs`, `slotMeta`.
- Parity extensions: line labels + `scene:label` targets, call/return
  stack (cap 32, persisted), conditional lines (`when`/`elseOf`),
  clickable regions, movie blocking, `startAt` for scene
  recollection, persisted read/CG seeding. `src/macros.ts` expands
  named macros with `${param}` substitution (depth cap 8) before
  validation. Model additions: transitions (incl. universal rule
  patterns), sprite motion/filters, layered characters, particles,
  chapter keys, BGM loop points/fades, per-locale choice images.

### 2.2 Player VN mode (`apps/player/src/vn.ts`, `?vn=<storyId>`)

### 2.2 Player VN mode (`apps/player/src/vn.ts`, `?vn=<storyId>`)

Title screen (new game / continue / CG gallery / recollection /
settings), double-buffered background transitions (crossfade,
universal rule-image with 14 threshold masks, scroll, mosaic),
layered sprites (base/dress/face + blink timer) with motion
(translate/zoom/rotate/fade + easing) and filters (incl.
alpha-masked tint), quake/flash, weather particle canvas, movie
layer (blocks advance, skippable), clickable regions, separate name
window, typewriter dialogue with inline markup (ruby/color/size/
bold/shake/wait/speed), choice buttons (click, touch, keys 1–9,
image-button variant with hover/pressed states), voice-aware auto
mode, Ctrl-hold skip (stops at choices), wheel/B backlog recording
chosen options with per-line voice replay, 12 save slots + quick
save/load (F5/F9) with canvas thumbnails and chapter labels,
persistent system variables (CGs/endings/read set/visited scenes),
CG gallery with fullscreen view + scene recollection, Esc/right-click
system menu, hide-UI (H), config (text speed, auto delay,
skip-unread, three volumes, window opacity, fullscreen, zh/en
runtime switching), BGM procedural crossfade + file tracks with loop
points, SE channels, per-line voice playback, aria-live dialogue
region. E2E hooks: `window.__vn`, `?vnauto=good|normal` scripted
driver. Exported packages inline story data (`vn-data.js`) so the
same build runs from `file://`.

### 2.3 Editor VN panel (`apps/editor/src/VnPanel.tsx`)

Scene list + add scene; per-scene background/BGM/next/ending
selectors; line rows (speaker picker, zh/en text fields bound to text
keys); choice rows with target pickers; live validation report using
the same validator; embedded runtime preview (real `VnRuntime`, real
art; presentation effects such as transitions/particles/movie are
player-only — preview fidelity is Partial); platform selector
(HTML/Windows/Android) wired to the same export pipeline (bundle
carries `targetPlatform` + the exact CLI command, shown in-panel);
story-bundle JSON download. 25 editor UI keys (zh/en parity kept).

### 2.4 Export (`tools/vn-export.mts`)

Validates the story, runs the license gate over all referenced assets
(commercial export blocked by unverified assets), allocates a governed
output directory (`aether_game_build/gameN`), builds a
file-capable player bundle (classic-script IIFE via
`apps/player/vite.export.config.ts` + inlined `vn-data.js`), writes
`LICENSES.txt` and `vn-package.json` with per-file SHA-256.
Platforms: **web** (static server + `file://`, both E2E-verified),
**windows** (web payload + launcher, structure-verified; real Windows
run NOT VERIFIED), **android** (generated Kotlin WebView wrapper
project with offline assets; APK build NOT VERIFIED — no Android SDK
in this environment). `--commercial` exits 2 (blocked). The asset
pipeline gained WebM/MP4 container detection + validation so movie
assets pass governed import (`packages/asset-pipeline`, +1 test).

### 2.5 Sample game 《潮汐信 / Letters of the Tide》 (content v1.0.0)

Original story: lighthouse keeper's daughter 林汐 (Lin Xi) receives
letters postmarked tomorrow; childhood friend 陈屿 (Chen Yu). 16
scenes, 122 lines (63 spoken), 4 choice points (one decides the
ending; one option is trust-gated), 1 CG (`cg_lamp`), 2 endings
(good 灯塔的光 / normal 退潮之后）, 141 localization keys in zh/en
parity, 126 voice files. Parity exercises built into the content: OP
movie, ruby + inline effects, image-button choice, universal blinds
transition, quake, BGM crossfade, clickable window region with label
jump, conditional lines, a macro, particles, scroll/mosaic
transitions, layered heroine with blink. Generated deterministically
by `tools/vn-story-gen.py`; validator clean (0 issues). Scripted
playthroughs verified: picks [0,0,0] → good + CG; [1,1,1,1] → normal;
divergence proven at unit level (A vs B first differ at
`ch1_open_now` vs `ch1_wait`, trust-gated choice hidden on the
low-trust path).

## 3. Art and voice status

- Art: 7 originals (4 from the main agent: heroine sprite, second
  character sprite, harbor-dusk background, lighthouse CG; + 3
  generated in this unit: lighthouse interior, harbor street, heroine
  smile expression via image edit — identity preserved, visually
  verified). Parity assets derived locally: layered heroine
  (base + face-normal/smile/blink via `tools/vn-layered-gen.py`,
  composite alignment visually verified), 12 image-button PNGs
  (PIL + MiSans), OP movie `movie/op.webm` (ffmpeg lavfi + MiSans
  title card, 6 s). Generation sidecars had signed URLs redacted,
  keeping hashes and snapshot ids
  (`samples/vn-art/generation-evidence.json`).
- Sprite alpha: border flood-fill white-keying
  (`tools/vn-sprite-alpha.py`) — interior whites (the heroine's
  sweater) survive; 1px erode + feather; auto-crop. Visually verified
  fringe-free in E2E screenshots. Limit: requires plain white
  backgrounds.
- License governance: all 24 registered files (art incl. layered
  faces + buttons, and the movie) imported through the governed
  asset-library with unverified license records → quarantine 24/24;
  commercial export blocked; non-commercial export passes with
  manifest (`tools/vn-register-art.mts`,
  `docs/evidence/vn/art-registration.json`). The sample is
  non-commercial only.
- Voice: local espeak-ng route exists (no credentials needed), so all
  63 spoken lines were synthesized in both languages (126 files,
  2.5 MB, opus 24 kHz mono): 林汐 `cmn+f3`/`en+f3`, 陈屿 `cmn+m3`/
  `en+m3` (`tools/vn-voice-gen.py`). Honest label: robotic sample
  voices, not studio acting. Playback interface + silent fallback for
  missing files are implemented regardless.
- BGM: procedural WebAudio loop, labeled in the settings UI. Not
  recorded music.

## 4. Test evidence

| Check | Result |
|---|---|
| `@aether/visual-novel` unit tests | 42/42 PASS (validator, determinism, save integrity incl. JSON round-trip, backlog choice records, flags, skip modes, labels/call-return, conditionals, macros, regions, movie blocking, mid-choice save/restore, A-vs-B divergence to different endings on the real sample) |
| `@aether/asset-pipeline` tests | 20/20 PASS (incl. new WebM/MP4 detection; thumbnail test requires `google-chrome` on PATH — environment requirement, passes with Chrome present) |
| Player + editor typecheck, production builds | PASS |
| E2E `tests/e2e-vn-galgame.mts` | PASS — manual UI drive (title → OP movie → ruby → choices → keyboard branch → backlog choice record → layered composite → save thumbnail + chapter label → hide-UI → image-button choice → universal transition → particles → auto mode → region label jump → conditional line → trust-gated choice shown (3) → read-tracking persists across reload → voice decode), scripted playthroughs good-zh / normal-zh / good-en (mid-game save→restore, CG unlock), skip stops at choices, trust-gated choice hidden on low-trust path (2), scene recollection replays, CG fullscreen |
| E2E `tests/e2e-vn-export.mts` | PASS — web package structure + classic-script/inline-data checks; static-server playthrough → good ending; `file://` playthrough → normal ending; Windows package structure + honest README; Android wrapper structure (Gradle/Manifest/MainActivity/assets) + no-APK-claimed check |
| E2E `tests/e2e-vn-editor.mts` | PASS — real editor build + live backend: VN tab renders, platform selector switches web→android updating the export command, sample scenes listed, screenshot `vn-11-editor.png` |
| Art registration (`tools/vn-register-art.mts`) | PASS — 24/24 quarantine, commercial blocked, non-commercial passes |
| Export (`tools/vn-export.mts`) | PASS — web/windows/android packages written; `--commercial` exits 2 (blocked) |
| Full regression | see §6 |

Screenshots (headless Chrome, SwiftShader; VN presentation is
DOM/CSS, no WebGL — GPU performance NOT VERIFIED):
`docs/evidence/vn/vn-01-title.png` … `vn-10-cg-full.png`,
`vn-11-editor.png`, summary `e2e-summary.json`.

Failures found and fixed during this unit (kept on record):
1. Skip-read judged the live read set, so showing a line marked it
   read and skip ate its own tail → snapshot semantics + regression
   test.
2. Canonical JSON hashed `undefined` as `null`, so saves failed
   integrity after a localStorage JSON round-trip (caught by E2E, not
   by unit tests) → canonical form now matches JSON round-trip
   semantics + regression tests.
3. Export CLI initially wrote inside the source tree; the governed
   allocator rejected it (`PATH_INSIDE_SOURCE`) → default governed
   build root used.
4. Skip-all in one advance passed through the pier scene without
   resting there (E2E harness assumed line-by-line advance) → E2E
   resets skip mode before scene assertions; runtime semantics kept.
5. Read-tracking showed 0 after reload because the runtime seeded its
   read set only in `start()` → constructor now seeds immediately
   (unit + E2E covered).
6. Movie asset import failed governed validation (`unknown` format)
   → asset pipeline gained WebM (EBML+DocType, Matroska rejected) and
   MP4 detection/validation with tests.

## 5. Status separation

- IMPLEMENTED: story format/validator/runtime (incl. Kirikiri-parity
  scripting), player VN mode (full presentation surface), editor
  panel with platform export choice, multi-platform export CLI,
  sample game exercising the parity features, voice synthesis
  pipeline, sprite/layered alpha tools, WebM/MP4 asset-pipeline
  support.
- TESTED: unit tests 42/42 + asset-pipeline 20/20; player E2E (both
  endings zh+en, save/restore, CG, recollection, transitions, auto/
  skip, conditional choices, read-tracking); export E2E (static +
  `file://` playthroughs, Windows/Android structure); art governance
  chain; commercial export block.
- VERIFIED (reproducible evidence): the above, in headless Chrome on
  this VM. Evidence in `docs/evidence/vn/`. Per-platform: Web
  VERIFIED (static + file://, sample scope); Windows EXPERIMENTAL
  (structure only, real run NOT VERIFIED); Android EXPERIMENTAL
  (wrapper generated, APK build NOT VERIFIED — no SDK here).
- PARTIALLY VERIFIED / NOT VERIFIED: real-device playback and GPU
  performance (headless evidence only); voice quality is robotic TTS
  (playback verified, acting quality not claimed); BGM is procedural
  (loop points apply to file tracks only); editor preview does not
  render presentation effects; blink is a two-frame toggle; sample
  art license terms unverified by design (quarantined).

## 6. Regression (2026-12-07, worktree `aether-vn`, branch `vn-galgame`)

- `pnpm typecheck` (all packages): exit 0.
- `pnpm test` (recursive): all packages pass except load-sensitive
  timing flakes documented below. Per-package: visual-novel 42/42,
  engine-core 249/249, scripting 52/52, runtime 54/54, asset-pipeline
  20/20, asset-library 35 passed + 3 skipped, localization 18/18,
  multiplayer 28/28, modeling 54/54, external-tools 38/38,
  build-export 20/20, perf-lab 42/42, preview 24/24, qa-lab 23/23,
  world-builder 36/36, plugin-sdk 7/7, plugin-host 28/28 (standalone
  rerun), cli 16/16, editor-ui 4/4, physics 10/10, terrain 15/15,
  renderer 13/13, providers 17/17.
- Backend pytest: 17/17 (with the main worktree venv linked in; the
  2 restart tests initially failed on the missing worktree `.venv`
  path — environment, not code).
- Regression E2Es: `tests/e2e-editor.mts` PASS,
  `tests/e2e-m15-preview.mts` PASS, plus the three VN E2Es
  (galgame/export/editor) PASS.
- Capability manifest regenerated; `verify-agent-guide` OK
  (16 files, 46 commands, 64 nodes, 97 routes).

Failure records (kept, not hidden):

1. `core-host` LOCK-T15/T16/T17/T18 rotate failures across runs
   (batch run: T15+T16; standalone: T15+T17+T18; single-file: T18;
   T18 alone: PASS in 6.7 s vs 25.3 s in the failing run). These are
   watchdog/fence timing tests on a 1.5-core VM under sibling-task
   load (load average ≈5.8); this branch changes core-host only by
   version number (`git diff` on `services/core-host/src/` is empty).
   Recorded as pre-existing load-sensitive flakes; assertions were
   not weakened. Quiet-environment rerun belongs to the bridge
   review / M26-ACTION-02 discipline.
2. `runtime` recursive run reported a vitest worker RPC timeout
   (`onTaskUpdate`) with all 54 tests passing; standalone rerun
   54/54 clean.
3. `plugin-host` M27-T27 failed once in the batch run
   (rate-limit timing); standalone rerun 28/28.
4. `engine-core` first recursive run hit `ENOSPC` on the 512 MB
   `/tmp` tmpfs (shared with sibling tasks); rerun with a
   workspace `TMPDIR` passed 249/249.
5. `asset-pipeline` thumbnail test requires `google-chrome` on PATH
   (environment requirement; passes with Chrome present).

## 7. Limits and follow-ups

- Sprite alpha extraction requires plain white backgrounds; busy or
  colored backgrounds need a different keyer.
- Chen Yu has a single expression (normal); Lin Xi has normal+smile.
- Story format v1 packages one story; no multi-story bundles, no
  in-story image hotspots, no Live2D/rigs, no lip-sync.
- Voice files are per-locale static assets; no streaming TTS at
  runtime.
- The editor panel edits the bundled sample or a blank template;
  loading arbitrary story files from disk into the panel is future
  work (bundle export exists; import UI does not).
- Real-device acceptance (owner PC/phone) still pending, as with the
  rest of the engine.
