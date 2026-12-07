// G8 RTS sample builder (2.3.0 U3): "Ember Defense 余烬防线" —
// the main dataset (20x14 grid, single spawn, static walls
// forming two corridors, 3 tower kinds incl. upgrades, 3 enemy
// kinds, 5 waves); "Frost Line 霜线" — the reuse dataset (18x12
// grid, dual spawns converging through one gate, different
// tower/enemy definitions and economy, 4 waves, zero shared
// tower/enemy/wave ids). All geometry is original procedural
// primitives (built-in box/cylinder/cone/sphere meshes with
// scene-defined solid materials) — no external assets; the
// procedural provenance and the autoBot plan are recorded in
// settings.rtsSample. RTS state is authored through real M0
// commands (rts.setDatabase deep-validates the database).
//
// Core limitation notes (G8 core has no splash damage and no
// slow/debuff mechanic): the Ember cannon tower is high
// single-target damage (no splash) and the Ember frost tower is
// low-damage high-frequency fire (no slow). Extending core
// semantics is out of U3 scope.
//
// Scene layout convention: cell (x, y) maps to world
// ((x - (w-1)/2) * 2, 0, (y - (h-1)/2) * 2). Ground tiles form
// the grid, route cells carry raised path tiles, blocked cells
// carry obstacle blocks, spawn/base cells carry markers, and a
// showcase row south of the grid holds one procedural template
// per tower/enemy definition (distinct color + height per kind)
// for the player HUD/renderer to clone per instance.
//
//   ./node_modules/.bin/tsx tools/build-g8-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  findPathToBase, serializeScene, validateSceneData,
  type EntityData, type RtsDatabase, type SceneData,
} from '../packages/engine-core/src/index.js';
import type { RtsBotPlan } from '../packages/rts/src/bot.js';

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

function solidBox(id: string, name: string, position: Vec3, size: Vec3, material: string, collider = false): EntityData {
  return ent(id, name, {
    Transform: tf(position, 0, size),
    MeshRenderer: mesh('box', material),
    ...(collider ? { Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false } } : {}),
  });
}

const CELL_SIZE = 2;

function cellWorld(db: RtsDatabase, cell: number): { x: number; z: number } {
  const cx = cell % db.map.width;
  const cy = Math.floor(cell / db.map.width);
  return {
    x: (cx - (db.map.width - 1) / 2) * CELL_SIZE,
    z: (cy - (db.map.height - 1) / 2) * CELL_SIZE,
  };
}

function cellIndex(db: RtsDatabase, x: number, y: number): number {
  return y * db.map.width + x;
}

interface DefVisual {
  material: string;
  accentMaterial: string;
  /** Total template height in world units (kind-distinct). */
  height: number;
  primitive: string;
}

interface SampleTheme {
  groundA: string;
  groundB: string;
  path: string;
  obstacle: string;
  spawn: string;
  base: string;
  sun: string;
  towerVisuals: Record<string, DefVisual>;
  enemyVisuals: Record<string, DefVisual>;
}

