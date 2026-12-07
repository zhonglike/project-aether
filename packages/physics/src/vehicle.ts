// G5 raycast vehicle (2.3.0 U2): Rapier DynamicRayCastVehicleController
// driven by the core VehicleTuning. Conventions (verified by probe
// against rapier3d-compat 0.21, 2026-12-07):
// - Local forward is +Z (indexForwardAxis = 2, axle (-1,0,0),
//   suspension direction (0,-1,0)); heading angle phi = atan2(f.x,
//   f.z), so phi = 0 faces +Z and phi = +90deg faces +X.
// - DriverInput.steer +1 = right turn for a chase camera behind
//   the car (screen-right = -X when facing +Z), so the Rapier
//   steering angle is -steer * maxSteerAngle (Rapier's positive
//   steering rotates the heading toward +X).
// - Rapier's wheel brake is a max impulse per update, not a
//   force: tuning.brakeForce (N per wheel) is converted with
//   impulse = brakeForce * brake * dt. Passing the raw force
//   (6000) flips the car; the converted impulse stops it cleanly.
// - Rapier quirk: negative engine force yields zero forward
//   impulse from standstill at moderate frictionSlip (the car
//   cannot start reversing, though it reverses fine once rolling
//   backward or when braking from forward motion). update()
//   applies a supplementary chassis impulse in that dead zone
//   only (|forwardSpeed| near 0, throttle < 0), sized exactly
//   like the wheel force it replaces.
// - Aerodynamic drag is a vehicle-model constant (quadratic,
//   DRAG_COEFF at 1200 kg), not a tuning field: without it the
//   raycast model accelerates without bound (~165 m/s measured).
//   Promoting it to VehicleTuning is a U3+ decision.
// - setState teleports the chassis body (respawn). Snapshot
//   restore does NOT use setState: it restores the whole Rapier
//   world from serialized bytes (PhysicsWorld.restorePhysicsSnapshot)
//   and rebinds a fresh controller to the restored body
//   (RaycastVehicle.rebind). Teleport-rebuild restore lost the
//   contact caches and diverged from uninterrupted runs
//   (TD-044(4)); world-snapshot restore is bit-exact (verified by
//   tests/e2e-g5-continuity.mts).
import RAPIER from '@dimforge/rapier3d-compat';
import { sha256Hex, type VehicleTuning } from '@aether/engine-core';
import type { PhysicsWorld, Vec3 } from './world.js';

export interface DriverInput {
  /** -1 (full left) .. 1 (full right). */
  steer: number;
  /** -1 (full reverse) .. 1 (full throttle). */
  throttle: number;
  /** 0 .. 1. */
  brake: number;
}

export const ZERO_INPUT: DriverInput = { steer: 0, throttle: 0, brake: 0 };

export interface Quat { x: number; y: number; z: number; w: number }

export interface VehicleState {
  position: Vec3;
  quaternion: Quat;
  linvel: Vec3;
  angvel: Vec3;
  speedKmh: number;
  groundedWheels: number;
}

/** Quadratic drag coefficient (N per (m/s)^2) at 1200 kg; scales with mass. */
const DRAG_COEFF_PER_1200KG = 6.0;
/** Wheel connection point height relative to the chassis center. */
const CONNECTION_Y = -0.2;
/** Chassis box height; width/length derive from trackWidth/wheelBase. */
const CHASSIS_HEIGHT = 0.5;

export function forwardFromQuaternion(q: Quat): Vec3 {
  return {
    x: 2 * (q.x * q.z + q.w * q.y),
    y: 2 * (q.y * q.z - q.w * q.x),
    z: 1 - 2 * (q.x * q.x + q.y * q.y),
  };
}

/** Heading in degrees: 0 = +Z, +90 = +X (see header convention). */
export function headingDegFromQuaternion(q: Quat): number {
  const f = forwardFromQuaternion(q);
  return (Math.atan2(f.x, f.z) * 180) / Math.PI;
}

/** Yaw (heading degrees) that faces horizontal direction (dx, dz). */
export function yawDegForDirection(dx: number, dz: number): number {
  return (Math.atan2(dx, dz) * 180) / Math.PI;
}

export function quaternionForYawDeg(yawDeg: number): Quat {
  const half = (yawDeg * Math.PI) / 360;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}

/** Chassis-center spawn height so the wheels settle onto groundY. */
export function vehicleSpawnY(tuning: VehicleTuning, groundY: number): number {
  return groundY + tuning.wheelRadius + tuning.suspensionRestLength + 0.3;
}

