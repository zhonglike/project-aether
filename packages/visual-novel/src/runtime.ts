// Deterministic VN runtime state machine.
//
// The runtime is pure logic: actions return event lists, the presentation
// layer (player/editor preview) renders them. No clocks inside transitions
// (save timestamps come from an injected now()), no randomness, no DOM —
// the same action sequence on the same story always yields the same state
// and the same events. That is what makes scripted both-endings E2E and
// save/restore hash tests meaningful.

import {
  VN_CAPS, parseTarget, type SpritePlacement, type VnChoice, type VnFlagValue,
  type VnLine, type VnRegion, type VnScene, type VnStory,
} from './model.js';
import { applyEffects, evalCondition, flagsFromObject, flagsToObject, type FlagStore } from './flags.js';
import { canonicalJson, sha256Hex } from './hash.js';
import { expandMacros } from './macros.js';

export type SkipMode = 'off' | 'read' | 'all';

export interface VisibleChoice {
  /** Index into the scene's choices array (stable identity). */
  index: number;
  choice: VnChoice;
}

export type VnEvent =
  | { type: 'scene'; sceneId: string; background?: string | undefined; bgm?: string | null | undefined }
  | { type: 'line'; sceneId: string; lineIndex: number; line: VnLine; sprites: SpritePlacement[] }
  | { type: 'choices'; sceneId: string; choices: VisibleChoice[] }
  | { type: 'cg'; cgId: string }
  | { type: 'ending'; endingId: string }
  | { type: 'stuck'; sceneId: string; reason: string }
  | { type: 'skip-capped'; sceneId: string };

export interface BacklogEntry {
  sceneId: string;
  lineIndex: number;
  speaker: string | null;
  textKey: string;
  text?: string | undefined;
  /** 'choice' entries record the option the player picked. */
  kind?: 'line' | 'choice';
}

export interface VnView {
  sceneId: string;
  background?: string | undefined;
  bgm?: string | null | undefined;
  sprites: SpritePlacement[];
  line: VnLine | null;
  lineIndex: number;
  choices: VisibleChoice[] | null;
  finished: boolean;
  endingId: string | null;
  /** Full scene definition (transition/particles/movie/regions/filters). */
  scene: VnScene | null;
  /** Regions whose conditions currently hold. */
  regions: VnRegion[];
  /** True while a movie layer blocks advance. */
  moviePending: boolean;
}

export interface VnSaveData {
  formatVersion: 1;
  storyId: string;
  storyVersion: string;
  sceneId: string;
  lineIndex: number;
  flags: Record<string, VnFlagValue>;
  backlog: BacklogEntry[];
  readLines: string[];
  unlockedCgs: string[];
  visitedEndings: string[];
  /** Saved while choices were on screen: restore re-presents them. */
  choicesPending?: boolean;
  /** Call/return stack (label calls). */
  callStack?: { sceneId: string; lineIndex: number }[];
  moviePending?: boolean;
  /** ISO timestamp from the injected clock; metadata only. */
  savedAt: string;
  /** sha256 over the canonical JSON of every field above. */
  integrity: string;
}

export class VnError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'VnError';
  }
}

const SKIP_STEP_CAP = 10000;

export class VnRuntime {
  readonly story: VnStory;
  private readonly scenes = new Map<string, VnScene>();
  private readonly now: () => string;

  private sceneId = '';
  private lineIndex = -1;
  private flags: FlagStore = new Map();
  private backlog: BacklogEntry[] = [];
  private readLines = new Set<string>();
  private unlockedCgs = new Set<string>();
  private visitedEndings = new Set<string>();
  private sprites: SpritePlacement[] = [];
  private pendingChoices: VisibleChoice[] | null = null;
  private finished = false;
  private endingId: string | null = null;
  private started = false;
  private callStack: { sceneId: string; lineIndex: number }[] = [];
  private condGroups = new Map<string, boolean>();
  private moviePending = false;
  private readonly initialReadLines: string[];
  private readonly initialCgs: string[];

  skipMode: SkipMode = 'off';