function buildGridGeometry(scene: SceneData, db: RtsDatabase, prefix: string, theme: SampleTheme): void {
  const spawns = new Set(db.map.spawnCells);
  const bases = new Set(db.map.baseCells);
  // Route cells on the bare map (no towers standing).
  const routeCells = new Set<number>();
  const routes: number[][] = [];
  for (const spawnCell of db.map.spawnCells) {
    const route = findPathToBase(db, spawnCell);
    if (!route.ok) throw new Error(`sample map: spawn ${spawnCell} has no route (${route.message})`);
    routes.push(route.cells);
    for (const c of route.cells) routeCells.add(c);
  }
  // Lean geometry: the M0 commit cost scales with scene size
  // (U2 measured the pipeline bottleneck; a 345-entity per-cell
  // scene measured ~60ms/step vs ~6ms for a minimal scene), so
  // the grid is one ground slab + border frame, routes and
  // obstacle walls are merged segment boxes, and only spawn/base
  // cells carry individual markers. Per-cell picking data lives
  // in the database, not in scene entities.
  const wWorld = db.map.width * CELL_SIZE;
  const hWorld = db.map.height * CELL_SIZE;
  scene.entities[`${prefix}-ground`] = solidBox(
    `${prefix}-ground`, 'Ground', { x: 0, y: -0.05, z: 0 },
    { x: wWorld, y: 0.1, z: hWorld }, theme.groundA,
  );
  const frameY = 0.25;
  const frameDefs: Array<[string, Vec3, Vec3]> = [
    ['north', { x: 0, y: frameY, z: -hWorld / 2 - 0.25 }, { x: wWorld + 1, y: 0.5, z: 0.5 }],
    ['south', { x: 0, y: frameY, z: hWorld / 2 + 0.25 }, { x: wWorld + 1, y: 0.5, z: 0.5 }],
    ['west', { x: -wWorld / 2 - 0.25, y: frameY, z: 0 }, { x: 0.5, y: 0.5, z: hWorld + 1 }],
    ['east', { x: wWorld / 2 + 0.25, y: frameY, z: 0 }, { x: 0.5, y: 0.5, z: hWorld + 1 }],
  ];
  for (const [side, pos, size] of frameDefs) {
    scene.entities[`${prefix}-frame-${side}`] = solidBox(
      `${prefix}-frame-${side}`, `Border ${side}`, pos, size, theme.groundB,
    );
  }
  // Route segments: merge straight runs of each spawn route.
  routes.forEach((cells, ri) => {
    let runStart = 0;
    const flush = (endIdx: number): void => {
      const a = cellWorld(db, cells[runStart]!);
      const b = cellWorld(db, cells[endIdx]!);
      const lenX = Math.abs(b.x - a.x) + 1.5;
      const lenZ = Math.abs(b.z - a.z) + 1.5;
      const id = `${prefix}-path-${ri}-${runStart}`;
      scene.entities[id] = solidBox(
        id, `Path segment spawn ${ri} cells ${runStart}..${endIdx}`,
        { x: (a.x + b.x) / 2, y: 0.09, z: (a.z + b.z) / 2 },
        { x: lenX, y: 0.08, z: lenZ }, theme.path,
      );
    };
    for (let i = 1; i < cells.length; i++) {
      const prev = cells[i - 1]!;
      const cur = cells[i]!;
      const next = cells[i + 1];
      const dirIn = cur - prev;
      const dirOut = next !== undefined ? next - cur : dirIn;
      if (dirOut !== dirIn || i === cells.length - 1) {
        flush(i);
        runStart = i;
      }
    }
    if (cells.length === 1) flush(0);
  });
  // Obstacle segments: horizontal runs merged vertically when
  // the same span repeats on adjacent rows (walls become 1 box).
  const blocked = new Set(db.map.blockedCells);
  interface Span { x0: number; x1: number; y0: number; y1: number }
  const spans: Span[] = [];
  for (let y = 0; y < db.map.height; y++) {
    let x = 0;
    while (x < db.map.width) {
      if (!blocked.has(cellIndex(db, x, y))) { x++; continue; }
      const x0 = x;
      while (x < db.map.width && blocked.has(cellIndex(db, x, y))) x++;
      const span: Span = { x0, x1: x - 1, y0: y, y1: y };
      const above = spans.find((s) => s.x0 === span.x0 && s.x1 === span.x1 && s.y1 === y - 1);
      if (above) above.y1 = y;
      else spans.push(span);
    }
  }
  spans.forEach((span, i) => {
    const a = cellWorld(db, cellIndex(db, span.x0, span.y0));
    const b = cellWorld(db, cellIndex(db, span.x1, span.y1));
    const id = `${prefix}-obstacle-${i}`;
    scene.entities[id] = solidBox(
      id, `Obstacle x${span.x0}..${span.x1} y${span.y0}..${span.y1}`,
      { x: (a.x + b.x) / 2, y: 0.65, z: (a.z + b.z) / 2 },
      { x: Math.abs(b.x - a.x) + 1.8, y: 1.2, z: Math.abs(b.z - a.z) + 1.8 }, theme.obstacle, true,
    );
  });
  db.map.spawnCells.forEach((cell, i) => {
    const w = cellWorld(db, cell);
    scene.entities[`${prefix}-spawn-tile-${i}`] = solidBox(
      `${prefix}-spawn-tile-${i}`, `Spawn tile ${i}`, { x: w.x, y: 0.06, z: w.z },
      { x: 1.9, y: 0.12, z: 1.9 }, theme.spawn,
    );
    scene.entities[`${prefix}-spawn-${i}`] = ent(`${prefix}-spawn-${i}`, `Spawn marker ${i}`, {
      Transform: tf({ x: w.x, y: 0.85, z: w.z }, 0, { x: 0.9, y: 1.6, z: 0.9 }),
      MeshRenderer: mesh('cone', theme.spawn),
    });
  });
  db.map.baseCells.forEach((cell, i) => {
    const w = cellWorld(db, cell);
    scene.entities[`${prefix}-base-tile-${i}`] = solidBox(
      `${prefix}-base-tile-${i}`, `Base tile ${i}`, { x: w.x, y: 0.06, z: w.z },
      { x: 1.9, y: 0.12, z: 1.9 }, theme.base,
    );
    scene.entities[`${prefix}-base-${i}`] = solidBox(
      `${prefix}-base-${i}`, `Base ${i}`, { x: w.x, y: 0.85, z: w.z }, { x: 1.8, y: 1.6, z: 1.8 }, theme.base, true,
    );
    scene.entities[`${prefix}-base-${i}-top`] = ent(`${prefix}-base-${i}-top`, `Base ${i} beacon`, {
      Transform: tf({ x: w.x, y: 2.1, z: w.z }, 0, { x: 0.8, y: 0.9, z: 0.8 }),
      MeshRenderer: mesh('cone', theme.base),
    });
  });
}

