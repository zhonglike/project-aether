# M35 Report — Localization & Accessibility

Date: 2026-12-05. Module: M35 (Phase 6, after M34 PASS WITH ACTIONS review #24/#25).
Status submitted for bridge review #26: **IMPLEMENTED + TESTED**; core localization,
runtime switching, editor/player accessibility **VERIFIED** within the boundaries
below; AI translation, RTL layout mirroring and full screen-reader gameplay
**PARTIALLY VERIFIED / out of scope** as stated. M27 not started. No push, no
bridge message sent by the implementer.

## 1. Boundary and scope

M35 covers: string-table localization core (zh-CN/en/de shipped), runtime
language switching in editor + player, script/world text via keys, locale
resources in exports, editor「本地化」panel with review queue, and accessibility
(UI scaling, keyboard navigation, focus indicators, WCAG AA contrast,
subtitles, reduced motion, colorblind-safe status indicators, remappable
player keys).

Out of scope / unchanged boundaries: GPU performance remains NOT VERIFIED
(all browser evidence is SwiftShader headless Chrome); Windows LockFileEx
remains NOT VERIFIED (TD-010); M34 multiplayer remains localhost/LAN co-op
only; ZaoHua host compatibility not claimed. Server/Core Host diagnostic
message strings remain Chinese data strings from the backend (the editor
chrome around them is localized); scripting registry node titles remain
English labels while script message/objective text localizes via `textKey`.

## 2. Architecture

### 2.1 Localization core — `@aether/localization` (zero DOM deps)

- `tables.ts`: `LocaleTable {locale, version, entries}`; `StringTableSet`
  with fallback chain `zh-CN→zh→en→key` (generalized: exact → language →
  base `en` → key). Missing keys render a dev-visible marker `⟦key⟧` and
  record diagnostics — never crash. `missingKeys`/`report()` produce the
  missing-key report. `loadTableFromText` turns corrupt input into an empty
  table + `corrupt-resource` diagnostic (startup never blocked).
- `format.ts`: `{name}`/`{count}` placeholder formatting with validation
  (missing arg keeps the placeholder visible + diagnostic; extra args are
  diagnosed; present-but-undefined renders empty). Plurals via
  `Intl.PluralRules` categories with `other` fallback + diagnostic.
  `formatNumber`/`formatDate` via `Intl` per locale.
- `io.ts`: JSON/CSV export/import round-trip; CSV parser handles quoted
  cells and embedded newlines. Import validation against the base table:
  unknown keys, placeholder mismatch, duplicate keys, malformed rows,
  U+FFFD encoding damage — partial success is explicit
  (`importedKeys`/`rejectedKeys`).
- `review.ts`: `ReviewQueue` — proposals (manual, imported, AI) land in the
  queue with validation problems attached; approve/reject per key;
  `applyApproved` produces a **new table version** and never mutates the
  formal table in place. `TranslationProvider` interface +
  `UnavailableTranslationProvider`; `requestAiTranslations` returns
  `unavailable`/`partial`/`ok` and provider failure never throws into
  startup.
- `a11y.ts`: `AccessibilitySettings` normalization (scales clamped
  0.8–1.6), WCAG `contrastRatio`/`auditContrast` (AA normal 4.5, large/UI
  3.0), `STATUS_DESCRIPTORS` (icon + label key + color token per status —
  never color-only), key-binding `validateBindings`/`rebind` with conflict
  and stolen-from reporting, `SubtitleTrack`, font fallback chains,
  `uncoveredCodepoints` tofu-risk helper, `overflowRisk` width estimate.

### 2.2 Resources

- Editor UI: `packages/localization/locales/editor.zh-CN.json` /
  `editor.en.json` — **1145 keys each, exact parity**. Extraction was
  scripted from editor sources to stable keys; some keys are sentence
  fragments where JSX text was split around expressions (rendering is
  parity-tested; translator-context cleanup is future debt, §6).
- Game text: `game.zh-CN.json` / `game.en.json` / `game.de.json` — **77
  keys each**. German is a full-length translation used as the long-text
  overflow evidence locale (fallback `de→en`).

### 2.3 Editor integration

- `packages/editor-ui/src/i18n.tsx` rebuilt on the core: module-level
  `t(key,args)`, `I18nProvider` persists `aether-locale`, migrates legacy
  `zh`→`zh-CN`, sets `document.documentElement.lang` and `dir`
  (`isRtlLocale`/`localeDir`). A mutable game `StringTableSet` feeds
  `getGameLocaleKeyIndex()` so panel game-table edits affect script
  validation in-session.
- `apps/editor/src/LocalizationPanel.tsx`: scope switch (Editor UI / Game
  text), target-locale selector, interface language switcher, missing-key
  report, key browser (search + per-locale missing badges), selected-key
  editor with placeholder validation, review queue with inline diff
  (common prefix/suffix highlight) and approve/reject, JSON/CSV
  import→proposals / export of the formal table, AI request button
  (reports unavailable honestly), accessibility settings (UI scale,
  reduced motion), live contrast-audit table, RTL/screen-reader scope
  notes. E2E hook `window.__aetherLocalization`.

### 2.4 Player integration

- `PlayerSettings {locale, hudScale, subtitles, subtitleScale,
  reducedMotion, bindings}` persisted to localStorage
  (`aether-player-settings`); `?locale=` overrides. Pause/settings UI:
  language select (zh-CN/en/de), HUD scale, subtitle toggle + scale,
  reduced-motion toggle, key-binding list with capture-to-rebind,
  conflict alert, reset. Subtitle bar with `aria-live="polite"` carries
  SFX cues (`sfx.pickup` etc.), dialogue and quest/system cues. HUD quest
  titles resolve via scene `titleKey`; completed quests are prefixed `✓`
  (not color-only). Save slot 1 embeds settings; load applies them.
- Runtime: `QuestDef.titleKey`, `SaveData.settings`; script
  `ui.showMessage`/`ui.setObjective` pass `textKey` through the text
  channel (keys travel as text; display layers resolve known keys,
  literals pass through). `InputSource.setMap/getMap` enables live
  remapping.

### 2.5 Script / world / export integration

- M14: `ui.showMessage`/`ui.setObjective` gained `textKey` params; the
  compiler validates keys against per-locale indexes with **warnings only**
  (`LOCALE_KEY_MISSING_BASE`, `LOCALE_KEY_MISSING`) — a missing translation
  never blocks a build. Editor compile surfaces pass `localeKeys`.
- M5/world: `BlueprintPoi.nameKey`, `BlueprintGameplay.titleKey` /
  `completeTextKey`; generation writes Quest `titleKey`, Npc
  `displayNameKey`, crystal/lever `promptKey`, gameplay-graph `textKey`.
  Demo/planner/presets use keys throughout.
- M8 export: `BuildProject.locales` (default: bundled game tables) writes
  `locales/<file>` entries; the license manifest is unchanged.
- Guide: `docs/ai-authoring/12-localization-accessibility.md` + index row;
  capability manifest + API reference regenerated; guide verifier OK.

### 2.6 Accessibility infrastructure

- `packages/editor-ui/src/accessibility.tsx`: `AccessibilityProvider`
  persists `aether-editor-a11y`, first-run reduced-motion follows the OS
  `prefers-reduced-motion`, applies UI scale via a `zoom` wrapper
  (`data-aether-a11y-root`), global `:focus-visible` outline
  `3px solid var(--aether-focus)`, reduced-motion CSS kills
  animation/transition/scroll-behavior. `editorContrastPairs()` enumerates
  20 pairs per theme (15 text @ AA normal, 5 UI-component @ AA large/UI).
- Controls/layout: native checkbox inputs, `aria-label`/`aria-pressed` on
  icon buttons, `StatusBadge` (icon + localized text), progressbar roles;
  panels are labelled regions with focusable scroll areas; tabs use
  tablist/tab semantics with roving tabindex and Arrow/Home/End keys;
  menus, tree rows, dialogs (Escape + initial focus), command palette and
  the split-pane separator (arrow-key resize) are keyboard-operable;
  toasts announce via `aria-live`. Editor viewport canvas and player
  canvas carry `role="img"` + localized `aria-label`.

## 3. Verification

### 3.1 Unit tests (M35-T01..T26)

| Suite | Result |
|---|---|
| `packages/localization` M35-T01..T18 (fallback chain, marker, placeholders, plurals, number/date, JSON/CSV round-trip + validation, review queue, corrupt-file fallback, contrast math, bindings, subtitles, tofu helper) | 18/18 PASS |
| `packages/scripting` M35-T19/T20 (`textKey` effects; compiler locale warnings) | 52/52 PASS (suite total) |
| `packages/build-export` M35-T21 (locale files in package, `LICENSES.txt` present) | 20/20 PASS (suite total) |
| `packages/world-builder` M35-T22 (generated world carries keys) | PASS |
| `packages/editor-ui` M35-T23..T26 (contrast all-pass; status descriptors icon+text in zh/en; a11y normalize + RTL detection; bundled tables zero missing keys) | 4/4 PASS |
| `packages/runtime` (clean worktree) | 54/54 PASS |

### 3.2 Browser E2E — `tests/e2e-m35-localization.mts`

Headless Chrome + SwiftShader (GPU NOT VERIFIED). Evidence:
`docs/evidence/m35/` (`e2e-summary.json` + screenshots m35-01..08).

- Editor: zh-CN panel loads with zero missing keys and zero contrast
  failures; real keyboard Tab reaches the tab list and the focus indicator
  computes `solid 3px`; ArrowRight/ArrowLeft move tab selection; a manual
  proposal stays out of the formal table until approved, then applies as a
  new version and the editor UI re-renders live; AI request returns
  `unavailable`; corrupt JSON import yields `corrupt-resource`, creates no
  proposals and the editor stays functional; UI switches zh-CN→en without
  restart (`document.documentElement.lang` follows); UI scale 1.25
  enlarges controls 25.0→31.5px; reduced-motion applies the kill rules.
- Player: scripted playthrough (`?auto=win`) reaches win in **zh-CN**
  （收集 3 颗水晶 / 与村民阿福对话， win objective 全部任务完成，你赢了！) and in
  **en** (Collect 3 crystals / Talk to Villager Afu, "All quests complete —
  you win!"); German playthrough at a 640×800 viewport: no horizontal
  overflow, long quest title inside the viewport, objective wraps without
  clipping; pause menu opens with focus on Resume, ArrowDown navigates;
  language switches de→en live; HUD scale 1.4 applies; reduced-motion
  class applies; interact rebinds to KeyF, stealing a bound key reports
  the conflict, reset restores defaults; settings persist
  (locale/hudScale/reducedMotion). Canvas tofu check: CJK + Latin glyphs
  measure positive widths under the shipped font stack, which includes
  PingFang SC / Microsoft YaHei / Noto Sans CJK SC fallbacks.

### 3.3 Contrast audit (WCAG AA) — measured

Full table: `docs/evidence/m35/contrast-audit.md` (generated by
`tools/m35-contrast-audit.mts` from shipped tokens). **40/40 pairs PASS**
after fixes. Token changes made to reach AA:

- Dark: `borderStrong #3a3a3a → #737373`; `textFaint #6b6b6b → #8f8f8f`;
  new `focus #7fd4ff`.
- Light: `borderStrong #c9c9c9 → #767676`; `textFaint #8a8a8a → #666666`;
  `danger #dc2626 → #b91c1c`; `success #16a34a → #166534`;
  `warning #d97706 → #b45309`; new `focus #005fcc`.

Measured ratios (after fixes): dark text-on-bg 16.76, textMuted-on-bg
7.85, textFaint-on-bg 6.12, danger-on-bg 7.16, success-on-bg 11.36,
warning-on-bg 11.86, focus-on-bg 12.03, borderStrong-on-bg 4.18 (UI);
light text-on-bg 16.89, textMuted-on-bg 6.96, textFaint-on-bg 5.36,
danger-on-bg 6.04, success-on-bg 6.66, warning-on-bg 4.69,
focus-on-bg 5.59, borderStrong-on-bg 4.24 (UI). The weakest text pair is
light warning-on-bg at 4.69:1 (AA normal threshold 4.5).

### 3.4 Colorblind-safe audit

`StatusBadge` (icon + localized text) now carries every status that was
previously color-only: asset-library menu/license/integrity/export states,
diagnostics severity + stale/locked states, world-builder and modeling
quality verdicts/issues, export disposition/blocking findings, script
compile/dirty + diagnostic severities, history rejected/undone/committed,
generation/external-tool task states, app mode/duplicate/missing-dependency
states, and the localization panel's own missing/contrast/review states.
Player quest completion uses a `✓` prefix in addition to color.

### 3.5 Regression

Full regression in a clean worktree of HEAD (the shared worktree carries the
parallel Tidefront project's uncommitted changes; see §6):

- `pnpm test` (AETHER_CHROME set): **808 passed / 3 skipped** across 21
  suites (localization 18, editor-ui 4, engine-core 249, scripting 52,
  physics 10, multiplayer 28, asset-pipeline 19, cli 16, asset-library
  35+3 skipped, terrain 15, providers 17, renderer 13, modeling 54,
  runtime 54, preview 24, world-builder 36, build-export 20,
  external-tools 38, perf-lab 42, core-host 41, qa-lab 23).
- `pnpm -r exec tsc --noEmit`: exit 0.
- Backend `pytest tests/ -q`: 17 passed.
- `tools/verify-agent-guide.mts`: OK (14 files, 46 commands, 64 nodes, 82 routes).
- E2E: e2e-m35-localization PASS; it03-it04 PASS; e2e-m32-qa PASS;
  e2e-m34-multiplayer PASS; e2e-m8-export PASS (G1–G4 + repeat-conversion + SDK-failure zero-pollution).

Preserved failure records from this regression (none hidden, no assertion
weakened):

- Full-parallel `pnpm test` runs on the shared 1.5-core VM repeatedly
  killed pre-existing tests at vitest's default 5000ms budget (WB-T01/02/
  06/08/09, M14-T42b, TER-T15, TER-P01, RT-T06) — each passes standalone in
  2–4s. Per the M26-ACTION-02 precedent (a time budget is not a
  correctness assertion), those tests received explicit 30s/60s budgets
  with assertions unchanged; TER-T15's `buildMs < 5000` performance
  assertion remains enforced inside its budget.
- M38-T11's 8000ms large-mesh budget measured 15786ms in one contended
  parallel run (recorded as a contaminated sample); standalone rerun
  passes within budget (modeling 54/54). The budget was not changed.
- asset-pipeline thumbnail test failed once with `spawn google-chrome
  ENOENT` because the run set `CHROME` instead of `AETHER_CHROME`;
  rerun with the correct variable passes (19/19).
- Guide verification initially failed in the clean worktree: the unit-4
  manifest regeneration had run in the shared tree and absorbed method
  names from Tidefront's uncommitted runtime/multiplayer files
  (`setMovementHints`, `avatarMovementSnapshot`, …) — APIs that do not
  exist in committed code. The manifest was regenerated from the clean
  tree in unit 6 and verification passes; the contaminated entries are
  removed.
- e2e-m8-export failed twice at `sdk-build` with empty output: the
  ForgeAX SDK build (spawnSync, output only at completion) exceeded its
  1200s budget under shared-VM load. Standalone measurement on the same
  converted project: build 17m04s PASS, package 5m14s PASS (zip sha256
  721ce4fc…). The E2E SDK budget was raised to 2400s (budget only, gates
  unchanged) and the full E2E then passed (G1–G4, repeat conversion,
  SDK-failure zero pollution).
- M35 E2E first runs failed three times for test-harness reasons, each
  diagnosed and fixed without weakening assertions: programmatic
  `.focus()` does not match `:focus-visible` (switched to real Tab
  navigation); the win objective is HUD-rendered, not `runtime.objective`
  (assert the DOM text); auto mode intentionally owns input, so pause
  checks moved to a fresh non-auto session; the player language select is
  id-addressed, not aria-labelled.

## 4. Requirement traceability (review #23)

| Requirement | Status | Evidence |
|---|---|---|
| String tables, stable keys, per-locale files (zh-CN+en min) | VERIFIED | editor 1145×2 parity, game 77×3; M35-T26 |
| Missing-key diagnostics (marker + report, never crash) | VERIFIED | M35-T02/T03; E2E corrupt-import + panel report |
| Placeholder formatting + validation | VERIFIED | M35-T04/T05/T09 |
| Plural rules (en/zh categories) | VERIFIED | M35-T06 (Intl.PluralRules) |
| Number/date formatting per locale | VERIFIED | M35-T07 |
| Versioning + fallback chain | VERIFIED | M35-T01/T03; apply bumps version (E2E) |
| JSON/CSV import/export + validation | VERIFIED | M35-T08..T10; E2E import paths |
| Runtime switching, editor + player, no restart | VERIFIED | E2E zh→en (editor), de→en (player) |
| Scene text via keys re-resolves | VERIFIED | E2E quest titles zh/en/de |
| Language persisted in settings/saves | VERIFIED | E2E localStorage + save-slot settings |
| zh/en playable + scripted win both | VERIFIED | E2E m35-05/06 + summary JSON |
| German-length overflow, small viewport | VERIFIED | E2E m35-07/08 + overflow metrics |
| Missing-glyph handling (fallback chain + tofu test) | VERIFIED | M35-T17 + E2E canvas metrics |
| UI scaling (editor + player HUD) | VERIFIED | E2E zoom 1.25 / --hud-scale 1.4 |
| Keyboard navigation (editor + player menus) | VERIFIED | E2E Tab/Arrows; layout semantics §2.6 |
| Visible focus indicators | VERIFIED | E2E computed `solid 3px` |
| Contrast audit AA + fixes | VERIFIED | 40/40 measured (§3.3) |
| Subtitles for audio cues | VERIFIED | player subtitle track + aria-live; E2E settings |
| Reduced-motion option | VERIFIED | editor CSS + player class (E2E) |
| Colorblind-safe indicators | VERIFIED | §3.4 audit list |
| Remappable player keys | VERIFIED | E2E rebind/conflict/reset |
| AI translation review workflow | PARTIALLY VERIFIED | queue/diff/approve verified with manual proposals; no provider credentials configured, layer reports `unavailable` |
| MT failure never blocks startup | VERIFIED | corrupt-resource fallback (unit + E2E) |
| M14 keys + compiler warnings | VERIFIED | M35-T19/T20 |
| M5/world text via keys | VERIFIED | M35-T22 |
| Export includes locales, license manifest unchanged | VERIFIED | M35-T21 |
| Capability manifest + guide chapter | VERIFIED | guide verifier OK |
| Editor「本地化」panel | VERIFIED | E2E m35-01..04 |

## 5. Limits (honest scope)

- **AI translation: PARTIALLY VERIFIED.** Interface + review workflow are
  implemented and tested; no translation provider credentials are
  configured, so no real MT output has been reviewed. The layer reports
  `unavailable` and base localization is unaffected.
- **RTL: PARTIALLY VERIFIED.** `document.documentElement.dir` switches from
  the locale in editor and player and RTL detection is unit-tested, but no
  RTL locale ships and layout mirroring has not been verified with a real
  RTL translation.
- **Screen readers:** editor controls, panels, status badges and the
  player subtitle region carry labels/roles/live regions. The 3D viewport
  itself is not screen-reader playable; full screen-reader gameplay is
  out of scope.
- Editor game-scope table edits apply in-session (and to script key
  validation) and export via the panel; they do not rewrite bundled
  player JSON on disk. Shipping custom game locales uses panel export or
  build-project `locales`.
- Runtime scene load does not re-validate locale keys; validation happens
  at editor compile time and in tests, and runtime fallback handles
  missing keys without crashing.
- Some editor keys are JSX sentence fragments from scripted extraction;
  rendering parity is tested, but key granularity could be improved for
  translator context (future cleanup, non-blocking).
- All browser evidence is SwiftShader software rendering; GPU performance
  and real-device feel remain NOT VERIFIED (owner PC).
- At very small viewports the pre-existing M34 multiplayer join box can
  overlap the lower part of the player pause panel (visible in
  m35-08); the pause panel scrolls and all controls remain reachable,
  but the overlay stacking is M34 UI debt, not addressed by M35.

## 6. Commits

- `cc873ab` unit 1: localization core package + M35-T01..T18.
- `345fe09` unit 2: editor localization (1145-key tables, i18n on core).
- `b59bf66` unit 3: game localization + player accessibility.
- `a8a65b0` unit 4: script/world/export/guide integration.
- `91b5d42` unit 5: localization panel + accessibility infra + contrast fixes.
- Unit 6 (this commit): E2E, evidence, this report, state files, test-budget hardening, clean-tree manifest regeneration.

Shared-worktree note: the parallel Tidefront project has uncommitted
changes in this worktree (movement-core, physics/runtime files). They were
not touched, reverted or committed; M35 regression ran in a clean worktree
of HEAD. Shared-tree failures observed during development
(`collider.aabb` type/test errors) trace to those uncommitted files, not
to M35.
