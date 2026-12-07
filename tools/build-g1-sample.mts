// G1 RPG sample builder (2.3.0): "Ember Village" — a completable
// short RPG across two scenes (village exploration + elder quest
// -> field battles -> shop equipment -> golem boss -> turn-in),
// the "Frost Harbor" reuse dataset (entirely different database:
// items/quests/enemies/dialogue, same framework), and a perf
// scene (60 NPCs + 20 patrolling enemies). RPG state is authored
// through real M0 commands (rpg.setDatabase + rpg.setActor); the
// pure-command authoring path from an empty scene is proven in
// tests/e2e-g1-rpg.mts.
//
//   ./node_modules/.bin/tsx tools/build-g1-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  serializeScene, validateSceneData,
  type EntityData, type RpgDatabase, type SceneData,
} from '../packages/engine-core/src/index.js';

function ent(id: string, name: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name, parentId: null, tags, components };
}
function tf(x: number, y: number): Record<string, unknown> {
  return { position: { x, y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
}

export const PERSON_SHEET = {
  frameWidth: 32, frameHeight: 32, columns: 4, rows: 2,
  animations: [
    { name: 'idle', frames: [0, 1], fps: 4, loop: true },
    { name: 'walk', frames: [2, 3, 4, 5], fps: 8, loop: true },
  ],
};
export const MONSTER_SHEET = {
  frameWidth: 32, frameHeight: 32, columns: 4, rows: 1,
  animations: [
    { name: 'idle', frames: [0, 1], fps: 4, loop: true },
    { name: 'walk', frames: [0, 1, 2, 3], fps: 6, loop: true },
  ],
};
export const RPG_SM = {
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

export const TILESET = {
  name: 'ember', tileWidth: 32, tileHeight: 32, columns: 4,
  tiles: [
    { id: 1, solid: false, name: 'grass' },
    { id: 2, solid: false, name: 'path' },
    { id: 3, solid: true, name: 'wall' },
    { id: 4, solid: true, name: 'water' },
    { id: 5, solid: false, name: 'wood' },
    { id: 6, solid: true, name: 'bush' },
    { id: 7, solid: true, name: 'stone' },
    { id: 8, solid: false, name: 'flowers' },
  ],
};
export const FROST_TILESET = {
  name: 'frost', tileWidth: 32, tileHeight: 32, columns: 4,
  tiles: [
    { id: 1, solid: false, name: 'snow' },
    { id: 2, solid: false, name: 'dockpath' },
    { id: 3, solid: true, name: 'wall' },
    { id: 4, solid: true, name: 'water' },
    { id: 5, solid: false, name: 'dock' },
    { id: 6, solid: true, name: 'pine' },
    { id: 7, solid: true, name: 'rock' },
    { id: 8, solid: false, name: 'iceflowers' },
  ],
};

function sprite(texture: string, sheet: unknown, animation: string): Record<string, unknown> {
  return {
    texture: { assetId: texture }, sheet: sheet ? structuredClone(sheet) : null,
    animation, frame: 0, flipX: false, flipY: false,
    layer: 'Default', orderInLayer: 1, ySort: true,
    pivotX: 0.5, pivotY: 0.5, playing: true, speed: 1, color: '#ffffff',
  };
}
function animator(): Record<string, unknown> {
  return {
    stateMachine: structuredClone(RPG_SM), clip: '', currentState: 'idle',
    parameters: { speed: 0, grounded: true }, playing: true, speed: 1, rootMotion: false,
  };
}
function heroEntity(x: number, y: number, texture = 'hero'): EntityData {
  return ent('hero', 'Hero', {
    Transform: tf(x, y),
    PlayerStart: { yaw: 0 },
    SpriteRenderer: sprite(texture, PERSON_SHEET, 'idle'),
    Animator: animator(),
    Collider2D: { shape: 'aabb', sizeX: 0.7, sizeY: 0.8, radius: 0.4, offsetX: 0, offsetY: 0, isTrigger: false },
    RpgActor: { classId: '', level: 1, xp: 0, hp: 1, mp: 0, gold: 0, capacity: 8, storageCapacity: 4, skillPoints: 0, learnedSkills: [], quests: {}, flags: {}, statusEffects: [], battleSeq: 0 },
  }, ['player-start']);
}
function npc(id: string, name: string, x: number, y: number, texture: string, dialogueId: string, shopId = '', innCost = 0): EntityData {
  return ent(id, name, {
    Transform: tf(x, y),
    SpriteRenderer: sprite(texture, PERSON_SHEET, 'idle'),
    Animator: animator(),
    RpgNpc: { dialogueId, shopId, displayName: name, innCost },
  });
}
function enemy(id: string, name: string, x: number, y: number, texture: string, defId: string, groupId: string, fleeAllowed = true, senseRange = 4.5): EntityData {
  return ent(id, name, {
    Transform: tf(x, y),
    SpriteRenderer: sprite(texture, MONSTER_SHEET, 'walk'),
    Animator: animator(),
    RpgEnemy: { enemyDefId: defId, groupId, behavior: 'chase', senseRange, speed: 1.7, patrolPoints: [], respawn: false, fleeAllowed },
  });
}
function camera(x: number, y: number): EntityData {
  return ent('cam', 'Camera', {
    Transform: tf(x, y),
    Camera2D: { zoom: 1, viewHeight: 10, followEntityId: '__player', smoothing: 0.12, bounds: null, offsetX: 0, offsetY: 0 },
  });
}
function gate(id: string, x: number, y: number, targetScene: string): EntityData {
  return ent(id, 'Gate', {
    Transform: tf(x, y),
    Trigger: { action: 'sceneSwitch', message: '', questId: '', targetScene, radius: 0.9, once: false },
  });
}

class MapBuilder {
  tiles: number[];
  constructor(readonly W: number, readonly H: number, floor = 1) {
    this.tiles = new Array(W * H).fill(floor);
  }
  set(x: number, y: number, id: number): void { this.tiles[y * this.W + x] = id; }
  rect(x0: number, y0: number, x1: number, y1: number, id: number): void {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.set(x, y, id);
  }
  border(id = 3): void {
    for (let x = 0; x < this.W; x++) { this.set(x, 0, id); this.set(x, this.H - 1, id); }
    for (let y = 0; y < this.H; y++) { this.set(0, y, id); this.set(this.W - 1, y, id); }
  }
  house(x0: number, y0: number, x1: number, y1: number, doorX: number): void {
    this.rect(x0, y0, x1, y1, 5);
    for (let x = x0; x <= x1; x++) { this.set(x, y0, 3); this.set(x, y1, 3); }
    for (let y = y0; y <= y1; y++) { this.set(x0, y, 3); this.set(x1, y, 3); }
    this.set(doorX, y0, 5);
  }
  entity(id: string, tileset: unknown, texture: string): EntityData {
    return ent(id, 'Map', {
      Transform: tf(0, 0),
      Tilemap: {
        tileset: structuredClone(tileset), texture: { assetId: texture },
        width: this.W, height: this.H, tileSize: 1,
        layers: [{ name: 'ground', collision: true, tiles: this.tiles }],
      },
    });
  }
}

async function authorRpg(scene: SceneData, db: RpgDatabase, actorParams: Record<string, unknown>): Promise<SceneData> {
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
  await sub('rpg.setDatabase', { database: db });
  await sub('rpg.setActor', actorParams);
  const out = ex.getState();
  validateSceneData(structuredClone(out));
  return out;
}

export const EMBER_DB: RpgDatabase = {
  classes: [{
    id: 'hero', name: 'Hero',
    base: { maxHp: 40, maxMp: 10, atk: 8, def: 4, mag: 6, spd: 5, luk: 3 },
    growth: { maxHp: 8, maxMp: 2, atk: 2, def: 1, mag: 2, spd: 1, luk: 0 },
    xpBase: 20, xpGrowthPct: 50, maxLevel: 10, skillPointsPerLevel: 1,
  }],
  items: [
    { id: 'potion', name: 'Potion', kind: 'consumable', stackable: true, maxStack: 10, effects: [{ kind: 'healHp', amount: 20 }], price: 10, sellable: true },
    { id: 'ether', name: 'Ether', kind: 'consumable', stackable: true, maxStack: 10, effects: [{ kind: 'healMp', amount: 8 }], price: 12, sellable: true },
    { id: 'antidote', name: 'Antidote', kind: 'consumable', stackable: true, maxStack: 10, effects: [{ kind: 'cureStatus', statusKind: 'poison' }], price: 8, sellable: true },
    { id: 'sword', name: 'Ember Sword', kind: 'equipment', stackable: false, maxStack: 1, slot: 'weapon', mods: { flat: { atk: 5 } }, price: 50, sellable: true },
    { id: 'armor', name: 'Ember Armor', kind: 'equipment', stackable: false, maxStack: 1, slot: 'armor', mods: { flat: { def: 4, maxHp: 10 } }, price: 60, sellable: true },
    { id: 'charm', name: 'Lucky Charm', kind: 'equipment', stackable: false, maxStack: 1, slot: 'accessory', mods: { flat: { luk: 4, spd: 1 } }, price: 40, sellable: true },
    { id: 'slime-gel', name: 'Slime Gel', kind: 'material', stackable: true, maxStack: 20, price: 3, sellable: true },
  ],
  skills: [
    { id: 'fire', name: 'Fire', mpCost: 3, kind: 'damage', power: 140, stat: 'mag', target: 'enemy', unlockLevel: 1, pointCost: 1 },
    { id: 'heal', name: 'Heal', mpCost: 4, kind: 'heal', power: 120, stat: 'mag', target: 'ally', unlockLevel: 1, pointCost: 1 },
    { id: 'poison-dart', name: 'Poison Dart', mpCost: 2, kind: 'status', power: 60, stat: 'atk', target: 'enemy', status: { kind: 'poison', turns: 3, power: 4, chancePct: 100 }, unlockLevel: 2, pointCost: 1 },
  ],
  enemies: [
    { id: 'slime', name: 'Slime', level: 1, stats: { maxHp: 18, maxMp: 0, atk: 5, def: 1, mag: 0, spd: 3, luk: 0 }, xpReward: 12, goldReward: 6, drops: [{ itemId: 'slime-gel', chancePct: 100, count: 1 }], ai: 'aggressive', skills: [] },
    { id: 'golem', name: 'Stone Golem', level: 3, stats: { maxHp: 70, maxMp: 10, atk: 10, def: 5, mag: 4, spd: 2, luk: 0 }, xpReward: 60, goldReward: 40, drops: [{ itemId: 'potion', chancePct: 100, count: 2 }], ai: 'cautious', skills: ['heal'] },
  ],
  quests: [
    {
      id: 'slime-trouble', title: 'Slime Trouble',
      objectives: [{ kind: 'kill', targetId: 'slime', count: 3 }],
      rewards: { xp: 25, gold: 30, items: [{ itemId: 'potion', count: 1 }] },
    },
    {
      id: 'golem-menace', title: 'Golem Menace',
      objectives: [{ kind: 'kill', targetId: 'golem', count: 1 }],
      rewards: { xp: 50, gold: 100, items: [{ itemId: 'charm', count: 1 }] },
      prereqQuestId: 'slime-trouble',
    },
  ],
  shops: [{
    id: 'ember-shop', name: 'Ember Shop', sellRatePct: 50,
    stock: [
      { itemId: 'potion', stock: null },
      { itemId: 'ether', stock: null },
      { itemId: 'sword', stock: 1 },
      { itemId: 'armor', stock: 1 },
      { itemId: 'charm', stock: 1 },
    ],
  }],
  dialogues: [
    {
      id: 'elder', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Elder Mira', text: 'Slimes have overrun the east field. Will you drive them off?',
          choices: [
            { text: 'I will help', next: 'accepted', condition: { kind: 'questStatus', questId: 'slime-trouble', status: 'notAccepted' }, effects: [{ kind: 'acceptQuest', questId: 'slime-trouble' }] },
            { text: 'The slimes are defeated', next: 'thanks', condition: { kind: 'questStatus', questId: 'slime-trouble', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'slime-trouble' }, { kind: 'acceptQuest', questId: 'golem-menace' }] },
            { text: 'The golem is defeated', next: 'victory', condition: { kind: 'questStatus', questId: 'golem-menace', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'golem-menace' }, { kind: 'setFlag', flag: 'game-complete', value: true }] },
            { text: 'Goodbye', next: 'end' },
          ],
        },
        { id: 'accepted', speaker: 'Elder Mira', text: 'Thank you. The field gate is east of the plaza. Buy a sword first!', next: 'end' },
        { id: 'thanks', speaker: 'Elder Mira', text: 'Splendid! But a stone golem has woken in the far east of the field...', next: 'end' },
        { id: 'victory', speaker: 'Elder Mira', text: 'Ember Village is safe again. You are a true hero!', next: 'end' },
        { id: 'end', speaker: 'Elder Mira', text: 'Farewell.' },
      ],
    },
    {
      id: 'shopkeeper', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Shopkeeper Bram', text: 'Welcome to the Ember Shop!',
          choices: [
            { text: 'Browse wares', next: 'end', effects: [{ kind: 'openShop', shopId: 'ember-shop' }] },
            { text: 'Leave', next: 'end' },
          ],
        },
        { id: 'end', speaker: 'Shopkeeper Bram', text: 'Come again!' },
      ],
    },
    {
      id: 'innkeeper', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Innkeeper Sana', text: 'Rest a night for 5 gold? Fully restores HP and MP.',
          choices: [
            { text: 'Rest (5 gold)', next: 'rested', effects: [{ kind: 'rest', cost: 5 }] },
            { text: 'Leave', next: 'end' },
          ],
        },
        { id: 'rested', speaker: 'Innkeeper Sana', text: 'Sleep well, hero.', next: 'end' },
        { id: 'end', speaker: 'Innkeeper Sana', text: 'Farewell.' },
      ],
    },
  ],
  initialInstances: [
    { defId: 'potion', count: 2, location: { kind: 'ground', sceneId: 'scene1', dropId: 'village-chest', x: 3.5, y: 3.5 } },
  ],
};

