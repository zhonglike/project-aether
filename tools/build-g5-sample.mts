// G5 racing sample builder (2.3.0 U3): "Harbor Loop 港湾环道" —
// a rounded-rectangle harbor circuit (8 checkpoints, 3 laps,
// player + 3 AI, two vehicle tunings); "Dune Sprint 沙丘冲刺" —
// the reuse dataset (S-bend + hairpin polygon circuit, 10
// checkpoints, 2 laps, player + 2 AI, off-road tunings, zero
// shared track/vehicle ids). All geometry is original procedural
// primitives (built-in box/cylinder/cone/sphere/rock meshes with
// scene-defined solid materials) — no external assets; the
// procedural provenance is recorded in settings.racingSample.
// Racing state is authored through real M0 commands
// (racing.setDatabase validates the database + entries).
//
// Track geometry convention (U2 session contract): ground, walls
// and props are static Collider entities; checkpoints come from
// the database track def (checkpoint 0 = start/finish); racer
// entry entities carry the procedural car visuals as children
// (local +Z forward, matching the physics vehicle convention).
//
//   ./node_modules/.bin/tsx tools/build-g5-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  serializeScene, validateSceneData,
  type EntityData, type RacingDatabase, type SceneData, type VehicleTuning,
} from '../packages/engine-core/src/index.js';

// ---- scene helpers -------------------------------------------------------------

type Vec3 = { x: number; y: number; z: number };

function ent(id: string, name: string, components: EntityData['components'], parentId: string | null = null): EntityData {
  return { id, name, parentId, tags: [], components };
}

function tf(position: Vec3, rotYDeg = 0, scale: Vec3 = { x: 1, y: 1, z: 1 }): Record<string, unknown> {
  return { position, rotation: { x: 0, y: rotYDeg, z: 0 }, scale };
}

function mesh(primitive: string, material: string): Record<string, unknown> {
  return { mesh: { assetId: '' }, primitive, material, castShadow: true, receiveShadow: true };
}

/** Box with matching visual scale + unit collider (physics multiplies size*scale). */
function solidBox(id: string, name: string, position: Vec3, size: Vec3, material: string, rotYDeg = 0, collider = true): EntityData {
  return ent(id, name, {
    Transform: tf(position, rotYDeg, size),
    MeshRenderer: mesh('box', material),
    ...(collider ? { Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false } } : {}),
  });
}

function yawDeg(dx: number, dz: number): number {
  return (Math.atan2(dx, dz) * 180) / Math.PI;
}

interface Pt { x: number; z: number }

function subdivide(points: Pt[], maxLen: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const k = Math.max(1, Math.ceil(len / maxLen));
    for (let j = 0; j < k; j++) out.push({ x: a.x + ((b.x - a.x) * j) / k, z: a.z + ((b.z - a.z) * j) / k });
  }
  return out;
}

/** Road ribbon + inner/outer walls along a closed centerline.
 *  Walls follow mitered offset polylines: each centerline vertex
 *  maps to an offset point along the angle bisector (miter length
 *  clamped), and wall boxes connect consecutive offset points.
 *  Per-segment offset boxes would leave wedge gaps on outer
 *  corners and corridor-blocking stubs on inner corners at sharp
 *  vertices; the mitered polyline has neither. */