  constructor(story: VnStory, opts: { now?: () => string; initialReadLines?: string[]; initialCgs?: string[] } = {}) {
    this.story = expandMacros(story).story;
    for (const sc of this.story.scenes) this.scenes.set(sc.id, sc);
    this.now = opts.now ?? (() => new Date().toISOString());
    this.initialReadLines = opts.initialReadLines ?? [];
    this.initialCgs = opts.initialCgs ?? [];
    // Seed immediately so getReadLines() reflects persisted read state
    // even before start() (skip-read decisions and UI badges rely on it).
    this.readLines = new Set(this.initialReadLines);
    this.unlockedCgs = new Set(this.initialCgs);
  }

  start(): VnEvent[] {
    this.flags = new Map();
    this.backlog = [];
    this.readLines = new Set(this.initialReadLines);
    this.unlockedCgs = new Set(this.initialCgs);
    this.visitedEndings = new Set();
    this.callStack = [];
    this.finished = false;
    this.endingId = null;
    this.started = true;
    return this.enterScene(this.story.startScene);
  }

  /** Start fresh at a specific scene (scene recollection). */
  startAt(sceneId: string): VnEvent[] {
    this.flags = new Map();
    this.backlog = [];
    this.readLines = new Set(this.initialReadLines);
    this.unlockedCgs = new Set(this.initialCgs);
    this.visitedEndings = new Set();
    this.callStack = [];
    this.finished = false;
    this.endingId = null;
    this.started = true;
    return this.enterScene(sceneId);
  }

  /** Advance one logical step (or a skip run, per skipMode). */
  advance(): VnEvent[] {
    this.assertStarted();
    if (this.finished || this.pendingChoices || this.moviePending) return [];
    // Skip-read judges against the read set as it was when this advance
    // began: showing a line marks it read, so checking the live set would
    // blow through unread lines.
    const readAtStart = new Set(this.readLines);
    const events = this.stepOnce();
    if (this.skipMode === 'off') return events;
    let steps = 0;
    while (!this.finished && !this.pendingChoices && steps < SKIP_STEP_CAP) {
      if (this.skipMode === 'read' && !readAtStart.has(`${this.sceneId}:${this.lineIndex}`)) break;
      events.push(...this.stepOnce());
      steps++;
    }
    if (steps >= SKIP_STEP_CAP) events.push({ type: 'skip-capped', sceneId: this.sceneId });
    return events;
  }

  choose(visibleIndex: number): VnEvent[] {
    this.assertStarted();
    if (!this.pendingChoices) throw new VnError('NO_CHOICES', 'choose() called with no choices presented');
    const picked = this.pendingChoices[visibleIndex];
    if (!picked) throw new VnError('CHOICE_INDEX', `choice index ${visibleIndex} out of range`);
    this.pendingChoices = null;
    // The backlog records what the player picked, not just what was shown.
    this.backlog.push({
      sceneId: this.sceneId, lineIndex: this.lineIndex, speaker: null,
      textKey: picked.choice.textKey, text: picked.choice.text, kind: 'choice',
    });
    if (this.backlog.length > VN_CAPS.backlogEntries) {
      this.backlog = this.backlog.slice(-VN_CAPS.backlogEntries);
    }
    applyEffects(picked.choice.effects, this.flags);
    const t = parseTarget(picked.choice.target);
    return this.enterScene(t.sceneId, t.label);
  }

  /** Activate a clickable stage region (index into view().regions). */
  activateRegion(index: number): VnEvent[] {
    this.assertStarted();
    const regions = this.visibleRegions();
    const region = regions[index];
    if (!region) throw new VnError('REGION_INDEX', `region index ${index} out of range`);
    applyEffects(region.effects, this.flags);
    const t = parseTarget(region.target);
    return this.enterScene(t.sceneId, t.label);
  }

  /** Movie layer finished or was skipped: advance unblocks. */
  endMovie(): VnEvent[] {
    this.assertStarted();
    if (!this.moviePending) return [];
    this.moviePending = false;
    return this.stepOnce();
  }

  private visibleRegions(): VnRegion[] {
    const scene = this.scenes.get(this.sceneId);
    if (!scene?.regions) return [];
    return scene.regions.filter((r) => !r.condition || evalCondition(r.condition, this.flags));
  }

