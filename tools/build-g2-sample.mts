// G2 sample scene builder (2.3.0): a completable 2D platformer
// (tilemap level, frame-animated hero on the G3 state machine,
// crystals, patrol enemy, moving platform, goal flag), a reuse
// scene (second map + 24px robot sheet), and a perf scene (large
// tilemap + ~300 animated sprites). Scene JSON uses the same
// component shapes the editor/M0 produce; the M0-command path is
// proven separately in tests/e2e-g2-twod.mts.
//
//   ./node_modules/.bin/tsx tools/build-g2-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { emptyScene, serializeScene, type EntityData, type SceneData } from '../packages/engine-core/src/index.js';

function ent(id: string, name: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name, parentId: null, tags, components };
}
function tf(x: number, y: number): Record<string, unknown> {
  return { position: { x, y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
}

export const HERO_SHEET = {
  frameWidth: 32, frameHeight: 32, columns: 4, rows: 2,
  animations: [
    { name: 'idle', frames: [0, 1], fps: 4, loop: true },
    { name: 'run', frames: [2, 3, 4, 5], fps: 9, loop: true },
    { name: 'jump', frames: [6], fps: 9, loop: false },
    { name: 'fall', frames: [7], fps: 9, loop: true },
  ],
};
export const ENEMY_SHEET = {
  frameWidth: 32, frameHeight: 32, columns: 2, rows: 1,
  animations: [{ name: 'walk', frames: [0, 1], fps: 5, loop: true }],
};
export const ROBOT_SHEET = {
  frameWidth: 24, frameHeight: 24, columns: 4, rows: 2,
  animations: [
    { name: 'idle', frames: [0, 1], fps: 3, loop: true },
    { name: 'walk', frames: [2, 3, 4, 5], fps: 7, loop: true },
    { name: 'jump', frames: [6], fps: 7, loop: false },
    { name: 'fall', frames: [7], fps: 7, loop: true },
  ],
};

/** Shared platformer state machine (G3 model driving 2D frames). */
export const PLATFORMER_SM = {
  initialState: 'idle',
  parameters: [
    { name: 'speed', type: 'float', default: 0 },
    { name: 'grounded', type: 'bool', default: true },
    { name: 'verticalVelocity', type: 'float', default: 0 },
    { name: 'jump', type: 'trigger', default: false },
  ],
  states: [
    { name: 'idle', clip: 'idle', loop: true, blendIn: 0 },
    { name: 'run', clip: 'run', loop: true, blendIn: 0 },
    { name: 'jump', clip: 'jump', loop: false, blendIn: 0 },
    { name: 'fall', clip: 'fall', loop: true, blendIn: 0 },
  ],
  transitions: [
    { from: 'idle', to: 'run', conditions: [{ param: 'speed', op: '>', value: 0.1 }, { param: 'grounded', op: '==', value: true }] },
    { from: 'run', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] },
    { from: '*', to: 'jump', conditions: [{ param: 'jump', op: '==', value: true }] },
    { from: 'jump', to: 'fall', conditions: [{ param: 'verticalVelocity', op: '<=', value: 0.5 }, { param: 'grounded', op: '==', value: false }] },
    { from: 'fall', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }] },
    { from: 'jump', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }], exitTime: 0.8 },
  ],
};
const ROBOT_SM = structuredClone(PLATFORMER_SM);
ROBOT_SM.states[1] = { name: 'run', clip: 'walk', loop: true, blendIn: 0 };

export const TILESET = {
  name: 'meadow', tileWidth: 32, tileHeight: 32, columns: 4,
  tiles: [
    { id: 1, solid: true, name: 'grass' },
    { id: 2, solid: true, name: 'dirt' },
    { id: 3, solid: true, name: 'stone' },
    { id: 4, solid: true, name: 'wood' },
    { id: 5, solid: false, name: 'cloud' },
    { id: 6, solid: false, name: 'bush' },
    { id: 7, solid: true, name: 'brick' },
    { id: 8, solid: true, name: 'sand' },
  ],
};

