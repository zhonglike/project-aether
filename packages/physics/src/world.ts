// Rapier physics wrapper (ADR-005: fixed 60Hz step).
// Builds bodies from scene components (Transform + Collider + Rigidbody),
// syncs transforms back, provides character controller + raycast queries.
import RAPIER from '@dimforge/rapier3d-compat';
import type { EntityData, SceneData, TerrainGrid } from '@aether/engine-core';
import { gridToArray } from '@aether/engine-core';

export interface Vec3 { x: number; y: number; z: number }

export interface CollisionEvent {
  a: string;
  b: string;
  started: boolean;
}

/**
 * Full physics-world snapshot (TD-044(4) continuity fix): the
 * Rapier serialization of bodies, colliders, joints, island and
 * narrow-phase contact state (including warm-start manifold
 * data), plus the wrapper's entity-handle bookkeeping needed to
 * rebind after restore. Restoring this reproduces the physics
 * state bit-for-bit on the same Rapier build, unlike rebuilding
 * bodies from scene + body states (which loses contact caches
 * and diverges from an uninterrupted run). Vehicle controllers
 * are JS-side in Rapier and are NOT part of the serialization;
 * RaycastVehicle.rebind recreates them on the restored bodies
 * (their per-step outputs are recomputed from body state).
 */
export interface PhysicsSnapshotData {
  /** Rapier world snapshot bytes. */
  data: Uint8Array;
  /** Scene-entity body/collider handles at snapshot time. */
  entityBodies: Record<string, { body: number; collider: number; kinematic: boolean }>;
  terrainCollider: number | null;
  groundBody: number | null;
}

interface BodyEntry {
  entityId: string;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  kinematic: boolean;
}

function vec3(v: unknown, fallback: Vec3): Vec3 {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return {
      x: typeof o['x'] === 'number' ? o['x'] : fallback.x,
      y: typeof o['y'] === 'number' ? o['y'] : fallback.y,
      z: typeof o['z'] === 'number' ? o['z'] : fallback.z,
    };
  }
  return fallback;
}

export class PhysicsWorld {
  private world: RAPIER.World | null = null;
  private bodies = new Map<string, BodyEntry>();
  private eventQueue: RAPIER.EventQueue | null = null;
  private accumulator = 0;
  readonly fixedDt = 1 / 60;
  collisions: CollisionEvent[] = [];

  async init(gravity: Vec3 = { x: 0, y: -9.81, z: 0 }): Promise<void> {
    await RAPIER.init();
    this.world = new RAPIER.World(gravity);
    this.eventQueue = new RAPIER.EventQueue(true);
  }

  /** Build bodies for all entities with Collider (Rigidbody optional -> static). */
  buildFromScene(scene: SceneData): void {
    if (!this.world) throw new Error('PhysicsWorld not initialized');
    if (scene.terrain?.grid) this.addHeightfield(scene.terrain.grid);
    for (const entity of Object.values(scene.entities)) {
      if (entity.components['Collider']) this.addEntity(entity);
      if (entity.components['Bridge']) this.addBridgeDeck(entity);
    }
  }