  view(): VnView {
    const scene = this.scenes.get(this.sceneId);
    return {
      sceneId: this.sceneId,
      background: scene?.background,
      bgm: scene?.bgm,
      sprites: this.sprites.map((s) => ({ ...s })),
      line: this.currentLine(),
      lineIndex: this.lineIndex,
      choices: this.pendingChoices,
      finished: this.finished,
      endingId: this.endingId,
      scene: scene ?? null,
      regions: this.visibleRegions(),
      moviePending: this.moviePending,
    };
  }

  getReadLines(): string[] {
    return [...this.readLines].sort();
  }

  getBacklog(): BacklogEntry[] {
    return this.backlog.map((b) => ({ ...b }));
  }

  getFlags(): Record<string, VnFlagValue> {
    return flagsToObject(this.flags);
  }

  getUnlockedCgs(): string[] {
    return [...this.unlockedCgs].sort();
  }

  getVisitedEndings(): string[] {
    return [...this.visitedEndings].sort();
  }

  isLineRead(sceneId: string, lineIndex: number): boolean {
    return this.readLines.has(`${sceneId}:${lineIndex}`);
  }

  snapshot(): VnSaveData {
    this.assertStarted();
    const base = {
      formatVersion: 1 as const,
      storyId: this.story.id,
      storyVersion: this.story.version,
      sceneId: this.sceneId,
      lineIndex: this.lineIndex,
      flags: flagsToObject(this.flags),
      backlog: this.backlog.map((b) => ({ ...b })),
      readLines: [...this.readLines].sort(),
      unlockedCgs: [...this.unlockedCgs].sort(),
      visitedEndings: [...this.visitedEndings].sort(),
      choicesPending: this.pendingChoices !== null,
      callStack: this.callStack.map((c) => ({ ...c })),
      moviePending: this.moviePending,
      savedAt: this.now(),
    };
    return { ...base, integrity: sha256Hex(canonicalJson(base)) };
  }

  /** Restore a snapshot. Line effects are NOT re-applied (flags already
   *  include them); sprite state is recomputed deterministically from the
   *  scene definition up to the saved line. */
  restore(save: VnSaveData): VnEvent[] {
    if (!save || save.formatVersion !== 1) throw new VnError('SAVE_FORMAT', 'unsupported save format');
    if (save.storyId !== this.story.id) {
      throw new VnError('SAVE_STORY_MISMATCH', `save is for story "${save.storyId}", not "${this.story.id}"`);
    }
    const { integrity, ...rest } = save;
    if (sha256Hex(canonicalJson(rest)) !== integrity) {
      throw new VnError('SAVE_INTEGRITY', 'save integrity hash mismatch — save is corrupt or tampered');
    }
    const scene = this.scenes.get(save.sceneId);
    if (!scene) throw new VnError('SAVE_SCENE', `save scene "${save.sceneId}" not in story`);
    if (save.lineIndex < -1 || save.lineIndex >= Math.max(scene.lines.length, 1)) {
      throw new VnError('SAVE_LINE', `save line index ${save.lineIndex} out of range for scene "${save.sceneId}"`);
    }
    this.started = true;
    this.flags = flagsFromObject(save.flags);
    this.backlog = (save.backlog ?? []).slice(-VN_CAPS.backlogEntries).map((b) => ({ ...b }));
    this.readLines = new Set(save.readLines ?? []);
    this.unlockedCgs = new Set(save.unlockedCgs ?? []);
    this.visitedEndings = new Set(save.visitedEndings ?? []);
    this.callStack = (save.callStack ?? []).map((c) => ({ ...c }));
    this.moviePending = save.moviePending ?? false;
    this.condGroups = new Map();
    this.finished = false;
    this.endingId = null;
    this.pendingChoices = null;
    this.sceneId = save.sceneId;
    this.lineIndex = save.lineIndex;
    this.sprites = this.computeSprites(scene, save.lineIndex);
    const events: VnEvent[] = [{ type: 'scene', sceneId: scene.id, background: scene.background, bgm: scene.bgm }];
    if (save.lineIndex >= 0 && scene.lines[save.lineIndex]) {
      events.push({ type: 'line', sceneId: scene.id, lineIndex: save.lineIndex, line: scene.lines[save.lineIndex]!, sprites: this.sprites });
      // Saved with choices on screen: re-present them immediately so the
      // player resumes at the decision, with flags exactly as saved.
      if (save.choicesPending && scene.choices && scene.choices.length > 0) {
        events.push(...this.finishScene());
      }
    } else {
      // Saved at a scene boundary (choices pending or scene finished):
      // re-run the finish logic without replaying line effects.
      events.push(...this.finishScene());
    }
    return events;
  }

