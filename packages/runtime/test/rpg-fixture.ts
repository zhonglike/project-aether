// Shared G1 RPG test fixtures: village + field scenes authored
// through the real M0 path (rpg.setDatabase + rpg.setActor).
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  validateSceneData,
  type EntityData, type RpgDatabase, type SceneData,
} from '@aether/engine-core';

function ent(id: string, name: string, components: EntityData['components']): EntityData {
  return { id, name, parentId: null, tags: [], components };
}
function tf(x: number, y: number): Record<string, unknown> {
  return { position: { x, y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
}
const SHEET = {
  frameWidth: 32, frameHeight: 32, columns: 4, rows: 2,
  animations: [
    { name: 'idle', frames: [0, 1], fps: 4, loop: true },
    { name: 'walk', frames: [2, 3, 4, 5], fps: 8, loop: true },
  ],
};
const SM = {
  initialState: 'idle',
  parameters: [
    { name: 'speed', type: 'float', default: 0 },
    { name: 'grounded', type: 'bool', default: true },
  ],
  states: [
    { name: 'idle', clip: 'idle', loop: true, blendIn: 0 },
    { name: 'walk', clip: 'walk', loop: true, blendIn: 0 },
  ],
  transitions: [
    { from: 'idle', to: 'walk', conditions: [{ param: 'speed', op: '>', value: 0.1 }] },
    { from: 'walk', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] },
  ],
};
function sprite(assetId: string): Record<string, unknown> {
  return {
    texture: { assetId }, sheet: structuredClone(SHEET), animation: 'idle', frame: 0,
    flipX: false, flipY: false, layer: 'Default', orderInLayer: 0, ySort: false,
    pivotX: 0.5, pivotY: 0.5, playing: true, speed: 1, color: '#ffffff',
  };
}
function animator(): Record<string, unknown> {
  return { stateMachine: structuredClone(SM), clip: '', currentState: 'idle', parameters: { speed: 0, grounded: true }, playing: true, speed: 1, rootMotion: false };
}

export const RPG_DB: RpgDatabase = {
  classes: [{
    id: 'hero', name: 'Hero',
    base: { maxHp: 40, maxMp: 10, atk: 8, def: 4, mag: 6, spd: 5, luk: 3 },
    growth: { maxHp: 8, maxMp: 2, atk: 2, def: 1, mag: 2, spd: 1, luk: 0 },
    xpBase: 20, xpGrowthPct: 50, maxLevel: 10, skillPointsPerLevel: 1,
  }],
  items: [
    { id: 'potion', name: 'Potion', kind: 'consumable', stackable: true, maxStack: 10, effects: [{ kind: 'healHp', amount: 20 }], price: 10, sellable: true },
    { id: 'sword', name: 'Sword', kind: 'equipment', stackable: false, maxStack: 1, slot: 'weapon', mods: { flat: { atk: 5 } }, price: 50, sellable: true },
    { id: 'armor', name: 'Armor', kind: 'equipment', stackable: false, maxStack: 1, slot: 'armor', mods: { flat: { def: 4, maxHp: 10 } }, price: 60, sellable: true },
    { id: 'slime-gel', name: 'Slime Gel', kind: 'material', stackable: true, maxStack: 20, price: 3, sellable: true },
  ],
  skills: [
    { id: 'fire', name: 'Fire', mpCost: 3, kind: 'damage', power: 140, stat: 'mag', target: 'enemy', unlockLevel: 1, pointCost: 1 },
    { id: 'heal', name: 'Heal', mpCost: 4, kind: 'heal', power: 120, stat: 'mag', target: 'ally', unlockLevel: 1, pointCost: 1 },
  ],
  enemies: [
    { id: 'slime', name: 'Slime', level: 1, stats: { maxHp: 18, maxMp: 0, atk: 5, def: 1, mag: 0, spd: 3, luk: 0 }, xpReward: 12, goldReward: 6, drops: [{ itemId: 'slime-gel', chancePct: 100, count: 1 }], ai: 'aggressive', skills: [] },
    { id: 'golem', name: 'Golem', level: 3, stats: { maxHp: 70, maxMp: 10, atk: 10, def: 5, mag: 4, spd: 2, luk: 0 }, xpReward: 60, goldReward: 40, drops: [{ itemId: 'potion', chancePct: 100, count: 2 }], ai: 'cautious', skills: ['heal'] },
  ],
  quests: [
    {
      id: 'slime-trouble', title: 'Slime Trouble',
      objectives: [{ kind: 'kill', targetId: 'slime', count: 2 }],
      rewards: { xp: 25, gold: 30, items: [{ itemId: 'potion', count: 1 }] },
    },
    {
      id: 'golem-menace', title: 'Golem Menace',
      objectives: [{ kind: 'kill', targetId: 'golem', count: 1 }],
      rewards: { xp: 50, gold: 100, items: [] },
      prereqQuestId: 'slime-trouble',
    },
  ],
  shops: [{
    id: 'village-shop', name: 'Village Shop', sellRatePct: 50,
    stock: [{ itemId: 'potion', stock: null }, { itemId: 'sword', stock: 1 }, { itemId: 'armor', stock: 1 }],
  }],
  dialogues: [
    {
      id: 'elder', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Elder', text: 'Slimes trouble us. Will you help?',
          choices: [
            { text: 'I will help', next: 'accepted', condition: { kind: 'questStatus', questId: 'slime-trouble', status: 'notAccepted' }, effects: [{ kind: 'acceptQuest', questId: 'slime-trouble' }] },
            { text: 'Slimes defeated', next: 'thanks', condition: { kind: 'questStatus', questId: 'slime-trouble', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'slime-trouble' }, { kind: 'acceptQuest', questId: 'golem-menace' }] },
            { text: 'Golem defeated', next: 'victory', condition: { kind: 'questStatus', questId: 'golem-menace', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'golem-menace' }] },
            { text: 'Goodbye', next: 'end' },
          ],
        },
        { id: 'accepted', speaker: 'Elder', text: 'Thank you, hero.', next: 'end' },
        { id: 'thanks', speaker: 'Elder', text: 'Splendid! But a golem lurks...', next: 'end' },
        { id: 'victory', speaker: 'Elder', text: 'The village is safe!', next: 'end' },
        { id: 'end', speaker: 'Elder', text: 'Farewell.' },
      ],
    },
    {
      id: 'shopkeeper', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Shopkeeper', text: 'Welcome!',
          choices: [
            { text: 'Browse wares', next: 'end', effects: [{ kind: 'openShop', shopId: 'village-shop' }] },
            { text: 'Leave', next: 'end' },
          ],
        },
        { id: 'end', speaker: 'Shopkeeper', text: 'Come again.' },
      ],
    },
    {
      id: 'innkeeper', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Innkeeper', text: 'Rest for 5 gold?',
          choices: [
            { text: 'Rest', next: 'rested', effects: [{ kind: 'rest', cost: 5 }] },
            { text: 'Leave', next: 'end' },
          ],
        },
        { id: 'rested', speaker: 'Innkeeper', text: 'Sleep well.', next: 'end' },
        { id: 'end', speaker: 'Innkeeper', text: 'Farewell.' },
      ],
    },
  ],
};

