// Visual novel story model (format v1).
//
// A story is plain JSON so it can be authored in the editor, diffed in git,
// and validated before it ever runs. Unknown fields are preserved on parse
// (forward compatibility, engine-wide rule); the validator reports problems
// with locations instead of throwing on the first one.
//
// Text is referenced by localization key (`textKey`), never embedded raw in
// the story — M35 tables own the words. `text` is allowed as a literal
// fallback for authoring convenience, but the sample game and the editor
// use keys exclusively; the validator warns when a key is missing from a
// supplied key set.

export const VN_FORMAT_VERSION = 1;

export type VnFlagValue = number | string | boolean;

/** Declarative flag condition. Semantics intentionally mirror the M14
 *  scripting comparison nodes (eq/ne/gt/gte/lt/lte + boolean combinators)
 *  so authors moving between graphs and VN scripts meet one truth table.
 *  Difference: M14 evaluates conditions inside a running graph with node
 *  inputs; VN conditions are pure data evaluated against the flag store. */
export type VnCondition =
  | { flag: string; op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'; value: VnFlagValue }
  | { flag: string; op: 'truthy' | 'falsy' | 'set' | 'unset' }
  | { all: VnCondition[] }
  | { any: VnCondition[] }
  | { not: VnCondition };

export interface VnFlagEffect {
  flag: string;
  /** set: assign value; add: numeric add (missing flag counts as 0). */
  op: 'set' | 'add';
  value: VnFlagValue;
}

export type SpritePosition = 'left' | 'center' | 'right';

export type VnEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

/** Layer motion (KAG move/fade/zoom/rotate equivalents), applied by the
 *  player with CSS transitions. Distances are stage-relative percents. */
export interface VnMotion {
  moveX?: number;
  moveY?: number;
  zoom?: number;
  rotateDeg?: number;
  fadeTo?: number;
  durationMs: number;
  easing?: VnEasing;
}

/** Per-layer image filter (grayscale/sepia/blur/brightness/colorize). */
export interface VnFilter {
  grayscale?: number;
  sepia?: number;
  blurPx?: number;
  brightness?: number;
  /** Tint color (CSS color) applied as a colorize overlay. */
  tint?: string;
  tintOpacity?: number;
}

export interface SpritePlacement {
  character: string;
  /** Expression id; must exist in the character's expression map. */
  expression: string;
  position: SpritePosition;
  motion?: VnMotion;
  filter?: VnFilter;
  /** Dress/overlay layer asset override (layered characters). */
  dress?: string;
}

/** Layered character: base body + face layers (+ optional dress overlay).
 *  Expression swaps change the face layer only. Blink toggles to
 *  blinkFace briefly on a timer when configured. */
export interface VnLayeredCharacter {
  base: string;
  faces: Record<string, string>;
  dress?: string;
  blinkFace?: string;
  blinkEveryMs?: number;
}

export interface VnCharacter {
  id: string;
  /** Localization key for the display name. */
  nameKey: string;
  /** expression id -> asset path (relative to story package root). */
  expressions: Record<string, string>;
  /** Layered presentation (takes precedence over expressions when set). */
  layered?: VnLayeredCharacter;
  /** Name color in the dialogue box (CSS color). */
  color?: string;
  [key: string]: unknown;
}

export interface VnLine {
  /** Character id, or null/undefined for narration. */
  speaker?: string | null;
  /** Localization key for the line text. */
  textKey: string;
  /** Literal fallback text (authoring convenience; keys preferred). */
  text?: string;
  /** Voice asset path, optionally per-locale: { "zh-CN": "...", "en": "..." }. */
  voice?: string | Record<string, string>;
  /** Sound-effect id or asset path played when the line appears. */
  sfx?: string;
  /** SE channel playback: one-shot or looping asset. */
  se?: { src: string; loop?: boolean };
  /** Sprite state change applied when this line is shown. Omitted = keep. */
  sprites?: SpritePlacement[];
  /** CG id unlocked when this line is shown. */
  unlockCg?: string;
  /** Flag effects applied when this line is shown. */
  effects?: VnFlagEffect[];
  /** Jump label within the scene (targets use "sceneId:label"). */
  label?: string;
  /** Line is skipped unless the condition holds. */
  when?: VnCondition;
  /** Conditional group id: pairs a `when` line with an `elseOf` line. */
  condGroup?: string;
  /** Else branch of condGroup: shown only when the group's `when` failed. */
  elseOf?: boolean;
  /** Call a label/scene: push return address, jump. */
  call?: string;
  /** Return from a call. */
  return?: boolean;
  /** Macro invocation (expanded before validation/runtime). */
  macro?: string;
  args?: Record<string, string>;
  /** Per-line typewriter speed override (chars/sec). */
  speed?: number;
  /** Screen shake when this line appears. */
  quake?: { x: number; y: number; durationMs: number };
  /** Color flash overlay when this line appears. */
  flash?: { color: string; durationMs: number };
  [key: string]: unknown;
}

export interface VnChoiceImage {
  normal: string;
  hover?: string;
  pressed?: string;
}

export interface VnChoice {
  textKey: string;
  text?: string;
  /** Scene (or "sceneId:label") to jump to. */
  target: string;
  /** Choice is hidden unless the condition holds. */
  condition?: VnCondition;
  /** Flag effects applied when chosen. */
  effects?: VnFlagEffect[];
  /** Image-button presentation (single set, or per-locale sets). */
  image?: VnChoiceImage | Record<string, VnChoiceImage>;
  [key: string]: unknown;
}

/** Scene transition. Universal transitions reveal the new background
 *  through a grayscale rule image over `time` ms with `vague` softness
 *  (0..255). Built-in rules: gradient-down, gradient-right, blinds,
 *  circle — or an asset path to a custom grayscale rule image. */
export interface VnTransition {
  kind: 'none' | 'crossfade' | 'universal' | 'scroll' | 'mosaic';
  timeMs?: number;
  rule?: string;
  vague?: number;
  direction?: 'left' | 'right' | 'up' | 'down';
}

export interface VnParticles {
  kind: 'snow' | 'rain' | 'petals';
  count?: number;
  speed?: number;
}

/** Clickable stage region (KAG province equivalent). Coordinates are
 *  stage-relative percents. Clicking jumps to target. */
export interface VnRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  target: string;
  condition?: VnCondition;
  effects?: VnFlagEffect[];
}

