// Character controller on top of PhysicsWorld kinematic bodies:
// gravity, ground detection via downward raycasts, wall sliding via raycasts.
//
// Robustness notes (found by M6 integration testing):
// - Rapier heightfield raycasts can miss for rays exactly on a vertex line
//   (e.g. z = -4.6e-18 vs z = 0). Ground/floor/wall checks therefore cast a
//   small fan of rays and take the nearest hit.
// - The floor clamp ray length grows with |dy| so fast falls clamp to the
//   ground instead of tunneling through it.
import type { PhysicsWorld, Vec3 } from './world.js';

export interface CharacterState {
  position: Vec3;
  velocityY: number;
  grounded: boolean;
}

interface RayHit { entityId: string; distance: number; point: Vec3 }

export class CharacterController {
  state: CharacterState;
  private gravity = -22;
  private jumpSpeed = 8;
  private radius = 0.35;
  private height = 1.8;

  constructor(
    private world: PhysicsWorld,
    private entityId: string,
    start: Vec3,
  ) {
    this.state = { position: { ...start }, velocityY: 0, grounded: false };
  }

  /** Fan of downward rays around (x,z); nearest hit wins. */
  private castDown(x: number, y: number, z: number, maxDistance: number): RayHit | null {
    const o = this.radius * 0.55;
    const origins: [number, number][] = [
      [x, z], [x + o, z + o], [x - o, z - o], [x + o, z - o], [x - o, z + o],
    ];
    let best: RayHit | null = null;
    for (const [ox, oz] of origins) {
      const hit = this.world.raycast({ x: ox, y, z: oz }, { x: 0, y: -1, z: 0 }, maxDistance, this.entityId);
      if (hit && (!best || hit.distance < best.distance)) best = hit;
    }
    return best;
  }

  /** Fan of upward rays around (x,z); nearest hit wins (ceiling clamp). */
  private castUp(x: number, y: number, z: number, maxDistance: number): RayHit | null {
    const o = this.radius * 0.55;
    const origins: [number, number][] = [
      [x, z], [x + o, z + o], [x - o, z - o], [x + o, z - o], [x - o, z + o],
    ];
    let best: RayHit | null = null;
    for (const [ox, oz] of origins) {
      const hit = this.world.raycast({ x: ox, y, z: oz }, { x: 0, y: 1, z: 0 }, maxDistance, this.entityId);
      if (hit && (!best || hit.distance < best.distance)) best = hit;
    }
    return best;
  }

  /** Move by desired horizontal velocity (units/sec); returns new state. */
  update(dt: number, moveX: number, moveZ: number, jump = false): CharacterState {
    const s = this.state;
    // Ground check: fan of rays down from center.
    const groundHit = this.castDown(s.position.x, s.position.y, s.position.z, this.height / 2 + 0.3);
    s.grounded = groundHit !== null;
    if (s.grounded && s.velocityY < 0) s.velocityY = 0;
    if (jump && s.grounded) s.velocityY = this.jumpSpeed;
    s.velocityY += this.gravity * dt;

    const dx = moveX * dt;
    const dz = moveZ * dt;
    const dy = s.velocityY * dt;

    // Wall check per axis (slide along walls). Fan: center + side offsets.
    const tryAxis = (axis: 'x' | 'z', amount: number) => {
      if (amount === 0) return;
      const dir: Vec3 = axis === 'x' ? { x: Math.sign(amount), y: 0, z: 0 } : { x: 0, y: 0, z: Math.sign(amount) };
      const maxDist = this.radius + Math.abs(amount) + 0.02;
      const perp = this.radius - 0.05;
      const origins: Vec3[] = axis === 'x'
        ? [
            { x: s.position.x, y: s.position.y, z: s.position.z },
            { x: s.position.x, y: s.position.y, z: s.position.z + perp },
            { x: s.position.x, y: s.position.y, z: s.position.z - perp },
          ]
        : [
            { x: s.position.x, y: s.position.y, z: s.position.z },
            { x: s.position.x + perp, y: s.position.y, z: s.position.z },
            { x: s.position.x - perp, y: s.position.y, z: s.position.z },
          ];
      let nearest: RayHit | null = null;
      for (const o of origins) {
        const hit = this.world.raycast(o, dir, maxDist, this.entityId);
        if (hit && (!nearest || hit.distance < nearest.distance)) nearest = hit;
      }
      if (nearest) {
        const allowed = Math.max(0, nearest.distance - this.radius - 0.01);
        s.position[axis] += Math.sign(amount) * allowed;
      } else {
        s.position[axis] += amount;
      }
    };
    tryAxis('x', dx);
    tryAxis('z', dz);

    // Vertical: swept clamp — ray length grows with |dy| (no tunneling).
    const topY = s.position.y + this.height / 2;
    const floorHit = this.castDown(s.position.x, topY, s.position.z, this.height + Math.abs(dy) + 0.1);
    // Ceiling clamp (M32 TD-016): upward motion stops at the first
    // overhead surface; without this a jump passes through ceilings.
    if (dy > 0) {
      const ceilHit = this.castUp(s.position.x, s.position.y, s.position.z, this.height / 2 + dy + 0.05);
      if (ceilHit) {
        const maxCenterY = ceilHit.point.y - this.height / 2 - 0.01;
        if (s.position.y + dy > maxCenterY) {
          s.position.y = Math.max(s.position.y, maxCenterY);
          s.velocityY = 0;
        } else {
          s.position.y += dy;
        }
      } else {
        s.position.y += dy;
      }
    } else {
      s.position.y += dy;
    }
    if (floorHit) {
      const floorY = floorHit.point.y + this.height / 2;
      if (s.position.y < floorY) {
        s.position.y = floorY;
        s.velocityY = 0;
        s.grounded = true;
      }
    }

    this.world.moveKinematic(this.entityId, {
      x: s.position.x - (this.world.getTransform(this.entityId)?.position.x ?? s.position.x),
      y: s.position.y - (this.world.getTransform(this.entityId)?.position.y ?? s.position.y),
      z: s.position.z - (this.world.getTransform(this.entityId)?.position.z ?? s.position.z),
    });
    return s;
  }
}