function tilemap(W: number, H: number): EntityData {
  const tiles = new Array(W * H).fill(1);
  for (let x = 0; x < W; x++) { tiles[x] = 2; tiles[(H - 1) * W + x] = 2; }
  for (let y = 0; y < H; y++) { tiles[y * W] = 2; tiles[y * W + W - 1] = 2; }
  return ent('map', 'Map', {
    Transform: tf(0, 0),
    Tilemap: {
      tileset: { name: 't', tileWidth: 32, tileHeight: 32, columns: 4, tiles: [{ id: 1, solid: false }, { id: 2, solid: true }] },
      texture: { assetId: 'tiles' },
      width: W, height: H, tileSize: 1,
      layers: [{ name: 'ground', collision: true, tiles }],
    },
  });
}

async function authorRpg(scene: SceneData, actorParams: Record<string, unknown>): Promise<SceneData> {
  const persistence = new MemoryPersistence(structuredClone(scene));
  const ex = new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(), persistence,
    initialGrants: { owner: ['scene.edit'] },
  });
  let n = 0;
  const sub = async (type: string, params: Record<string, unknown>) => {
    const r = await ex.submit({ commandId: `author-${++n}`, actor: 'owner', baseRevision: ex.currentRevision, type, params });
    if (r.status !== 'committed') throw new Error(`author ${type} rejected: ${r.status === 'rejected' ? r.message : r.status}`);
  };
  await sub('rpg.setDatabase', { database: RPG_DB });
  await sub('rpg.setActor', actorParams);
  const out = ex.getState();
  validateSceneData(structuredClone(out));
  return out;
}