function buildRoadAndWalls(scene: SceneData, centerline: Pt[], halfWidth: number, prefix: string, roadMat: string, wallMat: string): void {
  const n = centerline.length;
  const off = halfWidth + 0.5;
  const offsetPoints = (side: number): Pt[] => centerline.map((p, i) => {
    const prev = centerline[(i - 1 + n) % n]!;
    const next = centerline[(i + 1) % n]!;
    const d1 = { x: p.x - prev.x, z: p.z - prev.z };
    const d2 = { x: next.x - p.x, z: next.z - p.z };
    const l1 = Math.hypot(d1.x, d1.z) || 1;
    const l2 = Math.hypot(d2.x, d2.z) || 1;
    const p1 = { x: -d1.z / l1, z: d1.x / l1 };
    const p2 = { x: -d2.z / l2, z: d2.x / l2 };
    let bx = p1.x + p2.x;
    let bz = p1.z + p2.z;
    const bl = Math.hypot(bx, bz);
    if (bl < 1e-6) { bx = p1.x; bz = p1.z; } else { bx /= bl; bz /= bl; }
    const cosHalf = Math.max(0.45, bx * p1.x + bz * p1.z);
    const miter = Math.min(off / cosHalf, off * 2.2);
    return { x: p.x + bx * side * miter, z: p.z + bz * side * miter };
  });
  for (let i = 0; i < n; i++) {
    const a = centerline[i]!;
    const b = centerline[(i + 1) % n]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.01) continue;
    scene.entities[`${prefix}-road-${i}`] = solidBox(
      `${prefix}-road-${i}`, 'Road', { x: (a.x + b.x) / 2, y: 0.02, z: (a.z + b.z) / 2 },
      { x: halfWidth * 2, y: 0.04, z: len + 0.6 }, roadMat, yawDeg(dx, dz), false,
    );
  }
  for (const side of [-1, 1]) {
    const pts = offsetPoints(side);
    for (let i = 0; i < n; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % n]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const id = `${prefix}-wall-${side < 0 ? 'in' : 'out'}-${i}`;
      scene.entities[id] = solidBox(
        id, 'Track Wall', { x: (a.x + b.x) / 2, y: 0.55, z: (a.z + b.z) / 2 },
        { x: 1, y: 1.1, z: len + 0.7 }, wallMat, yawDeg(dx, dz), true,
      );
    }
  }
}

function buildCheckpointMarkers(scene: SceneData, db: RacingDatabase, trackId: string, prefix: string, pillarMat: string, archMat: string): void {
  const track = db.tracks.find((t) => t.id === trackId)!;
  track.checkpoints.forEach((cp, i) => {
    const next = track.checkpoints[(i + 1) % track.checkpoints.length]!;
    const dx = next.position.x - cp.position.x;
    const dz = next.position.z - cp.position.z;
    const len = Math.hypot(dx, dz) || 1;
    const px = -dz / len;
    const pz = dx / len;
    for (const side of [-1, 1]) {
      const id = `${prefix}-cp${i}-pillar-${side < 0 ? 'l' : 'r'}`;
      scene.entities[id] = solidBox(
        id, `Checkpoint ${i} marker`,
        { x: cp.position.x + px * side * 8.6, y: 1.5, z: cp.position.z + pz * side * 8.6 },
        { x: 0.6, y: 3, z: 0.6 }, pillarMat, 0, false,
      );
    }
    if (i === 0) {
      // Start/finish arch: two tall pillars + cross beam.
      for (const side of [-1, 1]) {
        const id = `${prefix}-arch-pillar-${side < 0 ? 'l' : 'r'}`;
        scene.entities[id] = solidBox(
          id, 'Start arch pillar',
          { x: cp.position.x + px * side * 8.6, y: 2.4, z: cp.position.z + pz * side * 8.6 },
          { x: 0.8, y: 4.8, z: 0.8 }, archMat, 0, false,
        );
      }
      scene.entities[`${prefix}-arch-beam`] = solidBox(
        `${prefix}-arch-beam`, 'Start arch beam',
        { x: cp.position.x, y: 5, z: cp.position.z },
        { x: 18, y: 0.7, z: 0.7 }, archMat, yawDeg(px, pz), false,
      );
    }
  });
}

