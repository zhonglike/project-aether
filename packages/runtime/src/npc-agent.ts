// NPC agent assembly (M6): composes M31 primitives (NavGrid A*, Perception,
// FSM) into complete behaviors — patrol between waypoints, chase a perceived
// player, return to patrol when the trail goes cold. Movement follows
// terrain height and avoids blocked cells via A* paths.

import type { SceneData } from '@aether/engine-core';
import { sampleHeight } from '@aether/engine-core';
import { NavGrid, Perception, FiniteStateMachine, type Vec2 } from './npc.js';

export interface NpcConfig {
  behavior: 'patrol' | 'wander' | 'idle';
  speed: number;
  senseRange: number;
  patrolPoints: Vec2[];
  displayName: string;
}

export type NpcMode = 'patrol' | 'chase' | 'return' | 'idle' | 'talk';

interface AgentCtx { agent: NpcAgent }

export class NpcAgent {
  position: { x: number; y: number; z: number };
  facing = 0; // radians, atan2(dx, dz) convention (matches Perception)
  mode: NpcMode = 'patrol';
  lastKnownPlayer: Vec2 | null = null;
  private path: Vec2[] = [];
  private pathIndex = 0;
  private patrolIndex = 0;
  private lostTimer = 0;
  private repathTimer = 0;
  private replanCooldown = 0;
  private unreachableUntil = new Map<number, number>();
  private elapsed = 0;
  private fsm: FiniteStateMachine<AgentCtx>;
  private perception: Perception;
  private talkTimer = 0;

  constructor(
    readonly entityId: string,
    start: { x: number; y: number; z: number },
    private config: NpcConfig,
    private nav: NavGrid,
    private scene: SceneData,
  ) {
    this.position = { ...start };
    this.perception = new Perception(config.senseRange, 120, config.senseRange * 0.5);
    this.mode = config.behavior === 'idle' ? 'idle' : 'patrol';
    this.fsm = new FiniteStateMachine<AgentCtx>({ agent: this }, this.mode);
    const self = this;
    this.fsm.add({
      name: 'patrol',
      enter: () => { self.mode = 'patrol'; self.planPatrol(); },
      update: (_ctx, dt) => {
        if (self.perceivesPlayer()) return 'chase';
        if (self.path.length === 0 && self.replanCooldown > 0) {
          self.replanCooldown -= dt;
          if (self.replanCooldown <= 0) self.planPatrol();
          return null;
        }
        if (self.followPath(dt, self.config.speed)) {
          self.patrolIndex = (self.patrolIndex + 1) % Math.max(1, self.patrolTargets().length);
          self.planPatrol();
        }
        return null;
      },
    });
    this.fsm.add({
      name: 'chase',
      enter: () => { self.mode = 'chase'; self.lostTimer = 0; self.repathTimer = 0; },
      update: (_ctx, dt) => {
        if (self.perceivesPlayer()) {
          self.lostTimer = 0;
          self.repathTimer -= dt;
          if (self.repathTimer <= 0 && self.lastKnownPlayer) {
            self.setPathTo(self.lastKnownPlayer);
            self.repathTimer = 0.5;
          }
        } else {
          self.lostTimer += dt;
          if (self.lostTimer > 3) return 'return';
        }
        self.followPath(dt, self.config.speed * 1.4);
        if (self.path.length === 0 && self.lastKnownPlayer) self.faceToward(self.lastKnownPlayer);
        return null;
      },
    });
    this.fsm.add({
      name: 'return',
      enter: () => { self.mode = 'return'; self.planPatrol(); },
      update: (_ctx, dt) => {
        if (self.perceivesPlayer()) return 'chase';
        if (self.followPath(dt, self.config.speed)) return 'patrol';
        return null;
      },
    });
    this.fsm.add({
      name: 'idle',
      enter: () => { self.mode = 'idle'; },
      update: () => (self.perceivesPlayer() ? 'chase' : null),
    });
    this.fsm.add({
      name: 'talk',
      enter: () => { self.mode = 'talk'; self.talkTimer = 2; },
      update: (_ctx, dt) => {
        self.talkTimer -= dt;
        if (self.lastKnownPlayer) self.faceToward(self.lastKnownPlayer);
        return self.talkTimer <= 0 ? 'return' : null;
      },
    });
    if (this.mode === 'patrol') this.planPatrol();
  }