function sprite(texture: string, sheet: unknown, animation: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    texture: { assetId: texture }, sheet: sheet ? structuredClone(sheet) : null,
    animation, frame: 0, flipX: false, flipY: false,
    layer: 'Default', orderInLayer: 0, ySort: false,
    pivotX: 0.5, pivotY: 0, playing: true, speed: 1, color: '#ffffff', ...extra,
  };
}
function animator(sm: unknown): Record<string, unknown> {
  return {
    stateMachine: structuredClone(sm), clip: '', currentState: 'idle',
    parameters: { speed: 0, grounded: true, verticalVelocity: 0, jump: false },
    playing: true, speed: 1, rootMotion: false,
  };
}
function playerStart(x: number, y: number, texture: string, sheet: unknown, sm: unknown): EntityData {
  return ent('start', 'Player Start', {
    Transform: tf(x, y),
    PlayerStart: { yaw: 0 },
    SpriteRenderer: sprite(texture, sheet, 'idle'),
    Animator: animator(sm),
    Collider2D: { shape: 'aabb', sizeX: 0.7, sizeY: 1.0, radius: 0.5, offsetX: 0, offsetY: 0, isTrigger: false },
    CharacterController2D: { moveSpeed: 6, jumpSpeed: 13, gravity: 30, maxFallSpeed: 22, coyoteTime: 0.1, jumpBufferTime: 0.12 },
  }, ['player-start']);
}
function crystal(id: string, x: number, y: number): EntityData {
  return ent(id, 'Crystal', {
    Transform: tf(x, y),
    SpriteRenderer: sprite('crystal', null, '', { pivotY: 0.5, orderInLayer: 2 }),
    Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Crystal', range: 1, once: true },
    Item: { itemId: 'crystal', displayName: 'Crystal' },
    Collider2D: { shape: 'aabb', sizeX: 1.0, sizeY: 1.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: true },
  });
}
function goal(x: number, y: number): EntityData {
  return ent('goal', 'Goal Flag', {
    Transform: tf(x, y),
    SpriteRenderer: sprite('flag', null, '', { orderInLayer: 1 }),
    Trigger: { action: 'questComplete', message: '', questId: 'finish', targetScene: '', radius: 1, once: true },
    Collider2D: { shape: 'aabb', sizeX: 1, sizeY: 4, radius: 0.5, offsetX: 0, offsetY: 1.5, isTrigger: true },
  });
}
function camera(x: number, y: number, viewHeight: number): EntityData {
  return ent('cam', 'Camera', {
    Transform: tf(x, y),
    Camera2D: { zoom: 1, viewHeight, followEntityId: '__player', smoothing: 0.12, bounds: null, offsetX: 0, offsetY: 0 },
  });
}
function twoDSettings(background: string, targetX: number): Record<string, unknown> {
  return {
    twoD: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background },
    autoBot: 'platformer',
    autoBotTargetX: targetX,
  };
}

