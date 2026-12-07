// G2 sprite sheets + frame animation (2.3.0).
//
// Frame animation REUSES the G3 AnimatorRuntime state machine: each
// sheet animation becomes a clip (duration = frames.length / fps),
// so parameters, conditions, exitTime gating and trigger consumption
// behave identically to skeletal animation, and the same Animator
// component + animation.* M0 commands author both. The one
// documented difference: discrete frames cannot crossfade, so the
// highest-weight blend entry's frame is displayed.
import { AnimatorRuntime, type AnimTickResult } from '@aether/animation';
import {
  validateSpriteSheet,
  type AnimClipInfo, type AnimStateMachineDef, type SpriteAnimDef, type SpriteSheetDef,
} from '@aether/engine-core';

export interface SheetInspection {
  ok: boolean;
  errors: string[];
  rows: number;
  frameCount: number;
  animations: { name: string; frames: number; duration: number; loop: boolean }[];
}

/**
 * Validate a sheet definition against real image dimensions. Frame
 * indices must land inside the sheet; the grid must fit the image.
 * Every defect is named.
 */
export function inspectSpriteSheet(
  image: { width: number; height: number },
  sheet: SpriteSheetDef,
): SheetInspection {
  const errors = [...validateSpriteSheet(sheet)];
  let rows = 0;
  let frameCount = 0;
  if (!(image.width > 0) || !(image.height > 0)) {
    errors.push(`image dimensions must be positive, got ${image.width}x${image.height}`);
  } else if (errors.length === 0) {
    if (sheet.columns * sheet.frameWidth > image.width) {
      errors.push(`sheet grid ${sheet.columns} columns x ${sheet.frameWidth}px = ${sheet.columns * sheet.frameWidth}px exceeds image width ${image.width}px`);
    }
    rows = sheet.rows ?? Math.floor(image.height / sheet.frameHeight);
    if (rows < 1) {
      errors.push(`frameHeight ${sheet.frameHeight}px exceeds image height ${image.height}px`);
      rows = 0;
    } else if (rows * sheet.frameHeight > image.height) {
      errors.push(`sheet grid ${rows} rows x ${sheet.frameHeight}px = ${rows * sheet.frameHeight}px exceeds image height ${image.height}px`);
    }
    frameCount = sheet.columns * rows;
    for (const anim of sheet.animations) {
      for (const f of anim.frames) {
        if (f >= frameCount) {
          errors.push(`animation '${anim.name}' frame ${f} is outside the sheet (${frameCount} frames)`);
          break;
        }
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    rows,
    frameCount,
    animations: sheet.animations.map((a) => ({
      name: a.name, frames: a.frames.length, duration: a.frames.length / a.fps, loop: a.loop ?? true,
    })),
  };
}

/** Clip metadata for AnimatorRuntime, derived from sheet animations. */
export function sheetClips(sheet: SpriteSheetDef): AnimClipInfo[] {
  return sheet.animations.map((a) => ({ name: a.name, duration: a.frames.length / a.fps }));
}

/**
 * Sample a sheet animation at a clip-local time. Deterministic:
 * frame index = floor(time * fps), loop-wrapped or clamped.
 */
export function sampleAnimFrame(anim: SpriteAnimDef, time: number): { frame: number; index: number; finished: boolean } {
  if (!Number.isFinite(time) || time < 0) throw new Error('time must be a finite number >= 0');
  const count = anim.frames.length;
  const raw = Math.floor(time * anim.fps);
  if (anim.loop ?? true) {
    const index = raw % count;
    return { frame: anim.frames[index]!, index, finished: false };
  }
  const index = Math.min(raw, count - 1);
  return { frame: anim.frames[index]!, index, finished: raw >= count };
}

export interface FrameTickResult {
  state: string;
  /** Sheet frame index to display. */
  frame: number;
  /** Animation name being displayed. */
  animation: string;
  finished: boolean;
  tick: AnimTickResult | null;
}

/**
 * Frame animator: AnimatorRuntime state machine on top, sheet frame
 * sampling below. With no state machine, plays one animation
 * directly (loop per its def).
 */
export class FrameAnimator {
  readonly sheet: SpriteSheetDef;
  private anims = new Map<string, SpriteAnimDef>();
  private runtime: AnimatorRuntime | null = null;
  private directAnim: string;
  private directTime = 0;
  playing = true;
  speed = 1;

  constructor(sheet: SpriteSheetDef, stateMachine?: AnimStateMachineDef | null, directAnimation?: string) {
    const errors = validateSpriteSheet(sheet);
    if (errors.length > 0) throw new Error(`invalid sprite sheet: ${errors.join('; ')}`);
    this.sheet = sheet;
    for (const a of sheet.animations) this.anims.set(a.name, a);
    if (stateMachine) {
      // AnimatorRuntime validates clip references against sheet clips.
      this.runtime = new AnimatorRuntime(stateMachine, sheetClips(sheet));
    }
    this.directAnim = directAnimation && this.anims.has(directAnimation)
      ? directAnimation
      : (sheet.animations[0]?.name ?? '');
  }

  get state(): string {
    return this.runtime ? this.runtime.state : this.directAnim;
  }

  get hasStateMachine(): boolean { return this.runtime !== null; }

  setParam(name: string, value: number | boolean): void {
    if (!this.runtime) throw new Error('no state machine: parameters unavailable');
    this.runtime.setParam(name, value);
  }

  setTrigger(name: string): void {
    if (!this.runtime) throw new Error('no state machine: triggers unavailable');
    this.runtime.setTrigger(name);
  }

  play(state: string, blendSec?: number): void {
    if (this.runtime) {
      this.runtime.play(state, blendSec);
      return;
    }
    if (!this.anims.has(state)) throw new Error(`unknown animation '${state}'`);
    this.directAnim = state;
    this.directTime = 0;
  }

  paramsSnapshot(): Record<string, number | boolean> {
    return this.runtime ? this.runtime.paramsSnapshot() : {};
  }

  history(): string[] {
    return this.runtime ? this.runtime.history.map((h) => h.state) : [this.directAnim];
  }

  update(dt: number): FrameTickResult {
    if (!Number.isFinite(dt) || dt < 0) throw new Error('dt must be a finite number >= 0');
    if (this.runtime) {
      this.runtime.playing = this.playing;
      this.runtime.speed = this.speed;
      const tick = this.runtime.update(dt);
      // Discrete frames cannot blend: display the dominant entry.
      let best = tick.blends[0]!;
      for (const b of tick.blends) if (b.weight > best.weight) best = b;
      const anim = this.anims.get(best.clip)!;
      const sampled = sampleAnimFrame({ ...anim, loop: best.loop }, best.time);
      return {
        state: tick.state,
        frame: sampled.frame,
        animation: best.clip,
        finished: best.finished || sampled.finished,
        tick,
      };
    }
    if (this.playing) this.directTime += dt * this.speed;
    const anim = this.anims.get(this.directAnim);
    if (!anim) return { state: '', frame: 0, animation: '', finished: true, tick: null };
    const sampled = sampleAnimFrame(anim, this.directTime);
    return { state: this.directAnim, frame: sampled.frame, animation: this.directAnim, finished: sampled.finished, tick: null };
  }
}
