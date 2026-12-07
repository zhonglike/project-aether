// G2 2D runtime session (2.3.0): deterministic fixed-step platformer
// simulation inside GameRuntime. Owns tile collision, the player
// character controller, moving platforms, patrol enemies, touch
// pickups, goal triggers, respawn, camera follow and frame
// animation. Input flows through an InputLatch that lifecycle events
// (pause/resume/restart/load) reset, so held keys can never leak
// across a pause or a new run (G2 hard failure: input residue).
//
// Authoritative scene data is never mutated here: the session reads
// the source scene and writes only the render scene (presentation),
// exactly like the 3D path.
import {
  validateSpriteSheet,
  type AnimStateMachineDef, type EntityData, type SceneData, type SpriteSheetDef,
  type TilemapData, type TilesetDef,
} from '@aether/engine-core';
import {
  CharacterController, FrameAnimator, InputLatch, MovingPlatform, TilemapRuntime,
  aabbOverlaps, followStep, moveAabb,
  type Aabb, type Camera2DState, type SolidBox, type Vec2,
} from '@aether/two-d';
import type { InputFrame } from './input.js';

export type TwoDEvent =
  | { type: 'pickup'; entityId: string; itemId: string }
  | { type: 'trigger'; entityId: string; action: string; message: string; questId: string; targetScene: string }
  | { type: 'playerRespawn'; reason: 'fall' | 'enemy'; deaths: number };

export interface TwoDSettings {
  enabled: boolean;
  pixelsPerUnit: number;
  layers: string[];
  background: string;
  killY: number | null;
}

export function twoDSettingsOf(scene: SceneData): TwoDSettings {
  const raw = (scene.settings?.['twoD'] ?? {}) as Record<string, unknown>;
  return {
    enabled: raw['enabled'] === true,
    pixelsPerUnit: typeof raw['pixelsPerUnit'] === 'number' && raw['pixelsPerUnit'] > 0 ? raw['pixelsPerUnit'] : 32,
    layers: Array.isArray(raw['layers']) ? (raw['layers'] as string[]) : ['Background', 'Default', 'Foreground', 'UI'],
    background: typeof raw['background'] === 'string' ? raw['background'] : '#101318',
    killY: typeof raw['killY'] === 'number' ? raw['killY'] : null,
  };
}

/** A scene is 2D when settings.twoD.enabled, or it carries 2D content. */
export function isTwoDScene(scene: SceneData): boolean {
  if (twoDSettingsOf(scene).enabled) return true;
  return Object.values(scene.entities).some((e) => e.components['Tilemap'] || e.components['Camera2D']);
}