function rpgSettings(background: string): Record<string, unknown> {
  return {
    twoD: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background },
    autoBot: 'rpg',
    rpgDropSprite: sprite('drop', null, ''),
  };
}

export async function buildVillageScene(): Promise<SceneData> {
  const scene = emptyScene('scene1', 'Ember Village (G1 RPG sample)');
  scene.settings = rpgSettings('#2e4a2e');
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  const m = new MapBuilder(24, 14, 1);
  m.border(3);
  m.house(2, 10, 6, 12, 4); // elder house NW
  m.house(17, 10, 21, 12, 19); // shop NE
  m.house(17, 1, 21, 3, 19); // inn SE
  m.rect(2, 6, 21, 7, 2); // east-west path
  m.rect(11, 1, 12, 12, 2); // north-south path
  m.rect(11, 6, 12, 7, 7); // well (stone)
  for (const [x, y] of [[3, 5], [8, 11], [15, 4], [20, 6], [6, 2]] as const) m.set(x, y, 6);
  for (const [x, y] of [[5, 4], [14, 10], [9, 3]] as const) m.set(x, y, 8);
  m.set(23, 6, 2); m.set(23, 7, 2); // gate opening east
  add(m.entity('map', TILESET, 'tiles'));
  add(heroEntity(4.5, 6.5));
  add(camera(12, 7));
  add(npc('elder', 'Elder Mira', 5.5, 9.5, 'elder', 'elder'));
  add(npc('shopkeeper', 'Shopkeeper Bram', 19.5, 9.5, 'shopkeeper', 'shopkeeper', 'ember-shop'));
  add(npc('innkeeper', 'Innkeeper Sana', 19.5, 4.5, 'innkeeper', 'innkeeper', '', 5));
  add(gate('gate-field', 22.5, 6.5, 'field'));
  return authorRpg(scene, EMBER_DB, {
    entityId: 'hero', classId: 'hero', level: 1, gold: 100, capacity: 8, storageCapacity: 4,
    inventory: [{ itemId: 'potion', count: 2 }],
  });
}

