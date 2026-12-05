// Input mapping (M6): named actions bound to physical keys; the runtime
// consumes action states only, so keyboard/mouse/gamepad/scripted sources
// are interchangeable (scripted source drives automated playtests).

export type ActionName =
  | 'moveForward' | 'moveBack' | 'moveLeft' | 'moveRight'
  | 'jump' | 'sprint' | 'interact' | 'pause' | 'cameraToggle';

export interface InputFrame {
  held: ReadonlySet<ActionName>;
  /** Actions that transitioned to held this frame. */
  pressed: ReadonlySet<ActionName>;
  /** Look delta in radians (yaw, pitch) accumulated this frame. */
  lookYaw: number;
  lookPitch: number;
}

export const EMPTY_INPUT: InputFrame = {
  held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0,
};

export class InputMap {
  private bindings = new Map<string, ActionName>();

  constructor(bindings: Record<string, ActionName> = DEFAULT_BINDINGS) {
    for (const [key, action] of Object.entries(bindings)) this.bindings.set(key, action);
  }

  bind(key: string, action: ActionName): void { this.bindings.set(key, action); }
  actionFor(key: string): ActionName | undefined { return this.bindings.get(key); }
  bindingsSnapshot(): Record<string, ActionName> { return Object.fromEntries(this.bindings); }
}

export const DEFAULT_BINDINGS: Record<string, ActionName> = {
  KeyW: 'moveForward', ArrowUp: 'moveForward',
  KeyS: 'moveBack', ArrowDown: 'moveBack',
  KeyA: 'moveLeft', ArrowLeft: 'moveLeft',
  KeyD: 'moveRight', ArrowRight: 'moveRight',
  Space: 'jump',
  ShiftLeft: 'sprint', ShiftRight: 'sprint',
  KeyE: 'interact', KeyF: 'interact',
  Escape: 'pause', KeyP: 'pause',
  KeyC: 'cameraToggle', KeyV: 'cameraToggle',
};

/** Stateful source: feed key down/up + look deltas, poll one frame per step. */
export class InputSource {
  private heldKeys = new Set<string>();
  private pressedKeys = new Set<string>();
  private lookYaw = 0;
  private lookPitch = 0;

  constructor(private map: InputMap = new InputMap()) {}

  /** M35: swap the binding map live (key remapping without restart). */
  setMap(map: InputMap): void { this.map = map; this.heldKeys.clear(); this.pressedKeys.clear(); }
  getMap(): InputMap { return this.map; }

  keyDown(code: string): void {
    if (!this.heldKeys.has(code)) this.pressedKeys.add(code);
    this.heldKeys.add(code);
  }
  keyUp(code: string): void { this.heldKeys.delete(code); }
  addLook(yaw: number, pitch: number): void { this.lookYaw += yaw; this.lookPitch += pitch; }
  releaseAll(): void { this.heldKeys.clear(); this.pressedKeys.clear(); }

  poll(): InputFrame {
    const held = new Set<ActionName>();
    const pressed = new Set<ActionName>();
    for (const k of this.heldKeys) { const a = this.map.actionFor(k); if (a) held.add(a); }
    for (const k of this.pressedKeys) { const a = this.map.actionFor(k); if (a) pressed.add(a); }
    const frame: InputFrame = { held, pressed, lookYaw: this.lookYaw, lookPitch: this.lookPitch };
    this.pressedKeys.clear();
    this.lookYaw = 0;
    this.lookPitch = 0;
    return frame;
  }
}

/** Deterministic scripted input for automated playtests (IT-03/IT-04). */
export class ScriptedInput {
  private queue: { held: ActionName[]; pressed?: ActionName[]; lookYaw?: number; lookPitch?: number; frames: number }[] = [];

  hold(actions: ActionName[], frames: number, look?: { yaw?: number; pitch?: number }): this {
    this.queue.push({ held: actions, frames, lookYaw: look?.yaw ?? 0, lookPitch: look?.pitch ?? 0 });
    return this;
  }
  press(action: ActionName): this {
    this.queue.push({ held: [action], pressed: [action], frames: 1 });
    return this;
  }
  wait(frames: number): this {
    this.queue.push({ held: [], frames });
    return this;
  }

  poll(): InputFrame {
    const head = this.queue[0];
    if (!head) return EMPTY_INPUT;
    const frame: InputFrame = {
      held: new Set(head.held),
      pressed: new Set(head.pressed ?? []),
      lookYaw: head.lookYaw ?? 0,
      lookPitch: head.lookPitch ?? 0,
    };
    head.pressed = [];
    head.lookYaw = 0;
    head.lookPitch = 0;
    head.frames--;
    if (head.frames <= 0) this.queue.shift();
    return frame;
  }

  get done(): boolean { return this.queue.length === 0; }
}
