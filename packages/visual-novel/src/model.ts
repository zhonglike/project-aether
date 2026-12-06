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

export interface SpritePlacement {
  character: string;
  /** Expression id; must exist in the character's expression map. */
  expression: string;
  position: SpritePosition;
}

export interface VnCharacter {
  id: string;
  /** Localization key for the display name. */
  nameKey: string;
  /** expression id -> asset path (relative to story package root). */
  expressions: Record<string, string>;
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
  /** Sprite state change applied when this line is shown. Omitted = keep. */
  sprites?: SpritePlacement[];
  /** CG id unlocked when this line is shown. */
  unlockCg?: string;
  /** Flag effects applied when this line is shown. */
  effects?: VnFlagEffect[];
  [key: string]: unknown;
}

export interface VnChoice {
  textKey: string;
  text?: string;
  /** Scene to jump to. */
  target: string;
  /** Choice is hidden unless the condition holds. */
  condition?: VnCondition;
  /** Flag effects applied when chosen. */
  effects?: VnFlagEffect[];
  [key: string]: unknown;
}

export interface VnScene {
  id: string;
  /** Background asset path (relative to story package root). */
  background?: string;
  /** BGM track id/path; null stops music. Omitted = keep previous. */
  bgm?: string | null;
  /** Initial sprite placements for the scene. */
  sprites?: SpritePlacement[];
  lines: VnLine[];
  /** Presented after the last line. Mutually exclusive with `next`. */
  choices?: VnChoice[];
  /** Scene to continue to after the last line (when no choices). */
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
  /** Asset manifest: every file the package needs (for export closure). */
  assets?: string[];
  [key: string]: unknown;
}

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
