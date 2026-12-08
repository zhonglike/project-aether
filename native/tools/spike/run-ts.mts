// G15-A A3 spike TS runner: drives @aether/physics PhysicsWorld /
// RaycastVehicle from the shared scenario spec (scenarios.json) and
// writes a trace JSON. Usage:
//   tsx native/tools/spike/run-ts.mts <scenarios.json> <scenarioId> <runIndex> <out.json>
//
// Harness notes (documented replication, physics path unchanged):
// - Stepping replicates PhysicsWorld.stepFixed's three lines with a
//   harness-owned EventQueue so raw collision events (incl. ground)
//   can be recorded; PhysicsWorld.stepFixed drains its private queue
//   into entity-only `collisions`, which would hide raw pairs. The
//   world.step() call, timestep, vehicle update order and entity
//   event mapping rule (both ends must map to scene entities) are
//   identical to the wrapper.
// - Body readouts (quaternion/velocity) and contact pairs read the
//   wrapper's internals via `any` (getTransform only exposes euler).
//   Contact pairs come from narrowPhase.contactPairs() filtered by
//   hasAnyActiveContact(), mirroring the Rust runner's
//   narrow_phase.contact_pairs() + has_any_active_contact().
import * as fs from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  PhysicsWorld,
  RaycastVehicle,
  vehicleSpawnY,
  headingDegFromQuaternion,
  type DriverInput,
} from '../../../packages/physics/src/index.js';
import type { SceneData, VehicleTuning } from '../../../packages/engine-core/src/index.js';

const [, , specPath, scenarioId, runArg, outPath] = process.argv;
if (!specPath || !scenarioId || !runArg || !outPath) {
  console.error('usage: run-ts.mts <scenarios.json> <scenarioId> <runIndex> <out.json>');
  process.exit(2);
}
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
const scenario = spec.scenarios[scenarioId];
if (!scenario) {
  console.error(`unknown scenario ${scenarioId}`);
  process.exit(2);
}
const runIndex = Number(runArg);
const tuning: VehicleTuning = spec.tuningHarborBalanced;

function makeScene(entities: Record<string, unknown>): SceneData {
  return {
    formatVersion: 2,
    sceneId: 'spike',
    name: 'spike',
    settings: {},
    entities: entities as SceneData['entities'],
    terrain: { heights: {} },
  } as SceneData;
}

