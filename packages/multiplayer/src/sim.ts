// M34 authoritative simulation: server-owned avatar movement, NPC
// patrols, shared quest progress and win evaluation.
//
// Determinism: given the same scene, the same join order and the same
// per-tick inputs, the sim produces identical state (fixed dt, no wall
// clock, no randomness). Clients only supply input intents; positions
// are integrated here, so speed/teleport cheating is structurally
// impossible beyond the documented tolerance (input direction is
// normalized and speed-capped server-side).
//
// Collision model (documented simplification): ground height from the
// terrain heightfield; AABB push-out against entities tagged `solid`
// and against closed doors (Interactable kind 'door' with open != true).
// This is a gameplay collision approximation, not the Rapier physics
// used by the single-player runtime.
import {
  SceneGeometry, sampleHeight, canonicalStringify, sha256Hex,
  type SceneData, type Vec3,
} from '@aether/engine-core';
import type { AvatarState, MovePayload, NpcState, QuestProgress, SessionEvent } from './protocol.js';

export const SIM_TICK_RATE = 20;
export const SIM_DT = 1 / SIM_TICK_RATE;
const WALK_SPEED = 4.5;
const SPRINT_MULT = 1.8;
const AVATAR_RADIUS = 0.4;
const EXIT_RADIUS = 3;

interface Avatar {
  playerId: string;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  input: MovePayload;
  lastSeq: number;
}

interface NpcAgent {
  entityId: string;
  pos: Vec3;
  yaw: number;
  points: { x: number; z: number }[];
  targetIdx: number;
  speed: number;
}

interface QuestDef {
  questId: string;
  title: string;
  objectiveKind: string;
  targetId: string;
  count: number;
  rewardItemId: string;
}

interface BlockingBox { min: Vec3; max: Vec3 }

export interface InteractCheck {
  ok: boolean;
  code?: string;
  message?: string;
  entityId?: string;
  kind?: string;
  /** Scene mutation the server should commit via M0 (if any). */
  m0?: { type: string; params: Record<string, unknown> };
  /** Session-state effect description for events/audit. */
  effect?: 'pickup' | 'door' | 'talk' | 'use';
  itemId?: string;
}

export class AuthoritativeSim {
  private avatars = new Map<string, Avatar>();
  private npcs = new Map<string, NpcAgent>();
  private inventory = new Map<string, number>();
  private quests = new Map<string, QuestDef & { complete: boolean; talkCount: number }>();
  private consumed = new Set<string>(); // entityIds consumed this session (mirrors scene flags)
  private blocking: BlockingBox[] = [];
  private spawnPoints: Vec3[] = [];
  private exitPoints: Vec3[] = [];
  private spawnCursor = 0;
  tickCount = 0;
  win = false;

  constructor(private scene: SceneData) {
    this.rebuildFromScene(scene, false);
  }

  /**
   * Re-derive static sim data after a scene revision change. Inventory
   * and quest completion are recomputed from scene-persisted flags
   * (consumed pickups), so a server restart recovers a consistent
   * economy from the authoritative scene alone. Returns questComplete
   * events for quests that transitioned during this rebuild (live
   * rebuilds only; the constructor passes emitEvents=false via the
   * initial call so restored completions do not re-fire).
   */
  rebuildFromScene(scene: SceneData, emitEvents = true): SessionEvent[] {
    this.scene = scene;
    const geo = new SceneGeometry(scene);
    this.blocking = [];
    this.spawnPoints = [];
    this.exitPoints = [];
    this.consumed = new Set();
    for (const e of Object.values(scene.entities)) {
      const pos = geo.worldPosition(e.id);
      if (e.components['PlayerStart']) this.spawnPoints.push(pos);
      if (e.tags.includes('exit')) this.exitPoints.push(pos);
      const inter = e.components['Interactable'];
      const isDoor = inter && String(inter['kind'] ?? '') === 'door';
      const blocks = isDoor ? inter['open'] !== true : e.tags.includes('solid');
      if (blocks) {
        const b = geo.worldBounds(e.id);
        if (b) this.blocking.push({ min: b.min, max: b.max });
      }
      if (inter && inter['consumed'] === true) this.consumed.add(e.id);
      const npc = e.components['Npc'];
      if (npc && !this.npcs.has(e.id)) {
        const pts = Array.isArray(npc['patrolPoints']) ? (npc['patrolPoints'] as { x: number; z: number }[]) : [];
        this.npcs.set(e.id, {
          entityId: e.id, pos: { ...pos }, yaw: 0,
          points: pts.filter((p) => typeof p?.x === 'number' && typeof p?.z === 'number'),
          targetIdx: 0, speed: typeof npc['speed'] === 'number' ? npc['speed'] : 2,
        });
      }
      const q = e.components['Quest'];
      if (q) {
        const questId = String(q['questId'] ?? e.id);
        if (!this.quests.has(questId)) {
          this.quests.set(questId, {
            questId, title: String(q['title'] ?? 'Quest'),
            objectiveKind: String(q['objectiveKind'] ?? 'collect'),
            targetId: String(q['targetId'] ?? ''),
            count: typeof q['count'] === 'number' ? q['count'] : 1,
            rewardItemId: String(q['rewardItemId'] ?? ''),
            complete: false, talkCount: 0,
          });
        }
      }
    }
    if (!this.spawnPoints.length) this.spawnPoints.push({ x: 0, y: 0, z: 0 });
    return this.recomputeEconomy(emitEvents);
  }