/** Procedural low-poly car visual as children of the entry entity (+Z forward). */
function buildCarVisual(scene: SceneData, entryId: string, bodyMat: string, accentMat: string): void {
  const part = (suffix: string, name: string, position: Vec3, scale: Vec3, material: string, primitive = 'box', rot?: Vec3) => {
    const id = `${entryId}-${suffix}`;
    scene.entities[id] = ent(id, name, {
      Transform: { position, rotation: rot ?? { x: 0, y: 0, z: 0 }, scale },
      MeshRenderer: mesh(primitive, material),
    }, entryId);
  };
  part('body', 'Car body', { x: 0, y: -0.05, z: 0 }, { x: 1.8, y: 0.45, z: 3.4 }, bodyMat);
  part('nose', 'Car nose', { x: 0, y: -0.12, z: 1.85 }, { x: 1.6, y: 0.28, z: 0.7 }, bodyMat);
  part('cabin', 'Car cabin', { x: 0, y: 0.32, z: -0.25 }, { x: 1.5, y: 0.4, z: 1.6 }, accentMat);
  part('spoiler', 'Car spoiler', { x: 0, y: 0.38, z: -1.75 }, { x: 1.7, y: 0.08, z: 0.4 }, accentMat);
  const wheelRot = { x: 0, y: 0, z: 90 };
  part('wheel-fl', 'Wheel FL', { x: -0.85, y: -0.32, z: 1.3 }, { x: 0.7, y: 0.3, z: 0.7 }, 'tire', 'cylinder', wheelRot);
  part('wheel-fr', 'Wheel FR', { x: 0.85, y: -0.32, z: 1.3 }, { x: 0.7, y: 0.3, z: 0.7 }, 'tire', 'cylinder', wheelRot);
  part('wheel-rl', 'Wheel RL', { x: -0.85, y: -0.32, z: -1.3 }, { x: 0.7, y: 0.3, z: 0.7 }, 'tire', 'cylinder', wheelRot);
  part('wheel-rr', 'Wheel RR', { x: 0.85, y: -0.32, z: -1.3 }, { x: 0.7, y: 0.3, z: 0.7 }, 'tire', 'cylinder', wheelRot);
}

function racerEntry(scene: SceneData, racerId: string, displayName: string, vehicleId: string, isAi: boolean, bodyMat: string, accentMat: string, spawn: Pt): void {
  const id = `entry-${racerId}`;
  scene.entities[id] = ent(id, displayName, {
    Transform: tf({ x: spawn.x, y: 0.6, z: spawn.z }),
    RacingEntry: { racerId, vehicleId, isAi, displayName },
  });
  buildCarVisual(scene, id, bodyMat, accentMat);
}

async function authorRacing(scene: SceneData, db: RacingDatabase): Promise<SceneData> {
  const persistence = new MemoryPersistence(structuredClone(scene));
  const ex = new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(), persistence,
    initialGrants: { owner: ['scene.edit'] },
  });
  let n = 0;
  const sub = async (type: string, params: Record<string, unknown>) => {
    const r = await ex.submit({ commandId: `sample-${++n}`, actor: 'owner', baseRevision: ex.currentRevision, type, params });
    if (r.status !== 'committed') throw new Error(`sample author ${type} rejected: ${r.status === 'rejected' ? r.message : r.status}`);
  };
  await sub('racing.setDatabase', { database: db });
  const out = ex.getState();
  validateSceneData(structuredClone(out));
  return out;
}

function baseSettings(title: string, materials: Record<string, { name: string; color: string; metalness: number; roughness: number }>): Record<string, unknown> {
  // Emit full MaterialDef shape (renderer material-def.ts reads
  // baseColor/emissive/emissiveIntensity/opacity; a bare `color`
  // field renders white).
  const defs: Record<string, unknown> = {};
  for (const [id, m] of Object.entries(materials)) {
    defs[id] = {
      name: m.name, baseColor: m.color, metalness: m.metalness, roughness: m.roughness,
      emissive: '#000000', emissiveIntensity: 0, opacity: 1,
    };
  }
  return {
    autoBot: 'racing',
    materials: defs,
    racingSample: {
      procedural: true,
      generator: 'tools/build-g5-sample.mts',
      title,
      note: 'All geometry is original procedural primitives (built-in meshes + scene solid materials); no external assets.',
    },
  };
}

