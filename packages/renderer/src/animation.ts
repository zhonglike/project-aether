// Animation state machine (M31): states with clip names, parameter-driven
// transitions, crossfade bookkeeping. Playback itself is Three's mixer.
export interface AnimTransition {
  from: string;
  to: string;
  /** Parameter name; transition fires when param === equals (or > threshold for numbers). */
  param: string;
  equals?: unknown;
  greaterThan?: number;
  crossfadeSec?: number;
}

export interface AnimState {
  name: string;
  clip: string;
  loop: boolean;
  speed: number;
}

export class AnimationStateMachine {
  private states = new Map<string, AnimState>();
  private transitions: AnimTransition[] = [];
  private params = new Map<string, unknown>();
  current: string;
  /** History of (state, time) for debugging/tests. */
  history: { state: string; at: number }[] = [];
  private clock = 0;

  constructor(initial: string) {
    this.current = initial;
    this.history.push({ state: initial, at: 0 });
  }

  addState(state: AnimState): void {
    this.states.set(state.name, state);
  }

  addTransition(t: AnimTransition): void {
    this.transitions.push(t);
  }

  setParam(name: string, value: unknown): void {
    this.params.set(name, value);
  }

  getParam(name: string): unknown {
    return this.params.get(name);
  }

  currentState(): AnimState | undefined {
    return this.states.get(this.current);
  }

  /** Evaluate transitions; returns the new state name if a transition fired. */
  update(dt: number): string | null {
    this.clock += dt;
    for (const t of this.transitions) {
      if (t.from !== this.current && t.from !== '*') continue;
      const value = this.params.get(t.param);
      const fired = t.greaterThan !== undefined
        ? typeof value === 'number' && value > t.greaterThan
        : value === t.equals;
      if (fired && this.states.has(t.to)) {
        this.current = t.to;
        this.history.push({ state: t.to, at: this.clock });
        return t.to;
      }
    }
    return null;
  }

  /** Force a state (e.g. death). */
  force(state: string): void {
    if (!this.states.has(state)) return;
    this.current = state;
    this.history.push({ state, at: this.clock });
  }
}
