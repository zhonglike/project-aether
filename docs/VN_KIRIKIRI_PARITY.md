# Kirikiri2 / KAG Feature Parity — Visual Novel Support (Engine 2.2.0)

Scope: the mainstream KAG3/KAGEX author-facing feature surface of
Kirikiri2. Kernel internals are out of scope by design (see the last
section). Status vocabulary: **Implemented** (works, with automated
evidence), **Partial** (closest equivalent shipped, gap stated),
**Out of scope** (deliberately excluded, reason stated).

Evidence: `packages/visual-novel/test/` (42 tests),
`tests/e2e-vn-galgame.mts` (player E2E, PASS),
`tests/e2e-vn-export.mts` (export E2E, PASS),
`tests/e2e-vn-editor.mts` (editor panel E2E),
`docs/evidence/vn/` (screenshots, registration evidence).

## Presentation

| Kirikiri2 / KAG feature | Status | Aether equivalent & notes |
|---|---|---|
| Crossfade transition (`[trans method=crossfade]`) | Implemented | `transition: {method:'crossfade'}`; double-buffered background layers; E2E asserts completion. |
| Universal transition with grayscale rule image (`method=universal rule=... vague=`) | Implemented | `method:'universal'` with `rule` (built-in pattern name or custom grayscale image asset) + `vague` softness; 14 precomputed threshold mask frames. Built-in rules: `gradient-down`, `gradient-right`, `blinds`, `circle`. Sample game uses `blinds`. |
| Scroll transition (4 directions) | Implemented | `method:'scroll'`, `direction: left/right/up/down`. |
| Mosaic transition | Implemented | `method:'mosaic'` (canvas pixelation steps). |
| Fore/back double-buffer layer semantics | Implemented | Background double buffer (back layer fades in over fore); transition completion signalled (`data-transition-done`). |
| Layer motion (`[move]` with accel/decel) | Implemented | Per-sprite `motion` (translate/zoom/rotate/fade, duration, delay, easing linear/ease-in/ease-out/ease-in-out). |
| Quake (`[quake]`) | Implemented | Line-level `quake: {x, y, durationMs}`; sample game shakes on the pier shout/silent lines. |
| Flash (`[flash]`) | Implemented | Line-level `flash: {color, durationMs}` overlay fade. |
| Image filters (grayscale/sepia/blur/brightness/tint) | Implemented | Per-sprite `filter` via CSS filters; tint uses an alpha-masked color overlay so transparency is preserved. |
| Character layering (base + face + dress) | Implemented | `layered: {base, dress?, faces}`; expression swap changes only the face layer. Sample: Lin Xi base + normal/smile faces. |
| Blink animation | Partial | Two-frame blink timer mechanism implemented (`blinkEveryMs`, face `blink`). Sample blink frame is a drawn-eyelid variant derived from the smile portrait — a simple two-frame toggle, not a multi-frame eyelid animation. |
| Weather particles (snow/rain/petals) | Implemented | Scene `particles: {kind, count, speed}` canvas layer. Sample uses petals + rain. |
| Movie layer (`[movie]`) | Implemented | Scene `movie: {src}`; blocks advance until end or skip button; muted-autoplay fallback. Sample ships a 6 s OP (`movie/op.webm`). |
| Live2D / E-mote rigs | Out of scope | No Live2D/E-mote runtime; characters are layered stills + motion/filters. |

## Text

| Feature | Status | Notes |
|---|---|---|
| Ruby / furigana (`[ruby]`) | Implemented | Inline markup `[base\|reading]` rendered as `<ruby>`; sample has a ruby line on the lighthouse narration. |
| Inline color/size/bold | Implemented | `[color=...]...[/color]`, `[size=...]`, `[b]`. |
| Shake text | Implemented | `[shake]...[/shake]`. |
| Timed wait in text | Implemented | `[wait=ms]` pauses the typewriter. |
| Per-line speed override | Implemented | Line `speed` (chars/sec) + `[speed=...]` markup. |
| Separate name window | Implemented | Speaker name in its own window above the message window; hidden for narration. |
| Message-window opacity setting | Implemented | Config slider (persisted). |
| Hide UI (H / right-click) | Partial | H key + system-menu item hide/show UI; click restores. Right-click opens the system menu instead (KAGEX-style menu), so right-click does not hide UI — deliberate resolution of the two conflicting KAG conventions. |
| Auto mode with voice-aware wait | Implemented | Auto advances after voice end + configured delay (or delay alone when no voice). |
| Skip mode + "skip unread" toggle | Implemented | Skip-read / skip-all modes; skip stops at choices and unread text (skip-read). |
| Read-text tracking persisted | Implemented | Read line set persisted in system variables; survives reload (E2E-asserted). |
| Ctrl-hold skip | Implemented | Holding Ctrl fast-forwards; releasing stops; stops at choices. |
| Backlog via mouse wheel | Implemented | Wheel-up opens backlog; wheel-down closes at bottom. |
| Voice replay in backlog | Implemented | Per-line replay button when the line has a voice asset; R key replays current line. |
| Backlog records chosen options | Implemented | Choice entries (`▸ 选择：…`) in backlog, persisted in saves. |

## Audio