export function buildSampleScene(): SceneData {
  const scene = emptyScene('scene1', 'Meadow Dash (G2 2D sample)');
  scene.settings = twoDSettings('#87b5d9', 41.5);
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  const W = 44;
  const H = 14;
  const ground = new Array(W * H).fill(0);
  const decor = new Array(W * H).fill(0);
  const set = (arr: number[], x: number, y: number, id: number) => { arr[y * W + x] = id; };
  const rect = (arr: number[], x0: number, y0: number, x1: number, y1: number, id: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(arr, x, y, id);
  };
  // Ground row with a pit at x=30..33.
  for (let x = 0; x < W; x++) {
    if (x >= 30 && x <= 33) continue;
    set(ground, x, 0, 1);
  }
  rect(ground, 8, 1, 9, 2, 3); // stone step (2 high)
  rect(ground, 12, 3, 14, 3, 4); // wood platform (top y=4)
  rect(ground, 20, 1, 21, 2, 7); // brick wall (2 high)
  rect(ground, 23, 4, 25, 4, 4); // floating platform (top y=5)
  rect(ground, 38, 1, 39, 1, 3); // small step before goal
  // Decor: bushes + clouds (non-solid layer).
  for (const x of [3, 6, 16, 27, 36, 42]) set(decor, x, 1, 6);
  for (const [x, y] of [[4, 10], [5, 10], [15, 11], [16, 11], [26, 10], [35, 11], [36, 11]] as const) set(decor, x, y, 5);
  add(ent('map', 'Meadow Map', {
    Transform: tf(0, 0),
    Tilemap: {
      tileset: structuredClone(TILESET), texture: { assetId: 'tiles' },
      width: W, height: H, tileSize: 1,
      layers: [
        { name: 'decor', collision: false, tiles: decor },
        { name: 'ground', collision: true, tiles: ground },
      ],
    },
  }));
  add(playerStart(1.5, 1, 'hero', HERO_SHEET, PLATFORMER_SM));
  add(camera(8, 5, 11));
  add(crystal('crystal-1', 5.5, 1.5));
  add(crystal('crystal-2', 13.5, 4.5));
  add(crystal('crystal-3', 24.5, 5.5));
  add(crystal('crystal-4', 40.3, 1.5));
  add(ent('enemy', 'Meadow Blob', {
    Transform: tf(35.5, 1.4),
    SpriteRenderer: sprite('enemy', ENEMY_SHEET, 'walk', { orderInLayer: 1 }),
    Animator: {
      stateMachine: {
        initialState: 'walk',
        parameters: [{ name: 'speed', type: 'float', default: 0 }],
        states: [{ name: 'walk', clip: 'walk', loop: true, blendIn: 0 }],
        transitions: [],
      },
      clip: '', currentState: 'walk', parameters: { speed: 1.2 }, playing: true, speed: 1, rootMotion: false,
    },
    Npc: { behavior: 'patrol', speed: 1.2, senseRange: 0, patrolPoints: [{ x: 34.5, y: 1.4 }, { x: 37.5, y: 1.4 }], displayName: 'Meadow Blob' },
    Collider2D: { shape: 'aabb', sizeX: 0.7, sizeY: 0.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: false },
  }));
  add(ent('platform', 'Pit Platform', {
    Transform: tf(29.5, 2.0),
    SpriteRenderer: sprite('tiles', null, '', { orderInLayer: 0 }),
    Collider2D: { shape: 'aabb', sizeX: 2.4, sizeY: 0.3, radius: 0.5, offsetX: 0, offsetY: 0, isTrigger: false },
    MovingPlatform2D: { points: [{ x: 29.5, y: 2.0 }, { x: 34.5, y: 2.0 }], speed: 1.6, pingpong: true },
  }));
  add(ent('quest-collect', 'Quest: Crystals', {
    Transform: tf(0, 0),
    Quest: { questId: 'collect', title: 'Collect 3 crystals', objectiveKind: 'collect', targetId: 'crystal', count: 3, rewardItemId: '' },
  }));
  add(ent('quest-finish', 'Quest: Reach the flag', {
    Transform: tf(0, 0),
    Quest: { questId: 'finish', title: 'Reach the flag', objectiveKind: 'reach', targetId: 'goal', count: 1, rewardItemId: '' },
  }));
  add(goal(41.5, 1));
  return scene;
}

export function buildReuseScene(): SceneData {
  const scene = emptyScene('scene1', 'Night Yard (G2 reuse)');
  scene.settings = twoDSettings('#1c2340', 27.5);
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  const W = 30;
  const H = 10;
  const ground = new Array(W * H).fill(0);
  const set = (x: number, y: number, id: number) => { ground[y * W + x] = id; };
  const rect = (x0: number, y0: number, x1: number, y1: number, id: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, id);
  };
  for (let x = 0; x < W; x++) {
    if (x === 19 || x === 20) continue; // gap
    set(x, 0, 3);
  }
  rect(4, 1, 5, 1, 7);
  rect(7, 2, 10, 2, 4);
  add(ent('map', 'Night Map', {
    Transform: tf(0, 0),
    Tilemap: {
      tileset: { ...structuredClone(TILESET), name: 'night' }, texture: { assetId: 'tiles2' },
      width: W, height: H, tileSize: 1,
      layers: [{ name: 'ground', collision: true, tiles: ground }],
    },
  }));
  add(playerStart(1.5, 1, 'robot', ROBOT_SHEET, ROBOT_SM));
  add(camera(7, 4, 10));
  add(crystal('crystal-1', 9.5, 3.5));
  add(crystal('crystal-2', 24.5, 1.5));
  add(ent('quest-collect', 'Quest: Crystals', {
    Transform: tf(0, 0),
    Quest: { questId: 'collect', title: 'Collect 2 crystals', objectiveKind: 'collect', targetId: 'crystal', count: 2, rewardItemId: '' },
  }));
  add(ent('quest-finish', 'Quest: Reach the flag', {
    Transform: tf(0, 0),
    Quest: { questId: 'finish', title: 'Reach the flag', objectiveKind: 'reach', targetId: 'goal', count: 1, rewardItemId: '' },
  }));
  add(goal(27.5, 1));
  return scene;
}