export async function buildFieldScene(): Promise<SceneData> {
  const scene = emptyScene('field', 'Ember Field (G1 RPG sample)');
  scene.settings = rpgSettings('#3a5a3a');
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  const m = new MapBuilder(28, 16, 1);
  m.border(3);
  m.rect(1, 7, 26, 8, 2); // main path
  for (const [x, y] of [[6, 3], [7, 3], [6, 4], [10, 12], [11, 12], [16, 3], [17, 4], [20, 12], [21, 12]] as const) m.set(x, y, 6);
  for (const [x, y] of [[4, 11], [14, 5], [19, 9], [24, 4]] as const) m.set(x, y, 8);
  // Golem arena: partial stone ring east.
  m.rect(23, 4, 23, 11, 7);
  m.set(23, 7, 2); m.set(23, 8, 2);
  m.set(0, 7, 2); m.set(0, 8, 2); // gate opening west
  add(m.entity('map', TILESET, 'tiles'));
  add(heroEntity(2.5, 7.5));
  add(camera(12, 8));
  add(enemy('slime1', 'Slime', 12.5, 7.5, 'slime', 'slime', 'slimes'));
  add(enemy('slime2', 'Slime', 13.5, 8.5, 'slime', 'slime', 'slimes'));
  add(enemy('slime3', 'Slime', 12.5, 9.5, 'slime', 'slime', 'slimes'));
  add(enemy('golem1', 'Stone Golem', 25.5, 7.5, 'golem', 'golem', '', false, 5));
  add(gate('gate-village', 1.5, 7.5, 'scene1'));
  return authorRpg(scene, EMBER_DB, {
    entityId: 'hero', classId: 'hero', level: 1, gold: 0, capacity: 8, storageCapacity: 4,
  });
}