/** One procedural template per definition on a showcase row south of the grid. */
function buildTemplates(scene: SceneData, db: RtsDatabase, prefix: string, theme: SampleTheme): void {
  const southZ = ((db.map.height - 1) / 2) * CELL_SIZE + 5;
  const towerIds = db.towers.map((t) => t.id);
  const enemyIds = db.enemies.map((e) => e.id);
  const total = towerIds.length + enemyIds.length;
  const startX = -((total - 1) / 2) * 4;
  towerIds.forEach((defId, i) => {
    const visual = theme.towerVisuals[defId]!;
    const x = startX + i * 4;
    const id = `${prefix}-template-tower-${defId}`;
    scene.entities[id] = ent(id, `Tower template ${defId}`, {
      Transform: tf({ x, y: visual.height / 2, z: southZ }, 0, { x: 1.2, y: visual.height, z: 1.2 }),
      MeshRenderer: mesh(visual.primitive, visual.material),
    });
  });
  enemyIds.forEach((defId, i) => {
    const visual = theme.enemyVisuals[defId]!;
    const x = startX + (towerIds.length + i) * 4;
    const id = `${prefix}-template-enemy-${defId}`;
    scene.entities[id] = ent(id, `Enemy template ${defId}`, {
      Transform: tf({ x, y: visual.height / 2, z: southZ }, 0, { x: 1.1, y: visual.height, z: 1.1 }),
      MeshRenderer: mesh(visual.primitive, visual.material),
    });
  });
}

async function authorRts(scene: SceneData, db: RtsDatabase): Promise<SceneData> {
  const persistence = new MemoryPersistence(structuredClone(scene));
  const ex = new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(), persistence,
    initialGrants: { owner: ['scene.edit'] },
  });
  let n = 0;
  const sub = async (type: string, params: Record<string, unknown>) => {
    const r = await ex.submit({ commandId: `sample-${++n}`, actor: 'owner', baseRevision: ex.currentRevision, type, params });
    if (r.status !== 'committed') {
      const detail = 'message' in r ? r.message : 'unknown rejection';
      throw new Error(`sample author ${type} rejected: ${detail}`);
    }
  };
  await sub('rts.setDatabase', { entityId: 'rts-match', database: db });
  const out = ex.getState();
  validateSceneData(structuredClone(out));
  return out;
}

function baseSettings(
  title: string,
  materials: Record<string, { name: string; color: string; metalness: number; roughness: number }>,
  plan: RtsBotPlan,
  theme: SampleTheme,
): Record<string, unknown> {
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
    autoBot: 'rts',
    materials: defs,
    rtsSample: {
      procedural: true,
      generator: 'tools/build-g8-sample.mts',
      title,
      note: 'All geometry is original procedural primitives (built-in meshes + scene solid materials); no external assets.',
      cellSize: CELL_SIZE,
      botPlan: plan,
      defVisuals: { towers: theme.towerVisuals, enemies: theme.enemyVisuals },
    },
  };
}

