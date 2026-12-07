// G3 sample scene builder (2.3.0): builds the playable skeletal-
// animation sample scene + a reuse scene (second hierarchy) as scene
// JSON, using the same component shapes the editor/M0 produce. The
// M0-command path for these scenes is proven separately in
// tests/e2e-g3-animation.mts.
//
//   ./node_modules/.bin/tsx tools/build-g3-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { emptyScene, serializeScene, createGrid, type EntityData, type SceneData } from '../packages/engine-core/src/index.js';

function ent(id: string, name: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name, parentId: null, tags, components };
}
function transform(x: number, y: number, z: number, ry = 0, sx = 1, sy = 1, sz = 1): Record<string, unknown> {
  return { position: { x, y, z }, rotation: { x: 0, y: ry, z: 0 }, scale: { x: sx, y: sy, z: sz } };
}

export const HERO_STATE_MACHINE = {
  initialState: 'idle',
  parameters: [
    { name: 'speed', type: 'float', default: 0 },
    { name: 'grounded', type: 'bool', default: true },
    { name: 'verticalVelocity', type: 'float', default: 0 },
    { name: 'jump', type: 'trigger', default: false },
  ],
  states: [
    { name: 'idle', clip: 'idle', loop: true, blendIn: 0.15 },
    { name: 'walk', clip: 'walk', loop: true, blendIn: 0.15 },
    { name: 'run', clip: 'run', loop: true, blendIn: 0.15 },
    { name: 'jump', clip: 'jump', loop: false, blendIn: 0.05 },
    { name: 'fall', clip: 'fall', loop: true, blendIn: 0.1 },
  ],
  transitions: [
    { from: 'idle', to: 'walk', conditions: [{ param: 'speed', op: '>', value: 0.1 }, { param: 'grounded', op: '==', value: true }] },
    { from: 'walk', to: 'run', conditions: [{ param: 'speed', op: '>', value: 3.0 }] },
    { from: 'run', to: 'walk', conditions: [{ param: 'speed', op: '<=', value: 3.0 }] },
    { from: 'walk', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] },
    { from: '*', to: 'jump', conditions: [{ param: 'jump', op: '==', value: true }] },
    { from: 'jump', to: 'fall', conditions: [{ param: 'verticalVelocity', op: '<=', value: 0.5 }, { param: 'grounded', op: '==', value: false }] },
    { from: 'fall', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }] },
    { from: 'jump', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }], exitTime: 0.8 },
  ],
};

export const ROBOT_STATE_MACHINE = {
  initialState: 'idle',
  parameters: [{ name: 'speed', type: 'float', default: 0 }],
  states: [
    { name: 'idle', clip: 'idle', loop: true, blendIn: 0.2 },
    { name: 'walk', clip: 'walk', loop: true, blendIn: 0.2 },
  ],
  transitions: [
    { from: 'idle', to: 'walk', conditions: [{ param: 'speed', op: '>', value: 0.05 }] },
    { from: 'walk', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.05 }] },
  ],
};

function heroAnimator(): Record<string, unknown> {
  return {
    stateMachine: structuredClone(HERO_STATE_MACHINE),
    clip: '',
    currentState: 'idle',
    parameters: { speed: 0, grounded: true, verticalVelocity: 0, jump: false },
    playing: true,
    speed: 1,
    rootMotion: true,
  };
}

function robotAnimator(): Record<string, unknown> {
  return {
    stateMachine: structuredClone(ROBOT_STATE_MACHINE),
    clip: '',
    currentState: 'idle',
    parameters: { speed: 0 },
    playing: true,
    speed: 1,
    rootMotion: false,
  };
}

