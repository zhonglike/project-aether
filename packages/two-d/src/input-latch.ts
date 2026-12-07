// G2 input latch (2.3.0): guards against input residue — the G2
// hard failure where a key held across pause/restart/scene-switch
// leaks into the next run. The latch owns held/pressed action state;
// lifecycle events (pause, resume, restart, load, focus loss) call
// reset(), after which no action is held and no stale "pressed"
// edge can fire. A key physically still down after reset does NOT
// re-register until it is released and pressed again (the runtime
// feeds keyDown only on fresh presses; reset also clears the
// physical key set so a held key's repeat events stay inert until
// keyUp+keyDown).

export class InputLatch {
  private held = new Set<string>();
  private pressed = new Set<string>();
  private physicalDown = new Set<string>();
  /** Keys that were down at reset time; inert until released. */
  private suppressed = new Set<string>();

  keyDown(action: string): void {
    if (this.suppressed.has(action)) return;
    if (!this.physicalDown.has(action)) this.pressed.add(action);
    this.physicalDown.add(action);
    this.held.add(action);
  }

  keyUp(action: string): void {
    this.physicalDown.delete(action);
    this.suppressed.delete(action);
    this.held.delete(action);
  }

  /** Clear all input state. Held keys become suppressed until released. */
  reset(): void {
    for (const a of this.physicalDown) this.suppressed.add(a);
    this.held.clear();
    this.pressed.clear();
  }

  isHeld(action: string): boolean {
    return this.held.has(action);
  }

  wasPressed(action: string): boolean {
    return this.pressed.has(action);
  }

  heldActions(): ReadonlySet<string> {
    return this.held;
  }

  pressedActions(): ReadonlySet<string> {
    return this.pressed;
  }

  /** End-of-frame: pressed edges last exactly one frame. */
  endFrame(): void {
    this.pressed.clear();
  }

  /** True when nothing is held or pressed (residue check). */
  get clean(): boolean {
    return this.held.size === 0 && this.pressed.size === 0;
  }
}