| Feature | Status | Notes |
|---|---|---|
| BGM / SE / Voice channels, independent volume | Implemented | Three volume settings, persisted. |
| BGM fade in/out, crossfade | Implemented | Procedural BGM crossfades between scenes; file tracks crossfade with `bgmFadeMs`. |
| BGM loop points | Partial | Loop start/end points supported for file tracks (`bgmLoop`). The bundled procedural ambient loop has no loop points (it is a continuous WebAudio loop, honestly labeled procedural — not a composed track). |
| SE one-shot + loop | Implemented | Line `se` / `seLoop` via WebAudio (procedural tones) or file assets. |
| Per-line voice binding | Implemented | `voice` asset ref per line; sample ships 126 synthesized voice files (local espeak-ng, robotic sample voices — replaceable by recorded voice with no code change). |
| Voice repeat | Implemented | R key + backlog replay buttons. |

## System

| Feature | Status | Notes |
|---|---|---|
| Save slots ≥12 with thumbnail + timestamp + chapter label | Implemented | 12 slots + quick slot; canvas-snapshot thumbnails, chapter label, line preview, timestamp. |
| Quick save / quick load | Implemented | F5/F9 + system-menu buttons. |
| In-game system menu (Esc / right-click) | Implemented | Save/load/backlog/gallery/config/title entries. |
| Persistent system variables | Implemented | CG unlocks, endings seen, read-text set, visited scenes stored separately from slot saves (`aether-vn-system-<storyId>`). |
| CG gallery (locked/unlocked, fullscreen) | Implemented | Gallery grid with locked placeholders; click opens fullscreen view. |
| Scene recollection | Implemented | Visited scenes replayable from the gallery's recollection tab; exits back to gallery on scene change. |
| Config screen | Implemented | Text speed, auto delay, skip-unread toggle, BGM/SE/Voice volumes, window opacity, fullscreen toggle, language. |
| Keyboard map (Enter/Space, Ctrl, A, S, L, H, Esc, wheel, 1–9) | Implemented | All bound; digits select choices; B opens backlog; R replays voice; F5/F9 quick save/load. |
| Image buttons (normal/hover/pressed) | Implemented | Choice options may carry per-locale button images with hover/pressed swaps. Sample: the tell/secret choice uses image buttons (zh + en). |
| Clickable image regions (province) | Implemented | Scene `regions` with rect + target (scene or `scene:label`); sample: the lighthouse window region jumps to a label line. |
| Save/load restores flags exactly (incl. mid-choice) | Implemented | Save snapshot carries flags + pending choices; restoring a mid-choice save re-presents the same choices (unit-tested). |
| Save integrity | Implemented | SHA-256 over canonical JSON; tampered saves rejected. |

## Scripting (story model)

| Feature | Status | Notes |
|---|---|---|
| Variables & flags (numeric + boolean) | Implemented | Flag store with set/add/sub; strict-type equality in conditions (documented divergence from M14's truthiness where applicable). |
| Conditionals (if/else) | Implemented | Line `when` conditions + `elseOf` groups; conditional choices via `condition`. |
| Jump / call / return to labels | Implemented | Line `label`s, `jump` targets `scene:label`, call/return stack (depth cap 32, persisted in saves). |
| Macros with parameters | Implemented | Named command sequences expanded at load (`${param}` substitution, depth cap 8, located validation errors). |
| Choice options conditionally shown | Implemented | `condition` on choices; sample: the "together" option appears only with trust ≥ 1 (E2E asserts 3 vs 2 options). |
| Story validation | Implemented | Dangling targets/labels, duplicate ids, missing locale keys, dead ends rejected with locations; unknown fields preserved. |
| TJS2 scripting VM | Out of scope | No TJS2 interpreter; logic is declarative (flags/conditions/macros) by design. |
| XP3 archive / TLG image formats | Out of scope | Packages are plain web assets (JSON + webp/png/ogg/webm); no XP3/TLG support. |
| Native DLL plugins | Out of scope | Web player; extension is via the story model + engine plugin system, not Kirikiri DLLs. |

## Platform export

| Target | Status | Notes |
|---|---|---|
| HTML/Web (static server) | Implemented + verified | Exported sample completes title → choice → ending in headless Chrome from a static server (`tests/e2e-vn-export.mts`). |
| HTML/Web (`file://`) | Implemented + verified | Classic-script bundle + inlined story data (no `fetch` of local JSON); same E2E completes a playthrough from `file://`. Saves use localStorage where the browser permits it. |
| Windows portable | Partial | Package structure verified (launcher + payload is the VN build); real Windows run **NOT VERIFIED** (prepared on Linux). |
| Android | Partial | Complete Kotlin WebView wrapper project generated (offline assets, localStorage persistence, fullscreen); **APK build NOT VERIFIED** — no Android SDK in the generating environment; build steps ship in the project README. |

## Honest residuals

- Editor VN preview renders text/choices/sprite placement but not the
  full presentation layer (transitions, particles, movie, filters are
  player-only); preview fidelity is Partial.
- Sprite alpha extraction requires a plain (white) background source;
  arbitrary-background cutouts are not supported.
- Chen Yu has a single expression portrait (no layered faces); Lin Xi
  is fully layered.
- Sample voices are espeak-ng synthesized (robotic); they prove the
  voice pipeline, not voice acting quality.
- BGM is a procedural WebAudio ambient loop, not composed music.
- No real-device (Windows/Android/iOS) run evidence yet; see
  `docs/PLATFORM_MATRIX.md`.
