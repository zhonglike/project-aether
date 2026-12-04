// Shared M6 demo scene builder: constructs playable SceneData in-process via
// the real M0 command definitions (terrain + world commands), then adds
// gameplay entities (player start, pickups, NPC, quests, triggers).
// Used by runtime tests, IT-03/IT-04 and the player-shell seed script.

import {
  CommandRegistry, builtinRegistry, emptyScene,
  type SceneData,
} from '../packages/engine-core/src/index.js';

const commands = new CommandRegistry();
const registry = builtinRegistry();

function apply(scene: SceneData, type: string, params: Record<string, unknown>): void {
  const def = commands.get(type);
  if (!def) throw new Error(`unknown command ${type}`);
  const canonical = def.canonicalize ? def.canonicalize(params, scene) : params;
  def.validate(canonical, scene, { registry });
  def.apply(canonical, scene, { registry });
}

function entity(scene: SceneData, id: string, name: string, components: Record<string, Record<string, unknown>>): void {
  apply(scene, 'entity.create', { entityId: id, name });
  for (const [type, fields] of Object.entries(components)) {
    apply(scene, 'component.set', { entityId: id, componentType: type, fields });
  }
}

function sun(scene: SceneData): void {
  entity(scene, 'sun', 'Sun', {
    Transform: { position: { x: 60, y: 90, z: 40 }, rotation: { x: -50, y: 30, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    Light: { kind: 'directional', color: '#fff2dd', intensity: 1.7 },
  });
}

function crystal(scene: SceneData, id: string, x: number, z: number): void {
  entity(scene, id, 'Crystal', {
    Transform: { position: { x, y: 0, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'crystal', material: 'default', castShadow: true, receiveShadow: false },
    Interactable: { kind: 'pickup', itemId: 'crystal', prompt: '拾取水晶', range: 2.5, once: true },
    Item: { itemId: 'crystal', displayName: '水晶' },
  });
  apply(scene, 'entity.placeOnTerrain', { entityId: id, x, z });
}

/** Scene 1: town + river + bridge; collect 3 crystals, talk to villager, cross bridge. */
export function buildDemoScene1(): SceneData {
  const scene = emptyScene('scene1', 'Riverside Town');
  apply(scene, 'terrain.generate', {
    seed: 11, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 18,
    originX: -128, originZ: -128, waterLevel: -2,
  });
  apply(scene, 'world.generateTown', { prefix: 'town', cx: -30, cz: -20, radius: 26, seed: 5, buildingCount: 7 });
  apply(scene, 'world.buildRiver', {
    entityId: 'river-main', points: [{ x: 60, z: -95 }, { x: 48, z: -30 }, { x: 55, z: 30 }, { x: 44, z: 95 }], width: 7,
  });
  apply(scene, 'world.buildBridge', { entityId: 'bridge-main', from: { x: 30, z: 0 }, to: { x: 78, z: 0 }, width: 5 });
  apply(scene, 'world.buildRoad', { entityId: 'road-east', points: [{ x: -12, z: 0 }, { x: 30, z: 0 }], width: 5, surface: 'stone' });
  apply(scene, 'world.buildLake', { entityId: 'lake-south', cx: -55, cz: 55, radius: 16 });
  sun(scene);

  entity(scene, 'player-start', 'Player Start', {
    Transform: { position: { x: -14, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    PlayerStart: { yaw: -90 }, // face +X (toward the bridge)
  });

  crystal(scene, 'crystal-1', -20, -8);
  crystal(scene, 'crystal-2', 10, 5);
  crystal(scene, 'crystal-3', 84, 4);

  entity(scene, 'villager', 'Villager', {
    Transform: { position: { x: -28, y: 0, z: -14 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'capsule', material: 'default', castShadow: true, receiveShadow: false },
    Npc: {
      behavior: 'patrol', speed: 2, senseRange: 10,
      patrolPoints: [{ x: -28, z: -14 }, { x: -36, z: -24 }, { x: -24, z: -28 }, { x: -22, z: -16 }],
      displayName: '村民阿福',
    },
  });
  apply(scene, 'entity.placeOnTerrain', { entityId: 'villager', x: -28, z: -14 });

  entity(scene, 'quest-crystals', 'Quest: Crystals', {
    Quest: { questId: 'crystals', title: '收集 3 颗水晶', objectiveKind: 'collect', targetId: 'crystal', count: 3, rewardItemId: 'medal' },
  });
  entity(scene, 'quest-meet', 'Quest: Meet', {
    Quest: { questId: 'meet', title: '与村民阿福对话', objectiveKind: 'talk', targetId: 'villager', count: 1, rewardItemId: '' },
  });

  entity(scene, 'bridge-exit', 'Bridge Exit', {
    Transform: { position: { x: 80, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    Trigger: { action: 'sceneSwitch', message: '你穿过桥，来到对岸。', questId: '', targetScene: 'scene2', radius: 3, once: true },
  });
  return scene;
}

/** Scene 2: far shore; one crystal + a return switch. */
export function buildDemoScene2(): SceneData {
  const scene = emptyScene('scene2', 'Far Shore');
  apply(scene, 'terrain.generate', {
    seed: 3, preset: 'plains', width: 65, depth: 65, cellSize: 2, amplitude: 6,
    originX: -64, originZ: -64, waterLevel: -3,
  });
  sun(scene);
  entity(scene, 'player-start', 'Player Start', {
    Transform: { position: { x: 0, y: 0, z: 6 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    PlayerStart: { yaw: 0 },
  });
  crystal(scene, 'crystal-4', 6, -6);
  entity(scene, 'welcome', 'Welcome', {
    Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    Trigger: { action: 'message', message: '对岸风光不错。再收集一颗水晶吧。', questId: '', targetScene: '', radius: 4, once: true },
  });
  entity(scene, 'return-gate', 'Return Gate', {
    Transform: { position: { x: 0, y: 0, z: 12 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    Trigger: { action: 'sceneSwitch', message: '回到小镇。', questId: '', targetScene: 'scene1', radius: 3, once: false },
  });
  return scene;
}