export const FROST_DB: RpgDatabase = {
  classes: [{
    id: 'sailor', name: 'Sailor',
    base: { maxHp: 46, maxMp: 8, atk: 9, def: 5, mag: 4, spd: 6, luk: 4 },
    growth: { maxHp: 9, maxMp: 1, atk: 2, def: 1, mag: 1, spd: 1, luk: 1 },
    xpBase: 18, xpGrowthPct: 60, maxLevel: 10, skillPointsPerLevel: 1,
  }],
  items: [
    { id: 'tonic', name: 'Sea Tonic', kind: 'consumable', stackable: true, maxStack: 10, effects: [{ kind: 'healHp', amount: 24 }], price: 12, sellable: true },
    { id: 'frost-blade', name: 'Frost Blade', kind: 'equipment', stackable: false, maxStack: 1, slot: 'weapon', mods: { flat: { atk: 6 } }, price: 60, sellable: true },
    { id: 'parka', name: 'Parka', kind: 'equipment', stackable: false, maxStack: 1, slot: 'armor', mods: { flat: { def: 5, maxHp: 8 } }, price: 70, sellable: true },
    { id: 'wolf-pelt', name: 'Wolf Pelt', kind: 'material', stackable: true, maxStack: 20, price: 5, sellable: true },
  ],
  skills: [
    { id: 'gust', name: 'Gale Gust', mpCost: 3, kind: 'damage', power: 130, stat: 'mag', target: 'enemy', unlockLevel: 1, pointCost: 1 },
  ],
  enemies: [
    { id: 'wolf', name: 'Snow Wolf', level: 1, stats: { maxHp: 20, maxMp: 0, atk: 6, def: 2, mag: 0, spd: 6, luk: 0 }, xpReward: 11, goldReward: 7, drops: [{ itemId: 'wolf-pelt', chancePct: 100, count: 1 }], ai: 'aggressive', skills: [] },
    { id: 'yeti', name: 'Yeti', level: 3, stats: { maxHp: 80, maxMp: 0, atk: 11, def: 5, mag: 0, spd: 3, luk: 0 }, xpReward: 55, goldReward: 45, drops: [{ itemId: 'tonic', chancePct: 100, count: 2 }], ai: 'aggressive', skills: [] },
  ],
  quests: [
    {
      id: 'wolf-trouble', title: 'Wolf Trouble',
      objectives: [{ kind: 'kill', targetId: 'wolf', count: 2 }],
      rewards: { xp: 20, gold: 35, items: [{ itemId: 'tonic', count: 1 }] },
    },
    {
      id: 'yeti-menace', title: 'Yeti Menace',
      objectives: [{ kind: 'kill', targetId: 'yeti', count: 1 }],
      rewards: { xp: 40, gold: 90, items: [] },
      prereqQuestId: 'wolf-trouble',
    },
  ],
  shops: [{
    id: 'harbor-shop', name: 'Harbor Outfitter', sellRatePct: 40,
    stock: [{ itemId: 'tonic', stock: null }, { itemId: 'frost-blade', stock: 1 }, { itemId: 'parka', stock: 1 }],
  }],
  dialogues: [
    {
      id: 'captain', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Captain Runa', text: 'Snow wolves stalk the harbor road. Drive them off!',
          choices: [
            { text: 'Aye, captain', next: 'accepted', condition: { kind: 'questStatus', questId: 'wolf-trouble', status: 'notAccepted' }, effects: [{ kind: 'acceptQuest', questId: 'wolf-trouble' }] },
            { text: 'Wolves driven off', next: 'thanks', condition: { kind: 'questStatus', questId: 'wolf-trouble', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'wolf-trouble' }, { kind: 'acceptQuest', questId: 'yeti-menace' }] },
            { text: 'Yeti defeated', next: 'victory', condition: { kind: 'questStatus', questId: 'yeti-menace', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'yeti-menace' }, { kind: 'setFlag', flag: 'game-complete', value: true }] },
            { text: 'Goodbye', next: 'end' },
          ],
        },
        { id: 'accepted', speaker: 'Captain Runa', text: 'The outfitter sells blades. Mind the yeti further east.', next: 'end' },
        { id: 'thanks', speaker: 'Captain Runa', text: 'Good work. Now the yeti at the east rocks...', next: 'end' },
        { id: 'victory', speaker: 'Captain Runa', text: 'Frost Harbor sails safe again!', next: 'end' },
        { id: 'end', speaker: 'Captain Runa', text: 'Fair winds.' },
      ],
    },
    {
      id: 'merchant', startNode: 'start',
      nodes: [
        {
          id: 'start', speaker: 'Outfitter', text: 'Blades and parkas, sailor!',
          choices: [
            { text: 'Browse wares', next: 'end', effects: [{ kind: 'openShop', shopId: 'harbor-shop' }] },
            { text: 'Leave', next: 'end' },
          ],
        },
        { id: 'end', speaker: 'Outfitter', text: 'Fair winds!' },
      ],
    },
  ],
};