  private playerPos: Vec2 | null = null;

  /** Called by the runtime each step before update. */
  observePlayer(pos: Vec2 | null): void { this.playerPos = pos; }

  /** M14 script control: switch behavior (patrol/wander/idle). */
  setBehavior(behavior: NpcConfig['behavior']): void {
    this.config = { ...this.config, behavior };
    if (behavior === 'idle') { this.fsm.current = 'idle'; this.mode = 'idle'; }
    else if (this.mode === 'idle' || this.mode === 'talk') { this.fsm.current = 'patrol'; this.mode = 'patrol'; this.planPatrol(); }
    else this.planPatrol();
  }

  /** M14 script control: walk to a point (becomes the sole patrol target). */
  moveToPoint(x: number, z: number): void {
    this.config = { ...this.config, behavior: 'patrol', patrolPoints: [{ x, z }] };
    this.patrolIndex = 0;
    this.fsm.current = 'patrol';
    this.mode = 'patrol';
    this.planPatrol();
  }

  get behavior(): NpcConfig['behavior'] { return this.config.behavior; }

  /** Snapshot/restore for script transaction rollback. */
  snapshotState(): { position: { x: number; y: number; z: number }; mode: NpcMode; behavior: NpcConfig['behavior']; patrolPoints: { x: number; z: number }[] } {
    return { position: { ...this.position }, mode: this.mode, behavior: this.config.behavior, patrolPoints: structuredClone(this.config.patrolPoints) };
  }

  restoreState(s: { position: { x: number; y: number; z: number }; mode: NpcMode; behavior: NpcConfig['behavior']; patrolPoints: { x: number; z: number }[] }): void {
    this.position = { ...s.position };
    this.config = { ...this.config, behavior: s.behavior, patrolPoints: structuredClone(s.patrolPoints) };
    this.fsm.current = s.mode === 'chase' || s.mode === 'return' || s.mode === 'talk' ? 'patrol' : s.mode;
    this.mode = this.fsm.current as NpcMode;
    if (this.mode === 'patrol') this.planPatrol();
  }

  startTalk(): void {
    if (this.mode !== 'talk') {
      this.fsm.current = 'talk';
      this.mode = 'talk';
      this.talkTimer = 2;
    }
  }

  update(dt: number): void {
    this.elapsed += dt;
    this.fsm.update(dt);
    // Terrain following (visual Y; nav is 2D).
    const grid = this.scene.terrain?.grid;
    if (grid) this.position.y = sampleHeight(grid, this.position.x, this.position.z) + 0.9;
  }

  private patrolTargets(): Vec2[] {
    if (this.config.behavior === 'wander' && this.config.patrolPoints.length === 0) {
      return [{ x: this.position.x, z: this.position.z }];
    }
    return this.config.patrolPoints;
  }

  private planPatrol(): void {
    const targets = this.patrolTargets();
    if (targets.length === 0) { this.path = []; return; }
    // M32 TD-017: skip unreachable patrol points instead of steering
    // through obstacles. Unreachable targets are remembered with a
    // cooldown so a sealed target does not trigger a full A* search
    // every frame; targets already reached are skipped outright.
    for (let k = 0; k < targets.length; k++) {
      const idx = (this.patrolIndex + k) % targets.length;
      const target = targets[idx]!;
      if ((this.unreachableUntil.get(idx) ?? 0) > this.elapsed) continue;
      if (Math.hypot(target.x - this.position.x, target.z - this.position.z) < 0.5 && targets.length > 1) continue;
      if (this.setPathTo(target)) {
        this.patrolIndex = idx;
        return;
      }
      this.unreachableUntil.set(idx, this.elapsed + 2);
    }
    this.path = [];
    this.pathIndex = 0;
    this.replanCooldown = 1;
  }

  /** Plan a nav path; returns false when the target is unreachable
   * (path cleared — never fall back to direct steering). */
  private setPathTo(target: Vec2): boolean {
    const path = this.nav.findPathToNearest({ x: this.position.x, z: this.position.z }, target);
    if (!path) {
      this.path = [];
      this.pathIndex = 0;
      return false;
    }
    this.path = path;
    this.pathIndex = 0;
    return true;
  }

