// Deterministic skeletal-animation runtime (G3). Pure math: given a
// state-machine definition, clip metadata and parameter values, it
// advances playback, evaluates transitions, computes crossfade blend
// weights and extracts root-motion deltas. No DOM, no Three, no wall
// clock, no randomness — same inputs always produce the same outputs,
// so playback is reproducible in tests, replays and headless runs.
//
// The renderer binds these weights to Three.js AnimationActions; the
// game runtime feeds parameters (speed, grounded, triggers) and
// consumes root motion. Authoritative state (definition, commanded
// state/parameters) lives in the Animator component via M0; this
// class holds presentation playback state only.
import {
  evalAnimCondition, normalizeStateMachine, validateStateMachine,
  type AnimClipInfo, type AnimStateDef, type AnimStateMachineDef,
} from '@aether/engine-core';

export interface AnimBlendEntry {
  clip: string;
  /** 0..1 blend weight. */
  weight: number;
  /** Clip-local playback time in seconds (already loop-wrapped). */
  time: number;
  loop: boolean;
  /** True when a non-looping clip has reached its end. */
  finished: boolean;
}

export interface AnimTickResult {
  state: string;
  /** Seconds spent in the current state (scaled by speeds). */
  stateTime: number;
  /** Normalized state time 0..1 (clamped). */
  normalizedTime: number;
  blends: AnimBlendEntry[];
  /** Root-motion translation accumulated during this tick (meters, model space). */
  rootDelta: { x: number; y: number; z: number };
  /** Set when a transition fired this tick. */
  transitioned: { from: string; to: string } | null;
}

export interface AnimatorSnapshot {
  state: string;
  stateTime: number;
  params: Record<string, number | boolean>;
  playing: boolean;
  speed: number;
}

interface ActiveBlend {
  clip: string;
  time: number;
  /** Unwrapped time for root-motion integration across loop wraps. */
  rawTime: number;
  weight: number;
  loop: boolean;
  speed: number;
  finished: boolean;
}

export class AnimatorRuntime {
  readonly def: AnimStateMachineDef;
  private clips = new Map<string, AnimClipInfo>();
  private states = new Map<string, AnimStateDef>();
  private params = new Map<string, number | boolean>();
  private current: string;
  private stateTime = 0;
  private active: ActiveBlend[] = [];
  private fade: { fromClip: string; elapsed: number; duration: number } | null = null;
  playing = true;
  /** Global speed multiplier (Animator.speed). */
  speed = 1;
  rootMotion = false;
  readonly history: { state: string; at: number }[] = [];
  private clock = 0;
  private pendingRoot = { x: 0, y: 0, z: 0 };

  constructor(def: AnimStateMachineDef, clips: AnimClipInfo[]) {
    const errors = validateStateMachine(def, clips);
    if (errors.length > 0) throw new Error(`invalid state machine: ${errors.join('; ')}`);
    this.def = normalizeStateMachine(def);
    for (const c of clips) this.clips.set(c.name, c);
    for (const s of this.def.states) this.states.set(s.name, s);
    for (const p of this.def.parameters) this.params.set(p.name, p.default);
    this.current = this.def.initialState;
    this.history.push({ state: this.current, at: 0 });
    this.startState(this.current, 0);
  }

  get state(): string { return this.current; }
  get time(): number { return this.stateTime; }
  clipNames(): string[] { return [...this.clips.keys()]; }
  hasClip(name: string): boolean { return this.clips.has(name); }

  setParam(name: string, value: number | boolean): void {
    const pdef = this.def.parameters.find((p) => p.name === name);
    if (!pdef) throw new Error(`unknown animation parameter '${name}'`);
    if (pdef.type === 'float' && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error(`parameter '${name}' is float; value must be a finite number`);
    }
    if (pdef.type !== 'float' && typeof value !== 'boolean') {
      throw new Error(`parameter '${name}' is ${pdef.type}; value must be a boolean`);
    }
    this.params.set(name, value);
  }

  setTrigger(name: string): void {
    const pdef = this.def.parameters.find((p) => p.name === name);
    if (!pdef || pdef.type !== 'trigger') throw new Error(`'${name}' is not a trigger parameter`);
    this.params.set(name, true);
  }