export async function buildFrostScene(): Promise<SceneData> {
  const scene = emptyScene('scene1', 'Frost Harbor (G1 reuse)');
  scene.settings = rpgSettings('#22344a');
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  const m = new MapBuilder(26, 14, 1);
  m.border(3);
  m.rect(0, 0, 25, 2, 4); // harbor water south
  m.rect(1, 3, 24, 3, 5); // dock
  m.rect(1, 7, 24, 8, 2); // road
  for (const [x, y] of [[8, 11], [9, 11], [15, 5], [16, 5], [21, 11]] as const) m.set(x, y, 6);
  for (const [x, y] of [[5, 9], [18, 10]] as const) m.set(x, y, 8);
  add(m.entity('map', FROST_TILESET, 'tiles-frost'));
  add(heroEntity(3.5, 7.5));
  add(camera(13, 7));
  add(npc('captain', 'Captain Runa', 5.5, 9.5, 'captain', 'captain'));
  add(npc('merchant', 'Outfitter', 11.5, 9.5, 'shopkeeper', 'merchant', 'harbor-shop'));
  add(enemy('wolf1', 'Snow Wolf', 16.5, 7.5, 'wolf', 'wolf', 'wolves'));
  add(enemy('wolf2', 'Snow Wolf', 17.5, 8.5, 'wolf', 'wolf', 'wolves'));
  add(enemy('yeti1', 'Yeti', 23.5, 10.5, 'yeti', 'yeti', '', false, 5));
  return authorRpg(scene, FROST_DB, {
    entityId: 'hero', classId: 'sailor', level: 1, gold: 120, capacity: 8, storageCapacity: 4,
    inventory: [{ itemId: 'tonic', count: 2 }],
  });
}

