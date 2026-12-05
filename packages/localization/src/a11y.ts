// M35 accessibility models: settings, WCAG contrast math, colorblind-safe
// status descriptors, key remapping validation, subtitle cues, font
// fallback + tofu (missing glyph) detection helpers. Pure logic; DOM
// binding lives in the apps.

export interface AccessibilitySettings {
  /** Editor UI scale factor (0.8–1.6). */
  uiScale: number;
  /** Player HUD scale factor (0.8–1.6). */
  hudScale: number;
  /** Disable camera shake / flashing effects. */
  reducedMotion: boolean;
  /** Show subtitles for SFX cues and dialogue. */
  subtitles: boolean;
  /** Subtitle text scale (0.8–1.6). */
  subtitleScale: number;
}

export const DEFAULT_A11Y: AccessibilitySettings = {
  uiScale: 1,
  hudScale: 1,
  reducedMotion: false,
  subtitles: true,
  subtitleScale: 1,
};

export function normalizeA11y(raw: { [K in keyof AccessibilitySettings]?: AccessibilitySettings[K] | undefined } | undefined): AccessibilitySettings {
  const clamp = (v: unknown, dflt: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(1.6, Math.max(0.8, v)) : dflt;
  return {
    uiScale: clamp(raw?.uiScale, 1),
    hudScale: clamp(raw?.hudScale, 1),
    reducedMotion: raw?.reducedMotion === true,
    subtitles: raw?.subtitles !== false,
    subtitleScale: clamp(raw?.subtitleScale, 1),
  };
}

// ---- WCAG contrast ----

export function parseHexColor(hex: string): { r: number; g: number; b: number } | undefined {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return undefined;
  const n = parseInt(m[1]!, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function channelLuminance(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexColor(hex);
  if (!rgb) return 0;
  return 0.2126 * channelLuminance(rgb.r) + 0.7152 * channelLuminance(rgb.g) + 0.0722 * channelLuminance(rgb.b);
}

/** WCAG 2.x contrast ratio between two hex colors (1–21). */
export function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

export interface ContrastPairResult {
  name: string;
  fg: string;
  bg: string;
  ratio: number;
  /** WCAG AA: 4.5 normal text, 3.0 large text / UI components. */
  aaNormal: boolean;
  aaLarge: boolean;
  usage: 'text' | 'large-text' | 'ui-component';
  pass: boolean;
}

export function auditContrast(pairs: { name: string; fg: string; bg: string; usage: ContrastPairResult['usage'] }[]): ContrastPairResult[] {
  return pairs.map((p) => {
    const ratio = contrastRatio(p.fg, p.bg);
    const aaNormal = ratio >= 4.5;
    const aaLarge = ratio >= 3;
    return {
      ...p,
      ratio: Math.round(ratio * 100) / 100,
      aaNormal,
      aaLarge,
      pass: p.usage === 'text' ? aaNormal : aaLarge,
    };
  });
}

// ---- Colorblind-safe status (never color-only) ----

export type StatusKind = 'ok' | 'warning' | 'error' | 'info' | 'blocked' | 'quarantined';

export interface StatusDescriptor {
  kind: StatusKind;
  /** Text glyph icon (not color dependent). */
  icon: string;
  /** Localization key for the label. */
  labelKey: string;
  /** Color token name (supplementary only). */
  colorToken: string;
}

export const STATUS_DESCRIPTORS: Record<StatusKind, StatusDescriptor> = {
  ok: { kind: 'ok', icon: '✓', labelKey: 'status.ok', colorToken: 'success' },
  warning: { kind: 'warning', icon: '⚠', labelKey: 'status.warning', colorToken: 'warning' },
  error: { kind: 'error', icon: '✖', labelKey: 'status.error', colorToken: 'danger' },
  info: { kind: 'info', icon: 'ℹ', labelKey: 'status.info', colorToken: 'accent' },
  blocked: { kind: 'blocked', icon: '⛔', labelKey: 'status.blocked', colorToken: 'danger' },
  quarantined: { kind: 'quarantined', icon: '🔒', labelKey: 'status.quarantined', colorToken: 'warning' },
};

// ---- Key remapping ----

export interface KeyBindingMap {
  [action: string]: string; // action -> KeyboardEvent.code
}

export interface RemapResult {
  bindings: KeyBindingMap;
  conflicts: { code: string; actions: string[] }[];
}

export function validateBindings(bindings: KeyBindingMap): RemapResult {
  const byCode = new Map<string, string[]>();
  for (const [action, code] of Object.entries(bindings)) {
    const list = byCode.get(code) ?? [];
    list.push(action);
    byCode.set(code, list);
  }
  const conflicts = [...byCode.entries()]
    .filter(([, actions]) => actions.length > 1)
    .map(([code, actions]) => ({ code, actions: actions.sort() }));
  return { bindings, conflicts };
}

/** Rebind an action; steals the code from any previous action (reported). */
export function rebind(bindings: KeyBindingMap, action: string, code: string): { bindings: KeyBindingMap; stolenFrom?: string | undefined } {
  const next = { ...bindings };
  let stolenFrom: string | undefined;
  for (const [a, c] of Object.entries(next)) {
    if (c === code && a !== action) stolenFrom = a;
  }
  next[action] = code;
  return { bindings: next, stolenFrom };
}

// ---- Subtitles ----

export interface SubtitleCue {
  id: string;
  /** Localization key for the cue text (SFX description or dialogue). */
  textKey: string;
  kind: 'sfx' | 'dialogue' | 'system';
  /** Milliseconds the cue stays on screen. */
  durationMs: number;
}

export class SubtitleTrack {
  private active: { cue: SubtitleCue; expiresAt: number }[] = [];

  push(cue: SubtitleCue, nowMs: number): void {
    this.active = this.active.filter((a) => a.expiresAt > nowMs && a.cue.id !== cue.id);
    this.active.push({ cue, expiresAt: nowMs + cue.durationMs });
  }

  current(nowMs: number): SubtitleCue[] {
    this.active = this.active.filter((a) => a.expiresAt > nowMs);
    return this.active.map((a) => a.cue);
  }

  clear(): void {
    this.active = [];
  }
}

// ---- Fonts: fallback chain + tofu detection ----

/** Documented font fallback chain (CJK + Latin + symbols). */
export const FONT_FALLBACK_CHAIN =
  "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Noto Sans', sans-serif";

export const FONT_MONO_CHAIN =
  "ui-monospace, 'Cascadia Code', Consolas, 'Noto Sans Mono CJK SC', monospace";

/**
 * Codepoint coverage ranges used for tofu risk detection without a DOM:
 * a string is flagged when it contains codepoints outside the ranges the
 * fallback chain is expected to cover (Latin, CJK, common symbols/emoji).
 * The browser E2E additionally verifies with canvas measurement.
 */
const COVERED_RANGES: [number, number][] = [
  [0x0020, 0x007e], // ASCII printable
  [0x00a0, 0x00ff], // Latin-1 supplement
  [0x0100, 0x024f], // Latin Extended-A/B
  [0x2000, 0x206f], // general punctuation
  [0x3000, 0x30ff], // CJK punctuation, kana
  [0x3400, 0x4dbf], // CJK ext A
  [0x4e00, 0x9fff], // CJK unified
  [0xf900, 0xfaff], // CJK compat
  [0xff00, 0xffef], // fullwidth
  [0x1f300, 0x1faff], // emoji/symbols
  [0x2600, 0x27bf], // misc symbols/dingbats
  [0x2190, 0x21ff], // arrows
];

export function uncoveredCodepoints(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x0a || cp === 0x09) continue;
    if (!COVERED_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)) out.push(cp);
  }
  return [...new Set(out)];
}

/** Long-text overflow risk estimate: CJK ~1em/char, Latin ~0.55em/char. */
export function estimateTextWidthEm(text: string): number {
  let w = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    w += cp >= 0x2e80 ? 1 : 0.55;
  }
  return w;
}

export function overflowRisk(text: string, containerEm: number): { widthEm: number; overflow: boolean } {
  const widthEm = estimateTextWidthEm(text);
  return { widthEm: Math.round(widthEm * 100) / 100, overflow: widthEm > containerEm };
}
