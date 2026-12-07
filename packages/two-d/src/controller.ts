// G2 platformer character controller (2.3.0): deterministic fixed-
// step movement over swept AABB collision. Features: gravity,
// grounded detection, coyote time, jump buffering, variable jump
// height (early release cuts upward velocity), max fall speed,
// moving-platform carry. Same input script + same initial state =>
// identical trajectory (no randomness, no wall clock).
import { moveAabb, probeGround, type Aabb, type SolidBox } from './collision.js';
import type { TilemapRuntime } from './tilemap.js';
import type { Vec2 } from './coords.js';

export interface CharacterConfig {
  moveSpeed: number;
  jumpSpeed: number;
  /** Positive magnitude, units/sec^2. */
  gravity: number;
  maxFallSpeed: number;
  coyoteTime: number;
  jumpBufferTime: number;
  /** Multiplier applied to upward velocity on early jump release. */
  jumpCutMultiplier: number;
}

export const DEFAULT_CHARACTER_CONFIG: CharacterConfig = {
  moveSpeed: 6,
  jumpSpeed: 13,
  gravity: 30,
  maxFallSpeed: 22,
  coyoteTime: 0.1,
  jumpBufferTime: 0.12,
  jumpCutMultiplier: 0.5,
};

export interface CharacterInput {
  /** -1, 0 or 1. */
  moveX: number;
  jumpHeld: boolean;
  jumpPressed: boolean;
}

export interface CharacterState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  grounded: boolean;
  facing: 1 | -1;
  justJumped: boolean;
  /** Platform carrying the character this step (null = tile/none). */
  groundPlatform: SolidBox | null;
}

export class CharacterController {
  readonly config: CharacterConfig;
  readonly halfExtents: Vec2;
  state: CharacterState;
  private coyote = 0;
  private buffer = 0;
  private jumpCutDone = false;
  private prevJumpHeld = false;

  constructor(config: Partial<CharacterConfig> = {}, halfExtents: Vec2 = { x: 0.35, y: 0.5 }, start: Vec2 = { x: 0, y: 0 }) {
    this.config = { ...DEFAULT_CHARACTER_CONFIG, ...config };
    if (!(this.config.moveSpeed >= 0)) throw new Error('moveSpeed must be >= 0');
    if (!(this.config.jumpSpeed >= 0)) throw new Error('jumpSpeed must be >= 0');
    if (!(this.config.gravity >= 0)) throw new Error('gravity must be >= 0');
    if (!(halfExtents.x > 0) || !(halfExtents.y > 0)) throw new Error('halfExtents must be > 0');
    this.halfExtents = { ...halfExtents };
    this.state = {
      x: start.x, y: start.y, vx: 0, vy: 0,
      grounded: false, facing: 1, justJumped: false, groundPlatform: null,
    };
  }

  get box(): Aabb {
    return { cx: this.state.x, cy: this.state.y, hx: this.halfExtents.x, hy: this.halfExtents.y };
  }

  teleport(p: Vec2): void {
    this.state.x = p.x;
    this.state.y = p.y;
    this.state.vx = 0;
    this.state.vy = 0;
    this.state.grounded = false;
    this.coyote = 0;
    this.buffer = 0;
    this.jumpCutDone = false;
  }

  /**
   * Advance one fixed step. `platforms` are dynamic solids that have
   * ALREADY moved this step; when the character stood on one last
   * step it is carried by that platform's delta before its own move.
   */
  step(dt: number, input: CharacterInput, tilemap: TilemapRuntime | null, platforms: SolidBox[] = []): CharacterState {
    if (!Number.isFinite(dt) || dt <= 0) throw new Error('dt must be a finite number > 0');
    const s = this.state;
    const cfg = this.config;
    s.justJumped = false;

    // Platform carry: ride the platform we stood on last step.
    if (s.groundPlatform && s.grounded) {
      const p = platforms.find((b) => b.id === s.groundPlatform!.id) ?? s.groundPlatform;
      const carry = moveAabb(this.box, (p.vx ?? 0) * dt, (p.vy ?? 0) * dt, tilemap, platforms);
      s.x = carry.x;
      s.y = carry.y;
    }

    // Timers.
    if (s.grounded) this.coyote = cfg.coyoteTime;
    else this.coyote = Math.max(0, this.coyote - dt);
    if (input.jumpPressed) this.buffer = cfg.jumpBufferTime;
    else this.buffer = Math.max(0, this.buffer - dt);

    // Horizontal velocity (instant, platformer-standard).
    const moveX = Math.max(-1, Math.min(1, input.moveX));
    s.vx = moveX * cfg.moveSpeed;
    if (moveX > 0) s.facing = 1;
    else if (moveX < 0) s.facing = -1;

    // Jump.
    if (this.buffer > 0 && (s.grounded || this.coyote > 0)) {
      s.vy = cfg.jumpSpeed;
      s.grounded = false;
      s.justJumped = true;
      this.buffer = 0;
      this.coyote = 0;
      this.jumpCutDone = false;
    }
    // Variable jump height: releasing jump early cuts upward speed once.
    if (!input.jumpHeld && this.prevJumpHeld && s.vy > 0 && !this.jumpCutDone) {
      s.vy *= cfg.jumpCutMultiplier;
      this.jumpCutDone = true;
    }
    this.prevJumpHeld = input.jumpHeld;

    // Gravity.
    s.vy = Math.max(-cfg.maxFallSpeed, s.vy - cfg.gravity * dt);

    // Move with swept collision.
    const wasGrounded = s.grounded;
    const result = moveAabb(this.box, s.vx * dt, s.vy * dt, tilemap, platforms);
    s.x = result.x;
    s.y = result.y;
    if (result.hitLeft || result.hitRight) s.vx = 0;
    if (result.hitUp && s.vy > 0) s.vy = 0;
    if (result.hitDown) {
      s.vy = 0;
      s.grounded = true;
      s.groundPlatform = result.groundBox;
    } else {
      // Walking on flat ground: gravity already pulled us into contact
      // above; when moving horizontally off a ledge hitDown is false.
      // Probe keeps grounded stable while standing still (vy reset to
      // 0 after landing means next step dy is small but negative, so
      // hitDown normally fires; the probe covers vy==0 corner cases).
      s.grounded = s.vy <= 0 && probeGround(this.box, tilemap, platforms);
      if (!s.grounded) s.groundPlatform = null;
      else if (!wasGrounded) s.groundPlatform = result.groundBox;
    }
    return s;
  }
}