  // ---- internals ----

  private assertStarted(): void {
    if (!this.started) throw new VnError('NOT_STARTED', 'call start() or restore() first');
  }

  private currentLine(): VnLine | null {
    const scene = this.scenes.get(this.sceneId);
    if (!scene || this.lineIndex < 0) return null;
    return scene.lines[this.lineIndex] ?? null;
  }

  private currentLineRead(): boolean {
    return this.readLines.has(`${this.sceneId}:${this.lineIndex}`);
  }

  private computeSprites(scene: VnScene, upToLine: number): SpritePlacement[] {
    let sprites: SpritePlacement[] = (scene.sprites ?? []).map((s) => ({ ...s }));
    for (let i = 0; i <= upToLine && i < scene.lines.length; i++) {
      if (scene.lines[i]!.sprites) sprites = scene.lines[i]!.sprites!.map((s) => ({ ...s }));
    }
    return sprites;
  }

  private enterScene(sceneId: string, label?: string): VnEvent[] {
    const scene = this.scenes.get(sceneId);
    if (!scene) throw new VnError('SCENE_MISSING', `scene "${sceneId}" not in story`);
    this.sceneId = sceneId;
    this.lineIndex = -1;
    this.pendingChoices = null;
    this.condGroups = new Map();
    this.sprites = (scene.sprites ?? []).map((s) => ({ ...s }));
    const events: VnEvent[] = [{ type: 'scene', sceneId, background: scene.background, bgm: scene.bgm }];
    if (scene.unlockCg && !this.unlockedCgs.has(scene.unlockCg)) {
      this.unlockedCgs.add(scene.unlockCg);
      events.push({ type: 'cg', cgId: scene.unlockCg });
    }
    if (scene.movie) {
      // Movie layer blocks advance until endMovie() (end or skip).
      this.moviePending = true;
      this.sprites = this.computeSprites(scene, -1);
      return events;
    }
    let startAt = 0;
    if (label) {
      const idx = scene.lines.findIndex((l) => l.label === label);
      if (idx < 0) throw new VnError('LABEL_MISSING', `label "${label}" not in scene "${sceneId}"`);
      startAt = idx;
      this.sprites = this.computeSprites(scene, idx - 1);
    }
    events.push(...this.showFrom(startAt));
    return events;
  }

  /** Show the next showable line at or after `from`, handling conditional
   *  skips, else branches, and call/return control lines. */
  private showFrom(from: number): VnEvent[] {
    const scene = this.scenes.get(this.sceneId)!;
    for (let i = from; i < scene.lines.length; i++) {
      const line = scene.lines[i]!;
      if (line.elseOf) {
        if (this.condGroups.get(line.condGroup ?? '') !== false) continue;
      } else if (line.when) {
        const ok = evalCondition(line.when, this.flags);
        if (line.condGroup) this.condGroups.set(line.condGroup, ok);
        if (!ok) continue;
      }
      if (line.call) {
        applyEffects(line.effects, this.flags);
        if (this.callStack.length >= 32) {
          return [{ type: 'stuck', sceneId: this.sceneId, reason: 'call depth exceeded (32)' }];
        }
        this.callStack.push({ sceneId: this.sceneId, lineIndex: i });
        const t = parseTarget(line.call);
        return this.enterScene(t.sceneId, t.label);
      }
      if (line.return) {
        const ret = this.callStack.pop();
        if (!ret) return [{ type: 'stuck', sceneId: this.sceneId, reason: 'return with empty call stack' }];
        const retScene = this.scenes.get(ret.sceneId);
        if (!retScene) return [{ type: 'stuck', sceneId: this.sceneId, reason: `return scene "${ret.sceneId}" missing` }];
        this.sceneId = ret.sceneId;
        this.lineIndex = ret.lineIndex;
        this.condGroups = new Map();
        this.sprites = this.computeSprites(retScene, ret.lineIndex);
        const events: VnEvent[] = [{ type: 'scene', sceneId: ret.sceneId, background: retScene.background, bgm: retScene.bgm }];
        events.push(...this.showFrom(ret.lineIndex + 1));
        return events;
      }
      return this.showLine(i);
    }
    return this.finishScene();
  }