export async function buildVillage(): Promise<SceneData> {
  const scene = emptyScene('village', 'Village');
  scene.settings = {
    twoD: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background: '#2e4a2e' },
    rpgDropSprite: sprite('drop'),
  };
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  add(tilemap(20, 12));
  add(ent('hero', 'Hero', {
    Transform: tf(2.5, 2.5),
    PlayerStart: { yaw: 0 },
    SpriteRenderer: sprite('hero'),
    Animator: animator(),
    Collider2D: { shape: 'aabb', sizeX: 0.7, sizeY: 0.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: false },
    RpgActor: { classId: '', level: 1, xp: 0, hp: 1, mp: 0, gold: 0, capacity: 8, storageCapacity: 4, skillPoints: 0, learnedSkills: [], quests: {}, flags: {}, statusEffects: [], battleSeq: 0 },
  }));
  add(ent('cam', 'Camera', {
    Transform: tf(10, 6),
    Camera2D: { zoom: 1, viewHeight: 10, followEntityId: '__player', smoothing: 0, bounds: null, offsetX: 0, offsetY: 0 },
  }));
  add(ent('elder', 'Elder', {
    Transform: tf(5.5, 8.5), SpriteRenderer: sprite('elder'), Animator: animator(),
    RpgNpc: { dialogueId: 'elder', shopId: '', displayName: 'Elder', innCost: 0 },
  }));
  add(ent('shopkeeper', 'Shopkeeper', {
    Transform: tf(10.5, 8.5), SpriteRenderer: sprite('shopkeeper'), Animator: animator(),
    RpgNpc: { dialogueId: 'shopkeeper', shopId: 'village-shop', displayName: 'Shopkeeper', innCost: 0 },
  }));
  add(ent('innkeeper', 'Innkeeper', {
    Transform: tf(15.5, 8.5), SpriteRenderer: sprite('innkeeper'), Animator: animator(),
    RpgNpc: { dialogueId: 'innkeeper', shopId: '', displayName: 'Innkeeper', innCost: 5 },
  }));
  add(ent('gate-field', 'Gate to Field', {
    Transform: tf(18.5, 5.5),
    Trigger: { action: 'sceneSwitch', message: '', questId: '', targetScene: 'field', radius: 0.8, once: false },
  }));
  return authorRpg(scene, {
    entityId: 'hero', classId: 'hero', level: 1, gold: 100, capacity: 8, storageCapacity: 4,
    inventory: [{ itemId: 'potion', count: 2 }],
  });
}

export async function buildField(): Promise<SceneData> {
  const scene = emptyScene('field', 'Field');
  scene.settings = {
    twoD: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background: '#3a5a3a' },
    rpgDropSprite: sprite('drop'),
  };
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  add(tilemap(24, 14));
  add(ent('hero', 'Hero', {
    Transform: tf(2.5, 7.5),
    PlayerStart: { yaw: 0 },
    SpriteRenderer: sprite('hero'),
    Animator: animator(),
    Collider2D: { shape: 'aabb', sizeX: 0.7, sizeY: 0.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: false },
    RpgActor: { classId: '', level: 1, xp: 0, hp: 1, mp: 0, gold: 0, capacity: 8, storageCapacity: 4, skillPoints: 0, learnedSkills: [], quests: {}, flags: {}, statusEffects: [], battleSeq: 0 },
  }));
  add(ent('cam', 'Camera', {
    Transform: tf(12, 7),
    Camera2D: { zoom: 1, viewHeight: 10, followEntityId: '__player', smoothing: 0, bounds: null, offsetX: 0, offsetY: 0 },
  }));
  add(ent('slime1', 'Slime', {
    Transform: tf(8.5, 7.5), SpriteRenderer: sprite('slime'), Animator: animator(),
    RpgEnemy: { enemyDefId: 'slime', groupId: 'slimes', behavior: 'chase', senseRange: 4, speed: 1.6, patrolPoints: [], respawn: false, fleeAllowed: true },
  }));
  add(ent('slime2', 'Slime', {
    Transform: tf(9.5, 8.5), SpriteRenderer: sprite('slime'), Animator: animator(),
    RpgEnemy: { enemyDefId: 'slime', groupId: 'slimes', behavior: 'chase', senseRange: 4, speed: 1.6, patrolPoints: [], respawn: false, fleeAllowed: true },
  }));
  add(ent('golem1', 'Golem', {
    Transform: tf(20.5, 7.5), SpriteRenderer: sprite('golem'), Animator: animator(),
    RpgEnemy: { enemyDefId: 'golem', groupId: '', behavior: 'chase', senseRange: 4, speed: 1.2, patrolPoints: [], respawn: false, fleeAllowed: false },
  }));
  add(ent('gate-village', 'Gate to Village', {
    Transform: tf(1.5, 7.5),
    Trigger: { action: 'sceneSwitch', message: '', questId: '', targetScene: 'village', radius: 0.8, once: false },
  }));
  return authorRpg(scene, {
    entityId: 'hero', classId: 'hero', level: 1, gold: 0, capacity: 8, storageCapacity: 4,
  });
}