function buildSampleScene(
  sceneId: string, name: string, db: RtsDatabase, prefix: string,
  theme: SampleTheme,
  materials: Record<string, { name: string; color: string; metalness: number; roughness: number }>,
  plan: RtsBotPlan,
): Promise<SceneData> {
  const scene = emptyScene(sceneId, name);
  scene.settings = baseSettings(name, materials, plan, theme);
  scene.entities['rts-match'] = ent('rts-match', 'RTS Match', {
    Transform: tf({ x: 0, y: 0, z: 0 }),
  });
  scene.entities['sun'] = ent('sun', 'Sun', {
    Transform: tf({ x: 30, y: 50, z: -20 }),
    Light: { kind: 'directional', color: theme.sun, intensity: 1.6 },
  });
  buildGridGeometry(scene, db, prefix, theme);
  buildTemplates(scene, db, prefix, theme);
  return authorRts(scene, db);
}

// ---- Ember Defense (main dataset) ------------------------------------------------
// 20x14. Spawn (0,7) -> base (19,7). Wall x=6 (gap y=6,7) and
// wall x=13 (gaps y=0..2 top, y=11..13 bottom) form two
// corridors in the eastern half; the A* route uses the bottom
// corridor, the top corridor stays as the alternate route.

export const EMBER_DB: RtsDatabase = {
  map: {
    width: 20, height: 14,
    blockedCells: [
      6, 26, 46, 66, 86, 106, 166, 186, 206, 226, 246, 266,
      73, 93, 113, 133, 153, 173, 193, 213,
      63, 203, 96, 196, 150,
    ],
    spawnCells: [140],
    baseCells: [159],
  },
  towers: [
    {
      id: 'ember-arrow', name: 'Arrow Tower 箭塔', cost: 40, range: 3.0, damage: 23,
      fireIntervalSteps: 8, projectileSpeed: 1.2, sellRefundRatio: 0.7,
      levels: [
        { cost: 30, damage: 36, range: 3.2, fireIntervalSteps: 7 },
        { cost: 50, damage: 54, range: 3.5, fireIntervalSteps: 6 },
      ],
    },
    {
      // No splash in the G8 core: high single-target damage.
      id: 'ember-cannon', name: 'Cannon Tower 炮塔', cost: 90, range: 3.4, damage: 102,
      fireIntervalSteps: 45, projectileSpeed: 0.8, sellRefundRatio: 0.7,
      levels: [
        { cost: 70, damage: 168, range: 3.6, fireIntervalSteps: 42 },
        { cost: 110, damage: 270, range: 3.8, fireIntervalSteps: 40 },
      ],
    },
    {
      // No slow in the G8 core: low-damage high-frequency fire.
      id: 'ember-frost', name: 'Frost Tower 冰塔', cost: 60, range: 2.8, damage: 8,
      fireIntervalSteps: 4, projectileSpeed: 2.0, sellRefundRatio: 0.7,
      levels: [
        { cost: 45, damage: 12, range: 3.0, fireIntervalSteps: 3 },
        { cost: 70, damage: 18, range: 3.2, fireIntervalSteps: 3 },
      ],
    },
  ],
  enemies: [
    { id: 'ember-runner', hp: 34, speed: 0.11, reward: 6, baseDamage: 1 },
    { id: 'ember-grunt', hp: 110, speed: 0.085, reward: 10, baseDamage: 1 },
    { id: 'ember-brute', hp: 380, speed: 0.06, reward: 24, baseDamage: 3 },
  ],
  waves: [
    { id: 'ember-w1', groups: [{ enemyId: 'ember-runner', count: 8, intervalSteps: 21, spawnIndex: 0 }] },
    {
      id: 'ember-w2', groups: [
        { enemyId: 'ember-runner', count: 10, intervalSteps: 19, spawnIndex: 0 },
        { enemyId: 'ember-grunt', count: 6, intervalSteps: 29, spawnIndex: 0, delaySteps: 93 },
      ],
    },
    {
      id: 'ember-w3', groups: [
        { enemyId: 'ember-grunt', count: 8, intervalSteps: 26, spawnIndex: 0 },
        { enemyId: 'ember-runner', count: 10, intervalSteps: 16, spawnIndex: 0, delaySteps: 71 },
        { enemyId: 'ember-brute', count: 2, intervalSteps: 93, spawnIndex: 0, delaySteps: 71 },
      ],
    },
    {
      id: 'ember-w4', groups: [
        { enemyId: 'ember-grunt', count: 14, intervalSteps: 21, spawnIndex: 0 },
        { enemyId: 'ember-brute', count: 4, intervalSteps: 86, spawnIndex: 0, delaySteps: 50 },
        { enemyId: 'ember-runner', count: 8, intervalSteps: 14, spawnIndex: 0, delaySteps: 50 },
      ],
    },
    {
      id: 'ember-w5', groups: [
        { enemyId: 'ember-runner', count: 18, intervalSteps: 14, spawnIndex: 0 },
        { enemyId: 'ember-grunt', count: 12, intervalSteps: 19, spawnIndex: 0, delaySteps: 57 },
        { enemyId: 'ember-brute', count: 6, intervalSteps: 76, spawnIndex: 0, delaySteps: 57 },
      ],
    },
  ],
  economy: { startGold: 260, waveClearBonus: 40, baseHp: 20 },
};

