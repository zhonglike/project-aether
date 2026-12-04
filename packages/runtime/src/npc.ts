// NPC framework (M31): perception, FSM, behavior tree, utility scoring,
// grid navigation (A*). Deterministic and unit-testable.
export interface Vec2 { x: number; z: number }

// ---- Navigation: grid A* ------------------------------------------------------

export class NavGrid {
  private blocked: Set<string>;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly cellSize: number,
    blockedCells: { x: number; z: number }[] = [],
  ) {
    this.blocked = new Set(blockedCells.map((c) => `${c.x},${c.z}`));
  }

  block(x: number, z: number): void { this.blocked.add(`${x},${z}`); }
  unblock(x: number, z: number): void { this.blocked.delete(`${x},${z}`); }
  isBlocked(x: number, z: number): boolean {
    return x < 0 || z < 0 || x >= this.width || z >= this.height || this.blocked.has(`${x},${z}`);
  }

  worldToCell(p: Vec2): { x: number; z: number } {
    return { x: Math.floor(p.x / this.cellSize), z: Math.floor(p.z / this.cellSize) };
  }

  cellToWorld(c: { x: number; z: number }): Vec2 {
    return { x: (c.x + 0.5) * this.cellSize, z: (c.z + 0.5) * this.cellSize };
  }

  /** A* path in world coordinates (cell centers), or null when unreachable. */
  findPath(from: Vec2, to: Vec2): Vec2[] | null {
    const start = this.worldToCell(from);
    const goal = this.worldToCell(to);
    if (this.isBlocked(goal.x, goal.z)) return null;
    const key = (x: number, z: number) => `${x},${z}`;
    const open = new Map<string, { x: number; z: number; g: number; f: number }>();
    const cameFrom = new Map<string, string>();
    const gScore = new Map<string, number>();
    const h = (x: number, z: number) => Math.abs(x - goal.x) + Math.abs(z - goal.z);
    open.set(key(start.x, start.z), { ...start, g: 0, f: h(start.x, start.z) });
    gScore.set(key(start.x, start.z), 0);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
    while (open.size > 0) {
      let current: { x: number; z: number; g: number; f: number } | null = null;
      for (const node of open.values()) if (!current || node.f < current.f) current = node;
      if (!current) break;
      if (current.x === goal.x && current.z === goal.z) {
        const path: Vec2[] = [];
        let k = key(current.x, current.z);
        let cx = current.x, cz = current.z;
        path.push(this.cellToWorld({ x: cx, z: cz }));
        while (cameFrom.has(k)) {
          k = cameFrom.get(k)!;
          const [px, pz] = k.split(',').map(Number);
          cx = px!; cz = pz!;
          path.push(this.cellToWorld({ x: cx, z: cz }));
        }
        return path.reverse();
      }
      open.delete(key(current.x, current.z));
      for (const [dx, dz] of dirs) {
        const nx = current.x + dx;
        const nz = current.z + dz;
        if (this.isBlocked(nx, nz)) continue;
        if (dx !== 0 && dz !== 0 && (this.isBlocked(current.x + dx, current.z) || this.isBlocked(current.x, current.z + dz))) continue;
        const cost = dx !== 0 && dz !== 0 ? Math.SQRT2 : 1;
        const tentative = current.g + cost;
        const nk = key(nx, nz);
        if (tentative < (gScore.get(nk) ?? Infinity)) {
          cameFrom.set(nk, key(current.x, current.z));
          gScore.set(nk, tentative);
          open.set(nk, { x: nx, z: nz, g: tentative, f: tentative + h(nx, nz) });
        }
      }
    }
    return null;
  }

  /**
   * Path to the target, or to the nearest reachable cell near it when
   * the target cell itself is blocked/unreachable (e.g. chasing a
   * player standing against a wall). Returns null only when no cell
   * within maxRing cells is reachable from `from`.
   */
  findPathToNearest(from: Vec2, to: Vec2, maxRing = 4): Vec2[] | null {
    const direct = this.findPath(from, to);
    if (direct) return direct;
    const goal = this.worldToCell(to);
    for (let ring = 1; ring <= maxRing; ring++) {
      const candidates: { x: number; z: number; d: number }[] = [];
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dz = -ring; dz <= ring; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          const cx = goal.x + dx, cz = goal.z + dz;
          if (this.isBlocked(cx, cz)) continue;
          candidates.push({ x: cx, z: cz, d: dx * dx + dz * dz });
        }
      }
      candidates.sort((a, b) => a.d - b.d);
      for (const c of candidates) {
        const path = this.findPath(from, this.cellToWorld(c));
        if (path) return path;
      }
    }
    return null;
  }

  /** Line-of-sight between two world points (sampled). */
  hasLineOfSight(a: Vec2, b: Vec2): boolean {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(dist / (this.cellSize / 2)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const c = this.worldToCell({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      if (this.isBlocked(c.x, c.z)) return false;
    }
    return true;
  }
}

// ---- Perception -----------------------------------------------------------------

export interface PerceivedTarget {
  id: string;
  position: Vec2;
  distance: number;
  visible: boolean;
  heard: boolean;
}

export class Perception {
  constructor(
    private viewDistance = 18,
    private viewAngleDeg = 100,
    private hearingRadius = 8,
  ) {}

  sense(
    self: Vec2,
    facingRad: number,
    targets: { id: string; position: Vec2; noise?: number }[],
    nav?: NavGrid,
  ): PerceivedTarget[] {
    const out: PerceivedTarget[] = [];
    for (const t of targets) {
      const dx = t.position.x - self.x;
      const dz = t.position.z - self.z;
      const distance = Math.hypot(dx, dz);
      let visible = false;
      if (distance <= this.viewDistance) {
        const angleTo = Math.atan2(dx, dz);
        let diff = Math.abs(angleTo - facingRad) % (Math.PI * 2);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        const inCone = diff <= (this.viewAngleDeg * Math.PI) / 360;
        visible = inCone && (!nav || nav.hasLineOfSight(self, t.position));
      }
      const heard = distance <= this.hearingRadius * (t.noise ?? 1);
      if (visible || heard) out.push({ id: t.id, position: t.position, distance, visible, heard });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }
}

// ---- FSM -------------------------------------------------------------------------

export interface FsmState<Ctx> {
  name: string;
  enter?: (ctx: Ctx) => void;
  update: (ctx: Ctx, dt: number) => string | null; // returns next state or null
  exit?: (ctx: Ctx) => void;
}

export class FiniteStateMachine<Ctx> {
  private states = new Map<string, FsmState<Ctx>>();
  current: string;
  history: string[] = [];

  constructor(private ctx: Ctx, initial: string) {
    this.current = initial;
    this.history.push(initial);
  }

  add(state: FsmState<Ctx>): void {
    this.states.set(state.name, state);
    if (state.name === this.current) state.enter?.(this.ctx);
  }

  update(dt: number): void {
    const state = this.states.get(this.current);
    if (!state) return;
    const next = state.update(this.ctx, dt);
    if (next && next !== this.current && this.states.has(next)) {
      state.exit?.(this.ctx);
      this.current = next;
      this.history.push(next);
      this.states.get(next)!.enter?.(this.ctx);
    }
  }
}

// ---- Behavior tree -----------------------------------------------------------------

export type BtStatus = 'success' | 'failure' | 'running';
export interface BtNode<Ctx> {
  tick(ctx: Ctx): BtStatus;
}

export class BtSequence<Ctx> implements BtNode<Ctx> {
  constructor(private children: BtNode<Ctx>[]) {}
  tick(ctx: Ctx): BtStatus {
    for (const child of this.children) {
      const s = child.tick(ctx);
      if (s !== 'success') return s;
    }
    return 'success';
  }
}

export class BtSelector<Ctx> implements BtNode<Ctx> {
  constructor(private children: BtNode<Ctx>[]) {}
  tick(ctx: Ctx): BtStatus {
    for (const child of this.children) {
      const s = child.tick(ctx);
      if (s !== 'failure') return s;
    }
    return 'failure';
  }
}

export class BtCondition<Ctx> implements BtNode<Ctx> {
  constructor(private fn: (ctx: Ctx) => boolean) {}
  tick(ctx: Ctx): BtStatus { return this.fn(ctx) ? 'success' : 'failure'; }
}

export class BtAction<Ctx> implements BtNode<Ctx> {
  constructor(private fn: (ctx: Ctx) => BtStatus) {}
  tick(ctx: Ctx): BtStatus { return this.fn(ctx); }
}

// ---- Utility AI ----------------------------------------------------------------------

export interface UtilityAction<Ctx> {
  name: string;
  score: (ctx: Ctx) => number; // 0..1
  execute: (ctx: Ctx) => void;
}

export class UtilityBrain<Ctx> {
  constructor(private actions: UtilityAction<Ctx>[]) {}

  /** Pick and execute the highest-scoring action. Returns its name. */
  decide(ctx: Ctx): string | null {
    let best: UtilityAction<Ctx> | null = null;
    let bestScore = -Infinity;
    for (const a of this.actions) {
      const s = a.score(ctx);
      if (s > bestScore) { bestScore = s; best = a; }
    }
    if (!best) return null;
    best.execute(ctx);
    return best.name;
  }

  scores(ctx: Ctx): { name: string; score: number }[] {
    return this.actions.map((a) => ({ name: a.name, score: a.score(ctx) })).sort((x, y) => y.score - x.score);
  }
}
