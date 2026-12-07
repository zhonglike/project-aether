// G5 vehicle tests: real Rapier raycast-vehicle simulation —
// acceleration, steering sign convention, braking, reverse from
// standstill, input clamping, step determinism, setState restore.
import { describe, it, expect } from 'vitest';
import type { VehicleTuning } from '@aether/engine-core';
import { PhysicsWorld } from '../src/world.js';
import { RaycastVehicle, vehicleSpawnY, type DriverInput } from '../src/vehicle.js';

const TUNING: VehicleTuning = {
  mass: 1200, engineForce: 3000, brakeForce: 6000, reverseForce: 2000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

const DT = 1 / 60;

async function makeVehicle(tuning: VehicleTuning = TUNING): Promise<{ world: PhysicsWorld; vehicle: RaycastVehicle }> {
  const world = new PhysicsWorld();
  await world.init();
  world.addGroundPlane(0, 1.0);
  const vehicle = new RaycastVehicle(world, tuning, {
    position: { x: 0, y: vehicleSpawnY(tuning, 0), z: 0 },
    yawDeg: 0,
  });
  return { world, vehicle };
}

function drive(world: PhysicsWorld, vehicle: RaycastVehicle, steps: number, input: DriverInput | ((step: number) => DriverInput)): void {
  for (let s = 0; s < steps; s++) {
    vehicle.applyInput(typeof input === 'function' ? input(s) : input);
    vehicle.update(DT);
    world.stepFixed();
  }
}

function settle(world: PhysicsWorld, vehicle: RaycastVehicle): void {
  drive(world, vehicle, 120, { steer: 0, throttle: 0, brake: 0 });
}

describe('G5 raycast vehicle', () => {
  it('settles on all four wheels at rest', async () => {
    const { world, vehicle } = await makeVehicle();
    settle(world, vehicle);
    const s = vehicle.getState();
    expect(s.groundedWheels).toBe(4);
    expect(s.speedKmh).toBeLessThan(1);
    expect(s.position.y).toBeGreaterThan(0.5);
    expect(s.position.y).toBeLessThan(1.1);
    world.dispose();
  });

  it('accelerates on flat ground: speed threshold + monotonic displacement', async () => {
    const { world, vehicle } = await makeVehicle();
    settle(world, vehicle);
    const zSamples: number[] = [];
    drive(world, vehicle, 600, (s) => {
      if (s % 60 === 59) zSamples.push(vehicle.getState().position.z);
      return { steer: 0, throttle: 1, brake: 0 };
    });
    const s = vehicle.getState();
    expect(s.speedKmh).toBeGreaterThan(80);
    expect(s.position.z).toBeGreaterThan(100);
    expect(Math.abs(s.position.x)).toBeLessThan(1);
    for (let i = 1; i < zSamples.length; i++) {
      expect(zSamples[i]!).toBeGreaterThan(zSamples[i - 1]!);
    }
    expect(s.groundedWheels).toBe(4);
    world.dispose();
  });

  it('steer +1 turns right (heading decreases toward -X), steer -1 mirrors', async () => {
    const right = await makeVehicle();
    settle(right.world, right.vehicle);
    drive(right.world, right.vehicle, 120, { steer: 0, throttle: 0.7, brake: 0 });
    drive(right.world, right.vehicle, 120, { steer: 1, throttle: 0.4, brake: 0 });
    expect(right.vehicle.headingDeg()).toBeLessThan(-25);
    expect(right.vehicle.getState().position.x).toBeLessThan(-2);
    right.world.dispose();

    const left = await makeVehicle();
    settle(left.world, left.vehicle);
    drive(left.world, left.vehicle, 120, { steer: 0, throttle: 0.7, brake: 0 });
    drive(left.world, left.vehicle, 120, { steer: -1, throttle: 0.4, brake: 0 });
    expect(left.vehicle.headingDeg()).toBeGreaterThan(25);
    expect(left.vehicle.getState().position.x).toBeGreaterThan(2);
    left.world.dispose();
  });

  it('brakes to a stop without flipping', async () => {
    const { world, vehicle } = await makeVehicle();
    settle(world, vehicle);
    drive(world, vehicle, 240, { steer: 0, throttle: 1, brake: 0 });
    const fast = vehicle.getState();
    expect(fast.speedKmh).toBeGreaterThan(60);
    const z0 = fast.position.z;
    const speedSamples: number[] = [];
    drive(world, vehicle, 300, (s) => {
      if (s % 60 === 59) speedSamples.push(vehicle.getState().speedKmh);
      return { steer: 0, throttle: 0, brake: 1 };
    });
    const stopped = vehicle.getState();
    expect(stopped.speedKmh).toBeLessThan(3);
    expect(stopped.position.z - z0).toBeLessThan(80);
    expect(stopped.position.y).toBeGreaterThan(0.5);
    expect(stopped.position.y).toBeLessThan(1.1);
    expect(stopped.groundedWheels).toBe(4);
    for (let i = 1; i < speedSamples.length; i++) {
      expect(speedSamples[i]!).toBeLessThanOrEqual(speedSamples[i - 1]! + 0.5);
    }
    world.dispose();
  });

  it('reverses from standstill (Rapier dead-zone workaround)', async () => {
    const { world, vehicle } = await makeVehicle();
    settle(world, vehicle);
    drive(world, vehicle, 300, { steer: 0, throttle: -1, brake: 0 });
    const s = vehicle.getState();
    expect(s.position.z).toBeLessThan(-10);
    expect(vehicle.forwardSpeed()).toBeLessThan(-3);
    expect(s.groundedWheels).toBe(4);
    world.dispose();
  });

  it('clamps out-of-domain input and counts every coercion', async () => {
    const { world, vehicle } = await makeVehicle();
    settle(world, vehicle);
    vehicle.applyInput({ steer: 5, throttle: Number.NaN, brake: -2 });
    expect(vehicle.inputClampCount).toBe(3);
    vehicle.applyInput({ steer: Number.POSITIVE_INFINITY, throttle: 0.5, brake: 0.5 });
    expect(vehicle.inputClampCount).toBe(4);
    vehicle.applyInput({ steer: 0.2, throttle: 0.5, brake: 0 });
    expect(vehicle.inputClampCount).toBe(4);
    drive(world, vehicle, 120, { steer: 0, throttle: 0.5, brake: 0 });
    const s = vehicle.getState();
    expect(Number.isFinite(s.position.x)).toBe(true);
    expect(Number.isFinite(s.position.z)).toBe(true);
    expect(s.position.z).toBeGreaterThan(1);
    world.dispose();
  });

  it('is deterministic: two worlds, same input script, same stateHash after 600 steps', async () => {
    const script = (s: number): DriverInput => ({
      steer: s < 200 ? 0 : s < 350 ? 0.4 : -0.3,
      throttle: s < 500 ? 0.8 : 0.2,
      brake: s >= 500 && s < 530 ? 0.5 : 0,
    });
    const a = await makeVehicle();
    settle(a.world, a.vehicle);
    drive(a.world, a.vehicle, 600, script);
    const b = await makeVehicle();
    settle(b.world, b.vehicle);
    drive(b.world, b.vehicle, 600, script);
    expect(b.vehicle.stateHash()).toBe(a.vehicle.stateHash());
    expect(b.vehicle.getState().position).toEqual(a.vehicle.getState().position);
    a.world.dispose();
    b.world.dispose();
  });

  it('setState restore is deterministic across two fresh worlds', async () => {
    const origin = await makeVehicle();
    settle(origin.world, origin.vehicle);
    drive(origin.world, origin.vehicle, 300, { steer: 0.2, throttle: 0.8, brake: 0 });
    const snapshot = origin.vehicle.getState();
    origin.world.dispose();

    const script = (s: number): DriverInput => ({
      steer: s < 150 ? -0.3 : 0.25,
      throttle: 0.7,
      brake: 0,
    });
    const runRestored = async (): Promise<string> => {
      const { world, vehicle } = await makeVehicle();
      vehicle.setState(snapshot);
      drive(world, vehicle, 300, script);
      const hash = vehicle.stateHash();
      world.dispose();
      return hash;
    };
    const h1 = await runRestored();
    const h2 = await runRestored();
    expect(h2).toBe(h1);
  });

  it('stepFixed advances exactly one step (no accumulator carry)', async () => {
    const { world, vehicle } = await makeVehicle();
    const y0 = vehicle.getState().position.y;
    vehicle.applyInput({ steer: 0, throttle: 0, brake: 0 });
    vehicle.update(DT);
    world.stepFixed();
    const y1 = vehicle.getState().position.y;
    expect(y1).toBeLessThan(y0);
    expect(y1).toBeGreaterThan(y0 - 0.05);
    world.dispose();
  });
});