  /** Static deck collider for a bridge (M3): walkable box along the span. */
  addBridgeDeck(entity: EntityData): void {
    if (!this.world) throw new Error('PhysicsWorld not initialized');
    const bridge = entity.components['Bridge']!;
    const from = bridge['from'] as { x: number; z: number };
    const to = bridge['to'] as { x: number; z: number };
    const deck = bridge['deckHeight'] as number;
    const width = bridge['width'] as number;
    const len = Math.hypot(to.x - from.x, to.z - from.z);
    const angle = Math.atan2(to.x - from.x, to.z - from.z);
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation((from.x + to.x) / 2, deck - 0.2, (from.z + to.z) / 2),
    );
    const q = { x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) };
    body.setRotation(q, false);
    const collider = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(width / 2, 0.2, len / 2).setFriction(0.9),
      body,
    );
    this.bodies.set(entity.id, { entityId: entity.id, body, collider, kinematic: false });
  }

  private terrainCollider: RAPIER.Collider | null = null;

  /**
   * Add (or replace) a static heightfield collider from a terrain grid (M1).
   * Rapier heightfields are centered at the body origin and span
   * [-0.5, 0.5] * scale; heights are column-major (index = col * nrows + row,
   * col -> x, row -> z). We center the body on the grid and scale so vertex
   * spacing equals cellSize; height values are absolute meters.
   */
  addHeightfield(grid: TerrainGrid): void {
    if (!this.world) throw new Error('PhysicsWorld not initialized');
    if (this.terrainCollider) {
      this.world.removeCollider(this.terrainCollider, false);
      this.terrainCollider = null;
    }
    const nrows = grid.depth;
    const ncols = grid.width;
    const rowMajor = gridToArray(grid);
    const colMajor = new Float32Array(nrows * ncols);
    for (let z = 0; z < nrows; z++) {
      for (let x = 0; x < ncols; x++) colMajor[x * nrows + z] = rowMajor[z * ncols + x]!;
    }
    const scale = {
      x: (ncols - 1) * grid.cellSize,
      y: 1,
      z: (nrows - 1) * grid.cellSize,
    };
    const desc = RAPIER.ColliderDesc.heightfield(nrows - 1, ncols - 1, colMajor, scale);
    const centerX = grid.originX + ((ncols - 1) * grid.cellSize) / 2;
    const centerZ = grid.originZ + ((nrows - 1) * grid.cellSize) / 2;
    desc.setTranslation(centerX, 0, centerZ);
    desc.setFriction(0.9);
    this.terrainCollider = this.world.createCollider(desc);
  }

  hasTerrain(): boolean { return this.terrainCollider !== null; }

  addEntity(entity: EntityData): void {
    if (!this.world) throw new Error('PhysicsWorld not initialized');
    const collider = entity.components['Collider'];
    if (!collider) return;
    const rb = entity.components['Rigidbody'];
    const t = entity.components['Transform'];
    const pos = vec3(t?.['position'], { x: 0, y: 0, z: 0 });
    const rot = vec3(t?.['rotation'], { x: 0, y: 0, z: 0 });
    const scale = vec3(t?.['scale'], { x: 1, y: 1, z: 1 });
    const size = vec3(collider['size'], { x: 1, y: 1, z: 1 });
    // Corrupt-scene hardening (M32 TD-014): non-finite collider sizes
    // (NaN/Infinity from a hand-edited scene) must not reach Rapier —
    // a NaN cuboid silently never collides. Fall back to unit size.
    if (!Number.isFinite(size.x) || size.x <= 0) size.x = 1;
    if (!Number.isFinite(size.y) || size.y <= 0) size.y = 1;
    if (!Number.isFinite(size.z) || size.z <= 0) size.z = 1;
    const shape = typeof collider['shape'] === 'string' ? collider['shape'] : 'box';
    const kinematic = rb?.['kinematic'] === true;
    const mass = typeof rb?.['mass'] === 'number' ? rb['mass'] : 1;

    const quat = eulerToQuat(rot);
    let desc: RAPIER.RigidBodyDesc;
    if (!rb) desc = RAPIER.RigidBodyDesc.fixed();
    else if (kinematic) desc = RAPIER.RigidBodyDesc.kinematicPositionBased();
    else desc = RAPIER.RigidBodyDesc.dynamic();
    desc.setTranslation(pos.x, pos.y, pos.z).setRotation(quat);
    const body = this.world.createRigidBody(desc);

    let shapeDesc: RAPIER.ColliderDesc;
    if (shape === 'sphere') {
      shapeDesc = RAPIER.ColliderDesc.ball((size.x * scale.x) / 2);
    } else if (shape === 'capsule') {
      shapeDesc = RAPIER.ColliderDesc.capsule((size.y * scale.y) / 4, (size.x * scale.x) / 2);
    } else {
      shapeDesc = RAPIER.ColliderDesc.cuboid((size.x * scale.x) / 2, (size.y * scale.y) / 2, (size.z * scale.z) / 2);
    }
    if (collider['isTrigger'] === true) shapeDesc.setSensor(true);
    const offset = vec3(collider['offset'], { x: 0, y: 0, z: 0 });
    if (offset.x !== 0 || offset.y !== 0 || offset.z !== 0) {
      shapeDesc.setTranslation(offset.x * scale.x, offset.y * scale.y, offset.z * scale.z);
    }
    shapeDesc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    if (rb && !kinematic) shapeDesc.setMass(mass);
    const col = this.world.createCollider(shapeDesc, body);
    this.bodies.set(entity.id, { entityId: entity.id, body, collider: col, kinematic });
  }

  hasBody(entityId: string): boolean { return this.bodies.has(entityId); }

  /** Apply an impulse to a dynamic body. Returns false when no dynamic body exists. */
  applyImpulse(entityId: string, impulse: Vec3): boolean {
    const entry = this.bodies.get(entityId);
    if (!entry || entry.kinematic) return false;
    entry.body.applyImpulse({ x: impulse.x, y: impulse.y, z: impulse.z }, true);
    return true;
  }

  removeEntity(entityId: string): void {
    const entry = this.bodies.get(entityId);
    if (!entry || !this.world) return;
    this.world.removeRigidBody(entry.body);
    this.bodies.delete(entityId);
  }

  /**
   * Raw Rapier world access (G5 vehicle controller). Minimal
   * accessor: RaycastVehicle creates its chassis/controller here.
   * Scene-entity physics keeps using the entity API above.
   */
  get rapierWorld(): RAPIER.World {
    if (!this.world) throw new Error('PhysicsWorld not initialized');
    return this.world;
  }

  /**
   * Exactly one fixed step (1/60), no accumulator. Vehicle mode
   * interleaves controller updates with single steps, so the
   * accumulator in step(frameDt) cannot be used there; existing
   * callers keep step(frameDt) unchanged.
   */
  stepFixed(): void {
    if (!this.world || !this.eventQueue) throw new Error('PhysicsWorld not initialized');
    this.world.timestep = this.fixedDt;
    this.world.step(this.eventQueue);
    this.drainEvents();
  }

  private groundBody: RAPIER.RigidBody | null = null;

  /**
   * Static ground plane with its top surface at y (G5 vehicle
   * tests / scenes without a ground entity). Scene-driven ground
   * should use Collider entities via buildFromScene; this is a
   * convenience for the same fixed-cuboid path, not a second
   * ground system. Re-calling replaces the previous plane.
   */
  addGroundPlane(y = 0, friction = 1.0, halfExtent = 500): void {
    if (!this.world) throw new Error('PhysicsWorld not initialized');
    if (this.groundBody) {
      this.world.removeRigidBody(this.groundBody);
      this.groundBody = null;
    }
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, y - 0.5, 0),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(halfExtent, 0.5, halfExtent).setFriction(friction),
      body,
    );
    this.groundBody = body;
  }

  /** Advance by frame dt using fixed-step accumulation. Returns steps run. */
  step(frameDt: number): number {
    if (!this.world || !this.eventQueue) throw new Error('PhysicsWorld not initialized');
    this.accumulator += Math.min(frameDt, 0.25);
    let steps = 0;
    while (this.accumulator >= this.fixedDt) {
      this.world.timestep = this.fixedDt;
      this.world.step(this.eventQueue);
      this.accumulator -= this.fixedDt;
      steps++;
    }
    this.drainEvents();
    return steps;
  }

  private drainEvents(): void {
    if (!this.eventQueue) return;
    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      const a = this.entityForCollider(h1);
      const b = this.entityForCollider(h2);
      if (a && b) this.collisions.push({ a, b, started });
    });
  }

  private entityForCollider(handle: number): string | null {
    for (const entry of this.bodies.values()) {
      if (entry.collider.handle === handle) return entry.entityId;
    }
    return null;
  }

  getTransform(entityId: string): { position: Vec3; rotation: Vec3 } | null {
    const entry = this.bodies.get(entityId);
    if (!entry) return null;
    const p = entry.body.translation();
    const q = entry.body.rotation();
    return { position: { x: p.x, y: p.y, z: p.z }, rotation: quatToEuler(q) };
  }

  /** Write physics transforms back into a SceneData copy (runtime state). */
  syncToScene(scene: SceneData): void {
    for (const [id, entry] of this.bodies) {
      const entity = scene.entities[id];
      if (!entity || entry.kinematic || !entity.components['Rigidbody']) continue;
      const p = entry.body.translation();
      const q = entry.body.rotation();
      const t = (entity.components['Transform'] ??= {});
      t['position'] = { x: p.x, y: p.y, z: p.z };
      t['rotation'] = quatToEuler(q);
    }
  }

  /** Move a kinematic body (character controller base). */
  moveKinematic(entityId: string, delta: Vec3): void {
    const entry = this.bodies.get(entityId);
    if (!entry) return;
    const p = entry.body.translation();
    entry.body.setNextKinematicTranslation({ x: p.x + delta.x, y: p.y + delta.y, z: p.z + delta.z });
  }

  private characterController: RAPIER.KinematicCharacterController | null = null;

  /**
   * Exact capsule sweep for character movement (M32 TD-016): Rapier's
   * KinematicCharacterController computes the collision-free portion
   * of `desired` with sliding and autostep. The previous ray-fan
   * approximation false-blocked at convex corners (offset rays clip
   * faces the true capsule clears), wedging the character.
   */
  computeCharacterMovement(entityId: string, desired: Vec3): Vec3 {
    const entry = this.bodies.get(entityId);
    if (!entry || !this.world) return desired;
    if (!this.characterController) {
      this.characterController = this.world.createCharacterController(0.01);
      this.characterController.setSlideEnabled(true);
      this.characterController.enableAutostep(0.55, 0.2, true);
      this.characterController.setMaxSlopeClimbAngle(50 * Math.PI / 180);
    }
    this.characterController.computeColliderMovement(entry.collider, desired);
    const m = this.characterController.computedMovement();
    return { x: m.x, y: m.y, z: m.z };
  }

  raycast(origin: Vec3, direction: Vec3, maxDistance: number, excludeEntityId?: string): { entityId: string; distance: number; point: Vec3 } | null {
    const hit = this.raycastWithNormal(origin, direction, maxDistance, excludeEntityId);
    if (!hit) return null;
    return { entityId: hit.entityId, distance: hit.distance, point: hit.point };
  }

  raycastWithNormal(origin: Vec3, direction: Vec3, maxDistance: number, excludeEntityId?: string): { entityId: string; distance: number; point: Vec3; normal: Vec3 } | null {
    if (!this.world) return null;
    const ray = new RAPIER.Ray(origin, direction);
    const exclude = excludeEntityId ? this.bodies.get(excludeEntityId)?.collider : undefined;
    const hit = this.world.castRayAndGetNormal(ray, maxDistance, true, undefined, undefined, exclude);
    if (!hit) return null;
    let entityId = this.entityForCollider(hit.collider.handle);
    if (!entityId && this.terrainCollider && hit.collider.handle === this.terrainCollider.handle) {
      entityId = 'terrain';
    }
    if (!entityId) return null;
    const point = ray.pointAt(hit.timeOfImpact);
    return {
      entityId, distance: hit.timeOfImpact,
      point: { x: point.x, y: point.y, z: point.z },
      normal: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z },
    };
  }

  bodyCount(): number {
    return this.bodies.size;
  }

  /** Capture the full physics state (see PhysicsSnapshotData). */
  takePhysicsSnapshot(): PhysicsSnapshotData {
    if (!this.world) throw new Error('PhysicsWorld not initialized');
    const entityBodies: PhysicsSnapshotData['entityBodies'] = {};
    for (const [entityId, entry] of this.bodies) {
      entityBodies[entityId] = {
        body: entry.body.handle,
        collider: entry.collider.handle,
        kinematic: entry.kinematic,
      };
    }
    return {
      data: this.world.takeSnapshot(),
      entityBodies,
      terrainCollider: this.terrainCollider?.handle ?? null,
      groundBody: this.groundBody?.handle ?? null,
    };
  }

  /**
   * Replace this world's physics state with a snapshot's.
   * All-or-nothing: the snapshot is deserialized and every
   * recorded handle is verified to resolve BEFORE the live world
   * is freed; any defect throws with the live world untouched.
   * Works on an uninitialized instance (RAPIER.init is awaited).
   * The character controller (lazily recreated, config-only) and
   * the step accumulator reset; collision events are drained per
   * step and start empty.
   */
  async restorePhysicsSnapshot(snap: PhysicsSnapshotData): Promise<void> {
    await RAPIER.init();
    let restored: RAPIER.World;
    try {
      restored = RAPIER.World.restoreSnapshot(snap.data);
    } catch (err) {
      throw new Error(`physics snapshot deserialization failed: ${(err as Error).message}`);
    }
    try {
      // Rapier's restoreSnapshot on corrupt bytes may return a
      // structurally broken world instead of throwing; treat any
      // failure below as a snapshot defect, never a raw TypeError.
      if (!restored.bodies || !restored.colliders) {
        throw new Error('physics snapshot deserialization produced an incomplete world');
      }
      const bodies = new Map<string, BodyEntry>();
      for (const [entityId, h] of Object.entries(snap.entityBodies)) {
        const body = restored.getRigidBody(h.body);
        const collider = restored.getCollider(h.collider);
        if (!body || !collider) {
          throw new Error(`physics snapshot: entity '${entityId}' body/collider handle unresolved`);
        }
        bodies.set(entityId, { entityId, body, collider, kinematic: h.kinematic });
      }
      let terrainCollider: RAPIER.Collider | null = null;
      if (snap.terrainCollider !== null) {
        terrainCollider = restored.getCollider(snap.terrainCollider);
        if (!terrainCollider) throw new Error('physics snapshot: terrain collider handle unresolved');
      }
      let groundBody: RAPIER.RigidBody | null = null;
      if (snap.groundBody !== null) {
        groundBody = restored.getRigidBody(snap.groundBody);
        if (!groundBody) throw new Error('physics snapshot: ground body handle unresolved');
      }
      // Every check passed: swap.
      this.world?.free();
      this.world = restored;
      this.eventQueue = new RAPIER.EventQueue(true);
      this.bodies = bodies;
      this.terrainCollider = terrainCollider;
      this.groundBody = groundBody;
      this.characterController = null;
      this.accumulator = 0;
      this.collisions = [];
    } catch (err) {
      try { restored.free(); } catch { /* broken world: nothing to free */ }
      if (err instanceof Error && err.message.startsWith('physics snapshot')) throw err;
      throw new Error(`physics snapshot restore failed: ${(err as Error).message}`);
    }
  }

  dispose(): void {
    this.world?.free();
    this.world = null;
    this.bodies.clear();
  }
}