function pos2(e: EntityData): Vec2 {
  const p = e.components['Transform']?.['position'] as { x?: number; y?: number } | undefined;
  return { x: typeof p?.x === 'number' ? p.x : 0, y: typeof p?.y === 'number' ? p.y : 0 };
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

interface EnemyState {
  entityId: string;
  x: number;
  y: number;
  vy: number;
  dir: 1 | -1;
  speed: number;
  minX: number;
  maxX: number;
  half: Vec2;
  animator: FrameAnimator | null;
  frame: number;
  animState: string;
}

interface PickupState {
  entityId: string;
  itemId: string;
  once: boolean;
  box: Aabb;
}

interface TriggerState {
  entityId: string;
  action: string;
  message: string;
  questId: string;
  targetScene: string;
  once: boolean;
  box: Aabb;
  inside: boolean;
}

export class TwoDSession {
  readonly settings: TwoDSettings;
  readonly errors: { entityId: string; message: string }[] = [];
  deaths = 0;
  private tilemaps: TilemapRuntime[] = [];
  private statics: SolidBox[] = [];
  private platforms: MovingPlatform[] = [];
  private platformBoxes: SolidBox[] = [];
  private player: CharacterController;
  private playerHalf: Vec2;
  private spawn: Vec2;
  private enemies: EnemyState[] = [];
  private pickups: PickupState[] = [];
  private triggers: TriggerState[] = [];
  private latch = new InputLatch();
  private prevHeld = new Set<string>();
  private playerAnimator: FrameAnimator | null = null;
  private propAnimators = new Map<string, FrameAnimator>();
  private camera: Camera2DState;
  private cameraConfig: { smoothing: number; offset: Vec2; bounds: { minX: number; minY: number; maxX: number; maxY: number } | null; follow: boolean };
  private killY: number;
  private consumedPickups = new Set<string>();
  private firedTriggers = new Set<string>();
  private playerFrame = 0;
  private playerAnimState = '';

  constructor(private scene: SceneData) {
    this.settings = twoDSettingsOf(scene);
    // Tilemaps.
    for (const e of Object.values(scene.entities)) {
      const tm = e.components['Tilemap'];
      if (!tm) continue;
      const tileset = tm['tileset'] as TilesetDef | null;
      if (!tileset) {
        this.errors.push({ entityId: e.id, message: 'Tilemap has no tileset (collision and tiles disabled for this entity)' });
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
    // Statics + platforms + enemies + pickups + triggers.
    const startEntity = Object.values(scene.entities).find((e) => e.components['PlayerStart']);
    for (const e of Object.values(scene.entities)) {
      const col = e.components['Collider2D'];
      const p = pos2(e);
      if (e.components['MovingPlatform2D']) {
        const mp = e.components['MovingPlatform2D']!;
        const points = (Array.isArray(mp['points']) ? mp['points'] : []) as { x?: number; y?: number }[];
        const size = { x: num(col?.['sizeX'], 2), y: num(col?.['sizeY'], 0.3) };
        const waypoints = points.length >= 2
          ? points.map((pt) => ({ x: num(pt.x, p.x), y: num(pt.y, p.y) }))
          : [p, { x: p.x + 3, y: p.y }];
        try {
          this.platforms.push(new MovingPlatform(e.id, size, waypoints, num(mp['speed'], 2), mp['pingpong'] !== false));
        } catch (err) {
          this.errors.push({ entityId: e.id, message: (err as Error).message });
        }
        continue;
      }
      if (e.components['Npc']) {
        const npc = e.components['Npc']!;
        const pts = (Array.isArray(npc['patrolPoints']) ? npc['patrolPoints'] : []) as { x?: number; y?: number; z?: number }[];
        const xs = pts.map((pt) => num(pt.x, p.x));
        this.enemies.push({
          entityId: e.id,
          x: p.x, y: p.y, vy: 0, dir: 1,
          speed: num(npc['speed'], 1.5),
          minX: xs.length ? Math.min(...xs) : p.x - 2,
          maxX: xs.length ? Math.max(...xs) : p.x + 2,
          half: { x: num(col?.['sizeX'], 0.7) / 2, y: num(col?.['sizeY'], 0.8) / 2 },
          animator: this.buildFrameAnimator(e),
          frame: 0, animState: '',
        });
        continue;
      }
      if (col && col['isTrigger'] !== true && e.id !== startEntity?.id) {
        const hx = num(col['sizeX'], 1) / 2;
        const hy = num(col['sizeY'], 1) / 2;
        const ox = num(col['offsetX'], 0);
        const oy = num(col['offsetY'], 0);
        this.statics.push({
          minX: p.x + ox - hx, minY: p.y + oy - hy,
          maxX: p.x + ox + hx, maxY: p.y + oy + hy, id: e.id,
        });
      }
      const inter = e.components['Interactable'];
      if (inter && inter['kind'] === 'pickup') {
        this.pickups.push({
          entityId: e.id,
          itemId: typeof inter['itemId'] === 'string' ? inter['itemId'] : '',
          once: inter['once'] !== false,
          box: { cx: p.x, cy: p.y, hx: num(col?.['sizeX'], 0.8) / 2, hy: num(col?.['sizeY'], 0.8) / 2 },
        });
      }
      const trig = e.components['Trigger'];
      if (trig) {
        const radius = num(trig['radius'], 1);
        this.triggers.push({
          entityId: e.id,
          action: typeof trig['action'] === 'string' ? trig['action'] : 'message',
          message: typeof trig['message'] === 'string' ? trig['message'] : '',
          questId: typeof trig['questId'] === 'string' ? trig['questId'] : '',
          targetScene: typeof trig['targetScene'] === 'string' ? trig['targetScene'] : '',
          once: trig['once'] !== false,
          box: {
            cx: p.x + num(col?.['offsetX'], 0),
            cy: p.y + num(col?.['offsetY'], 0),
            hx: col ? num(col['sizeX'], radius) / 2 : radius,
            hy: col ? num(col['sizeY'], radius) / 2 : radius,
          },
          inside: false,
        });
      }
      // Animated props (sprite + animator, not player/enemy).
      if (e.id !== startEntity?.id && !e.components['Npc']) {
        const fa = this.buildFrameAnimator(e);
        if (fa) this.propAnimators.set(e.id, fa);
      }
    }
    // Player.
    this.spawn = startEntity ? pos2(startEntity) : { x: 0, y: 2 };
    const pcol = startEntity?.components['Collider2D'];
    this.playerHalf = { x: num(pcol?.['sizeX'], 0.7) / 2, y: num(pcol?.['sizeY'], 1.0) / 2 };
    const cc = startEntity?.components['CharacterController2D'];
    this.player = new CharacterController({
      moveSpeed: num(cc?.['moveSpeed'], 6),
      jumpSpeed: num(cc?.['jumpSpeed'], 13),
      gravity: num(cc?.['gravity'], 30),
      maxFallSpeed: num(cc?.['maxFallSpeed'], 22),
      coyoteTime: num(cc?.['coyoteTime'], 0.1),
      jumpBufferTime: num(cc?.['jumpBufferTime'], 0.12),
    }, this.playerHalf, { x: this.spawn.x, y: this.spawn.y + this.playerHalf.y });
    if (startEntity) this.playerAnimator = this.buildFrameAnimator(startEntity);
    // Camera.
    const camEntity = Object.values(scene.entities).find((e) => e.components['Camera2D']);
    const cam = camEntity?.components['Camera2D'];
    const camPos = camEntity ? pos2(camEntity) : this.spawn;
    this.camera = {
      center: { x: camPos.x, y: camPos.y },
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
      follow: true,
    };
    this.killY = this.settings.killY ?? (mapBounds ? mapBounds.minY - 4 : -50);
    this.platformBoxes = this.platforms.map((p) => p.state.box);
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
      const cs = anim?.['currentState'];
      if (typeof cs === 'string' && cs !== '' && cs !== fa.state) {
        try { fa.play(cs, 0); } catch (err) { this.errors.push({ entityId: e.id, message: (err as Error).message }); }
      }
      return fa;
    } catch (err) {
      this.errors.push({ entityId: e.id, message: (err as Error).message });
      return null;
    }
  }

  /** Lifecycle reset: pause/resume/restart/load clear all input state. */
  onLifecycle(): void {
    this.latch.reset();
    this.prevHeld.clear();
  }

  get playerPos(): Vec2 {
    return { x: this.player.state.x, y: this.player.state.y };
  }

  get playerBox(): Aabb {
    return this.player.box;
  }

  teleportPlayer(p: Vec2): void {
    this.player.teleport({ x: p.x, y: p.y });
  }

  private feedInput(frame: InputFrame): void {
    const held = new Set<string>(frame.held);
    for (const a of held) this.latch.keyDown(a);
    for (const a of this.prevHeld) if (!held.has(a)) this.latch.keyUp(a);
    this.prevHeld = held;
  }

  private respawn(reason: 'fall' | 'enemy', events: TwoDEvent[]): void {
    this.deaths++;
    this.player.teleport({ x: this.spawn.x, y: this.spawn.y + this.playerHalf.y });
    events.push({ type: 'playerRespawn', reason, deaths: this.deaths });
  }

  /** Advance one fixed step. Returns gameplay events for GameRuntime. */
  step(dt: number, frame: InputFrame): TwoDEvent[] {
    const events: TwoDEvent[] = [];
    this.feedInput(frame);
    // Platforms move first; the controller carries the player on them.
    this.platformBoxes = this.platforms.map((p) => p.step(dt));
    const solids = [...this.statics, ...this.platformBoxes];
    const moveX = (this.latch.isHeld('moveRight') ? 1 : 0) - (this.latch.isHeld('moveLeft') ? 1 : 0);
    const ps = this.player.step(dt, {
      moveX,
      jumpHeld: this.latch.isHeld('jump'),
      jumpPressed: frame.pressed.has('jump') || this.latch.wasPressed('jump'),
    }, this.tilemaps, solids);
    this.latch.endFrame();

    // Enemies patrol with gravity + wall flips.
    for (const en of this.enemies) {
      en.vy = Math.max(-22, en.vy - 30 * dt);
      const r = moveAabb({ cx: en.x, cy: en.y, hx: en.half.x, hy: en.half.y }, en.dir * en.speed * dt, en.vy * dt, this.tilemaps, solids);
      en.x = r.x;
      en.y = r.y;
      if (r.hitDown) en.vy = 0;
      if (r.hitLeft) en.dir = 1;
      if (r.hitRight) en.dir = -1;
      if (en.x <= en.minX) en.dir = 1;
      if (en.x >= en.maxX) en.dir = -1;
      if (aabbOverlaps(this.playerBox, { cx: en.x, cy: en.y, hx: en.half.x, hy: en.half.y })) {
        this.respawn('enemy', events);
      }
      if (en.animator) {
        try { en.animator.setParam('speed', en.speed); } catch { /* param absent */ }
        const t = en.animator.update(dt);
        en.frame = t.frame;
        en.animState = t.state;
      }
    }

    // Fall respawn.
    if (ps.y < this.killY) this.respawn('fall', events);

    // Pickups (touch to collect).
    for (const pk of this.pickups) {
      if (pk.once && this.consumedPickups.has(pk.entityId)) continue;
      if (aabbOverlaps(this.playerBox, pk.box)) {
        if (pk.once) this.consumedPickups.add(pk.entityId);
        events.push({ type: 'pickup', entityId: pk.entityId, itemId: pk.itemId });
      }
    }
    // Triggers (enter-edge).
    for (const tr of this.triggers) {
      const inside = aabbOverlaps(this.playerBox, tr.box);
      if (inside && !tr.inside && !(tr.once && this.firedTriggers.has(tr.entityId))) {
        if (tr.once) this.firedTriggers.add(tr.entityId);
        events.push({
          type: 'trigger', entityId: tr.entityId, action: tr.action,
          message: tr.message, questId: tr.questId, targetScene: tr.targetScene,
        });
      }
      tr.inside = inside;
    }

    // Frame animation (parameters from physics truth).
    if (this.playerAnimator) {
      const fa = this.playerAnimator;
      try { fa.setParam('speed', Math.abs(ps.vx)); } catch { /* param absent */ }
      try { fa.setParam('grounded', ps.grounded); } catch { /* param absent */ }
      try { fa.setParam('verticalVelocity', ps.vy); } catch { /* param absent */ }
      if (ps.justJumped) {
        try { fa.setTrigger('jump'); } catch { /* no jump trigger */ }
      }
      const t = fa.update(dt);
      this.playerFrame = t.frame;
      this.playerAnimState = t.state;
    }
    for (const fa of this.propAnimators.values()) fa.update(dt);

    // Camera follow.
    this.camera.center = followStep(this.camera, this.playerPos, dt, {
      smoothing: this.cameraConfig.smoothing,
      offset: this.cameraConfig.offset,
      bounds: this.cameraConfig.bounds,
    });
    return events;
  }

  setAspect(aspect: number): void {
    if (aspect > 0) this.camera.aspect = aspect;
  }

  /** Write presentation state into the render scene. */
  syncRenderScene(renderScene: SceneData, playerEntityId: string, cameraEntityId: string): void {
    const ps = this.player.state;
    const avatar = renderScene.entities[playerEntityId];
    if (avatar) {
      const t = avatar.components['Transform'] ?? (avatar.components['Transform'] = {});
      t['position'] = { x: ps.x, y: ps.y - this.playerHalf.y, z: 0 };
      t['rotation'] = { x: 0, y: 0, z: 0 };
      const sr = avatar.components['SpriteRenderer'];
      if (sr) {
        sr['frame'] = this.playerFrame;
        sr['flipX'] = ps.facing < 0;
      }
      const anim = avatar.components['Animator'];
      if (anim) {
        anim['currentState'] = this.playerAnimState;
        if (this.playerAnimator) anim['parameters'] = this.playerAnimator.paramsSnapshot();
      }
    }
    for (const en of this.enemies) {
      const e = renderScene.entities[en.entityId];
      if (!e) continue;
      const t = e.components['Transform'] ?? (e.components['Transform'] = {});
      t['position'] = { x: en.x, y: en.y - en.half.y, z: 0 };
      const sr = e.components['SpriteRenderer'];
      if (sr) {
        sr['frame'] = en.frame;
        sr['flipX'] = en.dir < 0;
      }
    }
    for (const p of this.platforms) {
      const e = renderScene.entities[p.id];
      if (!e) continue;
      const t = e.components['Transform'] ?? (e.components['Transform'] = {});
      const c = p.center;
      t['position'] = { x: c.x, y: c.y, z: 0 };
    }
    for (const pk of this.pickups) {
      if (this.consumedPickups.has(pk.entityId)) {
        const e = renderScene.entities[pk.entityId];
        if (e) e.visible = false;
      }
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

  /** Public state for tests / player HUD / diagnostics. */
  state(): {
    playerPos: Vec2; grounded: boolean; vy: number; facing: number;
    animState: string; frame: number; deaths: number;
    camera: { x: number; y: number; zoom: number };
    enemies: { entityId: string; x: number; y: number }[];
    errors: { entityId: string; message: string }[];
    inputClean: boolean;
  } {
    const ps = this.player.state;
    return {
      playerPos: { x: ps.x, y: ps.y },
      grounded: ps.grounded,
      vy: ps.vy,
      facing: ps.facing,
      animState: this.playerAnimState,
      frame: this.playerFrame,
      deaths: this.deaths,
      camera: { x: this.camera.center.x, y: this.camera.center.y, zoom: this.camera.zoom },
      enemies: this.enemies.map((e) => ({ entityId: e.entityId, x: e.x, y: e.y })),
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