export class RaycastVehicle {
  private body: RAPIER.RigidBody;
  private controller: RAPIER.DynamicRayCastVehicleController;
  private tuning: VehicleTuning;
  private input: DriverInput = { ...ZERO_INPUT };
  private clamps = 0;

  constructor(
    world: PhysicsWorld,
    tuning: VehicleTuning,
    spawn: { position: Vec3; yawDeg: number },
    existingBody?: RAPIER.RigidBody,
  ) {
    this.tuning = { ...tuning };
    const rapier = world.rapierWorld;
    if (existingBody) {
      // Rebind path: the body (with its collider and full solver
      // state) comes from a restored physics snapshot; only the
      // JS-side controller is recreated.
      this.body = existingBody;
    } else {
      const width = tuning.trackWidth + 0.4;
      const length = tuning.wheelBase + 0.9;
      const m = tuning.mass;
      // Solid-box principal inertia for the chassis box.
      const inertia = {
        x: (m / 12) * (CHASSIS_HEIGHT ** 2 + length ** 2),
        y: (m / 12) * (width ** 2 + length ** 2),
        z: (m / 12) * (width ** 2 + CHASSIS_HEIGHT ** 2),
      };
      const desc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spawn.position.x, spawn.position.y, spawn.position.z)
        .setRotation(quaternionForYawDeg(spawn.yawDeg))
        .setCcdEnabled(true)
        .setCanSleep(false);
      desc.setAdditionalMassProperties(
        m,
        { x: 0, y: tuning.centerOfMassY, z: 0 },
        inertia,
        { x: 0, y: 0, z: 0, w: 1 },
      );
      this.body = rapier.createRigidBody(desc);
      rapier.createCollider(
        RAPIER.ColliderDesc.cuboid(width / 2, CHASSIS_HEIGHT / 2, length / 2)
          .setDensity(0)
          .setFriction(0.4)
          .setRestitution(0),
        this.body,
      );
    }
    this.controller = rapier.createVehicleController(this.body);
    this.setupWheels(tuning);
  }

  /**
   * Rebind a vehicle to an existing body in a restored physics
   * world (snapshot restore). Wheel geometry/parameters are
   * re-applied from tuning exactly as at construction; the
   * controller's per-step outputs (suspension/contact/impulses)
   * are recomputed from body state on the next update(), which
   * is what makes world-snapshot restore bit-exact.
   */
  static rebind(world: PhysicsWorld, tuning: VehicleTuning, bodyHandle: number): RaycastVehicle {
    const body = world.rapierWorld.getRigidBody(bodyHandle);
    if (!body) throw new Error(`RaycastVehicle.rebind: rigid body handle ${bodyHandle} not found in world`);
    return new RaycastVehicle(world, tuning, { position: { x: 0, y: 0, z: 0 }, yawDeg: 0 }, body);
  }

  /** Rapier handle of the chassis body (snapshot bookkeeping). */
  get bodyHandle(): number { return this.body.handle; }

  private setupWheels(tuning: VehicleTuning): void {
    this.controller.setIndexForwardAxis = 2;
    const direction = { x: 0, y: -1, z: 0 };
    const axle = { x: -1, y: 0, z: 0 };
    const halfBase = tuning.wheelBase / 2;
    const halfTrack = tuning.trackWidth / 2;
    // Indices 0,1 = front (steer + drive), 2,3 = rear (drive).
    const wheelPositions = [
      { x: halfTrack, y: CONNECTION_Y, z: halfBase },
      { x: -halfTrack, y: CONNECTION_Y, z: halfBase },
      { x: halfTrack, y: CONNECTION_Y, z: -halfBase },
      { x: -halfTrack, y: CONNECTION_Y, z: -halfBase },
    ];
    for (const pos of wheelPositions) {
      this.controller.addWheel(pos, direction, axle, tuning.suspensionRestLength, tuning.wheelRadius);
    }
    for (let i = 0; i < 4; i++) {
      this.controller.setWheelSuspensionStiffness(i, tuning.suspensionStiffness);
      this.controller.setWheelSuspensionCompression(i, tuning.suspensionDampingCompression);
      this.controller.setWheelSuspensionRelaxation(i, tuning.suspensionDampingRelaxation);
      this.controller.setWheelFrictionSlip(i, tuning.frictionSlip);
      this.controller.setWheelMaxSuspensionTravel(i, Math.max(0.25, tuning.suspensionRestLength));
    }
  }

  get vehicleTuning(): VehicleTuning { return { ...this.tuning }; }

  /** Number of input fields clamped/coerced so far (fault evidence). */
  get inputClampCount(): number { return this.clamps; }

  private clampField(value: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      this.clamps++;
      return 0;
    }
    if (value < min) { this.clamps++; return min; }
    if (value > max) { this.clamps++; return max; }
    return value;
  }

  /** Store the driver input for the next update(); out-of-domain fields clamp and count. */
  applyInput(input: DriverInput): void {
    this.input = {
      steer: this.clampField(input.steer, -1, 1),
      throttle: this.clampField(input.throttle, -1, 1),
      brake: this.clampField(input.brake, 0, 1),
    };
  }

  /** Signed forward speed (m/s) along the chassis forward axis. */
  forwardSpeed(): number {
    const f = forwardFromQuaternion(this.body.rotation());
    const v = this.body.linvel();
    return v.x * f.x + v.y * f.y + v.z * f.z;
  }

  headingDeg(): number {
    return headingDegFromQuaternion(this.body.rotation());
  }

  /**
   * Apply the stored input and update the vehicle controller.
   * Call before PhysicsWorld.stepFixed() each fixed step.
   */
  update(dt: number): void {
    const t = this.tuning;
    const input = this.input;
    const steerAngle = -input.steer * t.maxSteerAngleDeg * (Math.PI / 180);
    this.controller.setWheelSteering(0, steerAngle);
    this.controller.setWheelSteering(1, steerAngle);
    const engineForce = input.throttle >= 0
      ? t.engineForce * input.throttle
      : t.reverseForce * input.throttle;
    const brakeImpulse = t.brakeForce * input.brake * dt;
    for (let i = 0; i < 4; i++) {
      this.controller.setWheelEngineForce(i, engineForce);
      this.controller.setWheelBrake(i, brakeImpulse);
    }
    // Reverse-from-standstill dead zone (see header): replace the
    // missing wheel impulse with an equal chassis impulse until
    // the car is rolling backward.
    if (input.throttle < 0) {
      const fwd = this.forwardSpeed();
      if (fwd > -0.5 && fwd < 0.05) {
        const f = forwardFromQuaternion(this.body.rotation());
        const horiz = Math.hypot(f.x, f.z);
        if (horiz > 1e-6) {
          const impulse = 4 * t.reverseForce * input.throttle * dt;
          this.body.applyImpulse({ x: (f.x / horiz) * impulse, y: 0, z: (f.z / horiz) * impulse }, true);
        }
      }
    }
    // Quadratic aero drag (vehicle-model constant, see header).
    const v = this.body.linvel();
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed > 1e-6) {
      const k = DRAG_COEFF_PER_1200KG * (t.mass / 1200) * speed * dt;
      this.body.applyImpulse({ x: -v.x * k, y: -v.y * k, z: -v.z * k }, true);
    }
    this.controller.updateVehicle(dt);
  }

  getState(): VehicleState {
    const p = this.body.translation();
    const q = this.body.rotation();
    const v = this.body.linvel();
    const w = this.body.angvel();
    let grounded = 0;
    for (let i = 0; i < 4; i++) if (this.controller.wheelIsInContact(i)) grounded++;
    return {
      position: { x: p.x, y: p.y, z: p.z },
      quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
      linvel: { x: v.x, y: v.y, z: v.z },
      angvel: { x: w.x, y: w.y, z: w.z },
      speedKmh: Math.hypot(v.x, v.y, v.z) * 3.6,
      groundedWheels: grounded,
    };
  }

  /** Teleport the chassis (respawn; legacy snapshot placement).
   *  Teleporting invalidates contact warm-start state for this
   *  body — continuity-preserving restore uses world snapshots
   *  + rebind instead (see header). */
  setState(state: Pick<VehicleState, 'position' | 'quaternion' | 'linvel' | 'angvel'>): void {
    this.body.setTranslation(state.position, true);
    this.body.setRotation(state.quaternion, true);
    this.body.setLinvel(state.linvel, true);
    this.body.setAngvel(state.angvel, true);
    this.body.wakeUp();
  }

  /** sha256 over body state quantized to 1e-4 (determinism evidence). */
  stateHash(): string {
    const s = this.getState();
    const q = (v: number): string => (Math.round(v * 1e4) / 1e4).toFixed(4);
    const parts = [
      s.position.x, s.position.y, s.position.z,
      s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w,
      s.linvel.x, s.linvel.y, s.linvel.z,
      s.angvel.x, s.angvel.y, s.angvel.z,
    ].map(q);
    return sha256Hex(parts.join(','));
  }

  dispose(world: PhysicsWorld): void {
    const rapier = world.rapierWorld;
    rapier.removeVehicleController(this.controller);
    rapier.removeRigidBody(this.body);
  }
}