export function buildSampleScene(): SceneData {
  const scene = emptyScene('scene1', 'G3 Animation Sample');
  scene.settings = {
    runtime: { walkSpeed: 2.2, sprintMultiplier: 2.0, thirdPersonDistance: 6 },
    rootMotionDrive: true,
    autoTargets: [{ x: 6, z: 4 }, { x: -8, z: -6 }, { x: 14, z: -10 }, { x: 18, z: 8 }],
    materials: {
      ground: { color: '#3d4a3a', roughness: 0.95 },
      crystal: { color: '#39d0e8', emissive: '#1a7f99', roughness: 0.2 },
      goal: { color: '#f0b429', emissive: '#8a5f00', roughness: 0.4 },
    },
  };
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  scene.terrain = { grid: createGrid(41, 41, 2, -40, -40, 0) };
  add(ent('sun', 'Sun', {
    Transform: transform(8, 14, 6),
    Light: { kind: 'directional', color: '#fff2d8', intensity: 1.2 },
  }));
  add(ent('start', 'Player Start', {
    Transform: transform(0, 0.1, 0),
    PlayerStart: { yaw: 0 },
    MeshRenderer: { mesh: { assetId: 'hero' }, primitive: '', material: 'default', castShadow: true, receiveShadow: false },
    Animator: heroAnimator(),
  }, ['player-start']));
  const crystals: [string, number, number][] = [['crystal1', 6, 4], ['crystal2', -8, -6], ['crystal3', 14, -10]];
  for (const [id, x, z] of crystals) {
    add(ent(id, 'Crystal', {
      Transform: transform(x, 0.9, z),
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'crystal', material: 'crystal', castShadow: false, receiveShadow: false },
      Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Pick up crystal', range: 2.2, once: true },
      Item: { itemId: 'crystal', displayName: 'Crystal' },
    }));
  }
  add(ent('quest', 'Quest', {
    Transform: transform(0, 0, 0),
    Quest: { questId: 'collect-crystals', title: 'Collect 3 crystals', objectiveKind: 'collect', targetId: 'crystal', count: 3, rewardItemId: '' },
  }));
  add(ent('goal', 'Goal', {
    Transform: transform(18, 0.6, 8),
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'cylinder', material: 'goal', castShadow: false, receiveShadow: false },
    Trigger: { action: 'message', message: 'You reached the goal — sample complete!', questId: '', targetScene: '', radius: 2.5, once: true },
  }));
  add(ent('robot', 'Patrol Robot', {
    Transform: transform(4, 0, 6),
    MeshRenderer: { mesh: { assetId: 'robot' }, primitive: '', material: 'default', castShadow: true, receiveShadow: false },
    Animator: robotAnimator(),
    Npc: {
      behavior: 'patrol', speed: 1.5, senseRange: 0,
      patrolPoints: [{ x: 4, z: 6 }, { x: -4, z: 6 }, { x: -4, z: -2 }, { x: 4, z: -2 }],
      displayName: 'Patrol Robot',
    },
  }));
  // A few landmark blocks so movement is readable on screen.
  add(ent('block1', 'Block', {
    Transform: transform(3, 0.5, -3, 0, 1, 1, 1),
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default', castShadow: true, receiveShadow: true },
    Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
  }));
  add(ent('block2', 'Block', {
    Transform: transform(-5, 0.75, 3, 30, 1.5, 1.5, 1.5),
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default', castShadow: true, receiveShadow: true },
    Collider: { shape: 'box', size: { x: 1.5, y: 1.5, z: 1.5 }, isTrigger: false },
  }));
  return scene;
}