  private perceivesPlayer(): boolean {
    if (!this.playerPos) return false;
    const seen = this.perception.sense(
      { x: this.position.x, z: this.position.z },
      this.facing,
      [{ id: 'player', position: this.playerPos, noise: 1 }],
      this.nav,
    );
    if (seen.length > 0) {
      this.lastKnownPlayer = { ...this.playerPos };
      return true;
    }
    return false;
  }

  private faceToward(target: Vec2): void {
    this.facing = Math.atan2(target.x - this.position.x, target.z - this.position.z);
  }

  /** Move along the current path; returns true when the path is exhausted. */
  private followPath(dt: number, speed: number): boolean {
    while (this.pathIndex < this.path.length) {
      const target = this.path[this.pathIndex]!;
      const dx = target.x - this.position.x;
      const dz = target.z - this.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.4) { this.pathIndex++; continue; }
      this.faceToward(target);
      const step = Math.min(dist, speed * dt);
      this.position.x += (dx / dist) * step;
      this.position.z += (dz / dist) * step;
      return false;
    }
    return true;
  }

  get fsmState(): string { return this.fsm.current; }
  get stateHistory(): string[] { return this.fsm.history; }
}

/**
 * Build a NavGrid over the terrain extent: cells blocked by building
 * footprints and static box colliders (AABB on XZ, rotated buildings use
 * their rotated corners' AABB). Cell size 2m matches demo-scale worlds.
 */
export function buildNavGrid(scene: SceneData, cellSize = 2): NavGrid {
  const grid = scene.terrain?.grid;
  const originX = grid ? grid.originX : -64;
  const originZ = grid ? grid.originZ : -64;
  const extentX = grid ? (grid.width - 1) * grid.cellSize : 128;
  const extentZ = grid ? (grid.depth - 1) * grid.cellSize : 128;
  const width = Math.max(1, Math.ceil(extentX / cellSize));
  const height = Math.max(1, Math.ceil(extentZ / cellSize));
  // Offset-aware grid: cell space starts at the terrain origin.
  const nav = new WorldNavGrid(width, height, cellSize, originX, originZ);
  const blockRect = (cx: number, cz: number, hx: number, hz: number) => {
    const x0 = Math.floor((cx - hx - originX) / cellSize);
    const x1 = Math.floor((cx + hx - originX) / cellSize);
    const z0 = Math.floor((cz - hz - originZ) / cellSize);
    const z1 = Math.floor((cz + hz - originZ) / cellSize);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) nav.block(x, z);
  };
  for (const e of Object.values(scene.entities)) {
    const t = e.components['Transform'];
    const pos = (t?.['position'] ?? { x: 0, z: 0 }) as { x: number; z: number };
    const rotY = (((t?.['rotation'] as { y: number } | undefined)?.y ?? 0) * Math.PI) / 180;
    const building = e.components['Building'];
    if (building) {
      const w = (building['width'] as number) / 2 + 0.6;
      const d = (building['depth'] as number) / 2 + 0.6;
      const hx = Math.abs(Math.cos(rotY)) * w + Math.abs(Math.sin(rotY)) * d;
      const hz = Math.abs(Math.sin(rotY)) * w + Math.abs(Math.cos(rotY)) * d;
      blockRect(pos.x, pos.z, hx, hz);
      continue;
    }
    const collider = e.components['Collider'];
    if (collider && collider['isTrigger'] !== true && !e.components['Rigidbody']) {
      const size = (collider['size'] ?? { x: 1, z: 1 }) as { x: number; z: number };
      const scale = (t?.['scale'] ?? { x: 1, z: 1 }) as { x: number; z: number };
      blockRect(pos.x, pos.z, (size.x * scale.x) / 2 + 0.4, (size.z * scale.z) / 2 + 0.4);
    }
  }
  return nav;
}

/** NavGrid whose world coordinates are offset by the terrain origin. */
class WorldNavGrid extends NavGrid {
  constructor(width: number, height: number, cellSize: number, private originX: number, private originZ: number) {
    super(width, height, cellSize);
  }
  override worldToCell(p: Vec2): { x: number; z: number } {
    return super.worldToCell({ x: p.x - this.originX, z: p.z - this.originZ });
  }
  override cellToWorld(c: { x: number; z: number }): Vec2 {
    const w = super.cellToWorld(c);
    return { x: w.x + this.originX, z: w.z + this.originZ };
  }
}