const BASE_TUNING: VehicleTuning = {
  mass: 1200, engineForce: 2600, brakeForce: 6000, reverseForce: 2000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

// ---- Harbor Loop -----------------------------------------------------------------

export const HARBOR_DB: RacingDatabase = {
  tracks: [{
    id: 'harbor-loop', name: 'Harbor Loop 港湾环道', defaultLaps: 3,
    checkpoints: [
      { id: 'harbor-cp0', position: { x: 0, y: 0, z: -45 }, radius: 8, name: 'Start' },
      { id: 'harbor-cp1', position: { x: 72.7, y: 0, z: -37.7 }, radius: 8 },
      { id: 'harbor-cp2', position: { x: 80, y: 0, z: 0 }, radius: 8 },
      { id: 'harbor-cp3', position: { x: 72.7, y: 0, z: 37.7 }, radius: 8 },
      { id: 'harbor-cp4', position: { x: 0, y: 0, z: 45 }, radius: 8 },
      { id: 'harbor-cp5', position: { x: -72.7, y: 0, z: 37.7 }, radius: 8 },
      { id: 'harbor-cp6', position: { x: -80, y: 0, z: 0 }, radius: 8 },
      { id: 'harbor-cp7', position: { x: -72.7, y: 0, z: -37.7 }, radius: 8 },
    ],
  }],
  vehicles: [
    { id: 'harbor-balanced', name: 'Harbor Balanced 均衡型', tuning: { ...BASE_TUNING, engineForce: 3000, brakeForce: 6500 } },
    {
      id: 'harbor-speed', name: 'Harbor Speed 高速型',
      tuning: { ...BASE_TUNING, mass: 1150, engineForce: 3800, brakeForce: 7200, maxSteerAngleDeg: 30, suspensionStiffness: 38, frictionSlip: 1.15, centerOfMassY: -0.25 },
    },
  ],
  rules: { defaultLaps: 3, countdownSteps: 120, maxRacers: 8 },
};

function harborCenterline(): Pt[] {
  const pts: Pt[] = [];
  const straight = (ax: number, az: number, bx: number, bz: number) => {
    const len = Math.hypot(bx - ax, bz - az);
    const k = Math.max(1, Math.round(len / 6));
    for (let j = 0; j < k; j++) pts.push({ x: ax + ((bx - ax) * j) / k, z: az + ((bz - az) * j) / k });
  };
  const arc = (cx: number, cz: number, r: number, fromDeg: number, toDeg: number) => {
    const k = 8;
    for (let j = 0; j < k; j++) {
      const a = ((fromDeg + ((toDeg - fromDeg) * j) / k) * Math.PI) / 180;
      pts.push({ x: cx + r * Math.cos(a), z: cz + r * Math.sin(a) });
    }
  };
  straight(-55, -45, 55, -45);
  arc(55, -20, 25, -90, 0);
  straight(80, -20, 80, 20);
  arc(55, 20, 25, 0, 90);
  straight(55, 45, -55, 45);
  arc(-55, 20, 25, 90, 180);
  straight(-80, 20, -80, -20);
  arc(-55, -20, 25, 180, 270);
  return pts;
}

export async function buildHarborScene(): Promise<SceneData> {
  const scene = emptyScene('scene1', 'Harbor Loop 港湾环道 (G5 racing sample)');
  scene.settings = baseSettings('Harbor Loop', {
    asphalt: { name: 'asphalt', color: '#3a3f44', metalness: 0, roughness: 0.95 },
    ground: { name: 'ground', color: '#4a5d4f', metalness: 0, roughness: 1 },
    wall: { name: 'wall', color: '#c8ccd0', metalness: 0.1, roughness: 0.7 },
    water: { name: 'water', color: '#2a5a7a', metalness: 0.2, roughness: 0.35 },
    pillar: { name: 'pillar', color: '#e8b64c', metalness: 0, roughness: 0.5 },
    arch: { name: 'arch', color: '#d94f3d', metalness: 0.1, roughness: 0.5 },
    containerRed: { name: 'containerRed', color: '#a03d2d', metalness: 0.3, roughness: 0.7 },
    containerTeal: { name: 'containerTeal', color: '#2d7a7a', metalness: 0.3, roughness: 0.7 },
    containerGold: { name: 'containerGold', color: '#c9973d', metalness: 0.3, roughness: 0.7 },
    lighthouse: { name: 'lighthouse', color: '#e8e4da', metalness: 0, roughness: 0.8 },
    lighthouseRed: { name: 'lighthouseRed', color: '#c0392b', metalness: 0, roughness: 0.8 },
    tire: { name: 'tire', color: '#1c1c1e', metalness: 0, roughness: 0.95 },
    carRed: { name: 'carRed', color: '#c62f3b', metalness: 0.4, roughness: 0.35 },
    carBlue: { name: 'carBlue', color: '#2b5ea7', metalness: 0.4, roughness: 0.35 },
    carYellow: { name: 'carYellow', color: '#e0a81c', metalness: 0.4, roughness: 0.35 },
    carGreen: { name: 'carGreen', color: '#2e8b57', metalness: 0.4, roughness: 0.35 },
    cabin: { name: 'cabin', color: '#20262c', metalness: 0.2, roughness: 0.4 },
  });
  scene.entities['water'] = solidBox('water', 'Harbor water', { x: 0, y: -0.9, z: 0 }, { x: 460, y: 0.5, z: 380 }, 'water', 0, false);
  scene.entities['ground'] = solidBox('ground', 'Ground', { x: 0, y: -0.5, z: 0 }, { x: 240, y: 1, z: 190 }, 'ground');
  scene.entities['sun'] = ent('sun', 'Sun', {
    Transform: tf({ x: 40, y: 60, z: -30 }),
    Light: { kind: 'directional', color: '#fff2dd', intensity: 1.6 },
  });
  buildRoadAndWalls(scene, harborCenterline(), 7.5, 'harbor', 'asphalt', 'wall');
  buildCheckpointMarkers(scene, HARBOR_DB, 'harbor-loop', 'harbor', 'pillar', 'arch');
  // Decorations: container stacks (infield + outside), lighthouse, crane silhouette.
  const containers: [number, number, number, string][] = [
    [-30, 0, 10, 'containerRed'], [-30, 2.6, 10, 'containerTeal'], [-22, 0, 10, 'containerGold'],
    [28, 0, -12, 'containerTeal'], [28, 2.6, -12, 'containerRed'], [36, 0, -12, 'containerGold'],
    [-95, 0, 30, 'containerGold'], [95, 0, -30, 'containerRed'], [0, 0, 62, 'containerTeal'],
    [-40, 0, -62, 'containerRed'], [50, 0, 62, 'containerGold'],
  ];
  containers.forEach(([x, y, z, mat], i) => {
    scene.entities[`harbor-container-${i}`] = solidBox(
      `harbor-container-${i}`, 'Container', { x, y: y + 1.3, z }, { x: 6, y: 2.6, z: 2.4 }, mat, (i * 37) % 180,
    );
  });
  scene.entities['harbor-lighthouse'] = ent('harbor-lighthouse', 'Lighthouse', {
    Transform: tf({ x: 0, y: 5, z: 0 }, 0, { x: 3.2, y: 10, z: 3.2 }),
    MeshRenderer: mesh('cylinder', 'lighthouse'),
    Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
  });
  scene.entities['harbor-lighthouse-band'] = ent('harbor-lighthouse-band', 'Lighthouse band', {
    Transform: tf({ x: 0, y: 7.5, z: 0 }, 0, { x: 3.3, y: 1.6, z: 3.3 }),
    MeshRenderer: mesh('cylinder', 'lighthouseRed'),
  });
  scene.entities['harbor-lighthouse-top'] = ent('harbor-lighthouse-top', 'Lighthouse top', {
    Transform: tf({ x: 0, y: 11, z: 0 }, 0, { x: 2.4, y: 2, z: 2.4 }),
    MeshRenderer: mesh('cone', 'lighthouseRed'),
  });
  scene.entities['harbor-crane-leg-l'] = solidBox('harbor-crane-leg-l', 'Crane leg', { x: 98, y: 6, z: 18 }, { x: 1, y: 12, z: 1 }, 'containerGold');
  scene.entities['harbor-crane-leg-r'] = solidBox('harbor-crane-leg-r', 'Crane leg', { x: 98, y: 6, z: 30 }, { x: 1, y: 12, z: 1 }, 'containerGold');
  scene.entities['harbor-crane-beam'] = solidBox('harbor-crane-beam', 'Crane beam', { x: 98, y: 12.5, z: 24 }, { x: 1, y: 1, z: 16 }, 'containerGold');
  racerEntry(scene, 'you', 'You', 'harbor-balanced', false, 'carRed', 'cabin', { x: 0, z: -45 });
  racerEntry(scene, 'ai-vex', 'Vex', 'harbor-speed', true, 'carBlue', 'cabin', { x: -3, z: -45 });
  racerEntry(scene, 'ai-mira', 'Mira', 'harbor-balanced', true, 'carYellow', 'cabin', { x: 3, z: -45 });
  racerEntry(scene, 'ai-koda', 'Koda', 'harbor-speed', true, 'carGreen', 'cabin', { x: 0, z: -50 });
  return authorRacing(scene, HARBOR_DB);
}

// ---- Dune Sprint (reuse dataset) ---------------------------------------------------

export const DUNE_DB: RacingDatabase = {
  tracks: [{
    id: 'dune-sprint', name: 'Dune Sprint 沙丘冲刺', defaultLaps: 2,
    checkpoints: [
      { id: 'dune-cp0', position: { x: -65, y: 0, z: -55 }, radius: 8, name: 'Start' },
      { id: 'dune-cp1', position: { x: -5, y: 0, z: -55 }, radius: 8 },
      { id: 'dune-cp2', position: { x: 20, y: 0, z: -40 }, radius: 8 },
      { id: 'dune-cp3', position: { x: 42, y: 0, z: -22 }, radius: 8 },
      { id: 'dune-cp4', position: { x: 34, y: 0, z: 0 }, radius: 8 },
      { id: 'dune-cp5', position: { x: 55, y: 0, z: 18 }, radius: 8 },
      { id: 'dune-cp6', position: { x: 80, y: 0, z: 30 }, radius: 8 },
      { id: 'dune-cp7', position: { x: 88, y: 0, z: 48 }, radius: 7 },
      { id: 'dune-cp8', position: { x: 66, y: 0, z: 58 }, radius: 8 },
      { id: 'dune-cp9', position: { x: -55, y: 0, z: 58 }, radius: 8 },
    ],
  }],
  vehicles: [
    {
      id: 'dune-offroad', name: 'Dune Off-Road 越野型',
      tuning: { ...BASE_TUNING, mass: 1250, engineForce: 3300, maxSteerAngleDeg: 38, suspensionStiffness: 16, suspensionDampingRelaxation: 1.8, suspensionDampingCompression: 3.2, suspensionRestLength: 0.45, wheelRadius: 0.42, frictionSlip: 1.8, centerOfMassY: -0.3 },
    },
    {
      id: 'dune-buggy', name: 'Dune Buggy 沙丘车',
      tuning: { ...BASE_TUNING, mass: 950, engineForce: 2900, brakeForce: 5500, maxSteerAngleDeg: 40, suspensionStiffness: 14, suspensionDampingRelaxation: 1.6, suspensionDampingCompression: 2.8, suspensionRestLength: 0.5, wheelRadius: 0.45, wheelBase: 2.5, trackWidth: 1.7, frictionSlip: 1.6, centerOfMassY: -0.28 },
    },
  ],
  rules: { defaultLaps: 2, countdownSteps: 90, maxRacers: 8 },
};

export async function buildDuneScene(): Promise<SceneData> {
  const scene = emptyScene('scene1', 'Dune Sprint 沙丘冲刺 (G5 reuse dataset)');
  scene.settings = baseSettings('Dune Sprint', {
    sandRoad: { name: 'sandRoad', color: '#b98d54', metalness: 0, roughness: 1 },
    sand: { name: 'sand', color: '#d9b878', metalness: 0, roughness: 1 },
    duneWall: { name: 'duneWall', color: '#8a6a42', metalness: 0, roughness: 0.95 },
    wood: { name: 'wood', color: '#7a5230', metalness: 0, roughness: 0.9 },
    rockMat: { name: 'rockMat', color: '#9a8a7a', metalness: 0, roughness: 1 },
    cactus: { name: 'cactus', color: '#3d7a3d', metalness: 0, roughness: 0.9 },
    tire: { name: 'tire', color: '#1c1c1e', metalness: 0, roughness: 0.95 },
    carOrange: { name: 'carOrange', color: '#d96c2c', metalness: 0.3, roughness: 0.5 },
    carPurple: { name: 'carPurple', color: '#6c3fa0', metalness: 0.3, roughness: 0.5 },
    carTeal: { name: 'carTeal', color: '#1f8a8a', metalness: 0.3, roughness: 0.5 },
    cabin: { name: 'cabin', color: '#20262c', metalness: 0.2, roughness: 0.4 },
  });
  scene.entities['ground'] = solidBox('ground', 'Sand ground', { x: 0, y: -0.5, z: 0 }, { x: 280, y: 1, z: 230 }, 'sand');
  scene.entities['sun'] = ent('sun', 'Sun', {
    Transform: tf({ x: -50, y: 70, z: 20 }),
    Light: { kind: 'directional', color: '#ffe8c0', intensity: 1.8 },
  });
  const polygon = DUNE_DB.tracks[0]!.checkpoints.map((c) => ({ x: c.position.x, z: c.position.z }));
  buildRoadAndWalls(scene, subdivide(polygon, 7), 7.5, 'dune', 'sandRoad', 'duneWall');
  buildCheckpointMarkers(scene, DUNE_DB, 'dune-sprint', 'dune', 'wood', 'wood');
  // Decorations: dune mounds + rocks + cacti outside the corridor.
  const mounds: [number, number, number][] = [
    [-20, -20, 14], [10, 30, 18], [-40, 20, 12], [60, -35, 16], [-90, -10, 20], [100, 60, 15], [-10, -85, 22], [40, 80, 18],
  ];
  mounds.forEach(([x, z, s], i) => {
    scene.entities[`dune-mound-${i}`] = ent(`dune-mound-${i}`, 'Dune mound', {
      Transform: tf({ x, y: -s * 0.18, z }, i * 40, { x: s, y: s * 0.32, z: s * 0.7 }),
      MeshRenderer: mesh('sphere', 'sand'),
    });
  });
  const rocks: [number, number][] = [[-25, -70], [30, -60], [95, 5], [-80, 40], [15, 45], [70, 75]];
  rocks.forEach(([x, z], i) => {
    scene.entities[`dune-rock-${i}`] = ent(`dune-rock-${i}`, 'Rock', {
      Transform: tf({ x, y: 0.4, z }, i * 65, { x: 2.2, y: 1.6, z: 2 }),
      MeshRenderer: mesh('rock', 'rockMat'),
      Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
    });
  });
  const cacti: [number, number][] = [[-45, -35], [5, -25], [55, 45], [-70, 25], [90, -15]];
  cacti.forEach(([x, z], i) => {
    scene.entities[`dune-cactus-${i}`] = ent(`dune-cactus-${i}`, 'Cactus', {
      Transform: tf({ x, y: 1.6, z }, 0, { x: 0.7, y: 3.2, z: 0.7 }),
      MeshRenderer: mesh('cylinder', 'cactus'),
      Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
    });
  });
  racerEntry(scene, 'you', 'You', 'dune-offroad', false, 'carOrange', 'cabin', { x: -65, z: -55 });
  racerEntry(scene, 'ai-sable', 'Sable', 'dune-buggy', true, 'carPurple', 'cabin', { x: -68, z: -55 });
  racerEntry(scene, 'ai-rune', 'Rune', 'dune-offroad', true, 'carTeal', 'cabin', { x: -62, z: -55 });
  return authorRacing(scene, DUNE_DB);
}

const isMain = process.argv[1]?.endsWith('build-g5-sample.mts');
if (isMain) {
  const base = path.resolve(process.cwd(), 'samples/g5-racing');
  const projects: [string, [string, SceneData][]][] = [
    ['play', [['scene1', await buildHarborScene()]]],
    ['reuse', [['scene1', await buildDuneScene()]]],
  ];
  for (const [dir, scenes] of projects) {
    const root = path.join(base, dir);
    fs.mkdirSync(path.join(root, 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    for (const [id, scene] of scenes) {
      fs.writeFileSync(path.join(root, 'scenes', `${id}.json`), serializeScene(scene));
    }
    // No external assets: all geometry is procedural primitives.
    fs.writeFileSync(path.join(root, 'assets/index.json'), JSON.stringify({}, null, 2));
    console.log(`${dir}: ${scenes.length} scene(s) written (procedural geometry, no asset files)`);
  }
}
