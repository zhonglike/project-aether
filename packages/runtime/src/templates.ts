// 10 game templates (M31): each returns a valid SceneData with ground, player
// spawn, camera, lights and genre props. M6 runtime drives gameplay on top.
import { emptyScene, newUuid, type EntityData, type SceneData } from '@aether/engine-core';

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  genre: string;
}

export const TEMPLATES: TemplateInfo[] = [
  { id: 'empty', name: '空场景', description: '只有地面与光源的最小场景', genre: 'sandbox' },
  { id: 'fps', name: '第一人称射击', description: '掩体、靶场与玩家出生点', genre: 'fps' },
  { id: 'tps', name: '第三人称动作', description: '竞技场与敌人出生点', genre: 'action' },
  { id: 'platformer', name: '平台跳跃', description: '多层平台与终点旗帜', genre: 'platformer' },
  { id: 'racing', name: '竞速', description: '环形赛道与发车点', genre: 'racing' },
  { id: 'rpg', name: '角色扮演', description: '村庄广场、NPC 与任务点', genre: 'rpg' },
  { id: 'puzzle', name: '解谜', description: '机关房间与可交互方块', genre: 'puzzle' },
  { id: 'tower-defense', name: '塔防', description: '蜿蜒路径与塔位', genre: 'strategy' },
  { id: 'sandbox', name: '沙盒建造', description: '开阔地形与建造材料堆', genre: 'sandbox' },
  { id: 'horror', name: '恐怖探索', description: '昏暗走廊与手电光源', genre: 'horror' },
];

function ent(name: string, pos: [number, number, number], comps: Record<string, Record<string, unknown>>, tags: string[] = []): EntityData {
  return {
    id: newUuid(), name, parentId: null, tags, visible: true,
    components: {
      Transform: { position: { x: pos[0], y: pos[1], z: pos[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      ...comps,
    },
  };
}

function box(name: string, pos: [number, number, number], scale: [number, number, number], material: string, tags: string[] = []): EntityData {
  const e = ent(name, pos, {
    MeshRenderer: { material, castShadow: true, receiveShadow: true },
    Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
  }, tags);
  (e.components['Transform'] as Record<string, unknown>)['scale'] = { x: scale[0], y: scale[1], z: scale[2] };
  return e;
}

function playerSpawn(pos: [number, number, number]): EntityData {
  return ent('PlayerSpawn', pos, {
    Camera: { fov: 65, near: 0.1, far: 500 },
    Collider: { shape: 'capsule', size: { x: 0.7, y: 1.8, z: 0.7 }, isTrigger: false },
    Rigidbody: { mass: 1, kinematic: true },
  }, ['player']);
}

function sun(): EntityData {
  return ent('Sun', [8, 14, 6], { Light: { kind: 'directional', color: '#fff2dd', intensity: 1.4 } });
}

function base(scene: SceneData): void {
  for (const e of [box('Ground', [0, -0.25, 0], [40, 0.5, 40], 'stone', ['ground']), sun(), playerSpawn([0, 1, 6])]) {
    scene.entities[e.id] = e;
  }
}

export function createFromTemplate(templateId: string, sceneName: string): SceneData {
  const scene = emptyScene(newUuid(), sceneName);
  scene.settings['template'] = templateId;
  base(scene);
  const add = (e: EntityData) => { scene.entities[e.id] = e; };

  switch (templateId) {
    case 'empty':
      break;
    case 'fps':
      add(box('Cover1', [-3, 0.5, 0], [2, 1, 0.5], 'wood', ['cover']));
      add(box('Cover2', [3, 0.5, -2], [2, 1, 0.5], 'wood', ['cover']));
      add(box('Target1', [0, 1, -8], [0.8, 1.6, 0.2], 'plastic', ['target']));
      add(box('Target2', [4, 1, -9], [0.8, 1.6, 0.2], 'plastic', ['target']));
      break;
    case 'tps':
      add(box('ArenaWallN', [0, 1, -8], [16, 2, 0.5], 'stone'));
      add(box('ArenaWallS', [0, 1, 8], [16, 2, 0.5], 'stone'));
      add(ent('EnemySpawn', [0, 1, -5], {}, ['enemy-spawn']));
      break;
    case 'platformer':
      add(box('Platform1', [0, 1, 0], [4, 0.4, 3], 'wood', ['platform']));
      add(box('Platform2', [4, 2.2, 0], [3, 0.4, 3], 'wood', ['platform']));
      add(box('Platform3', [8, 3.4, 0], [3, 0.4, 3], 'wood', ['platform']));
      add(box('GoalFlag', [8, 4.2, 0], [0.2, 1.2, 0.2], 'emissive', ['goal']));
      break;
    case 'racing':
      add(box('TrackStraight', [0, 0.05, 0], [6, 0.1, 30], 'stone', ['track']));
      add(box('StartLine', [0, 0.12, 12], [6, 0.05, 1], 'emissive', ['start']));
      add(ent('CarSpawn', [0, 0.6, 12], {}, ['vehicle-spawn']));
      break;
    case 'rpg':
      add(box('House1', [-5, 1.5, -4], [4, 3, 4], 'wood', ['building']));
      add(box('House2', [5, 1.5, -4], [4, 3, 4], 'wood', ['building']));
      add(ent('NPC_Elder', [0, 1, -2], {}, ['npc']));
      add(ent('QuestPoint', [0, 1.2, -2], {}, ['quest']));
      break;
    case 'puzzle':
      add(box('RoomWall', [0, 1.5, -5], [10, 3, 0.5], 'stone'));
      add(box('PushBlock', [1, 0.5, 0], [1, 1, 1], 'metal', ['pushable']));
      add(box('Switch', [-2, 0.2, -2], [1, 0.2, 1], 'emissive', ['switch']));
      break;
    case 'tower-defense':
      add(box('Path', [0, 0.05, 0], [2, 0.1, 24], 'wood', ['path']));
      add(ent('TowerSlot1', [-3, 0.5, 4], {}, ['tower-slot']));
      add(ent('TowerSlot2', [3, 0.5, -4], {}, ['tower-slot']));
      add(ent('EnemyGate', [0, 1, -12], {}, ['enemy-spawn']));
      break;
    case 'sandbox':
      add(box('MaterialPile', [3, 0.5, 3], [2, 1, 2], 'wood', ['resource']));
      add(box('MaterialPile2', [-3, 0.5, 3], [2, 1, 2], 'stone', ['resource']));
      break;
    case 'horror':
      add(box('CorridorWallL', [-2, 1.5, 0], [0.4, 3, 20], 'stone'));
      add(box('CorridorWallR', [2, 1.5, 0], [0.4, 3, 20], 'stone'));
      add(ent('Flashlight', [0, 1.6, 6], { Light: { kind: 'spot', color: '#ffe9c4', intensity: 1.2 } }, ['flashlight']));
      break;
    default:
      throw new Error(`unknown template ${templateId}`);
  }
  return scene;
}