  /**
   * Inventory = consumed pickups in the scene + rewards of completed
   * quests (fixpoint). Quest completion derived from progress; newly
   * completed quests produce events when emitEvents is set.
   */
  private recomputeEconomy(emitEvents: boolean): SessionEvent[] {
    const events: SessionEvent[] = [];
    this.inventory.clear();
    for (const e of Object.values(this.scene.entities)) {
      const inter = e.components['Interactable'];
      if (inter && inter['consumed'] === true) {
        const itemId = String(inter['itemId'] ?? e.components['Item']?.['itemId'] ?? '');
        if (itemId) this.inventory.set(itemId, (this.inventory.get(itemId) ?? 0) + 1);
      }
    }
    for (let iter = 0; iter < 8; iter++) {
      let changed = false;
      for (const q of this.quests.values()) {
        if (!q.complete && this.questProgress(q) >= q.count) {
          q.complete = true;
          changed = true;
          if (q.rewardItemId) this.inventory.set(q.rewardItemId, (this.inventory.get(q.rewardItemId) ?? 0) + 1);
          if (emitEvents) events.push({ kind: 'questComplete', entityId: q.questId, detail: q.title });
        }
      }
      if (!changed) break;
    }
    return events;
  }

  addPlayer(playerId: string): AvatarState {
    const spawn = this.spawnPoints[this.spawnCursor % this.spawnPoints.length]!;
    this.spawnCursor++;
    const avatar: Avatar = {
      playerId, pos: { ...spawn }, vel: { x: 0, y: 0, z: 0 }, yaw: 0,
      input: { dirX: 0, dirZ: 0 }, lastSeq: 0,
    };
    this.avatars.set(playerId, avatar);
    return this.avatarState(avatar);
  }

  removePlayer(playerId: string): void { this.avatars.delete(playerId); }
  hasPlayer(playerId: string): boolean { return this.avatars.has(playerId); }
  avatarOf(playerId: string): AvatarState | undefined {
    const a = this.avatars.get(playerId);
    return a ? this.avatarState(a) : undefined;
  }

  setInput(playerId: string, input: MovePayload, seq: number): void {
    const a = this.avatars.get(playerId);
    if (!a) return;
    a.input = input;
    a.lastSeq = Math.max(a.lastSeq, seq);
    if (typeof input.yaw === 'number') a.yaw = input.yaw;
  }

  lastSeqOf(playerId: string): number { return this.avatars.get(playerId)?.lastSeq ?? 0; }

  private groundY(x: number, z: number): number {
    const grid = this.scene.terrain.grid;
    return grid ? sampleHeight(grid, x, z) : 0;
  }

  private collide(pos: Vec3): Vec3 {
    const out = { ...pos };
    for (const b of this.blocking) {
      const minX = b.min.x - AVATAR_RADIUS, maxX = b.max.x + AVATAR_RADIUS;
      const minZ = b.min.z - AVATAR_RADIUS, maxZ = b.max.z + AVATAR_RADIUS;
      if (out.x > minX && out.x < maxX && out.z > minZ && out.z < maxZ) {
        // Push out along the smallest penetration axis.
        const dxl = out.x - minX, dxr = maxX - out.x, dzl = out.z - minZ, dzr = maxZ - out.z;
        const m = Math.min(dxl, dxr, dzl, dzr);
        if (m === dxl) out.x = minX; else if (m === dxr) out.x = maxX;
        else if (m === dzl) out.z = minZ; else out.z = maxZ;
      }
    }
    return out;
  }