export function buildReuseScene(): SceneData {
  const scene = emptyScene('scene1', 'G3 Reuse Scene (robot hierarchy)');
  scene.settings = {
    runtime: { walkSpeed: 2.2, sprintMultiplier: 2.0 },
    autoTargets: [{ x: 5, z: 0 }],
  };
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  scene.terrain = { grid: createGrid(21, 21, 2, -20, -20, 0) };
  add(ent('sun', 'Sun', {
    Transform: transform(6, 12, 4),
    Light: { kind: 'directional', color: '#ffffff', intensity: 1.1 },
  }));
  add(ent('start', 'Player Start', {
    Transform: transform(-4, 0.1, 0),
    PlayerStart: { yaw: 90 },
    MeshRenderer: { mesh: { assetId: 'robot' }, primitive: '', material: 'default', castShadow: true, receiveShadow: false },
    Animator: robotAnimator(),
  }, ['player-start']));
  add(ent('hero-npc', 'Hero NPC', {
    Transform: transform(2, 0, 3),
    MeshRenderer: { mesh: { assetId: 'hero' }, primitive: '', material: 'default', castShadow: true, receiveShadow: false },
    Animator: heroAnimator(),
    Npc: {
      behavior: 'patrol', speed: 2.2, senseRange: 0,
      patrolPoints: [{ x: 2, z: 3 }, { x: -2, z: 3 }],
      displayName: 'Hero NPC',
    },
  }));
  add(ent('quest', 'Quest', {
    Transform: transform(0, 0, 0),
    Quest: { questId: 'reach', title: 'Walk the robot', objectiveKind: 'reach', targetId: 'goal', count: 1, rewardItemId: '' },
  }));
  add(ent('goal', 'Goal', {
    Transform: transform(5, 0.6, 0),
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'cylinder', material: 'default', castShadow: false, receiveShadow: false },
    Trigger: { action: 'questComplete', message: '', questId: 'reach', targetScene: '', radius: 2.5, once: true },
  }));
  return scene;
}

export function buildPerfScene(count = 24): SceneData {
  const scene = emptyScene('scene1', 'G3 Perf Baseline (24 animated heroes)');
  scene.settings = { runtime: { walkSpeed: 2.2, sprintMultiplier: 2.0, thirdPersonDistance: 14 } };
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  scene.terrain = { grid: createGrid(31, 31, 2, -30, -30, 0) };
  add(ent('sun', 'Sun', {
    Transform: transform(8, 16, 6),
    Light: { kind: 'directional', color: '#ffffff', intensity: 1.2 },
  }));
  add(ent('start', 'Player Start', {
    Transform: transform(0, 0.1, 10),
    PlayerStart: { yaw: 180 },
    MeshRenderer: { mesh: { assetId: 'hero' }, primitive: '', material: 'default', castShadow: true, receiveShadow: false },
    Animator: heroAnimator(),
  }, ['player-start']));
  const cols = 6;
  for (let i = 0; i < count; i++) {
    const x = (i % cols) * 2.2 - 5.5;
    const z = Math.floor(i / cols) * 2.2 - 3;
    const anim = heroAnimator();
    anim['parameters'] = { speed: i % 3 === 0 ? 4.4 : 2.2, grounded: true, verticalVelocity: 0, jump: false };
    anim['rootMotion'] = false;
    add(ent(`hero-${i}`, `Hero ${i}`, {
      Transform: transform(x, 0, z, 180),
      MeshRenderer: { mesh: { assetId: 'hero' }, primitive: '', material: 'default', castShadow: true, receiveShadow: false },
      Animator: anim,
    }));
  }
  add(ent('quest', 'Quest', {
    Transform: transform(0, 0, 0),
    Quest: { questId: 'perf', title: 'Perf baseline', objectiveKind: 'reach', targetId: 'goal', count: 1, rewardItemId: '' },
  }));
  add(ent('goal', 'Goal', {
    Transform: transform(0, 0.6, -8),
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'cylinder', material: 'default', castShadow: false, receiveShadow: false },
    Trigger: { action: 'questComplete', message: '', questId: 'perf', targetScene: '', radius: 2.5, once: true },
  }));
  return scene;
}

const isMain = process.argv[1]?.endsWith('build-g3-sample.mts');
if (isMain) {
  const base = path.resolve(process.cwd(), 'samples/g3-animation');
  for (const [dir, scene] of [['play', buildSampleScene()], ['reuse', buildReuseScene()], ['perf', buildPerfScene()]] as const) {
    const root = path.join(base, dir);
    fs.mkdirSync(path.join(root, 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'scenes/scene1.json'), serializeScene(scene));
    for (const f of ['hero.glb', 'robot.glb']) {
      fs.copyFileSync(path.join(base, 'assets', f), path.join(root, 'assets', f));
    }
    fs.writeFileSync(path.join(root, 'assets/index.json'), JSON.stringify({ hero: 'hero.glb', robot: 'robot.glb' }, null, 2));
    console.log(`${dir}: scene + assets written`);
  }
}
