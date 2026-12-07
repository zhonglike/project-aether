// Player controller (M6): assembles the M31 CharacterController physics
// primitive with yaw/pitch look, first/third-person camera rigs, sprint and
// a procedural animation state (idle/walk/run/jump/fall). Camera math is
// pure and unit-tested; skeletal GLTF playback stays M31 (needs assets).

import { CharacterController, type PhysicsWorld, type Vec3 } from '@aether/physics';
import type { InputFrame } from './input.js';

export type CameraMode = 'first' | 'third';
export type AnimState = 'idle' | 'walk' | 'run' | 'jump' | 'fall';

export interface PlayerConfig {
  walkSpeed: number;
  sprintMultiplier: number;
  eyeHeight: number;
  thirdPersonDistance: number;
}

/** M9: scene-authored runtime parameters (settings.runtime) override defaults. */
export function playerConfigFromScene(settings: Record<string, unknown> | undefined): PlayerConfig {
  const r: Record<string, unknown> = { ...((settings?.['runtime'] ?? {}) as Record<string, unknown>) };
  // M9 MOD extension point: enabled mods may contribute runtime parameters
  // (settings.mods.<id>.settings.runtime), applied in install order.
  const mods = (settings?.['mods'] ?? {}) as Record<string, { enabled?: boolean; settings?: Record<string, unknown> }>;
  for (const mod of Object.values(mods)) {
    if (mod.enabled !== true) continue;
    const mr = (mod.settings?.['runtime'] ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(mr)) r[k] = v;
  }
  const num = (k: string, d: number) => (typeof r[k] === 'number' && Number.isFinite(r[k] as number) ? (r[k] as number) : d);
  return {
    walkSpeed: num('walkSpeed', DEFAULT_PLAYER_CONFIG.walkSpeed),
    sprintMultiplier: num('sprintMultiplier', DEFAULT_PLAYER_CONFIG.sprintMultiplier),
    eyeHeight: num('eyeHeight', DEFAULT_PLAYER_CONFIG.eyeHeight),
    thirdPersonDistance: num('thirdPersonDistance', DEFAULT_PLAYER_CONFIG.thirdPersonDistance),
  };
}

export const DEFAULT_PLAYER_CONFIG: PlayerConfig = {
  walkSpeed: 4.5,
  sprintMultiplier: 1.8,
  eyeHeight: 0.72, // above character center (center is mid-body, height 1.8)
  thirdPersonDistance: 5.5,
};

const PITCH_LIMIT = (85 * Math.PI) / 180;

export class PlayerController {
  readonly character: CharacterController;
  yaw = 0; // radians; 0 faces -Z
  pitch = 0;
  cameraMode: CameraMode = 'third';
  animState: AnimState = 'idle';
  speed = 0; // current horizontal speed (for animation/HUD)
  /** G3: root-motion drive scale applied to commanded speed (1 = off). */
  speedScale = 1;
  /** G3: true on the update where the character leaves the ground upward. */
  justJumped = false;
  private wasGrounded = true;
  private animTime = 0;

  constructor(
    world: PhysicsWorld,
    readonly entityId: string,
    start: Vec3,
    private config: PlayerConfig = DEFAULT_PLAYER_CONFIG,
  ) {
    this.character = new CharacterController(world, entityId, start);
  }

  get position(): Vec3 { return this.character.state.position; }
  get grounded(): boolean { return this.character.state.grounded; }
  get verticalVelocity(): number { return this.character.state.velocityY; }

  teleport(pos: Vec3, yaw: number, pitch = 0): void {
    this.character.state.position = { ...pos };
    this.character.state.velocityY = 0;
    this.yaw = yaw;
    this.pitch = pitch;
  }

  /** Unit forward on the ground plane for the current yaw. */
  forward(): Vec3 {
    return { x: -Math.sin(this.yaw), y: 0, z: -Math.cos(this.yaw) };
  }

  /** Full look direction including pitch. */
  lookDirection(): Vec3 {
    const cp = Math.cos(this.pitch);
    return { x: -Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: -Math.cos(this.yaw) * cp };
  }

  update(dt: number, input: InputFrame): void {
    if (input.pressed.has('cameraToggle')) {
      this.cameraMode = this.cameraMode === 'third' ? 'first' : 'third';
    }
    this.yaw -= input.lookYaw;
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch - input.lookPitch));

    let ix = 0;
    let iz = 0;
    if (input.held.has('moveForward')) iz += 1;
    if (input.held.has('moveBack')) iz -= 1;
    if (input.held.has('moveRight')) ix += 1;
    if (input.held.has('moveLeft')) ix -= 1;
    const len = Math.hypot(ix, iz);
    const sprint = input.held.has('sprint') && len > 0;
    const speed = this.config.walkSpeed * (sprint ? this.config.sprintMultiplier : 1) * this.speedScale;
    this.speed = len > 0 ? speed : 0;

    const f = this.forward();
    const r = { x: -f.z, z: f.x }; // right = forward × up (ground plane)
    let mx = 0;
    let mz = 0;
    if (len > 0) {
      mx = ((f.x * iz + r.x * ix) / len) * speed;
      mz = ((f.z * iz + r.z * ix) / len) * speed;
    }
    const jump = input.pressed.has('jump') || input.held.has('jump');
    this.character.update(dt, mx, mz, jump);

    // Animation state from physics truth (not input intent).
    const vy = this.character.state.velocityY;
    this.justJumped = this.wasGrounded && !this.grounded && vy > 0.5;
    this.wasGrounded = this.grounded;
    if (!this.grounded) this.animState = vy > 0.5 ? 'jump' : 'fall';
    else if (this.speed === 0) this.animState = 'idle';
    else this.animState = sprint ? 'run' : 'walk';
    this.animTime += dt;
  }

  /**
   * Camera transform for rendering. Third person: orbit behind the player
   * with a physics raycast pull-in so walls don't clip. Returns position +
   * yaw/pitch degrees for the scene Camera entity (renderer YXZ euler).
   */
  cameraTransform(world?: PhysicsWorld): { position: Vec3; rotationDeg: { x: number; y: number; z: number } } {
    const p = this.position;
    const eye: Vec3 = { x: p.x, y: p.y + this.config.eyeHeight, z: p.z };
    const rotationDeg = {
      x: (this.pitch * 180) / Math.PI,
      y: (this.yaw * 180) / Math.PI,
      z: 0,
    };
    if (this.cameraMode === 'first') return { position: eye, rotationDeg };
    const dir = this.lookDirection();
    let dist = this.config.thirdPersonDistance;
    if (world) {
      const back: Vec3 = { x: -dir.x, y: -dir.y, z: -dir.z };
      const hit = world.raycast(eye, back, dist, this.entityId);
      if (hit) dist = Math.max(0.4, hit.distance - 0.25);
    }
    return {
      position: { x: eye.x - dir.x * dist, y: eye.y - dir.y * dist, z: eye.z - dir.z * dist },
      rotationDeg,
    };
  }

  /** Procedural avatar bob (stand-in until skeletal clips exist). */
  avatarBob(): number {
    if (this.animState === 'walk') return Math.abs(Math.sin(this.animTime * 9)) * 0.06;
    if (this.animState === 'run') return Math.abs(Math.sin(this.animTime * 13)) * 0.09;
    return 0;
  }
}