export function buildPerfScene(): SceneData {
  const scene = emptyScene('scene1', 'G2 Perf Baseline (200x60 tilemap + 300 sprites)');
  scene.settings = twoDSettings('#87b5d9', 100);
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  const W = 200;
  const H = 60;
  const ground = new Array(W * H).fill(0);
  const decor = new Array(W * H).fill(0);
  for (let x = 0; x < W; x++) {
    ground[0 * W + x] = 1;
    ground[1 * W + x] = 2;
    if (x % 7 === 0) decor[2 * W + x] = 6;
    if (x % 11 === 0) { decor[12 * W + x] = 5; decor[12 * W + x + 1] = 5; }
  }
  for (let i = 0; i < 40; i++) {
    const x = 4 + i * 5;
    const y = 3 + (i % 5);
    for (let dx = 0; dx < 3; dx++) ground[y * W + x + dx] = 4;
  }
  add(ent('map', 'Perf Map', {
    Transform: tf(0, 0),
    Tilemap: {
      tileset: structuredClone(TILESET), texture: { assetId: 'tiles' },
      width: W, height: H, tileSize: 1,
      layers: [
        { name: 'decor', collision: false, tiles: decor },
        { name: 'ground', collision: true, tiles: ground },
      ],
    },
  }));
  add(playerStart(2.5, 2, 'hero', HERO_SHEET, PLATFORMER_SM));
  add(camera(30, 8, 14));
  // ~300 animated sprite props across the map.
  for (let i = 0; i < 300; i++) {
    const x = 3 + (i % 60) * 3.2;
    const y = 2.5 + Math.floor(i / 60) * 1.8;
    add(ent(`prop-${i}`, `Prop ${i}`, {
      Transform: tf(x, y),
      SpriteRenderer: sprite('hero', HERO_SHEET, i % 2 === 0 ? 'run' : 'idle', { orderInLayer: i % 4 }),
      Animator: {
        stateMachine: structuredClone(PLATFORMER_SM), clip: '', currentState: i % 2 === 0 ? 'run' : 'idle',
        parameters: { speed: i % 2 === 0 ? 5 : 0, grounded: true, verticalVelocity: 0, jump: false },
        playing: true, speed: 1, rootMotion: false,
      },
    }));
  }
  add(ent('quest-finish', 'Quest: Reach the flag', {
    Transform: tf(0, 0),
    Quest: { questId: 'finish', title: 'Reach the flag', objectiveKind: 'reach', targetId: 'goal', count: 1, rewardItemId: '' },
  }));
  add(goal(195, 2));
  return scene;
}

const isMain = process.argv[1]?.endsWith('build-g2-sample.mts');
if (isMain) {
  const base = path.resolve(process.cwd(), 'samples/g2-twod');
  const assetFiles = ['hero.png', 'enemy.png', 'tiles.png', 'tiles2.png', 'crystal.png', 'flag.png', 'robot.png'];
  const index = Object.fromEntries(assetFiles.map((f) => [f.replace('.png', ''), f]));
  for (const [dir, scene] of [['play', buildSampleScene()], ['reuse', buildReuseScene()], ['perf', buildPerfScene()]] as const) {
    const root = path.join(base, dir);
    fs.mkdirSync(path.join(root, 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'scenes/scene1.json'), serializeScene(scene));
    for (const f of assetFiles) fs.copyFileSync(path.join(base, 'assets', f), path.join(root, 'assets', f));
    fs.writeFileSync(path.join(root, 'assets/index.json'), JSON.stringify(index, null, 2));
    console.log(`${dir}: scene + assets written`);
  }
}