function eulerToQuat(e: Vec3): { x: number; y: number; z: number; w: number } {
  const d = Math.PI / 180;
  const cx = Math.cos((e.x * d) / 2), sx = Math.sin((e.x * d) / 2);
  const cy = Math.cos((e.y * d) / 2), sy = Math.sin((e.y * d) / 2);
  const cz = Math.cos((e.z * d) / 2), sz = Math.sin((e.z * d) / 2);
  return {
    x: sx * cy * cz + cx * sy * sz,
    y: cx * sy * cz - sx * cy * sz,
    z: cx * cy * sz + sx * sy * cz,
    w: cx * cy * cz - sx * sy * sz,
  };
}

/** Quaternion to euler degrees (shared with the racing render sync). */
export function quatToEuler(q: { x: number; y: number; z: number; w: number }): Vec3 {
  const r = 180 / Math.PI;
  const sinr = 2 * (q.w * q.x + q.y * q.z);
  const cosr = 1 - 2 * (q.x * q.x + q.y * q.y);
  const x = Math.atan2(sinr, cosr) * r;
  const sinp = 2 * (q.w * q.y - q.z * q.x);
  const y = (Math.abs(sinp) >= 1 ? Math.sign(sinp) * 90 : Math.asin(sinp) * r);
  const siny = 2 * (q.w * q.z + q.x * q.y);
  const cosy = 1 - 2 * (q.y * q.y + q.z * q.z);
  const z = Math.atan2(siny, cosy) * r;
  return { x, y, z };
}