  /** Advance one fixed tick. Returns events produced this tick. */
  step(): SessionEvent[] {
    const events: SessionEvent[] = [];
    this.tickCount++;
    for (const a of this.avatars.values()) {
      const len = Math.hypot(a.input.dirX, a.input.dirZ);
      const speed = WALK_SPEED * (a.input.sprint ? SPRINT_MULT : 1);
      const nx = len > 1e-6 ? a.input.dirX / Math.max(1, len) : 0;
      const nz = len > 1e-6 ? a.input.dirZ / Math.max(1, len) : 0;
      a.vel = { x: nx * speed, y: 0, z: nz * speed };
      const next: Vec3 = {
        x: a.pos.x + a.vel.x * SIM_DT,
        y: a.pos.y,
        z: a.pos.z + a.vel.z * SIM_DT,
      };
      const collided = this.collide(next);
      collided.y = this.groundY(collided.x, collided.z);
      a.pos = collided;
      if (len > 1e-6 && typeof a.input.yaw !== 'number') a.yaw = Math.atan2(nx, nz);
    }
    for (const npc of this.npcs.values()) {
      if (!npc.points.length || npc.speed <= 0) continue;
      const target = npc.points[npc.targetIdx % npc.points.length]!;
      const dx = target.x - npc.pos.x, dz = target.z - npc.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.1) { npc.targetIdx++; continue; }
      const stepLen = Math.min(dist, npc.speed * SIM_DT);
      npc.pos.x += (dx / dist) * stepLen;
      npc.pos.z += (dz / dist) * stepLen;
      npc.pos.y = this.groundY(npc.pos.x, npc.pos.z);
      npc.yaw = Math.atan2(dx, dz);
    }
    events.push(...this.evaluateQuests());
    if (!this.win && this.quests.size > 0 && [...this.quests.values()].every((q) => q.complete)) {
      const allAtExit = this.exitPoints.length === 0 || [...this.avatars.values()].every((a) =>
        this.exitPoints.some((e) => Math.hypot(a.pos.x - e.x, a.pos.z - e.z) <= EXIT_RADIUS));
      if (allAtExit && this.avatars.size > 0) {
        this.win = true;
        events.push({ kind: 'win', detail: 'all quests complete' + (this.exitPoints.length ? ' and all players at exit' : '') });
      }
    }
    return events;
  }

  private questProgress(q: QuestDef & { talkCount: number }): number {
    if (q.objectiveKind === 'collect') return Math.min(q.count, this.inventory.get(q.targetId) ?? 0);
    if (q.objectiveKind === 'talk') return Math.min(q.count, q.talkCount);
    if (q.objectiveKind === 'reach') {
      const geo = new SceneGeometry(this.scene);
      const target = this.scene.entities[q.targetId];
      if (!target) return 0;
      const tp = geo.worldPosition(q.targetId);
      return [...this.avatars.values()].some((a) => Math.hypot(a.pos.x - tp.x, a.pos.z - tp.z) <= 2.5) ? q.count : 0;
    }
    return 0;
  }

  private evaluateQuests(): SessionEvent[] {
    const events: SessionEvent[] = [];
    for (const q of this.quests.values()) {
      if (q.complete) continue;
      if (this.questProgress(q) >= q.count) {
        q.complete = true;
        if (q.rewardItemId) this.inventory.set(q.rewardItemId, (this.inventory.get(q.rewardItemId) ?? 0) + 1);
        events.push({ kind: 'questComplete', entityId: q.questId, detail: q.title });
      }
    }
    return events;
  }

  questStates(): QuestProgress[] {
    return [...this.quests.values()].map((q) => ({
      questId: q.questId, title: q.title,
      progress: this.questProgress(q), count: q.count, complete: q.complete,
    }));
  }

  inventoryState(): Record<string, number> { return Object.fromEntries(this.inventory); }

  avatarStates(): AvatarState[] { return [...this.avatars.values()].map((a) => this.avatarState(a)); }
  npcStates(): NpcState[] {
    return [...this.npcs.values()].map((n) => ({ entityId: n.entityId, pos: { ...n.pos }, yaw: n.yaw }));
  }

  private avatarState(a: Avatar): AvatarState {
    return { playerId: a.playerId, pos: { ...a.pos }, vel: { ...a.vel }, yaw: a.yaw };
  }

  /**
   * Validate an interact intent. Returns the M0 mutation to commit (if
   * any) — the caller (server) commits it through the authority adapter
   * and only then calls applyInteractEffect.
   */
  checkInteract(playerId: string, entityId: string): InteractCheck {
    const avatar = this.avatars.get(playerId);
    if (!avatar) return { ok: false, code: 'MP_NOT_FOUND', message: 'player has no avatar (spectator?)' };
    const e = this.scene.entities[entityId];
    if (!e) return { ok: false, code: 'MP_NOT_FOUND', message: `entity ${entityId} not found` };
    const inter = e.components['Interactable'];
    if (!inter) return { ok: false, code: 'MP_VALIDATION', message: `entity ${entityId} is not interactable` };
    const geo = new SceneGeometry(this.scene);
    const ep = geo.worldPosition(entityId);
    const range = (typeof inter['range'] === 'number' ? inter['range'] : 2.5) + 0.5;
    const dist = Math.hypot(avatar.pos.x - ep.x, avatar.pos.z - ep.z);
    if (dist > range) return { ok: false, code: 'MP_OUT_OF_RANGE', message: `too far from ${entityId} (${dist.toFixed(1)}m > ${range}m)` };
    const kind = String(inter['kind'] ?? 'pickup');
    if (inter['once'] === true && this.consumed.has(entityId)) {
      return { ok: false, code: 'MP_VALIDATION', message: `${entityId} already consumed` };
    }
    if (kind === 'pickup') {
      const itemId = String(inter['itemId'] ?? e.components['Item']?.['itemId'] ?? '');
      return {
        ok: true, entityId, kind, effect: 'pickup', itemId,
        m0: { type: 'component.set', params: { entityId, componentType: 'Interactable', fields: { consumed: true } } },
      };
    }
    if (kind === 'use') {
      const targetId = String(inter['targetEntityId'] ?? '');
      const target = targetId ? this.scene.entities[targetId] : undefined;
      if (target && String(target.components['Interactable']?.['kind'] ?? '') === 'door') {
        const open = target.components['Interactable']!['open'] !== true;
        return {
          ok: true, entityId, kind, effect: 'door',
          m0: { type: 'component.set', params: { entityId: targetId, componentType: 'Interactable', fields: { open } } },
        };
      }
      return { ok: true, entityId, kind, effect: 'use' };
    }
    if (kind === 'talk') return { ok: true, entityId, kind, effect: 'talk' };
    return { ok: true, entityId, kind, effect: 'use' };
  }

  /** Apply session-state effects after the M0 mutation committed. */
  applyInteractEffect(playerId: string, check: InteractCheck): SessionEvent[] {
    const events: SessionEvent[] = [];
    if (!check.ok || !check.entityId) return events;
    if (check.effect === 'pickup') {
      this.consumed.add(check.entityId);
      if (check.itemId) this.inventory.set(check.itemId, (this.inventory.get(check.itemId) ?? 0) + 1);
      events.push({ kind: 'pickup', playerId, entityId: check.entityId, ...(check.itemId ? { detail: check.itemId } : {}) });
    } else if (check.effect === 'door') {
      events.push({ kind: 'door', playerId, entityId: check.entityId });
    } else if (check.effect === 'talk') {
      for (const q of this.quests.values()) {
        if (q.objectiveKind === 'talk' && q.targetId === check.entityId) q.talkCount++;
      }
      events.push({ kind: 'interact', playerId, entityId: check.entityId, detail: 'talk' });
    } else {
      events.push({ kind: 'interact', playerId, entityId: check.entityId });
    }
    events.push(...this.evaluateQuests());
    return events;
  }

  /** Canonical session-state hash (determinism + convergence checks). */
  stateHash(): string {
    const round = (n: number): number => Math.round(n * 1000) / 1000;
    const canon = {
      tick: this.tickCount,
      avatars: this.avatarStates().map((a) => ({ id: a.playerId, x: round(a.pos.x), y: round(a.pos.y), z: round(a.pos.z) })).sort((x, y) => x.id.localeCompare(y.id)),
      npcs: this.npcStates().map((n) => ({ id: n.entityId, x: round(n.pos.x), z: round(n.pos.z) })).sort((x, y) => x.id.localeCompare(y.id)),
      inventory: this.inventoryState(),
      quests: this.questStates(),
      win: this.win,
    };
    return sha256Hex(canonicalStringify(canon)).slice(0, 32);
  }
}
