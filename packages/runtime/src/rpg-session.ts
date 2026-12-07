// G1 RPG runtime session (2.3.0): top-down RPG simulation inside
// GameRuntime. Authoritative RPG state lives in an in-process M0
// CommandExecutor (MemoryPersistence) over a clone of the scene —
// every economy/quest/battle change is an rpg.* command with
// validation, WAL and undo semantics identical to the editor path.
// The session itself only owns presentation-layer state: positions,
// animation frames, dialogue/shop UI mode, and the render-scene
// mirror. NPC/enemy AI proposes intents (chooseNpcIntent /
// chooseEnemyAction); intents become commands, never direct writes
// (bridge #34 requirement 6).
//
// Async discipline: executor submits are async, the fixed step is
// sync. Step enqueues command thunks; pump() drains them in order.
// GameRuntime fires pump() behind an in-flight guard (same pattern
// as the player syncScene guard, #33 A04); tests await pump() for
// deterministic ordering.
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, validateSceneData,
  validateSpriteSheet,
  type AnimStateMachineDef, type BattleAction, type EntityData, type SceneData,
  type SpriteSheetDef, type TilemapData, type TilesetDef,
  type RpgActorData, type RpgBattleData, type RpgDatabase, type RpgWorldState,
} from '@aether/engine-core';
import {
  FrameAnimator, InputLatch, TilemapRuntime, aabbOverlaps, followStep, moveAabb,
  type Aabb, type Camera2DState, type SolidBox, type Vec2,
} from '@aether/two-d';
import {
  DialogueRunner, buildBattleView, buildHudView, buildInventoryView,
  buildQuestViews, buildShopView, chooseEnemyAction, chooseNpcIntent,
  decodeRpgSaveSlice, effectToCommand, encodeRpgSaveSlice, worldFromSlice,
  type BattleView, type DialogueView, type HudView, type InventoryView,
  type NpcIntentInput, type QuestView, type RpgSaveSlice, type ShopView,
} from '@aether/rpg';
import type { InputFrame } from './input.js';

export type RpgEvent =
  | { type: 'dialogueOpened'; npcId: string; dialogueId: string }
  | { type: 'dialogueClosed' }
  | { type: 'shopOpened'; shopId: string }
  | { type: 'battleStarted'; encounterId: string }
  | { type: 'battleEnded'; phase: string }
  | { type: 'battleSettled'; phase: string }
  | { type: 'pickup'; instanceId: string; itemId: string }
  | { type: 'questUpdated'; questId: string; status: string }
  | { type: 'levelUp'; level: number }
  | { type: 'sceneSwitch'; targetScene: string }
  | { type: 'commandRejected'; commandType: string; message: string }
  | { type: 'message'; text: string };

export type RpgMode = 'overworld' | 'dialogue' | 'shop' | 'battle';

export function rpgWorldOf(scene: SceneData): RpgWorldState | null {
  const w = scene.settings?.['rpg'] as RpgWorldState | undefined;
  return w && w.enabled === true && w.database ? w : null;
}

export function isRpgScene(scene: SceneData): boolean {
  return rpgWorldOf(scene) !== null;
}