export async function buildPerfScene(): Promise<SceneData> {
  const scene = emptyScene('scene1', 'G1 Perf Baseline (60 NPCs + 20 enemies)');
  scene.settings = rpgSettings('#2e4a2e');
  const add = (e: EntityData) => { scene.entities[e.id] = e; };
  const m = new MapBuilder(40, 24, 1);
  m.border(3);
  m.rect(1, 11, 38, 12, 2);
  for (let i = 0; i < 30; i++) m.set(3 + (i % 12) * 3, 3 + Math.floor(i / 12) * 7, 6);
  add(m.entity('map', TILESET, 'tiles'));
  add(heroEntity(3.5, 11.5));
  add(camera(20, 12));
  const textures = ['elder', 'shopkeeper', 'innkeeper', 'captain'];
  for (let i = 0; i < 60; i++) {
    const x = 3.5 + (i % 12) * 3;
    const y = 4.5 + Math.floor(i / 12) * 3.5;
    add(npc(`npc-${i}`, `Villager ${i}`, x, y, textures[i % 4]!, 'elder'));
  }
  for (let i = 0; i < 20; i++) {
    const x = 6.5 + (i % 10) * 3;
    const y = i < 10 ? 8.5 : 15.5;
    const e = enemy(`perf-enemy-${i}`, 'Slime', x, y, 'slime', 'slime', '', true, 6);
    (e.components['RpgEnemy'] as Record<string, unknown>)['patrolPoints'] = [
      { x: x - 2, y }, { x: x + 2, y },
    ];
    add(e);
  }
  return authorRpg(scene, EMBER_DB, {
    entityId: 'hero', classId: 'hero', level: 1, gold: 100, capacity: 8, storageCapacity: 4,
  });
}

const isMain = process.argv[1]?.endsWith('build-g1-sample.mts');
if (isMain) {
  const base = path.resolve(process.cwd(), 'samples/g1-rpg');
  const assetFiles = fs.readdirSync(path.join(base, 'assets')).filter((f) => f.endsWith('.png'));
  const index = Object.fromEntries(assetFiles.map((f) => [f.replace('.png', ''), f]));
  const projects: [string, [string, SceneData][]][] = [
    ['play', [['scene1', await buildVillageScene()], ['field', await buildFieldScene()]]],
    ['reuse', [['scene1', await buildFrostScene()]]],
    ['perf', [['scene1', await buildPerfScene()]]],
  ];
  for (const [dir, scenes] of projects) {
    const root = path.join(base, dir);
    fs.mkdirSync(path.join(root, 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    for (const [id, scene] of scenes) {
      fs.writeFileSync(path.join(root, 'scenes', `${id}.json`), serializeScene(scene));
    }
    for (const f of assetFiles) fs.copyFileSync(path.join(base, 'assets', f), path.join(root, 'assets', f));
    fs.writeFileSync(path.join(root, 'assets/index.json'), JSON.stringify(index, null, 2));
    console.log(`${dir}: ${scenes.length} scene(s) + assets written`);
  }
}