  getParam(name: string): number | boolean | undefined { return this.params.get(name); }
  paramsSnapshot(): Record<string, number | boolean> { return Object.fromEntries(this.params); }

  /** Force a state now (commanded state change). Blend uses the state's blendIn. */
  play(state: string, blendSec?: number): void {
    if (!this.states.has(state)) throw new Error(`unknown animation state '${state}'`);
    if (state === this.current && !this.fade) return;
    this.enterState(state, blendSec ?? this.states.get(state)!.blendIn ?? 0.15);
  }

  seek(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error('seek time must be a finite number >= 0');
    this.stateTime = seconds;
    const cur = this.active.find((a) => a.clip === this.states.get(this.current)!.clip);
    if (cur) {
      cur.rawTime = seconds;
      const dur = this.clips.get(cur.clip)!.duration;
      cur.time = cur.loop && dur > 0 ? seconds % dur : Math.min(seconds, dur);
      cur.finished = !cur.loop && seconds >= dur;
    }
    this.fade = null;
    this.active = this.active.filter((a) => a.clip === this.states.get(this.current)!.clip);
    for (const a of this.active) a.weight = 1;
  }

  snapshot(): AnimatorSnapshot {
    return {
      state: this.current,
      stateTime: this.stateTime,
      params: this.paramsSnapshot(),
      playing: this.playing,
      speed: this.speed,
    };
  }

  restore(snap: AnimatorSnapshot): void {
    if (!this.states.has(snap.state)) throw new Error(`cannot restore unknown state '${snap.state}'`);
    for (const [k, v] of Object.entries(snap.params)) {
      if (this.def.parameters.some((p) => p.name === k)) this.params.set(k, v);
    }
    this.playing = snap.playing;
    this.speed = snap.speed;
    this.current = snap.state;
    this.history.push({ state: snap.state, at: this.clock });
    this.startState(snap.state, 0);
    this.seek(snap.stateTime);
  }

  private startState(state: string, blendSec: number): void {
    const sdef = this.states.get(state)!;
    const prev = this.active[0];
    this.active = [{
      clip: sdef.clip, time: 0, rawTime: 0, weight: blendSec > 0 && prev ? 0 : 1,
      loop: sdef.loop ?? true, speed: sdef.speed ?? 1, finished: false,
    }];
    if (blendSec > 0 && prev && prev.clip !== sdef.clip) {
      this.active.push({ ...prev, weight: 1 });
      this.fade = { fromClip: prev.clip, elapsed: 0, duration: blendSec };
    } else {
      this.fade = null;
    }
    this.stateTime = 0;
  }

  private enterState(state: string, blendSec: number): void {
    const from = this.current;
    this.current = state;
    this.history.push({ state, at: this.clock });
    this.startState(state, blendSec);
    void from;
  }

  private clipDuration(clip: string): number {
    return this.clips.get(clip)?.duration ?? 0;
  }

  /** Sample root-track position at unwrapped time (loop-aware). */
  private rootAt(clip: string, rawTime: number): { x: number; y: number; z: number } {
    const info = this.clips.get(clip);
    const track = info?.rootTrack;
    if (!info || !track || track.times.length === 0) return { x: 0, y: 0, z: 0 };
    const dur = info.duration;
    const total = sampleTrack(track, dur);
    let base = { x: 0, y: 0, z: 0 };
    let t = rawTime;
    if (dur > 0 && rawTime > dur) {
      const loops = Math.floor(rawTime / dur);
      base = { x: total.x * loops, y: total.y * loops, z: total.z * loops };
      t = rawTime - loops * dur;
    }
    const p = sampleTrack(track, Math.min(t, dur));
    return { x: base.x + p.x, y: base.y + p.y, z: base.z + p.z };
  }