function pos2(e: EntityData): Vec2 {
  const p = e.components['Transform']?.['position'] as { x?: number; y?: number } | undefined;
  return { x: typeof p?.x === 'number' ? p.x : 0, y: typeof p?.y === 'number' ? p.y : 0 };
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

interface NpcState {
  entityId: string;
  x: number; y: number;
  homeX: number; homeY: number;
  half: Vec2;
  animator: FrameAnimator | null;
  frame: number;
  animState: string;
  facing: 1 | -1;
}

interface EnemyState extends NpcState {
  defId: string;
  groupId: string;
  behavior: string;
  senseRange: number;
  speed: number;
  patrolPoints: Vec2[];
  patrolIndex: number;
  fleeAllowed: boolean;
  respawn: boolean;
  graceUntilTick: number;
}

interface TriggerState {
  entityId: string;
  action: string;
  message: string;
  targetScene: string;
  once: boolean;
  box: Aabb;
  inside: boolean;
  fired: boolean;
}

export interface RpgCarry {
  actor: RpgActorData;
  instances: RpgWorldState['instances'];
  shopStock: RpgWorldState['shopStock'];
  nextInstanceSeq: number;
  ledgerSeq: number;
  ledger: RpgWorldState['ledger'];
  ledgerPruned: number;
  defeatGoldLossPct: number;
  defeatedByScene: Record<string, string[]>;
}

export class RpgSession {
  readonly errors: { entityId: string; message: string }[] = [];
  mode: RpgMode = 'overworld';
  private executor: CommandExecutor;
  private persistence: MemoryPersistence;
  private cmdSeq = 0;
  private queue: (() => Promise<void>)[] = [];
  private pumping: Promise<void> | null = null;
  private pendingEvents: RpgEvent[] = [];
  private tilemaps: TilemapRuntime[] = [];
  private statics: SolidBox[] = [];
  private leaderId: string;
  private playerPos: Vec2;
  private playerHalf: Vec2 = { x: 0.35, y: 0.4 };
  private spawn: Vec2;
  private facing: 1 | -1 = 1;
  private playerAnimator: FrameAnimator | null = null;
  private playerFrame = 0;
  private playerAnimState = '';
  private npcs: NpcState[] = [];
  private enemies: EnemyState[] = [];
  private triggers: TriggerState[] = [];
  private latch = new InputLatch();
  private prevHeld = new Set<string>();
  private camera: Camera2DState;
  private cameraConfig: { smoothing: number; offset: Vec2; bounds: { minX: number; minY: number; maxX: number; maxY: number } | null };
  private tick = 0;
  private dialogue: DialogueRunner | null = null;
  private dialogueNpcId = '';
  private shopId = '';
  private defeatedByScene: Record<string, string[]> = {};
  private lastQuestStatuses = new Map<string, string>();
  private lastLevel = 1;

  constructor(private scene: SceneData) {
    const world = rpgWorldOf(scene);
    if (!world) throw new Error('RpgSession: scene has no enabled RPG world');
    const leader = Object.values(scene.entities).find((e) => e.components['RpgActor']);
    if (!leader) throw new Error('RpgSession: scene has no RpgActor leader entity');
    this.leaderId = leader.id;
    const execScene = structuredClone(scene);
    this.persistence = new MemoryPersistence(execScene);
    this.executor = new CommandExecutor({
      initialScene: execScene, registry: builtinRegistry(), persistence: this.persistence,
      initialGrants: { player: ['scene.edit'] },
    });
    // Tilemaps + statics (same construction as TwoDSession).
    for (const e of Object.values(scene.entities)) {
      const tm = e.components['Tilemap'];
      if (!tm) continue;
      const tileset = tm['tileset'] as TilesetDef | null;
      if (!tileset) {
        this.errors.push({ entityId: e.id, message: 'Tilemap has no tileset (collision disabled for this entity)' });
        continue;
      }
      try {
        const data: TilemapData = {
          width: tm['width'] as number, height: tm['height'] as number,
          tileSize: tm['tileSize'] as number, layers: tm['layers'] as TilemapData['layers'],
        };
        this.tilemaps.push(new TilemapRuntime(data, tileset, pos2(e)));
      } catch (err) {
        this.errors.push({ entityId: e.id, message: (err as Error).message });
      }
    }
    const startEntity = Object.values(scene.entities).find((e) => e.components['PlayerStart']) ?? leader;
    this.spawn = pos2(startEntity);
    this.playerPos = { ...this.spawn };
    const pcol = startEntity.components['Collider2D'];
    this.playerHalf = { x: num(pcol?.['sizeX'], 0.7) / 2, y: num(pcol?.['sizeY'], 0.8) / 2 };
    this.playerAnimator = this.buildFrameAnimator(startEntity);
    for (const e of Object.values(scene.entities)) {
      const p = pos2(e);
      const col = e.components['Collider2D'];
      if (e.components['RpgNpc']) {
        this.npcs.push({
          entityId: e.id, x: p.x, y: p.y, homeX: p.x, homeY: p.y,
          half: { x: num(col?.['sizeX'], 0.7) / 2, y: num(col?.['sizeY'], 0.8) / 2 },
          animator: this.buildFrameAnimator(e), frame: 0, animState: '', facing: 1,
        });
        continue;
      }
      if (e.components['RpgEnemy']) {
        const en = e.components['RpgEnemy']!;
        const pts = (Array.isArray(en['patrolPoints']) ? en['patrolPoints'] : []) as { x?: number; y?: number }[];
        this.enemies.push({
          entityId: e.id, x: p.x, y: p.y, homeX: p.x, homeY: p.y,
          half: { x: num(col?.['sizeX'], 0.7) / 2, y: num(col?.['sizeY'], 0.8) / 2 },
          animator: this.buildFrameAnimator(e), frame: 0, animState: '', facing: 1,
          defId: typeof en['enemyDefId'] === 'string' ? en['enemyDefId'] : '',
          groupId: typeof en['groupId'] === 'string' ? en['groupId'] : '',
          behavior: typeof en['behavior'] === 'string' ? en['behavior'] : 'patrol',
          senseRange: num(en['senseRange'], 5),
          speed: num(en['speed'], 1.2),
          patrolPoints: pts.map((pt) => ({ x: num(pt.x, p.x), y: num(pt.y, p.y) })),
          patrolIndex: 0,
          fleeAllowed: en['fleeAllowed'] !== false,
          respawn: en['respawn'] === true,
          graceUntilTick: 0,
        });
        continue;
      }
      if (col && col['isTrigger'] !== true && e.id !== startEntity.id && !e.components['Tilemap']) {
        const hx = num(col['sizeX'], 1) / 2;
        const hy = num(col['sizeY'], 1) / 2;
        this.statics.push({
          minX: p.x + num(col['offsetX'], 0) - hx, minY: p.y + num(col['offsetY'], 0) - hy,
          maxX: p.x + num(col['offsetX'], 0) + hx, maxY: p.y + num(col['offsetY'], 0) + hy, id: e.id,
        });
      }
      const trig = e.components['Trigger'];
      if (trig) {
        const radius = num(trig['radius'], 1);
        this.triggers.push({
          entityId: e.id,
          action: typeof trig['action'] === 'string' ? trig['action'] : 'message',
          message: typeof trig['message'] === 'string' ? trig['message'] : '',
          targetScene: typeof trig['targetScene'] === 'string' ? trig['targetScene'] : '',
          once: trig['once'] !== false,
          box: { cx: p.x, cy: p.y, hx: radius, hy: radius },
          // Enter-edge semantics: spawning inside a trigger volume
          // must not fire it (e.g. arriving through a gate whose
          // return trigger overlaps the spawn point).
          inside: aabbOverlaps(this.playerBox(), { cx: p.x, cy: p.y, hx: radius, hy: radius }),
          fired: false,
        });
      }
    }
    // Camera.
    const camEntity = Object.values(scene.entities).find((e) => e.components['Camera2D']);
    const cam = camEntity?.components['Camera2D'];
    this.camera = {
      center: { ...this.spawn },
      viewHeight: num(cam?.['viewHeight'], 12),
      zoom: num(cam?.['zoom'], 1),
      aspect: 16 / 9,
    };
    const authoredBounds = (cam?.['bounds'] ?? null) as { minX: number; minY: number; maxX: number; maxY: number } | null;
    const mapBounds = this.tilemaps.length > 0
      ? this.tilemaps.map((t) => t.bounds()).reduce((acc, b) => ({
        minX: Math.min(acc.minX, b.minX), minY: Math.min(acc.minY, b.minY),
        maxX: Math.max(acc.maxX, b.maxX), maxY: Math.max(acc.maxY, b.maxY),
      }))
      : null;
    this.cameraConfig = {
      smoothing: num(cam?.['smoothing'], 0.12),
      offset: { x: num(cam?.['offsetX'], 0), y: num(cam?.['offsetY'], 0) },
      bounds: authoredBounds ?? mapBounds,
    };
    this.snapshotQuestStatuses();
  }

  private buildFrameAnimator(e: EntityData): FrameAnimator | null {
    const sr = e.components['SpriteRenderer'];
    if (!sr) return null;
    const sheet = sr['sheet'] as SpriteSheetDef | null;
    if (!sheet) return null;
    const sheetErrors = validateSpriteSheet(sheet);
    if (sheetErrors.length > 0) {
      this.errors.push({ entityId: e.id, message: `invalid sprite sheet: ${sheetErrors.join('; ')}` });
      return null;
    }
    const anim = e.components['Animator'];
    const sm = (anim?.['stateMachine'] ?? null) as AnimStateMachineDef | null;
    const direct = typeof sr['animation'] === 'string' && sr['animation'] !== '' ? sr['animation'] : undefined;
    try {
      const fa = new FrameAnimator(sheet, sm, direct);
      fa.playing = sr['playing'] !== false && anim?.['playing'] !== false;
      fa.speed = num(sr['speed'], num(anim?.['speed'], 1));
      const params = (anim?.['parameters'] ?? {}) as Record<string, number | boolean>;
      for (const [k, v] of Object.entries(params)) {
        try { fa.setParam(k, v); } catch (err) { this.errors.push({ entityId: e.id, message: (err as Error).message }); }
      }
      return fa;
    } catch (err) {
      this.errors.push({ entityId: e.id, message: (err as Error).message });
      return null;
    }
  }

  // ---- authoritative state accessors ---------------------------------------
  // The executor's getState() deep-clones the whole scene; the
  // session is its only writer, so a revision-keyed snapshot is
  // exact and keeps per-frame reads O(1) between commands.

  private stateCache: { revision: number; state: SceneData } | null = null;
  private hashCache: { revision: number; hash: string } | null = null;
  private lastSyncedRevision = -1;

  private execState(): SceneData {
    const rev = this.executor.currentRevision;
    if (!this.stateCache || this.stateCache.revision !== rev) {
      this.stateCache = { revision: rev, state: this.executor.getState() };
    }
    return this.stateCache.state;
  }

  get db(): RpgDatabase {
    return (this.execState().settings['rpg'] as RpgWorldState).database!;
  }
  get world(): RpgWorldState {
    return this.execState().settings['rpg'] as RpgWorldState;
  }
  get actor(): RpgActorData {
    return this.execState().entities[this.leaderId]!.components['RpgActor'] as unknown as RpgActorData;
  }
  get battle(): RpgBattleData | null {
    const b = this.execState().entities[this.leaderId]?.components['RpgBattle'] as unknown as RpgBattleData | undefined;
    return b && b.active ? b : null;
  }
  get leaderEntityId(): string { return this.leaderId; }
  get position(): Vec2 { return { ...this.playerPos }; }
  get revision(): number { return this.executor.currentRevision; }
  stateHash(): string {
    const rev = this.executor.currentRevision;
    if (!this.hashCache || this.hashCache.revision !== rev) {
      this.hashCache = { revision: rev, hash: this.executor.getStateHash() };
    }
    return this.hashCache.hash;
  }

  /** Submit one rpg.* command; returns rejection message or null. */
  async command(type: string, params: Record<string, unknown>): Promise<string | null> {
    const r = await this.executor.submit({
      commandId: `rpg-${++this.cmdSeq}`,
      actor: 'player',
      baseRevision: this.executor.currentRevision,
      type,
      params: { entityId: this.leaderId, ...params },
    });
    if (r.status === 'rejected') {
      this.pendingEvents.push({ type: 'commandRejected', commandType: type, message: r.message });
      return r.message;
    }
    this.afterCommand();
    return null;
  }

  private enqueue(fn: () => Promise<void>): void {
    this.queue.push(fn);
  }

  /** Drain queued commands in order. Safe to call concurrently. */
  pump(): Promise<void> {
    if (this.pumping) return this.pumping;
    const run = (async () => {
      while (this.queue.length > 0) {
        const fn = this.queue.shift()!;
        try {
          await fn();
        } catch (err) {
          // A throwing command thunk must never wedge the queue:
          // record it as an explicit event and keep draining.
          this.pendingEvents.push({
            type: 'commandRejected', commandType: 'session',
            message: `queued command threw: ${(err as Error).message}`,
          });
          this.errors.push({ entityId: this.leaderId, message: `queued command threw: ${(err as Error).message}` });
        }
      }
    })();
    this.pumping = run;
    // Clear only after settle, and only if still current — an
    // async IIFE that completes synchronously (empty queue) would
    // otherwise have its finally-null overwritten by the assignment.
    void run.finally(() => { if (this.pumping === run) this.pumping = null; });
    return run;
  }

  get pumpInFlight(): boolean { return this.pumping !== null; }
  get queuedCommands(): number { return this.queue.length; }

  private afterCommand(): void {
    const actor = this.actor;
    if (actor.level > this.lastLevel) {
      this.pendingEvents.push({ type: 'levelUp', level: actor.level });
      this.lastLevel = actor.level;
    }
    for (const [qid, q] of Object.entries(actor.quests)) {
      if (this.lastQuestStatuses.get(qid) !== q.status) {
        this.pendingEvents.push({ type: 'questUpdated', questId: qid, status: q.status });
      }
    }
    this.snapshotQuestStatuses();
    const b = this.battle;
    if (b && b.phase !== 'active' && this.mode === 'battle') {
      this.pendingEvents.push({ type: 'battleEnded', phase: b.phase });
    }
  }

  private snapshotQuestStatuses(): void {
    this.lastQuestStatuses = new Map(Object.entries(this.actor.quests).map(([k, v]) => [k, v.status]));
    this.lastLevel = this.actor.level;
  }

  drainEvents(): RpgEvent[] {
    const out = this.pendingEvents;
    this.pendingEvents = [];
    return out;
  }

  onLifecycle(): void {
    this.latch.reset();
    this.prevHeld.clear();
  }

  // ---- overworld step --------------------------------------------------------

  private feedInput(frame: InputFrame): void {
    const held = new Set<string>(frame.held);
    for (const a of held) this.latch.keyDown(a);
    for (const a of this.prevHeld) if (!held.has(a)) this.latch.keyUp(a);
    this.prevHeld = held;
  }

  private playerBox(): Aabb {
    return { cx: this.playerPos.x, cy: this.playerPos.y, hx: this.playerHalf.x, hy: this.playerHalf.y };
  }

  private defeatedSet(): Set<string> {
    return new Set(this.defeatedByScene[this.scene.sceneId] ?? []);
  }

  /** Nearest interactable NPC (dialogue/shop/inn) for prompts. */
  interactTarget(): { entityId: string; displayName: string; distance: number } | null {
    if (this.mode !== 'overworld') return null;
    let best: { entityId: string; displayName: string; distance: number } | null = null;
    for (const npc of this.npcs) {
      const d = Math.hypot(npc.x - this.playerPos.x, npc.y - this.playerPos.y);
      if (d <= 1.6 && (!best || d < best.distance)) {
        const comp = this.scene.entities[npc.entityId]?.components['RpgNpc'];
        best = {
          entityId: npc.entityId,
          displayName: typeof comp?.['displayName'] === 'string' ? comp['displayName'] : 'NPC',
          distance: d,
        };
      }
    }
    return best;
  }

  step(dt: number, frame: InputFrame): RpgEvent[] {
    this.tick++;
    this.feedInput(frame);
    const events: RpgEvent[] = [];
    if (this.mode === 'overworld') {
      // Player movement (top-down, no gravity).
      const mx = (this.latch.isHeld('moveRight') ? 1 : 0) - (this.latch.isHeld('moveLeft') ? 1 : 0);
      const my = (this.latch.isHeld('moveForward') ? 1 : 0) - (this.latch.isHeld('moveBack') ? 1 : 0);
      const speed = 4.2;
      const len = Math.hypot(mx, my) || 1;
      const r = moveAabb(this.playerBox(), (mx / len) * speed * dt, (my / len) * speed * dt, this.tilemaps, this.statics);
      this.playerPos = { x: r.x, y: r.y };
      if (mx !== 0) this.facing = mx > 0 ? 1 : -1;
      // Interact.
      if (frame.pressed.has('interact')) {
        const target = this.interactTarget();
        if (target) this.enqueue(async () => { await this.openInteraction(target.entityId); });
      }
      // NPCs idle-face the player when near.
      for (const npc of this.npcs) {
        npc.facing = this.playerPos.x >= npc.x ? 1 : -1;
        if (npc.animator) {
          const t = npc.animator.update(dt);
          npc.frame = t.frame;
          npc.animState = t.state;
        }
      }
      // Enemies.
      const defeated = this.defeatedSet();
      for (const en of this.enemies) {
        if (defeated.has(en.entityId)) continue;
        const input: NpcIntentInput = {
          hostile: true, senseRange: en.senseRange,
          patrolPoints: en.patrolPoints, patrolIndex: en.patrolIndex,
        };
        const intent = chooseNpcIntent(input, { x: en.x, y: en.y }, this.playerPos, this.tick);
        if (intent.kind === 'interact') {
          if (this.tick >= en.graceUntilTick) {
            const group = this.enemies.filter((o) =>
              !defeated.has(o.entityId) && (en.groupId ? o.groupId === en.groupId : o.entityId === en.entityId));
            this.enqueue(async () => { await this.startBattle(group); });
          }
        } else if (intent.kind === 'move') {
          const mv = moveAabb({ cx: en.x, cy: en.y, hx: en.half.x, hy: en.half.y }, intent.dx * en.speed * dt, intent.dy * en.speed * dt, this.tilemaps, this.statics);
          en.x = mv.x;
          en.y = mv.y;
          if (intent.dx !== 0) en.facing = intent.dx > 0 ? 1 : -1;
        } else if (intent.kind === 'patrol') {
          en.patrolIndex = intent.targetIndex;
        }
        if (en.animator) {
          const t = en.animator.update(dt);
          en.frame = t.frame;
          en.animState = t.state;
        }
      }
      // Ground pickups (walk-over).
      for (const inst of Object.values(this.world.instances)) {
        if (inst.status !== 'active' || inst.location.kind !== 'ground') continue;
        if (inst.location.sceneId !== this.scene.sceneId) continue;
        const box: Aabb = { cx: inst.location.x, cy: inst.location.y, hx: 0.4, hy: 0.4 };
        if (aabbOverlaps(this.playerBox(), box)) {
          const instanceId = inst.instanceId;
          const itemId = inst.defId;
          this.enqueue(async () => {
            const err = await this.command('rpg.pickupItem', { instanceId });
            if (!err) this.pendingEvents.push({ type: 'pickup', instanceId, itemId });
          });
        }
      }
      // Reach quest objectives.
      for (const [qid, q] of Object.entries(this.actor.quests)) {
        if (q.status !== 'active') continue;
        const def = this.db.quests.find((x) => x.id === qid);
        if (!def) continue;
        def.objectives.forEach((o, i) => {
          if (o.kind !== 'reach' || (q.progress[i] ?? 0) >= o.count) return;
          const target = this.scene.entities[o.targetId];
          if (!target) return;
          const tp = pos2(target);
          if (Math.hypot(tp.x - this.playerPos.x, tp.y - this.playerPos.y) <= 1.5) {
            this.enqueue(async () => {
              await this.command('rpg.questProgress', { kind: 'reach', targetId: o.targetId, amount: 1 });
            });
          }
        });
      }
      // Triggers.
      for (const tr of this.triggers) {
        const inside = aabbOverlaps(this.playerBox(), tr.box);
        if (inside && !tr.inside && !(tr.once && tr.fired)) {
          tr.fired = true;
          if (tr.action === 'sceneSwitch' && tr.targetScene) {
            events.push({ type: 'sceneSwitch', targetScene: tr.targetScene });
          } else if (tr.message) {
            events.push({ type: 'message', text: tr.message });
          }
        }
        tr.inside = inside;
      }
    }
    // Player animation from movement truth.
    if (this.playerAnimator) {
      const moving = this.mode === 'overworld' && (this.latch.isHeld('moveLeft') || this.latch.isHeld('moveRight') || this.latch.isHeld('moveForward') || this.latch.isHeld('moveBack'));
      try { this.playerAnimator.setParam('speed', moving ? 4.2 : 0); } catch { /* param absent */ }
      try { this.playerAnimator.setParam('grounded', true); } catch { /* param absent */ }
      const t = this.playerAnimator.update(dt);
      this.playerFrame = t.frame;
      this.playerAnimState = t.state;
    }
    this.latch.endFrame();
    this.camera.center = followStep(this.camera, this.playerPos, dt, {
      smoothing: this.cameraConfig.smoothing,
      offset: this.cameraConfig.offset,
      bounds: this.cameraConfig.bounds,
    });
    return events;
  }

  // ---- dialogue / shop -------------------------------------------------------

  private async openInteraction(npcId: string): Promise<void> {
    const comp = this.scene.entities[npcId]?.components['RpgNpc'];
    if (!comp) return;
    // Talk objectives advance on conversation start.
    await this.command('rpg.questProgress', { kind: 'talk', targetId: npcId, amount: 1 });
    const dialogueId = typeof comp['dialogueId'] === 'string' ? comp['dialogueId'] : '';
    const def = dialogueId ? this.db.dialogues.find((d) => d.id === dialogueId) : undefined;
    if (def) {
      this.dialogue = new DialogueRunner(def);
      this.dialogueNpcId = npcId;
      this.mode = 'dialogue';
      this.pendingEvents.push({ type: 'dialogueOpened', npcId, dialogueId });
      for (const fx of this.dialogue.startEffects()) await this.applyEffect(fx);
      return;
    }
    const shopId = typeof comp['shopId'] === 'string' ? comp['shopId'] : '';
    if (shopId) {
      this.shopId = shopId;
      this.mode = 'shop';
      this.pendingEvents.push({ type: 'shopOpened', shopId });
      return;
    }
    const innCost = num(comp['innCost'], 0);
    if (innCost > 0) {
      const err = await this.command('rpg.rest', { cost: innCost });
      if (!err) this.pendingEvents.push({ type: 'message', text: 'Rested. HP/MP restored.' });
    }
  }

  private async applyEffect(fx: Parameters<typeof effectToCommand>[0]): Promise<void> {
    if (fx.kind === 'openShop') {
      this.shopId = fx.shopId;
      this.mode = 'shop';
      this.pendingEvents.push({ type: 'shopOpened', shopId: fx.shopId });
      return;
    }
    const mapped = effectToCommand(fx, this.leaderId);
    if (!mapped) return;
    const { entityId: _ignored, ...params } = mapped.params;
    await this.command(mapped.type, params);
    if (fx.kind === 'startBattle' && this.battle) {
      this.mode = 'battle';
      this.pendingEvents.push({ type: 'battleStarted', encounterId: fx.encounterId });
      await this.runEnemyTurns();
    }
  }

  dialogueView(): DialogueView | null {
    if (!this.dialogue || this.mode !== 'dialogue') return null;
    return this.dialogue.view({ actor: this.actor, world: this.world, actorId: this.leaderId });
  }

  async chooseDialogue(index: number): Promise<string | null> {
    if (!this.dialogue) return 'no dialogue open';
    let result: { effects: Parameters<typeof effectToCommand>[0][]; view: DialogueView };
    try {
      result = this.dialogue.choose(index, { actor: this.actor, world: this.world, actorId: this.leaderId });
    } catch (err) {
      return (err as Error).message;
    }
    for (const fx of result.effects) await this.applyEffect(fx);
    if (this.mode === 'dialogue' && result.view.ended) this.closeDialogue();
    return null;
  }

  async advanceDialogue(): Promise<string | null> {
    if (!this.dialogue) return 'no dialogue open';
    let result: { effects: Parameters<typeof effectToCommand>[0][]; view: DialogueView };
    try {
      result = this.dialogue.advance({ actor: this.actor, world: this.world, actorId: this.leaderId });
    } catch (err) {
      return (err as Error).message;
    }
    for (const fx of result.effects) await this.applyEffect(fx);
    if (this.mode === 'dialogue' && result.view.ended) this.closeDialogue();
    return null;
  }

  closeDialogue(): void {
    this.dialogue = null;
    this.dialogueNpcId = '';
    if (this.mode === 'dialogue') this.mode = 'overworld';
    this.pendingEvents.push({ type: 'dialogueClosed' });
  }

  shopView(): ShopView | null {
    if (this.mode !== 'shop' || !this.shopId) return null;
    return buildShopView(this.db, this.world, this.shopId, this.actor);
  }

  async buy(itemId: string, count: number): Promise<string | null> {
    if (this.mode !== 'shop') return 'no shop open';
    return this.command('rpg.buy', { shopId: this.shopId, itemId, count });
  }

  async sell(instanceId: string, count: number): Promise<string | null> {
    if (this.mode !== 'shop') return 'no shop open';
    return this.command('rpg.sell', { shopId: this.shopId, instanceId, count });
  }

  closeShop(): void {
    this.shopId = '';
    if (this.mode === 'shop') this.mode = 'overworld';
  }

  // ---- battle ------------------------------------------------------------------

  private async startBattle(group: EnemyState[]): Promise<void> {
    if (this.battle || this.mode !== 'overworld') return;
    const encounterId = group[0]?.groupId || group[0]?.entityId || 'encounter';
    const err = await this.command('rpg.battleStart', {
      enemyDefIds: group.map((g) => g.defId),
      enemyEntityIds: group.map((g) => g.entityId),
      encounterId,
      fleeAllowed: group.every((g) => g.fleeAllowed),
    });
    if (err) return;
    this.mode = 'battle';
    this.pendingEvents.push({ type: 'battleStarted', encounterId });
    await this.runEnemyTurns();
  }

  /** Enemy turns resolve immediately (logic), presentation replays from state. */
  private async runEnemyTurns(): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const b = this.battle;
      if (!b || b.phase !== 'active') return;
      const current = b.combatants.find((c) => c.cid === b.turnOrder[b.turnIndex]);
      if (!current || current.side !== 'enemy') return;
      const action = chooseEnemyAction(this.db, b, current.cid);
      const err = await this.command('rpg.battleAction', { action });
      if (err) return; // rejection recorded as event; never loop forever
    }
  }

  async battleAction(action: BattleAction): Promise<string | null> {
    const err = await this.command('rpg.battleAction', { action });
    if (err) return err;
    await this.runEnemyTurns();
    return null;
  }

  async battleSettle(): Promise<string | null> {
    const b = this.battle;
    if (!b) return 'no battle to settle';
    const phase = b.phase;
    const enemyEntityIds = [...b.enemyEntityIds];
    const err = await this.command('rpg.battleSettle', {
      groundX: this.playerPos.x, groundY: this.playerPos.y, sceneId: this.scene.sceneId,
    });
    if (err) return err;
    this.pendingEvents.push({ type: 'battleSettled', phase });
    if (phase === 'victory') {
      const list = new Set(this.defeatedByScene[this.scene.sceneId] ?? []);
      for (const id of enemyEntityIds) {
        const en = this.enemies.find((e) => e.entityId === id);
        if (en && !en.respawn) list.add(id);
        if (en && en.respawn) { en.x = en.homeX; en.y = en.homeY; en.graceUntilTick = this.tick + 300; }
      }
      this.defeatedByScene[this.scene.sceneId] = [...list];
    } else if (phase === 'defeat') {
      this.playerPos = { ...this.spawn };
      for (const en of this.enemies) { en.x = en.homeX; en.y = en.homeY; en.graceUntilTick = this.tick + 300; }
    } else if (phase === 'fled') {
      for (const id of enemyEntityIds) {
        const en = this.enemies.find((e) => e.entityId === id);
        if (en) en.graceUntilTick = this.tick + 180;
      }
    }
    this.mode = 'overworld';
    return null;
  }

  battleView(): BattleView | null {
    const b = this.battle;
    return b ? buildBattleView(b) : null;
  }

  // ---- inventory helpers (UI) ---------------------------------------------------

  async useItem(instanceId: string): Promise<string | null> {
    return this.command('rpg.useItem', { instanceId });
  }
  async equip(instanceId: string): Promise<string | null> {
    return this.command('rpg.equip', { instanceId });
  }
  async unequip(slot: string): Promise<string | null> {
    return this.command('rpg.unequip', { slot });
  }
  async dropItem(instanceId: string, count: number): Promise<string | null> {
    return this.command('rpg.dropItem', {
      instanceId, count, x: this.playerPos.x, y: this.playerPos.y,
      dropId: `drop-${this.tick}-${instanceId}`, sceneId: this.scene.sceneId,
    });
  }
  async learnSkill(skillId: string): Promise<string | null> {
    return this.command('rpg.learnSkill', { skillId });
  }

  // ---- save / carry ----------------------------------------------------------------

  exportSaveSlice(): RpgSaveSlice {
    const b = this.execState().entities[this.leaderId]?.components['RpgBattle'] as unknown as RpgBattleData | undefined;
    return encodeRpgSaveSlice({
      leaderEntityId: this.leaderId,
      actor: this.actor,
      battle: b && b.active ? b : null,
      world: this.world,
      defeatedByScene: this.defeatedByScene,
      playerPos: { sceneId: this.scene.sceneId, x: this.playerPos.x, y: this.playerPos.y },
    });
  }

  /**
   * Replace authoritative state with a validated save slice. The
   * new executor is built and validated first; on any defect the
   * live state is untouched and an explicit error is returned.
   */
  importSaveSlice(raw: unknown): string | null {
    const decoded = decodeRpgSaveSlice(raw, this.db);
    if (!decoded.ok) return decoded.error;
    const slice = decoded.slice;
    if (slice.leaderEntityId !== this.leaderId) {
      return `save leader '${slice.leaderEntityId}' does not match scene leader '${this.leaderId}'`;
    }
    const err = this.installState(
      worldFromSlice(slice, this.db), slice.actor, slice.battle,
      slice.defeatedByScene,
      slice.playerPos && slice.playerPos.sceneId === this.scene.sceneId
        ? { x: slice.playerPos.x, y: slice.playerPos.y } : null,
    );
    return err;
  }

  exportCarry(): RpgCarry {
    const w = this.world;
    return {
      actor: structuredClone(this.actor),
      instances: structuredClone(w.instances),
      shopStock: structuredClone(w.shopStock),
      nextInstanceSeq: w.nextInstanceSeq,
      ledgerSeq: w.ledgerSeq,
      ledger: structuredClone(w.ledger),
      ledgerPruned: w.ledgerPruned,
      defeatGoldLossPct: w.defeatGoldLossPct,
      defeatedByScene: structuredClone(this.defeatedByScene),
    };
  }

  /** Validate a carry against this scene's database (pre-switch check). */
  static validateCarry(carry: RpgCarry, db: RpgDatabase): string | null {
    const probe: RpgWorldState = {
      enabled: true, database: db,
      instances: carry.instances, shopStock: carry.shopStock,
      nextInstanceSeq: carry.nextInstanceSeq, ledgerSeq: carry.ledgerSeq,
      ledger: carry.ledger, ledgerPruned: carry.ledgerPruned,
      defeatGoldLossPct: carry.defeatGoldLossPct,
    };
    const slice = encodeRpgSaveSlice({
      leaderEntityId: 'carry-probe', actor: carry.actor, battle: null,
      world: probe, defeatedByScene: carry.defeatedByScene, playerPos: null,
    });
    const decoded = decodeRpgSaveSlice(slice, db);
    return decoded.ok ? null : decoded.error;
  }

  applyCarry(carry: RpgCarry): string | null {
    if (this.battle) return 'cannot carry RPG state mid-battle';
    const world: RpgWorldState = {
      enabled: true, database: this.db,
      instances: structuredClone(carry.instances),
      shopStock: structuredClone(carry.shopStock),
      nextInstanceSeq: carry.nextInstanceSeq,
      ledgerSeq: carry.ledgerSeq,
      ledger: structuredClone(carry.ledger),
      ledgerPruned: carry.ledgerPruned,
      defeatGoldLossPct: carry.defeatGoldLossPct,
    };
    return this.installState(world, carry.actor, null, carry.defeatedByScene, null);
  }

  private installState(
    world: RpgWorldState, actor: RpgActorData, battle: RpgBattleData | null,
    defeatedByScene: Record<string, string[]>, playerPos: Vec2 | null,
  ): string | null {
    const candidate = structuredClone(this.scene);
    candidate.settings['rpg'] = world;
    const leader = candidate.entities[this.leaderId]!;
    leader.components['RpgActor'] = structuredClone(actor) as unknown as Record<string, unknown>;
    if (battle) {
      leader.components['RpgBattle'] = structuredClone(battle) as unknown as Record<string, unknown>;
    } else {
      delete leader.components['RpgBattle'];
    }
    try {
      validateSceneData(structuredClone(candidate));
    } catch (err) {
      return `RPG state install refused: ${(err as Error).message}`;
    }
    this.persistence = new MemoryPersistence(candidate);
    this.executor = new CommandExecutor({
      initialScene: candidate, registry: builtinRegistry(), persistence: this.persistence,
      initialGrants: { player: ['scene.edit'] },
    });
    this.defeatedByScene = structuredClone(defeatedByScene);
    if (playerPos) this.playerPos = { ...playerPos };
    this.stateCache = null;
    this.hashCache = null;
    this.lastSyncedRevision = -1;
    this.dialogue = null;
    this.shopId = '';
    this.mode = battle ? 'battle' : 'overworld';
    this.queue = [];
    this.onLifecycle();
    this.snapshotQuestStatuses();
    return null;
  }

  // ---- render sync + public state ----------------------------------------------------

  setAspect(aspect: number): void {
    if (aspect > 0) this.camera.aspect = aspect;
  }

  teleportPlayer(p: Vec2): void {
    this.playerPos = { ...p };
  }

  syncRenderScene(renderScene: SceneData, playerEntityId: string, cameraEntityId: string): void {
    // Mirror authoritative RPG state for UI/backend consumers.
    // The mirror only changes when the executor revision does.
    if (this.revision !== this.lastSyncedRevision) {
      this.lastSyncedRevision = this.revision;
      renderScene.settings['rpg'] = structuredClone(this.world);
      const leaderRender = renderScene.entities[this.leaderId];
      if (leaderRender) {
        leaderRender.components['RpgActor'] = structuredClone(this.actor) as unknown as Record<string, unknown>;
        const b = this.execState().entities[this.leaderId]?.components['RpgBattle'];
        if (b) leaderRender.components['RpgBattle'] = structuredClone(b);
        else delete leaderRender.components['RpgBattle'];
      }
    }
    const avatar = renderScene.entities[playerEntityId];
    if (avatar) {
      const t = avatar.components['Transform'] ?? (avatar.components['Transform'] = {});
      t['position'] = { x: this.playerPos.x, y: this.playerPos.y, z: 0 };
      t['rotation'] = { x: 0, y: 0, z: 0 };
      const sr = avatar.components['SpriteRenderer'];
      if (sr) {
        sr['frame'] = this.playerFrame;
        sr['flipX'] = this.facing < 0;
      }
      const anim = avatar.components['Animator'];
      if (anim) {
        anim['currentState'] = this.playerAnimState;
        if (this.playerAnimator) anim['parameters'] = this.playerAnimator.paramsSnapshot();
      }
    }
    const defeated = this.defeatedSet();
    for (const npc of this.npcs) {
      const e = renderScene.entities[npc.entityId];
      if (!e) continue;
      const t = e.components['Transform'] ?? (e.components['Transform'] = {});
      t['position'] = { x: npc.x, y: npc.y, z: 0 };
      const sr = e.components['SpriteRenderer'];
      if (sr) { sr['frame'] = npc.frame; sr['flipX'] = npc.facing < 0; }
    }
    for (const en of this.enemies) {
      const e = renderScene.entities[en.entityId];
      if (!e) continue;
      e.visible = !defeated.has(en.entityId);
      const t = e.components['Transform'] ?? (e.components['Transform'] = {});
      t['position'] = { x: en.x, y: en.y, z: 0 };
      const sr = e.components['SpriteRenderer'];
      if (sr) { sr['frame'] = en.frame; sr['flipX'] = en.facing < 0; }
    }
    // Ground drops: render entities managed by the session.
    const dropTemplate = this.scene.settings['rpgDropSprite'] as Record<string, unknown> | undefined;
    const seen = new Set<string>();
    for (const inst of Object.values(this.world.instances)) {
      if (inst.status !== 'active' || inst.location.kind !== 'ground') continue;
      if (inst.location.sceneId !== this.scene.sceneId) continue;
      const id = `__drop-${inst.instanceId}`;
      seen.add(id);
      let e = renderScene.entities[id];
      if (!e) {
        e = {
          id, name: `Drop ${inst.defId}`, parentId: null, tags: ['rpg-drop'],
          components: {
            Transform: { position: { x: inst.location.x, y: inst.location.y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
            ...(dropTemplate ? { SpriteRenderer: structuredClone(dropTemplate) } : {}),
          },
        };
        renderScene.entities[id] = e;
      }
      e.visible = true;
      const t = e.components['Transform'] ?? (e.components['Transform'] = {});
      t['position'] = { x: inst.location.x, y: inst.location.y, z: 0 };
    }
    for (const id of Object.keys(renderScene.entities)) {
      if (id.startsWith('__drop-') && !seen.has(id)) renderScene.entities[id]!.visible = false;
    }
    const camEnt = renderScene.entities[cameraEntityId];
    if (camEnt) {
      const cam = camEnt.components['Camera2D'] ?? (camEnt.components['Camera2D'] = {});
      cam['camX'] = this.camera.center.x;
      cam['camY'] = this.camera.center.y;
      cam['zoom'] = this.camera.zoom;
      cam['viewHeight'] = this.camera.viewHeight;
      const t = camEnt.components['Transform'] ?? (camEnt.components['Transform'] = {});
      t['position'] = { x: this.camera.center.x, y: this.camera.center.y, z: 10 };
    }
  }

  state(): {
    mode: RpgMode;
    playerPos: Vec2;
    hud: HudView;
    inventory: InventoryView;
    quests: QuestView[];
    dialogue: DialogueView | null;
    shop: ShopView | null;
    battle: BattleView | null;
    interact: { entityId: string; displayName: string } | null;
    enemies: { entityId: string; x: number; y: number; defeated: boolean; defId: string }[];
    npcs: { entityId: string; x: number; y: number }[];
    groundDrops: { instanceId: string; defId: string; count: number; x: number; y: number }[];
    flags: Record<string, boolean>;
    revision: number;
    stateHash: string;
    ledgerTail: { seq: number; op: string; detail?: string }[];
    errors: { entityId: string; message: string }[];
    inputClean: boolean;
  } {
    const defeated = this.defeatedSet();
    const target = this.interactTarget();
    return {
      mode: this.mode,
      playerPos: { ...this.playerPos },
      hud: buildHudView(this.db, this.world, this.leaderId, this.actor),
      inventory: buildInventoryView(this.db, this.world, this.leaderId, this.actor),
      quests: buildQuestViews(this.db, this.actor),
      dialogue: this.dialogueView(),
      shop: this.shopView(),
      battle: this.battleView(),
      interact: target ? { entityId: target.entityId, displayName: target.displayName } : null,
      enemies: this.enemies.map((e) => ({ entityId: e.entityId, x: e.x, y: e.y, defeated: defeated.has(e.entityId), defId: e.defId })),
      npcs: this.npcs.map((n) => ({ entityId: n.entityId, x: n.x, y: n.y })),
      groundDrops: Object.values(this.world.instances)
        .filter((i) => i.status === 'active' && i.location.kind === 'ground' && i.location.sceneId === this.scene.sceneId)
        .map((i) => {
          const loc = i.location as { x: number; y: number };
          return { instanceId: i.instanceId, defId: i.defId, count: i.count, x: loc.x, y: loc.y };
        }),
      flags: { ...this.actor.flags },
      revision: this.revision,
      stateHash: this.stateHash(),
      ledgerTail: this.world.ledger.slice(-12).map((l) => ({ seq: l.seq, op: l.op, ...(l.detail !== undefined ? { detail: l.detail } : {}) })),
      errors: [...this.errors],
      inputClean: this.latch.clean,
    };
  }

  animatorState(): { state: string; params: Record<string, number | boolean>; history: string[] } | null {
    if (!this.playerAnimator) return null;
    return {
      state: this.playerAnimator.state,
      params: this.playerAnimator.paramsSnapshot(),
      history: this.playerAnimator.history(),
    };
  }
}
