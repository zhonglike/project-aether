// Story validator: structural checks with locations. Never throws on bad
// input — returns every issue it can find so the editor can show them all.
// `error` issues block play; `warning` issues (e.g. missing locale keys)
// do not.

import { VN_CAPS, VN_FORMAT_VERSION, type VnStory } from './model.js';

export interface VnIssue {
  severity: 'error' | 'warning';
  code: string;
  /** JSON-path-ish location, e.g. scenes[2].choices[0].target */
  path: string;
  message: string;
}

export interface VnValidationResult {
  ok: boolean;
  story?: VnStory | undefined;
  issues: VnIssue[];
}

export interface VnValidateOptions {
  /** Known localization keys per locale; when given, missing keys warn. */
  localeKeys?: Record<string, ReadonlySet<string>>;
  /** Known asset paths; when given, missing assets warn. */
  knownAssets?: ReadonlySet<string>;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function validateStory(input: unknown, opts: VnValidateOptions = {}): VnValidationResult {
  const issues: VnIssue[] = [];
  const err = (code: string, path: string, message: string) => issues.push({ severity: 'error', code, path, message });
  const warn = (code: string, path: string, message: string) => issues.push({ severity: 'warning', code, path, message });

  let raw: unknown = input;
  if (typeof input === 'string') {
    if (input.length > VN_CAPS.storyBytes) {
      err('STORY_TOO_LARGE', '$', `story JSON exceeds ${VN_CAPS.storyBytes} bytes`);
      return { ok: false, issues };
    }
    try { raw = JSON.parse(input); } catch (e) {
      err('STORY_NOT_JSON', '$', `story is not valid JSON: ${(e as Error).message}`);
      return { ok: false, issues };
    }
  }
  if (!isObj(raw)) {
    err('STORY_NOT_OBJECT', '$', 'story root must be an object');
    return { ok: false, issues };
  }
  const s = raw as unknown as VnStory;

  if (s.formatVersion !== VN_FORMAT_VERSION) {
    err('FORMAT_VERSION', '$.formatVersion', `formatVersion must be ${VN_FORMAT_VERSION}, got ${String(s.formatVersion)}`);
  }
  if (typeof s.id !== 'string' || !s.id) err('STORY_ID', '$.id', 'story id must be a non-empty string');
  if (typeof s.titleKey !== 'string' || !s.titleKey) err('TITLE_KEY', '$.titleKey', 'titleKey must be a non-empty string');
  if (typeof s.version !== 'string' || !s.version) err('STORY_VERSION', '$.version', 'version must be a non-empty string');

  const characters = Array.isArray(s.characters) ? s.characters : [];
  if (!Array.isArray(s.characters)) err('CHARACTERS', '$.characters', 'characters must be an array');
  if (characters.length > VN_CAPS.characters) err('TOO_MANY_CHARACTERS', '$.characters', `characters exceed cap ${VN_CAPS.characters}`);
  const charIds = new Set<string>();
  const charExpressions = new Map<string, Set<string>>();
  characters.forEach((c, i) => {
    const p = `$.characters[${i}]`;
    if (!isObj(c)) { err('CHARACTER_SHAPE', p, 'character must be an object'); return; }
    if (typeof c.id !== 'string' || !c.id) err('CHARACTER_ID', `${p}.id`, 'character id must be a non-empty string');
    else if (charIds.has(c.id)) err('DUPLICATE_CHARACTER', `${p}.id`, `duplicate character id "${c.id}"`);
    else charIds.add(c.id);
    if (typeof c.nameKey !== 'string' || !c.nameKey) err('CHARACTER_NAME_KEY', `${p}.nameKey`, 'nameKey must be a non-empty string');
    const exprs = isObj(c.expressions) ? c.expressions : {};
    if (!isObj(c.expressions)) err('CHARACTER_EXPRESSIONS', `${p}.expressions`, 'expressions must be an object');
    const names = Object.keys(exprs);
    if (names.length > VN_CAPS.expressionsPerCharacter) err('TOO_MANY_EXPRESSIONS', `${p}.expressions`, `expressions exceed cap ${VN_CAPS.expressionsPerCharacter}`);
    for (const n of names) {
      if (typeof exprs[n] !== 'string' || !exprs[n]) err('EXPRESSION_ASSET', `${p}.expressions.${n}`, 'expression asset must be a non-empty path');
      else if (opts.knownAssets && !opts.knownAssets.has(exprs[n] as string)) warn('ASSET_MISSING', `${p}.expressions.${n}`, `asset "${exprs[n]}" not in known asset set`);
    }
    if (typeof c.id === 'string') charExpressions.set(c.id, new Set(names));
  });

  const endings = Array.isArray(s.endings) ? s.endings : [];
  if (!Array.isArray(s.endings)) err('ENDINGS', '$.endings', 'endings must be an array');
  const endingIds = new Set<string>();
  endings.forEach((e, i) => {
    const p = `$.endings[${i}]`;
    if (!isObj(e)) { err('ENDING_SHAPE', p, 'ending must be an object'); return; }
    if (typeof e.id !== 'string' || !e.id) err('ENDING_ID', `${p}.id`, 'ending id must be a non-empty string');
    else if (endingIds.has(e.id)) err('DUPLICATE_ENDING', `${p}.id`, `duplicate ending id "${e.id}"`);
    else endingIds.add(e.id);
    if (typeof e.titleKey !== 'string' || !e.titleKey) err('ENDING_TITLE', `${p}.titleKey`, 'titleKey must be a non-empty string');
    if (!['good', 'normal', 'bad'].includes(String(e.kind))) err('ENDING_KIND', `${p}.kind`, 'kind must be good|normal|bad');
  });

  const cgs = Array.isArray(s.cgs) ? s.cgs : [];
  if (!Array.isArray(s.cgs)) err('CGS', '$.cgs', 'cgs must be an array');
  const cgIds = new Set<string>();
  cgs.forEach((c, i) => {
    const p = `$.cgs[${i}]`;
    if (!isObj(c)) { err('CG_SHAPE', p, 'cg must be an object'); return; }
    if (typeof c.id !== 'string' || !c.id) err('CG_ID', `${p}.id`, 'cg id must be a non-empty string');
    else if (cgIds.has(c.id)) err('DUPLICATE_CG', `${p}.id`, `duplicate cg id "${c.id}"`);
    else cgIds.add(c.id);
    if (typeof c.asset !== 'string' || !c.asset) err('CG_ASSET', `${p}.asset`, 'asset must be a non-empty path');
    else if (opts.knownAssets && !opts.knownAssets.has(c.asset)) warn('ASSET_MISSING', `${p}.asset`, `asset "${c.asset}" not in known asset set`);
  });

  const scenes = Array.isArray(s.scenes) ? s.scenes : [];
  if (!Array.isArray(s.scenes)) err('SCENES', '$.scenes', 'scenes must be an array');
  if (scenes.length === 0) err('NO_SCENES', '$.scenes', 'story must contain at least one scene');
  if (scenes.length > VN_CAPS.scenes) err('TOO_MANY_SCENES', '$.scenes', `scenes exceed cap ${VN_CAPS.scenes}`);
  const sceneIds = new Set<string>();
  scenes.forEach((sc, i) => {
    if (isObj(sc) && typeof sc.id === 'string' && sc.id) {
      if (sceneIds.has(sc.id)) err('DUPLICATE_SCENE', `$.scenes[${i}].id`, `duplicate scene id "${sc.id}"`);
      sceneIds.add(sc.id);
    }
  });

  if (typeof s.startScene !== 'string' || !sceneIds.has(s.startScene)) {
    err('START_SCENE', '$.startScene', `startScene "${String(s.startScene)}" does not match any scene id`);
  }

  const checkKey = (key: unknown, path: string, literal: unknown) => {
    if (typeof key !== 'string' || !key) { err('TEXT_KEY', path, 'textKey must be a non-empty string'); return; }
    if (opts.localeKeys) {
      for (const [locale, keys] of Object.entries(opts.localeKeys)) {
        if (!keys.has(key) && typeof literal !== 'string') {
          warn('KEY_MISSING', path, `key "${key}" missing in locale ${locale}`);
        }
      }
    }
  };
  const checkSprites = (sprites: unknown, path: string) => {
    if (sprites === undefined) return;
    if (!Array.isArray(sprites)) { err('SPRITES_SHAPE', path, 'sprites must be an array'); return; }
    sprites.forEach((sp, j) => {
      const p = `${path}[${j}]`;
      if (!isObj(sp)) { err('SPRITE_SHAPE', p, 'sprite placement must be an object'); return; }
      if (typeof sp.character !== 'string' || !charIds.has(sp.character)) {
        err('SPRITE_CHARACTER', `${p}.character`, `unknown character "${String(sp.character)}"`);
        return;
      }
      const exprs = charExpressions.get(sp.character)!;
      if (typeof sp.expression !== 'string' || !exprs.has(sp.expression)) {
        err('SPRITE_EXPRESSION', `${p}.expression`, `character "${sp.character}" has no expression "${String(sp.expression)}"`);
      }
      if (!['left', 'center', 'right'].includes(String(sp.position))) {
        err('SPRITE_POSITION', `${p}.position`, 'position must be left|center|right');
      }
    });
  };

  scenes.forEach((sc, i) => {
    const p = `$.scenes[${i}]`;
    if (!isObj(sc)) { err('SCENE_SHAPE', p, 'scene must be an object'); return; }
    if (typeof sc.id !== 'string' || !sc.id) err('SCENE_ID', `${p}.id`, 'scene id must be a non-empty string');
    if (sc.background !== undefined && (typeof sc.background !== 'string' || !sc.background)) {
      err('SCENE_BACKGROUND', `${p}.background`, 'background must be a non-empty path');
    } else if (typeof sc.background === 'string' && opts.knownAssets && !opts.knownAssets.has(sc.background)) {
      warn('ASSET_MISSING', `${p}.background`, `asset "${sc.background}" not in known asset set`);
    }
    if (sc.unlockCg !== undefined && !cgIds.has(String(sc.unlockCg))) {
      err('SCENE_CG', `${p}.unlockCg`, `unknown cg "${String(sc.unlockCg)}"`);
    }
    checkSprites(sc.sprites, `${p}.sprites`);

    const lines = Array.isArray(sc.lines) ? sc.lines : [];
    if (!Array.isArray(sc.lines)) err('SCENE_LINES', `${p}.lines`, 'lines must be an array');
    if (lines.length > VN_CAPS.linesPerScene) err('TOO_MANY_LINES', `${p}.lines`, `lines exceed cap ${VN_CAPS.linesPerScene}`);
    lines.forEach((ln, j) => {
      const lp = `${p}.lines[${j}]`;
      if (!isObj(ln)) { err('LINE_SHAPE', lp, 'line must be an object'); return; }
      if (ln.speaker !== undefined && ln.speaker !== null && !charIds.has(String(ln.speaker))) {
        err('LINE_SPEAKER', `${lp}.speaker`, `unknown speaker "${String(ln.speaker)}"`);
      }
      checkKey(ln.textKey, `${lp}.textKey`, ln.text);
      if (ln.unlockCg !== undefined && !cgIds.has(String(ln.unlockCg))) {
        err('LINE_CG', `${lp}.unlockCg`, `unknown cg "${String(ln.unlockCg)}"`);
      }
      checkSprites(ln.sprites, `${lp}.sprites`);
    });

    const hasChoices = Array.isArray(sc.choices) && sc.choices.length > 0;
    if (sc.choices !== undefined && !Array.isArray(sc.choices)) err('CHOICES_SHAPE', `${p}.choices`, 'choices must be an array');
    if (Array.isArray(sc.choices) && sc.choices.length > VN_CAPS.choicesPerScene) {
      err('TOO_MANY_CHOICES', `${p}.choices`, `choices exceed cap ${VN_CAPS.choicesPerScene}`);
    }
    if (hasChoices && sc.next !== undefined) {
      err('CHOICES_AND_NEXT', p, 'scene must not define both choices and next');
    }
    if (Array.isArray(sc.choices)) {
      sc.choices.forEach((ch, j) => {
        const cp = `${p}.choices[${j}]`;
        if (!isObj(ch)) { err('CHOICE_SHAPE', cp, 'choice must be an object'); return; }
        checkKey(ch.textKey, `${cp}.textKey`, ch.text);
        if (typeof ch.target !== 'string' || !sceneIds.has(ch.target)) {
          err('CHOICE_TARGET', `${cp}.target`, `choice target "${String(ch.target)}" is not a scene id`);
        }
      });
    }
    if (sc.next !== undefined && (typeof sc.next !== 'string' || !sceneIds.has(sc.next))) {
      err('SCENE_NEXT', `${p}.next`, `next "${String(sc.next)}" is not a scene id`);
    }
    if (sc.ending !== undefined && !endingIds.has(String(sc.ending))) {
      err('SCENE_ENDING', `${p}.ending`, `unknown ending "${String(sc.ending)}"`);
    }
    if (!hasChoices && sc.next === undefined && sc.ending === undefined) {
      err('SCENE_DEAD_END', p, 'scene has no choices, next, or ending — play would stall here');
    }
  });

  const ok = !issues.some((i) => i.severity === 'error');
  return { ok, story: ok ? s : undefined, issues };
}

/** Collect every localization key a story references (for parity checks). */
export function storyTextKeys(story: VnStory): string[] {
  const keys = new Set<string>();
  keys.add(story.titleKey);
  for (const c of story.characters) keys.add(c.nameKey);
  for (const e of story.endings) keys.add(e.titleKey);
  for (const c of story.cgs) keys.add(c.titleKey);
  for (const sc of story.scenes) {
    for (const ln of sc.lines) keys.add(ln.textKey);
    for (const ch of sc.choices ?? []) keys.add(ch.textKey);
  }
  return [...keys].sort();
}

/** Collect every asset path a story references (export closure input). */
export function storyAssetRefs(story: VnStory): string[] {
  const refs = new Set<string>();
  for (const c of story.characters) for (const a of Object.values(c.expressions)) refs.add(a);
  for (const c of story.cgs) refs.add(c.asset);
  for (const sc of story.scenes) {
    if (sc.background) refs.add(sc.background);
    if (typeof sc.bgm === 'string') refs.add(sc.bgm);
    for (const ln of sc.lines) {
      if (typeof ln.voice === 'string') refs.add(ln.voice);
      else if (ln.voice) for (const v of Object.values(ln.voice)) refs.add(v);
      if (ln.sfx && (ln.sfx.includes('/') || ln.sfx.includes('.'))) refs.add(ln.sfx);
    }
  }
  return [...refs].sort();
}