  private showLine(index: number): VnEvent[] {
    const scene = this.scenes.get(this.sceneId)!;
    const line = scene.lines[index]!;
    this.lineIndex = index;
    if (line.sprites) this.sprites = line.sprites.map((s) => ({ ...s }));
    applyEffects(line.effects, this.flags);
    const events: VnEvent[] = [];
    if (line.unlockCg && !this.unlockedCgs.has(line.unlockCg)) {
      this.unlockedCgs.add(line.unlockCg);
      events.push({ type: 'cg', cgId: line.unlockCg });
    }
    this.backlog.push({
      sceneId: this.sceneId, lineIndex: index,
      speaker: line.speaker ?? null, textKey: line.textKey, text: line.text,
    });
    if (this.backlog.length > VN_CAPS.backlogEntries) {
      this.backlog = this.backlog.slice(-VN_CAPS.backlogEntries);
    }
    this.readLines.add(`${this.sceneId}:${index}`);
    events.push({ type: 'line', sceneId: this.sceneId, lineIndex: index, line, sprites: this.sprites });
    return events;
  }

  private stepOnce(): VnEvent[] {
    return this.showFrom(this.lineIndex + 1);
  }

  private finishScene(): VnEvent[] {
    const scene = this.scenes.get(this.sceneId)!;
    if (scene.choices && scene.choices.length > 0) {
      const visible: VisibleChoice[] = [];
      scene.choices.forEach((choice, index) => {
        if (!choice.condition || evalCondition(choice.condition, this.flags)) {
          visible.push({ index, choice });
        }
      });
      if (visible.length === 0) {
        return [{ type: 'stuck', sceneId: this.sceneId, reason: 'all choices are hidden by flag conditions' }];
      }
      this.pendingChoices = visible;
      return [{ type: 'choices', sceneId: this.sceneId, choices: visible }];
    }
    if (scene.ending) {
      this.finished = true;
      this.endingId = scene.ending;
      this.visitedEndings.add(scene.ending);
      return [{ type: 'ending', endingId: scene.ending }];
    }
    if (scene.next) {
      const t = parseTarget(scene.next);
      return this.enterScene(t.sceneId, t.label);
    }
    return [{ type: 'stuck', sceneId: this.sceneId, reason: 'scene has no choices, next, or ending' }];
  }
}

/** Resolve a line's voice asset for a locale (exact → language prefix → any). */
export function voiceFor(line: VnLine, locale: string): string | undefined {
  if (!line.voice) return undefined;
  if (typeof line.voice === 'string') return line.voice;
  if (line.voice[locale]) return line.voice[locale];
  const lang = locale.split('-')[0];
  for (const [k, v] of Object.entries(line.voice)) {
    if (k.split('-')[0] === lang) return v;
  }
  return undefined;
}

/** Deterministic auto-advance delay: base + per-character reading time,
 *  clamped. Pure function so E2E can assert exact values. */
export function autoDelayMs(text: string, baseMs: number, perCharMs: number): number {
  const raw = baseMs + [...text].length * perCharMs;
  return Math.min(12000, Math.max(400, Math.round(raw)));
}

/** Save-slot metadata for slot lists (no thumbnails by design in v1). */
export interface VnSlotMeta {
  slot: number;
  storyId: string;
  sceneId: string;
  lineIndex: number;
  savedAt: string;
  /** First backlog textKey at save point, for slot preview text. */
  previewKey?: string | undefined;
}

export function slotMeta(slot: number, save: VnSaveData): VnSlotMeta {
  const last = save.backlog[save.backlog.length - 1];
  return {
    slot, storyId: save.storyId, sceneId: save.sceneId,
    lineIndex: save.lineIndex, savedAt: save.savedAt,
    previewKey: last?.textKey,
  };
}