function boxEntity(id: string, pos: number[], size: number[], dynamic: boolean): unknown {
  const components: Record<string, unknown> = {
    Transform: {
      position: { x: pos[0], y: pos[1], z: pos[2] },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    Collider: { shape: 'box', size: { x: size[0], y: size[1], z: size[2] }, isTrigger: false },
  };
  if (dynamic) components['Rigidbody'] = { mass: 1, kinematic: false };
  return { id, name: id, parentId: null, tags: [], components };
}

function sphereEntity(id: string, pos: number[], radius: number): unknown {
  return {
    id, name: id, parentId: null, tags: [],
    components: {
      Transform: {
        position: { x: pos[0], y: pos[1], z: pos[2] },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      // TS wrapper: sphere radius = size.x * scale.x / 2.
      Collider: { shape: 'sphere', size: { x: radius * 2, y: radius * 2, z: radius * 2 }, isTrigger: false },
      Rigidbody: { mass: 1, kinematic: false },
    },
  };
}

interface BodySample { pos: number[]; vel: number[]; quat: number[]; angvel: number[] }

async function main(): Promise<void> {
  const world = new PhysicsWorld();
  await world.init({ x: spec.gravity[0], y: spec.gravity[1], z: spec.gravity[2] });
  const w: any = world;
  const rapier: RAPIER.World = world.rapierWorld;
  const queue = new RAPIER.EventQueue(true);

  let vehicle: RaycastVehicle | null = null;
  const bodyIds: string[] = [];

  if (scenario.kind === 'stack') {
    const entities: Record<string, unknown> = {};
    for (const b of scenario.boxes) {
      entities[b.id] = boxEntity(b.id, b.position, [1, 1, 1], true);
      bodyIds.push(b.id);
    }
    world.buildFromScene(makeScene(entities));
    world.addGroundPlane(spec.ground.y, spec.ground.friction, spec.ground.halfExtent);
  } else if (scenario.kind === 'spheres') {
    const entities: Record<string, unknown> = {};
    entities[scenario.platform.id] = boxEntity(
      scenario.platform.id, scenario.platform.position, scenario.platform.size, false,
    );
    bodyIds.push(scenario.platform.id);
    for (const s of scenario.spheres) {
      entities[s.id] = sphereEntity(s.id, s.position, s.radius);
      bodyIds.push(s.id);
    }
    world.buildFromScene(makeScene(entities));
    world.addGroundPlane(spec.ground.y, spec.ground.friction, spec.ground.halfExtent);
  } else if (scenario.kind === 'vehicle') {
    world.addGroundPlane(spec.ground.y, spec.ground.friction, spec.ground.halfExtent);
    const spawnY = vehicleSpawnY(tuning, spec.ground.y);
    vehicle = new RaycastVehicle(world, tuning, {
      position: { x: scenario.spawn[0], y: spawnY, z: scenario.spawn[2] },
      yawDeg: scenario.yawDeg,
    });
  } else {
    throw new Error(`unknown scenario kind ${scenario.kind}`);
  }

  const groundColliderHandle: number | null =
    w.groundBody?.collider(0)?.handle ?? null;
  const terrainColliderHandle: number | null = w.terrainCollider?.handle ?? null;

  function nameForCollider(handle: number): string {
    for (const entry of w.bodies.values()) {
      if (entry.collider.handle === handle) return entry.entityId;
    }
    if (handle === terrainColliderHandle) return 'terrain';
    if (handle === groundColliderHandle) return 'ground';
    return `collider:${handle}`;
  }

  function contactPairs(): { pairs: string[][]; manifolds: number } {
    // rapier.js 0.21 has no narrowPhase.contactPairs() iterator;
    // enumerate candidate pairs via contactPairsWith and check
    // solver contacts via contactPair manifolds (numContacts > 0),
    // mirroring Rust has_any_active_contact (solver_contacts
    // non-empty). First spike attempt used contactPairs() and
    // failed with TypeError — harness bug, recorded in
    // docs/evidence/g15a-a3/spike-failures.md.
    const pairs: string[][] = [];
    let manifolds = 0;
    const seen = new Set<string>();
    rapier.colliders.forEach((c1: RAPIER.Collider) => {
      rapier.narrowPhase.contactPairsWith(c1.handle, (h2: number) => {
        const key = c1.handle < h2 ? `${c1.handle}:${h2}` : `${h2}:${c1.handle}`;
        if (seen.has(key)) return;
        seen.add(key);
        let active = false;
        rapier.narrowPhase.contactPair(c1.handle, h2, rapier.bodies, (m: any) => {
          manifolds++;
          if (m.numContacts() > 0) active = true;
        });
        if (!active) return;
        const a = nameForCollider(c1.handle);
        const b = nameForCollider(h2);
        pairs.push(a <= b ? [a, b] : [b, a]);
      });
    });
    pairs.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
    return { pairs, manifolds };
  }

  function sampleBodies(): Record<string, BodySample> {
    const out: Record<string, BodySample> = {};
    for (const id of bodyIds) {
      const entry = w.bodies.get(id);
      const body: RAPIER.RigidBody = entry.body;
      const p = body.translation();
      const q = body.rotation();
      const v = body.linvel();
      const av = body.angvel();
      out[id] = {
        pos: [p.x, p.y, p.z],
        vel: [v.x, v.y, v.z],
        quat: [q.x, q.y, q.z, q.w],
        angvel: [av.x, av.y, av.z],
      };
    }
    return out;
  }

  const samples: unknown[] = [];
  const events: unknown[] = [];
  const rawEvents: unknown[] = [];
  const steps: number = scenario.steps;
  const sampleEvery: number = scenario.sampleEvery;

  function takeSample(step: number): void {
    const { pairs, manifolds } = contactPairs();
    let sleeping = 0;
    rapier.bodies.forEach((b: RAPIER.RigidBody) => { if (b.isSleeping()) sleeping++; });
    const sample: Record<string, unknown> = {
      step,
      bodies: sampleBodies(),
      contacts: pairs,
      manifolds,
      sleeping,
    };
    if (vehicle) {
      const s = vehicle.getState();
      sample['vehicle'] = {
        pos: [s.position.x, s.position.y, s.position.z],
        quat: [s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w],
        vel: [s.linvel.x, s.linvel.y, s.linvel.z],
        angvel: [s.angvel.x, s.angvel.y, s.angvel.z],
        speedKmh: s.speedKmh,
        groundedWheels: s.groundedWheels,
        headingDeg: headingDegFromQuaternion(s.quaternion),
        forwardSpeed: vehicle.forwardSpeed(),
      };
    }
    samples.push(sample);
  }

  takeSample(0);
  for (let step = 1; step <= steps; step++) {
    if (vehicle) {
      const input: DriverInput = { steer: 0, throttle: 0, brake: 0 };
      if (step <= scenario.throttleUntilStep) input.throttle = scenario.throttle;
      if (step > scenario.brakeFromStep) input.brake = scenario.brake;
      if (scenario.steerWindow && step >= scenario.steerWindow[0] && step <= scenario.steerWindow[1]) {
        input.steer = scenario.steer;
      }
      vehicle.applyInput(input);
      vehicle.update(world.fixedDt);
    }
    rapier.timestep = world.fixedDt;
    rapier.step(queue);
    queue.drainCollisionEvents((h1, h2, started) => {
      rawEvents.push({ step, a: nameForCollider(h1), b: nameForCollider(h2), started });
      const a = nameForCollider(h1);
      const b = nameForCollider(h2);
      const aIsEntity = w.bodies.has(a);
      const bIsEntity = w.bodies.has(b);
      if (aIsEntity && bIsEntity) events.push({ step, a, b, started });
    });
    if (step % sampleEvery === 0 || step === steps) takeSample(step);
  }

  const finalSample = samples[samples.length - 1] as any;
  const ordering = bodyIds
    .filter((id) => finalSample.bodies[id])
    .sort((x, y) => finalSample.bodies[x].pos[1] - finalSample.bodies[y].pos[1]);
  const trace = {
    scenario: scenarioId,
    side: 'ts',
    run: runIndex,
    rapierJsVersion: '0.21.0',
    solverIterations: rapier.numSolverIterations,
    samples,
    events,
    rawEvents,
    final: {
      contacts: finalSample.contacts,
      ordering,
    },
  };
  fs.writeFileSync(outPath, JSON.stringify(trace));
  console.log(`ts ${scenarioId} run ${runIndex}: ${samples.length} samples, ${events.length} events, ${rawEvents.length} raw events`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