  update(dt: number): AnimTickResult {
    if (!Number.isFinite(dt) || dt < 0) throw new Error('dt must be a finite number >= 0');
    let transitioned: { from: string; to: string } | null = null;
    const rootDelta = { x: 0, y: 0, z: 0 };
    if (this.playing && dt > 0) {
      const scaled = dt * this.speed;
      this.clock += scaled;
      // Advance active blends.
      for (const a of this.active) {
        const adv = scaled * a.speed;
        const before = this.rootMotion ? this.rootAt(a.clip, a.rawTime) : null;
        a.rawTime += adv;
        const dur = this.clipDuration(a.clip);
        if (dur > 0) {
          if (a.loop) {
            a.time = a.rawTime % dur;
          } else {
            a.time = Math.min(a.rawTime, dur);
            a.finished = a.rawTime >= dur;
          }
        }
        if (before) {
          const after = this.rootAt(a.clip, a.rawTime);
          rootDelta.x += (after.x - before.x) * a.weight;
          rootDelta.y += (after.y - before.y) * a.weight;
          rootDelta.z += (after.z - before.z) * a.weight;
        }
      }
      this.stateTime += scaled * (this.states.get(this.current)?.speed ?? 1);
      // Crossfade progression.
      if (this.fade) {
        this.fade.elapsed += scaled;
        const k = this.fade.duration > 0 ? Math.min(1, this.fade.elapsed / this.fade.duration) : 1;
        for (const a of this.active) {
          a.weight = a.clip === this.fade.fromClip ? 1 - k : k;
        }
        if (k >= 1) {
          this.active = this.active.filter((a) => a.clip !== this.fade!.fromClip);
          this.fade = null;
        }
      }
      // Transition evaluation (first matching transition wins; triggers
      // consumed only when their transition fires).
      const sdef = this.states.get(this.current)!;
      const dur = this.clipDuration(sdef.clip);
      const normalized = dur > 0 ? Math.min(1, (this.stateTime / (sdef.speed ?? 1)) / dur) : 1;
      for (const t of this.def.transitions) {
        if (t.from !== this.current && t.from !== '*') continue;
        if (t.exitTime !== undefined && normalized < t.exitTime) continue;
        const conds = t.conditions ?? [];
        if (!conds.every((c) => evalAnimCondition(c, this.params.get(c.param)))) continue;
        for (const c of conds) {
          const pdef = this.def.parameters.find((p) => p.name === c.param);
          if (pdef?.type === 'trigger') this.params.set(c.param, false);
        }
        const from = this.current;
        this.enterState(t.to, t.duration ?? this.states.get(t.to)!.blendIn ?? 0.15);
        transitioned = { from, to: t.to };
        break;
      }
    }
    this.pendingRoot.x += rootDelta.x;
    this.pendingRoot.y += rootDelta.y;
    this.pendingRoot.z += rootDelta.z;
    const sdef = this.states.get(this.current)!;
    const dur = this.clipDuration(sdef.clip);
    return {
      state: this.current,
      stateTime: this.stateTime,
      normalizedTime: dur > 0 ? Math.min(1, (this.stateTime / (sdef.speed ?? 1)) / dur) : 0,
      blends: this.active.map((a) => ({ clip: a.clip, weight: a.weight, time: a.time, loop: a.loop, finished: a.finished })),
      rootDelta,
      transitioned,
    };
  }

  /** Root motion accumulated since the last consume (meters, model space). */
  consumeRootDelta(): { x: number; y: number; z: number } {
    const out = { ...this.pendingRoot };
    this.pendingRoot = { x: 0, y: 0, z: 0 };
    return out;
  }
}

function sampleTrack(track: { times: number[]; positions: number[] }, t: number): { x: number; y: number; z: number } {
  const { times, positions } = track;
  if (times.length === 0) return { x: 0, y: 0, z: 0 };
  if (t <= times[0]!) return { x: positions[0]!, y: positions[1]!, z: positions[2]! };
  for (let i = 1; i < times.length; i++) {
    if (t <= times[i]!) {
      const t0 = times[i - 1]!, t1 = times[i]!;
      const k = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
      return {
        x: positions[(i - 1) * 3]! + (positions[i * 3]! - positions[(i - 1) * 3]!) * k,
        y: positions[(i - 1) * 3 + 1]! + (positions[i * 3 + 1]! - positions[(i - 1) * 3 + 1]!) * k,
        z: positions[(i - 1) * 3 + 2]! + (positions[i * 3 + 2]! - positions[(i - 1) * 3 + 2]!) * k,
      };
    }
  }
  const last = times.length - 1;
  return { x: positions[last * 3]!, y: positions[last * 3 + 1]!, z: positions[last * 3 + 2]! };
}
