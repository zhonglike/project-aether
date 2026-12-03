// Character controller on top of PhysicsWorld kinematic bodies:
// gravity, ground detection via downward raycast, wall sliding via raycasts.
import type { PhysicsWorld, Vec3 } from './world.js';

export interface CharacterState {
  position: Vec3;
  velocityY: number;
  grounded: boolean;
}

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

  /** Move by desired horizontal velocity (units/sec); returns new state. */
  update(dt: number, moveX: number, moveZ: number, jump = false): CharacterState {
    const s = this.state;
    // Ground check: ray down from center
    const groundHit = this.world.raycast(
      { x: s.position.x, y: s.position.y, z: s.position.z },
      { x: 0, y: -1, z: 0 },
      this.height / 2 + 0.15,
      this.entityId,
    );
    s.grounded = groundHit !== null;
    if (s.grounded && s.velocityY < 0) s.velocityY = 0;
    if (jump && s.grounded) s.velocityY = this.jumpSpeed;
    s.velocityY += this.gravity * dt;

    const dx = moveX * dt;
    const dz = moveZ * dt;
    const dy = s.velocityY * dt;

    // Wall check per axis (slide along walls)
    const tryAxis = (axis: 'x' | 'z', amount: number) => {
      if (amount === 0) return;
      const dir: Vec3 = axis === 'x' ? { x: Math.sign(amount), y: 0, z: 0 } : { x: 0, y: 0, z: Math.sign(amount) };
      const hit = this.world.raycast(
        { x: s.position.x, y: s.position.y, z: s.position.z },
        dir,
        this.radius + Math.abs(amount) + 0.02,
        this.entityId,
      );
      if (hit) {
        const allowed = Math.max(0, hit.distance - this.radius - 0.01);
        s.position[axis] += Math.sign(amount) * allowed;
      } else {
        s.position[axis] += amount;
      }
    };
    tryAxis('x', dx);
    tryAxis('z', dz);

    // Vertical: clamp to ground
    s.position.y += dy;
    const floorHit = this.world.raycast(
      { x: s.position.x, y: s.position.y + this.height / 2, z: s.position.z },
      { x: 0, y: -1, z: 0 },
      this.height + 0.5,
      this.entityId,
    );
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
