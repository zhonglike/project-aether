# 12 · Localization & Accessibility

Make your game playable in Chinese and English (and more), and usable by
players who need bigger text, subtitles, remapped keys, or no flashing.
All of this ships in the engine — no AI Provider credentials are needed
for the base function. AI translation is an optional proposal layer
(section 5).

## 1. How text works

Game and editor text lives in **string tables**, never hard-coded in UI
code. A table is one JSON file per locale:

```json
{ "locale": "en", "version": 1, "entries": {
  "quest.crystals.title": "Collect 3 crystals",
  "toast.pickup": "Picked up {item} ×{count}",
  "hud.crystals": { "one": "{count} crystal", "other": "{count} crystals" }
} }
```

- Keys are stable (`quest.crystals.title`); rename a key only by adding
  the new one and migrating, never by editing meaning in place.
- Bundled tables live in `packages/localization/locales/`:
  `editor.zh-CN.json` / `editor.en.json` (editor UI, 1088 keys) and
  the game zh-CN/en/de JSON tables (player/game
  text). Add a locale by adding a file in the same shape.
- **Fallback chain**: `zh-CN → zh → en → key`. A missing key renders a
  visible marker `⟦key⟧` in dev and is recorded as a diagnostic; it
  never crashes the game. A corrupt locale file falls back the same
  way (`corrupt-resource` diagnostic) and the game still starts.
- **Placeholders** `{name}` / `{count}` are validated: a missing
  argument keeps the placeholder visible and records a diagnostic.
- **Plurals** use ICU-style categories via `Intl.PluralRules`:
  English distinguishes `one`/`other`; Chinese always uses `other`.
  Numbers and dates format per locale with `Intl.NumberFormat` /
  `Intl.DateTimeFormat`.

Core API (`@aether/localization`):

```ts
import { StringTableSet, translate, formatNumber } from '@aether/localization';
const set = new StringTableSet('en');
set.addTable(enTable); set.addTable(zhTable);
translate(set, 'zh-CN', 'toast.pickup', { item: '水晶', count: 2 });
set.report(); // { missingByLocale, diagnostics } — use in CI
```

Import/export for translators: `exportJson` / `exportCsv` /
`importJson` / `importCsv` round-trip with validation (unknown keys,
placeholder mismatch, duplicate keys and U+FFFD encoding problems are
rejected per-key with diagnostics; valid keys still import).

## 2. Putting keys in your game

- **Quests**: set `titleKey` on the Quest component (the literal
  `title` remains the fallback). Interactables take `promptKey`; NPCs
  take `displayNameKey`. The player resolves them live — switching
  language mid-game re-renders quest titles, prompts and names.
- **Scripts**: `ui.showMessage` and `ui.setObjective` accept a
  `textKey` param. When set, the key travels to the player and is
  resolved there; the literal `text` remains the fallback. Compile
  with a locale index to get warnings for missing keys:

```ts
compileGraph(graph, { localeKeys: { base: 'en', byLocale: { en: enKeys, 'zh-CN': zhKeys } } });
// → LOCALE_KEY_MISSING / LOCALE_KEY_MISSING_BASE warnings (never errors)
```

- **Exports** ship `locales/game.*.json` in the build output (kind
  `locale` in `build-manifest.json`); the license manifest is
  unchanged. Pass `locales` in the build project to ship custom
  tables.

## 3. Player language & accessibility settings

The player pause menu （设置/Settings) offers, all persisted in
`localStorage` and in save files:

- Language: zh-CN / en / de (live switch, no restart).
- HUD scale and subtitle scale (0.8–1.6).
- Subtitles: SFX cues (`[pickup chime]`), dialogue lines and system
  messages appear in a subtitle bar — every audio cue in the demo
  game has a text equivalent.
- Reduced motion: disables UI animation/transitions (camera shake and
  flashing effects must check this flag in your game code).
- Key remapping: click a binding, press a key; conflicts are reported
  and the stolen binding is reassigned, never silently duplicated.

The editor has the same ideas: header language switcher, and the
「本地化」panel (key browser, missing-key report, locale editor with
review queue, import/export). Editor UI scale and reduced-motion
toggles live in the same panel's accessibility section.

## 4. Design rules that keep text working

- Budget ~35% extra width for translations (German-length strings are
  the test case; the German game table is the overflow fixture). HUD elements
  wrap instead of clipping; test at a 640px-wide viewport.
- Fonts: the stack is `system-ui, "PingFang SC", "Microsoft YaHei",
  "Noto Sans CJK SC", sans-serif`. `uncoveredCodepoints()` flags
  codepoints the stack likely cannot render (tofu risk) — check new
  scripts before shipping them.
- Never signal status by color alone: use the icon+label descriptors
  (the exported status-descriptor map: ✓ ok, ⚠ warning, ✕ error, ℹ info, ⛔
  blocked, 🔒 quarantined) so license/quality/QA states survive
  colorblindness.
- Contrast: text pairs must meet WCAG AA (4.5:1 normal text, 3:1
  large/UI). `auditContrast()` measures pairs; the editor theme audit
  table is in docs/M35_REPORT.md.

## 5. AI translation (optional, review-gated)

`requestAiTranslations(set, provider, targetLocale)` asks a provider
for proposals. Proposals land in a **review queue** — they never
overwrite formal tables. A human approves or rejects per key
(`ReviewQueue.decide` / `applyApproved` produces a new table version).
With no credentials configured the layer reports `unavailable`
honestly and the game is unaffected (PARTIALLY VERIFIED by design).

## 6. Known limits

- RTL languages: layout is not yet mirrored; bidi text renders via
  the browser, but full RTL layout is PARTIALLY VERIFIED (see
  docs/M35_REPORT.md).
- Screen readers: key controls carry labels and the subtitle bar is
  an `aria-live` region; full screen-reader gameplay is out of scope.
- Server/Core Host diagnostic messages are data strings (Chinese) and
  are not localized; editor chrome around them is.