export const EMBER_BOT_PLAN: RtsBotPlan = {
  buildOrder: [
    { defId: 'ember-arrow', cell: 105 }, // (5,5) center-gap north
    { defId: 'ember-arrow', cell: 165 }, // (5,8) center-gap south
    { defId: 'ember-cannon', cell: 252 }, // (12,12) bottom-gap west
    { defId: 'ember-frost', cell: 212 }, // (12,10) bottom-gap north
    { defId: 'ember-arrow', cell: 209 }, // (9,10) bottom corridor
    { defId: 'ember-cannon', cell: 254 }, // (14,12) bottom-gap east
    { defId: 'ember-arrow', cell: 197 }, // (17,9) base approach south
    { defId: 'ember-frost', cell: 117 }, // (17,5) base approach north
  ],
  upgrades: [
    { cell: 252, targetLevel: 1 },
    { cell: 105, targetLevel: 1 },
    { cell: 165, targetLevel: 1 },
    { cell: 252, targetLevel: 2 },
    { cell: 212, targetLevel: 1 },
    { cell: 254, targetLevel: 1 },
    { cell: 209, targetLevel: 1 },
  ],
  waveBuildThreshold: 20,
};

const EMBER_THEME: SampleTheme = {
  groundA: 'emberGroundA', groundB: 'emberGroundB', path: 'emberPath',
  obstacle: 'emberRock', spawn: 'emberSpawn', base: 'emberBase', sun: '#ffd9b0',
  towerVisuals: {
    'ember-arrow': { material: 'emberWood', accentMaterial: 'emberSpawn', height: 1.6, primitive: 'cone' },
    'ember-cannon': { material: 'emberIron', accentMaterial: 'emberRock', height: 1.1, primitive: 'box' },
    'ember-frost': { material: 'emberIce', accentMaterial: 'emberBase', height: 2.0, primitive: 'sphere' },
  },
  enemyVisuals: {
    'ember-runner': { material: 'emberRunner', accentMaterial: 'emberRunner', height: 0.8, primitive: 'sphere' },
    'ember-grunt': { material: 'emberGrunt', accentMaterial: 'emberGrunt', height: 1.2, primitive: 'box' },
    'ember-brute': { material: 'emberBrute', accentMaterial: 'emberBrute', height: 1.9, primitive: 'box' },
  },
};

export async function buildEmberScene(): Promise<SceneData> {
  return buildSampleScene(
    'scene1', 'Ember Defense 余烬防线 (G8 RTS sample)', EMBER_DB, 'ember', EMBER_THEME,
    {
      emberGroundA: { name: 'emberGroundA', color: '#3d3830', metalness: 0, roughness: 1 },
      emberGroundB: { name: 'emberGroundB', color: '#474136', metalness: 0, roughness: 1 },
      emberPath: { name: 'emberPath', color: '#8a5a33', metalness: 0, roughness: 0.9 },
      emberRock: { name: 'emberRock', color: '#5c554b', metalness: 0.05, roughness: 0.95 },
      emberSpawn: { name: 'emberSpawn', color: '#e0653a', metalness: 0.1, roughness: 0.5 },
      emberBase: { name: 'emberBase', color: '#d9b64c', metalness: 0.3, roughness: 0.45 },
      emberWood: { name: 'emberWood', color: '#c98a3d', metalness: 0, roughness: 0.8 },
      emberIron: { name: 'emberIron', color: '#6b6f76', metalness: 0.6, roughness: 0.45 },
      emberIce: { name: 'emberIce', color: '#7fc4d9', metalness: 0.15, roughness: 0.3 },
      emberRunner: { name: 'emberRunner', color: '#d94f3d', metalness: 0, roughness: 0.6 },
      emberGrunt: { name: 'emberGrunt', color: '#8a3d7a', metalness: 0, roughness: 0.6 },
      emberBrute: { name: 'emberBrute', color: '#7a1f1f', metalness: 0.1, roughness: 0.7 },
    },
    EMBER_BOT_PLAN,
  );
}