export interface VnScene {
  id: string;
  /** Chapter label key (save-slot / recollection display). */
  chapterKey?: string;
  /** Background asset path (relative to story package root). */
  background?: string;
  bgFilter?: VnFilter;
  /** Transition used when entering this scene. */
  transition?: VnTransition;
  particles?: VnParticles;
  /** Movie layer played on scene entry; blocks advance until end/skip. */
  movie?: { src: string; skippable?: boolean };
  /** Clickable regions active during this scene. */
  regions?: VnRegion[];
  /** BGM track id/path; null stops music. Omitted = keep previous. */
  bgm?: string | null;
  /** BGM loop points (seconds) for file-based tracks. */
  bgmLoop?: { start: number; end: number };
  /** BGM crossfade duration when this scene changes the track. */
  bgmFadeMs?: number;
  quake?: { x: number; y: number; durationMs: number };
  flash?: { color: string; durationMs: number };
  /** Initial sprite placements for the scene. */
  sprites?: SpritePlacement[];
  lines: VnLine[];
  /** Presented after the last line. Mutually exclusive with `next`. */
  choices?: VnChoice[];
  /** Scene (or "sceneId:label") to continue to after the last line. */
  next?: string;
  /** Ending id reached when this scene finishes (after lines/choices). */
  ending?: string;
  /** CG unlocked on scene entry. */
  unlockCg?: string;
  [key: string]: unknown;
}

export interface VnEnding {
  id: string;
  titleKey: string;
  /** 'good' | 'normal' | 'bad' — presentation hint only. */
  kind: 'good' | 'normal' | 'bad';
  [key: string]: unknown;
}

export interface VnCg {
  id: string;
  titleKey: string;
  /** Asset path (relative to story package root). */
  asset: string;
  [key: string]: unknown;
}

export interface VnMacro {
  params: string[];
  lines: VnLine[];
}

export interface VnStory {
  formatVersion: number;
  id: string;
  titleKey: string;
  version: string;
  startScene: string;
  characters: VnCharacter[];
  scenes: VnScene[];
  endings: VnEnding[];
  cgs: VnCg[];
  /** Named reusable line sequences; `${param}` substitution in
   *  textKey/text/speaker/call and effect values. Expanded before
   *  validation and runtime. */
  macros?: Record<string, VnMacro>;
  /** Asset manifest: every file the package needs (for export closure). */
  assets?: string[];
  [key: string]: unknown;
}

/** Parse a jump target: "sceneId" or "sceneId:label". */
export function parseTarget(target: string): { sceneId: string; label?: string } {
  const i = target.indexOf(':');
  if (i < 0) return { sceneId: target };
  return { sceneId: target.slice(0, i), label: target.slice(i + 1) };
}

export const VN_RULE_PATTERNS = ['gradient-down', 'gradient-right', 'blinds', 'circle'] as const;

/** Hard caps (validator-enforced) so a hostile/corrupt story cannot blow up
 *  memory or the editor. Sized far above the sample game. */
export const VN_CAPS = {
  storyBytes: 4 * 1024 * 1024,
  scenes: 1000,
  linesPerScene: 5000,
  choicesPerScene: 16,
  characters: 64,
  expressionsPerCharacter: 32,
  backlogEntries: 500,
  saveSlots: 12,
} as const;