/** A moving platform: kinematic AABB travelling waypoints. */
export interface PlatformState {
  box: SolidBox;
  /** Distance travelled along the current leg. */
  legT: number;
  legIndex: number;
  direction: 1 | -1;
}

export class MovingPlatform {
  readonly id: string;
  readonly size: Vec2;
  readonly points: Vec2[];
  readonly speed: number;
  readonly pingpong: boolean;
  state: PlatformState;

  constructor(id: string, size: Vec2, points: Vec2[], speed: number, pingpong = true) {
    if (points.length < 2) throw new Error('moving platform needs at least 2 waypoints');
    if (!(speed >= 0)) throw new Error('platform speed must be >= 0');
    if (!(size.x > 0) || !(size.y > 0)) throw new Error('platform size must be > 0');
    this.id = id;
    this.size = { ...size };
    this.points = points.map((p) => ({ ...p }));
    this.speed = speed;
    this.pingpong = pingpong;
    const p0 = this.points[0]!;
    this.state = {
      box: {
        minX: p0.x - size.x / 2, minY: p0.y - size.y / 2,
        maxX: p0.x + size.x / 2, maxY: p0.y + size.y / 2,
        vx: 0, vy: 0, id,
      },
      legT: 0,
      legIndex: 0,
      direction: 1,
    };
  }

  get center(): Vec2 {
    const b = this.state.box;
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  }

  /** Advance; box velocity reports this step's actual delta/dt. */
  step(dt: number): SolidBox {
    if (!Number.isFinite(dt) || dt <= 0) throw new Error('dt must be a finite number > 0');
    const before = this.center;
    let remaining = this.speed * dt;
    let guard = 0;
    while (remaining > 0 && guard++ < 1000) {
      const from = this.points[this.state.legIndex]!;
      const toIdx = this.state.legIndex + this.state.direction;
      const to = this.points[toIdx]!;
      const legLen = Math.hypot(to.x - from.x, to.y - from.y);
      if (legLen === 0) {
        this.advanceLeg();
        continue;
      }
      const advance = Math.min(remaining, legLen - this.state.legT);
      this.state.legT += advance;
      remaining -= advance;
      if (this.state.legT >= legLen) this.advanceLeg();
    }
    const from = this.points[this.state.legIndex]!;
    const to = this.points[this.state.legIndex + this.state.direction]!;
    const legLen = Math.hypot(to.x - from.x, to.y - from.y);
    const k = legLen > 0 ? this.state.legT / legLen : 0;
    const cx = from.x + (to.x - from.x) * k;
    const cy = from.y + (to.y - from.y) * k;
    this.state.box = {
      minX: cx - this.size.x / 2, minY: cy - this.size.y / 2,
      maxX: cx + this.size.x / 2, maxY: cy + this.size.y / 2,
      vx: (cx - before.x) / dt, vy: (cy - before.y) / dt, id: this.id,
    };
    return this.state.box;
  }

  private advanceLeg(): void {
    this.state.legT = 0;
    const next = this.state.legIndex + this.state.direction;
    if (next >= this.points.length - 1 || next <= 0) {
      if (this.pingpong) {
        this.state.direction = (this.state.direction * -1) as 1 | -1;
        this.state.legIndex = next >= this.points.length - 1 ? this.points.length - 1 : 0;
      } else {
        this.state.legIndex = 0;
        this.state.direction = 1;
      }
    } else {
      this.state.legIndex = next;
    }
  }
}