// ---- Frost Line (reuse dataset) --------------------------------------------------
// 18x12. Dual spawns (0,2) + (0,9) converge through the x=8
// wall gate (gap y=5,6) toward base (17,6). Zero shared
// tower/enemy/wave ids with Ember Defense.

export const FROST_DB: RtsDatabase = {
  map: {
    width: 18, height: 12,
    blockedCells: [8, 26, 44, 62, 80, 134, 152, 170, 188, 206, 94, 112, 85, 139, 167],
    spawnCells: [36, 162],
    baseCells: [125],
  },
  towers: [
    {
      id: 'frost-spike', name: 'Spike Tower 霜刺塔', cost: 50, range: 3.6, damage: 21,
      fireIntervalSteps: 12, projectileSpeed: 1.0, sellRefundRatio: 0.6,
      levels: [
        { cost: 40, damage: 33, range: 3.8, fireIntervalSteps: 11 },
        { cost: 65, damage: 48, range: 4.0, fireIntervalSteps: 10 },
      ],
    },
    {
      id: 'frost-mortar', name: 'Mortar Tower 霜炮塔', cost: 110, range: 4.2, damage: 105,
      fireIntervalSteps: 60, projectileSpeed: 0.7, sellRefundRatio: 0.6,
      levels: [
        { cost: 85, damage: 165, range: 4.4, fireIntervalSteps: 56 },
        { cost: 130, damage: 248, range: 4.6, fireIntervalSteps: 52 },
      ],
    },
    {
      id: 'frost-shard', name: 'Shard Tower 霜片塔', cost: 45, range: 2.6, damage: 8,
      fireIntervalSteps: 5, projectileSpeed: 2.2, sellRefundRatio: 0.6,
      levels: [
        { cost: 35, damage: 12, range: 2.8, fireIntervalSteps: 4 },
        { cost: 55, damage: 18, range: 3.0, fireIntervalSteps: 4 },
      ],
    },
  ],
  enemies: [
    { id: 'frost-skitter', hp: 40, speed: 0.09, reward: 7, baseDamage: 1 },
    { id: 'frost-husk', hp: 130, speed: 0.057, reward: 12, baseDamage: 2 },
    { id: 'frost-glacier', hp: 450, speed: 0.036, reward: 30, baseDamage: 4 },
  ],
  waves: [
    {
      id: 'frost-w1', groups: [
        { enemyId: 'frost-skitter', count: 6, intervalSteps: 27, spawnIndex: 0 },
        { enemyId: 'frost-skitter', count: 6, intervalSteps: 27, spawnIndex: 1, delaySteps: 80 },
      ],
    },
    {
      id: 'frost-w2', groups: [
        { enemyId: 'frost-husk', count: 5, intervalSteps: 47, spawnIndex: 0 },
        { enemyId: 'frost-skitter', count: 8, intervalSteps: 23, spawnIndex: 1, delaySteps: 100 },
        { enemyId: 'frost-husk', count: 4, intervalSteps: 47, spawnIndex: 1, delaySteps: 100 },
      ],
    },
    {
      id: 'frost-w3', groups: [
        { enemyId: 'frost-skitter', count: 12, intervalSteps: 20, spawnIndex: 0 },
        { enemyId: 'frost-glacier', count: 2, intervalSteps: 147, spawnIndex: 1, delaySteps: 133 },
        { enemyId: 'frost-husk', count: 8, intervalSteps: 37, spawnIndex: 0, delaySteps: 100 },
      ],
    },
    {
      id: 'frost-w4', groups: [
        { enemyId: 'frost-husk', count: 10, intervalSteps: 33, spawnIndex: 1 },
        { enemyId: 'frost-skitter', count: 14, intervalSteps: 17, spawnIndex: 0, delaySteps: 67 },
        { enemyId: 'frost-glacier', count: 4, intervalSteps: 127, spawnIndex: 1, delaySteps: 80 },
        { enemyId: 'frost-husk', count: 6, intervalSteps: 33, spawnIndex: 0, delaySteps: 80 },
      ],
    },
  ],
  economy: { startGold: 300, waveClearBonus: 35, baseHp: 16 },
};

export const FROST_BOT_PLAN: RtsBotPlan = {
  buildOrder: [
    { defId: 'frost-spike', cell: 79 }, // (7,4) gate north
    { defId: 'frost-spike', cell: 133 }, // (7,7) gate south
    { defId: 'frost-mortar', cell: 118 }, // (10,6) convergence exit
    { defId: 'frost-shard', cell: 81 }, // (9,4) gate exit north
    { defId: 'frost-spike', cell: 104 }, // (14,5) base approach
    { defId: 'frost-mortar', cell: 141 }, // (15,7) base guard
    { defId: 'frost-shard', cell: 138 }, // (12,7) corridor south
  ],
  upgrades: [
    { cell: 118, targetLevel: 1 },
    { cell: 79, targetLevel: 1 },
    { cell: 133, targetLevel: 1 },
    { cell: 118, targetLevel: 2 },
    { cell: 81, targetLevel: 1 },
    { cell: 104, targetLevel: 1 },
  ],
  waveBuildThreshold: 15,
};

const FROST_THEME: SampleTheme = {
  groundA: 'frostGroundA', groundB: 'frostGroundB', path: 'frostPath',
  obstacle: 'frostRock', spawn: 'frostSpawn', base: 'frostBase', sun: '#e8f2ff',
  towerVisuals: {
    'frost-spike': { material: 'frostSpike', accentMaterial: 'frostSpawn', height: 1.8, primitive: 'cone' },
    'frost-mortar': { material: 'frostMortar', accentMaterial: 'frostRock', height: 1.2, primitive: 'box' },
    'frost-shard': { material: 'frostShard', accentMaterial: 'frostBase', height: 1.4, primitive: 'sphere' },
  },
  enemyVisuals: {
    'frost-skitter': { material: 'frostSkitter', accentMaterial: 'frostSkitter', height: 0.7, primitive: 'sphere' },
    'frost-husk': { material: 'frostHusk', accentMaterial: 'frostHusk', height: 1.3, primitive: 'box' },
    'frost-glacier': { material: 'frostGlacier', accentMaterial: 'frostGlacier', height: 2.1, primitive: 'box' },
  },
};

export async function buildFrostScene(): Promise<SceneData> {
  return buildSampleScene(
    'scene1', 'Frost Line 霜线 (G8 reuse dataset)', FROST_DB, 'frost', FROST_THEME,
    {
      frostGroundA: { name: 'frostGroundA', color: '#dfe8ee', metalness: 0, roughness: 0.9 },
      frostGroundB: { name: 'frostGroundB', color: '#cfdde8', metalness: 0, roughness: 0.9 },
      frostPath: { name: 'frostPath', color: '#7fa8c9', metalness: 0.1, roughness: 0.5 },
      frostRock: { name: 'frostRock', color: '#9fb4c4', metalness: 0.05, roughness: 0.8 },
      frostSpawn: { name: 'frostSpawn', color: '#3a7bd9', metalness: 0.1, roughness: 0.5 },
      frostBase: { name: 'frostBase', color: '#e8b64c', metalness: 0.3, roughness: 0.45 },
      frostSpike: { name: 'frostSpike', color: '#5c8ad9', metalness: 0.2, roughness: 0.4 },
      frostMortar: { name: 'frostMortar', color: '#44506b', metalness: 0.5, roughness: 0.5 },
      frostShard: { name: 'frostShard', color: '#a8e0f0', metalness: 0.15, roughness: 0.25 },
      frostSkitter: { name: 'frostSkitter', color: '#4cc9d9', metalness: 0, roughness: 0.5 },
      frostHusk: { name: 'frostHusk', color: '#7a6fd9', metalness: 0, roughness: 0.6 },
      frostGlacier: { name: 'frostGlacier', color: '#e8f4ff', metalness: 0.1, roughness: 0.35 },
    },
    FROST_BOT_PLAN,
  );
}

const isMain = process.argv[1]?.endsWith('build-g8-sample.mts');
if (isMain) {
  const base = path.resolve(process.cwd(), 'samples/g8-rts');
  const projects: [string, [string, SceneData][]][] = [
    ['ember-defense', [['scene1', await buildEmberScene()]]],
    ['frost-line', [['scene1', await buildFrostScene()]]],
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
