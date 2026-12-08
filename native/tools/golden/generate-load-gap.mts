// G15-A A4 LOAD GAP negative-golden generator (TS baseline).
//
// Builds valid six-domain scenes with the real TS engine APIs, then
// applies forged/truncated/out-of-range/illegal-reference/
// wrong-version/cyclic/cross-domain mutations. Each case records the
// TS load decision (accept + stateHash, or reject + AetherError code
// + message verbatim). The Rust comparator (aether-golden
// run_load_gap_suite) replays every case through deserialize_scene
// and must agree byte-for-byte.
//
// Cases whose TS load path throws a bare TypeError (malformed shapes
// TS does not convert to AetherError) are excluded by construction:
// the generator fails loudly if one slips in. Rust rejects those
// shapes fail-closed with VALIDATION_ERROR (strictly stronger);
// the divergence class is documented in
// docs/evidence/g15a-a4/load-gap/.
//
// Usage:
//   ./node_modules/.bin/tsx native/tools/golden/generate-load-gap.mts [--check]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  emptyScene, emptyEntity, deserializeScene, stateHash, AetherError,
  createRtsMatch, buildTower, startWave,
  createVoxelWorld, setBlockInWorld, encodeChunk, chunkChecksum, seedFingerprint,
  emptyRhythmWorld, setRhythmDatabase, startRhythmPlay, applyRhythmSessionStep,
  createRace, recordCheckpointPassAt,
  type SceneData, type RtsDatabase, type VoxelWorldDatabase,
  type RhythmDatabase, type RacingDatabase,
} from '../../../packages/engine-core/src/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OUT_DIR = join(ROOT, 'native/golden/load-gap');
const OUT_FILE = join(OUT_DIR, 'cases.json');

type AnyRec = Record<string, unknown>;

function sceneWith(components: Array<[string, string, AnyRec]>): SceneData {
  const scene = emptyScene('load-gap', 'Load Gap');
  for (const [entityId, type, data] of components) {
    const e = emptyEntity(entityId, entityId);
    e.components[type] = data as never;
    scene.entities[entityId] = e;
  }
  return scene;
}

// ---------- valid domain states ----------

function rpgDatabase(): AnyRec {
  return {
    classes: [{
      id: 'knight', name: 'Knight',
      base: { maxHp: 100, maxMp: 50, atk: 10, def: 8, mag: 4, spd: 6, luk: 5 },
      growth: { maxHp: 10, maxMp: 4, atk: 2, def: 1, mag: 1, spd: 1, luk: 0 },
      xpBase: 100, xpGrowthPct: 20, maxLevel: 50, skillPointsPerLevel: 2,
    }],
    items: [
      { id: 'potion', name: 'Potion', kind: 'consumable', stackable: true, maxStack: 99, effects: [{ kind: 'healHp', amount: 30 }], price: 10, sellable: true },
      { id: 'sword', name: 'Sword', kind: 'equipment', stackable: false, maxStack: 1, slot: 'weapon', mods: { flat: { atk: 5 } }, price: 100, sellable: true },
    ],
    skills: [{ id: 'slash', name: 'Slash', mpCost: 0, kind: 'damage', power: 12, stat: 'atk', target: 'enemy', unlockLevel: 1, pointCost: 0 }],
    enemies: [{
      id: 'slime', name: 'Slime', level: 1,
      stats: { maxHp: 30, maxMp: 0, atk: 5, def: 2, mag: 0, spd: 3, luk: 1 },
      xpReward: 10, goldReward: 5,
      drops: [{ itemId: 'potion', chancePct: 50, count: 1 }],
      ai: 'aggressive', skills: [],
    }],
    quests: [{
      id: 'q1', title: 'Slime Hunt',
      objectives: [{ kind: 'kill', targetId: 'slime', count: 3 }],
      rewards: { xp: 20, gold: 10, items: [] },
    }],
    shops: [{ id: 'shop1', name: 'Shop', stock: [{ itemId: 'potion', stock: null }], sellRatePct: 50 }],
    dialogues: [{ id: 'dlg1', startNode: 'n1', nodes: [{ id: 'n1', speaker: 'NPC', text: 'Hi' }] }],
  };
}

function rpgWorld(): AnyRec {
  return {
    enabled: true,
    database: rpgDatabase(),
    instances: {
      'itm-1': {
        instanceId: 'itm-1', defId: 'potion', count: 3, status: 'active',
        location: { kind: 'inventory', actorId: 'hero' }, origin: 'load-gap',
      },
    },
    shopStock: {},
    nextInstanceSeq: 2,
    ledgerSeq: 1,
    ledger: [{ seq: 1, op: 'create', instanceId: 'itm-1', defId: 'potion', count: 3, to: 'inventory:hero', actorId: 'hero', detail: 'load-gap' }],
    ledgerPruned: 0,
    defeatGoldLossPct: 10,
  };
}

function rpgActor(): AnyRec {
  return {
    classId: 'knight', level: 2, xp: 0, hp: 110, mp: 54, gold: 50,
    capacity: 20, storageCapacity: 50, skillPoints: 2, battleSeq: 0,
    learnedSkills: ['slash'],
    quests: { q1: { status: 'active', progress: [1] } },
    flags: {}, statusEffects: [],
  };
}

function rpgScene(): SceneData {
  const scene = sceneWith([['hero', 'RpgActor', rpgActor()]]);
  (scene as unknown as AnyRec)['settings'] = { rpg: rpgWorld() };
  return scene;
}

function settingsOf(scene: SceneData, key: string): AnyRec {
  return ((scene as unknown as AnyRec)['settings'] as AnyRec)[key] as AnyRec;
}

function cardsDatabase(): AnyRec {
  return {
    cards: [
      { id: 'imp', name: 'Imp', kind: 'minion', cost: 1, attack: 2, health: 2, effects: [], text: '', artSeed: 1 },
      { id: 'bolt', name: 'Bolt', kind: 'spell', cost: 1, effects: [{ kind: 'damage', amount: 3, target: 'chosen' }], text: '', artSeed: 2 },
    ],
    decks: [{ id: 'deck1', name: 'Starter', cards: [{ cardId: 'imp', count: 3 }, { cardId: 'bolt', count: 2 }] }],
    rules: {
      startingHealth: 30, startingHand: 3, maxHand: 10, resourceStart: 1,
      resourceGainPerTurn: 1, resourceMax: 10, drawPerTurn: 1, maxBoard: 7,
      fatigueDamage: 1, maxTurns: 50, winCondition: { kind: 'heroHealth' }, mulligan: true,
    },
  };
}

function cardsScene(): SceneData {
  const scene = sceneWith([
    ['seat-a', 'CardsSeat', { seatIndex: 0, playerId: 'p1', deckId: 'deck1', isAi: false, displayName: 'P1' }],
    ['seat-b', 'CardsSeat', { seatIndex: 1, playerId: 'p2', deckId: 'deck1', isAi: true, displayName: 'P2' }],
  ]);
  (scene as unknown as AnyRec)['settings'] = {
    cards: { database: cardsDatabase(), match: null, matchSeq: 0 },
  };
  return scene;
}

const TUNING = {
  mass: 1200, engineForce: 8000, brakeForce: 6000, reverseForce: 3000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

function racingDatabase(): RacingDatabase {
  return {
    tracks: [{
      id: 'oval', name: 'Oval', defaultLaps: 1,
      checkpoints: [
        { id: 'cp0', position: { x: 0, y: 0, z: 0 }, radius: 6 },
        { id: 'cp1', position: { x: 100, y: 0, z: 0 }, radius: 8 },
        { id: 'cp2', position: { x: 100, y: 0, z: 100 }, radius: 8 },
        { id: 'cp3', position: { x: 0, y: 0, z: 100 }, radius: 8 },
      ],
    }],
    vehicles: [{ id: 'car-a', name: 'Car A', tuning: { ...TUNING } }],
    rules: { defaultLaps: 1, countdownSteps: 0, maxRacers: 4 },
  };
}

function racingScene(withRace: boolean): SceneData {
  const db = racingDatabase();
  let race: unknown = null;
  if (withRace) {
    const created = createRace(db, 1, 'oval', [{ racerId: 'r1', vehicleId: 'car-a', isAi: false }], 1);
    if (!created.ok) throw new Error(`createRace: ${created.message}`);
    let state = created.value;
    for (const [cp, step] of [['cp1', 100], ['cp2', 200], ['cp3', 300], ['cp0', 400]] as const) {
      const r = recordCheckpointPassAt(state, 'r1', cp, step);
      if (!r.ok) throw new Error(`recordCheckpointPassAt ${cp}: ${r.message}`);
      // recordCheckpointPassAt mutates state in place
    }
    race = state;
  }
  const scene = sceneWith([
    ['entry-1', 'RacingEntry', { racerId: 'r1', vehicleId: 'car-a', isAi: false }],
  ]);
  (scene as unknown as AnyRec)['settings'] = {
    racing: { enabled: true, database: db as unknown as AnyRec, race, raceSeq: withRace ? 1 : 0 },
  };
  return scene;
}

const RTS_DB: RtsDatabase = {
  map: { width: 7, height: 5, blockedCells: [3, 10, 24, 31], spawnCells: [14], baseCells: [20] },
  towers: [{
    id: 'arrow', name: 'Arrow Tower', cost: 50, range: 2.5, damage: 10,
    fireIntervalSteps: 5, projectileSpeed: 1, sellRefundRatio: 0.7,
    levels: [{ cost: 40, damage: 16, range: 3, fireIntervalSteps: 4 }],
  }],
  enemies: [{ id: 'grunt', hp: 30, speed: 0.05, reward: 8, baseDamage: 1 }],
  waves: [{ id: 'a1', groups: [{ enemyId: 'grunt', count: 3, intervalSteps: 10, spawnIndex: 0 }] }],
  economy: { startGold: 200, waveClearBonus: 25, baseHp: 5 },
};

function rtsScene(withTower: boolean): SceneData {
  const created = createRtsMatch(RTS_DB);
  if (!created.ok) throw new Error(`createRtsMatch: ${created.message}`);
  let state = created.state;
  if (withTower) {
    const built = buildTower(state, RTS_DB, { defId: 'arrow', cell: 8, settlementId: 'build-1', step: 0 });
    if (!built.ok) throw new Error(`buildTower: ${built.message}`);
    state = built.state;
  }
  return sceneWith([
    ['rts-anchor', 'RtsMatch', { database: RTS_DB as unknown as AnyRec, match: state as unknown as AnyRec }],
  ]);
}

const VOXEL_DB: VoxelWorldDatabase = {
  seed: 20261208, generatorVersion: 1, baseHeight: 10, amplitude: 6, seaLevel: 8, biomeScale: 16,
  blocks: [
    { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
    { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
    { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
  ],
};

function voxelScene(): SceneData {
  const created = createVoxelWorld(VOXEL_DB);
  if (!created.ok) throw new Error(`createVoxelWorld: ${created.message}`);
  const edited = setBlockInWorld(created.value, 1, 20, 1, 3);
  if (!edited.ok) throw new Error(`setBlockInWorld: ${edited.message}`);
  return sceneWith([
    ['voxel-anchor', 'VoxelWorld', { enabled: true, world: edited.value.world as unknown as AnyRec }],
  ]);
}

const RHYTHM_DB: RhythmDatabase = {
  charts: [{
    id: 'test-chart', title: 'Test', lanes: 4,
    timing: [{ beatMilli: 0, bpmMilli: 120000 }],
    stops: [],
    notes: [
      { id: 'n1', lane: 0, beatMilli: 1000, kind: 'tap' },
      { id: 'n2', lane: 1, beatMilli: 2000, kind: 'tap' },
      { id: 'n3', lane: 2, beatMilli: 3000, kind: 'hold', endBeatMilli: 5000 },
      { id: 'n4', lane: 3, beatMilli: 6000, kind: 'tap' },
    ],
    lengthBeatMilli: 8000, difficulty: 'normal', musicKind: 'procedural-synth', musicSeed: 42,
  }],
  rules: {
    perfectUs: 50000, greatUs: 100000, goodUs: 150000,
    scores: { perfect: 300, great: 200, good: 100 },
    health: { start: 100, max: 100, missPenalty: 8, perfectGain: 2, greatGain: 1, goodGain: 0 },
  },
};

function rhythmScene(): SceneData {
  const world = emptyRhythmWorld();
  const set = setRhythmDatabase(world, RHYTHM_DB, true);
  if (!set.ok) throw new Error(`setRhythmDatabase: ${set.message}`);
  const started = startRhythmPlay(world, 'test-chart', 0);
  if (!started.ok) throw new Error(`startRhythmPlay: ${started.message}`);
  const stepped = applyRhythmSessionStep(world, {
    step: 1,
    horizonUs: 5000000,
    inputs: [
      { tUs: 500000, lane: 0, kind: 'down' },
      { tUs: 1000000, lane: 1, kind: 'down' },
      { tUs: 1500000, lane: 2, kind: 'down' },
      { tUs: 2500000, lane: 2, kind: 'up' },
      { tUs: 3000000, lane: 3, kind: 'down' },
    ],
  });
  if (!stepped.ok) throw new Error(`applyRhythmSessionStep: ${stepped.message}`);
  const scene = emptyScene('load-gap', 'Load Gap');
  (scene as unknown as AnyRec)['settings'] = { rhythm: world as unknown as AnyRec };
  return scene;
}

// ---------- case construction ----------

interface CaseDef {
  id: string;
  category: string;
  domain: string;
  scene?: SceneData;
  sceneText?: string;
  expect: 'accept' | 'reject';
}

function clone(scene: SceneData): SceneData {
  return structuredClone(scene);
}

function comp(scene: SceneData, entityId: string, type: string): AnyRec {
  return scene.entities[entityId]!.components[type] as AnyRec;
}

function buildCases(): CaseDef[] {
  const cases: CaseDef[] = [];
  const add = (c: CaseDef): void => {
    cases.push(c);
  };

  // accept: valid scenes per domain + plain structure
  add({ id: 'accept-structure-plain', category: 'accept', domain: 'structure', scene: emptyScene('load-gap', 'Load Gap'), expect: 'accept' });
  add({ id: 'accept-rpg', category: 'accept', domain: 'rpg', scene: rpgScene(), expect: 'accept' });
  add({ id: 'accept-cards', category: 'accept', domain: 'cards', scene: cardsScene(), expect: 'accept' });
  add({ id: 'accept-racing', category: 'accept', domain: 'racing', scene: racingScene(false), expect: 'accept' });
  add({ id: 'accept-racing-finished-race', category: 'accept', domain: 'racing', scene: racingScene(true), expect: 'accept' });
  add({ id: 'accept-rts', category: 'accept', domain: 'rts', scene: rtsScene(true), expect: 'accept' });
  add({ id: 'accept-voxel', category: 'accept', domain: 'voxel', scene: voxelScene(), expect: 'accept' });
  add({ id: 'accept-rhythm', category: 'accept', domain: 'rhythm', scene: rhythmScene(), expect: 'accept' });

  // forged: self-consistent-looking state with falsified derived values
  {
    const s = clone(rtsScene(true));
    (comp(s, 'rts-anchor', 'RtsMatch')['match'] as AnyRec)['gold'] = 999;
    add({ id: 'forged-rts-gold', category: 'forged', domain: 'rts', scene: s, expect: 'reject' });
  }
  {
    const s = clone(voxelScene());
    const world = comp(s, 'voxel-anchor', 'VoxelWorld')['world'] as AnyRec;
    const chunks = world['chunks'] as AnyRec;
    const key = Object.keys(chunks)[0]!;
    const rec = chunks[key] as AnyRec;
    rec['checksum'] = 'f'.repeat(64);
    add({ id: 'forged-voxel-checksum', category: 'forged', domain: 'voxel', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rhythmScene());
    const play = settingsOf(s, 'rhythm')['play'] as AnyRec;
    const settlement = play['settlement'] as AnyRec;
    settlement['score'] = (settlement['score'] as number) + 100;
    add({ id: 'forged-rhythm-score', category: 'forged', domain: 'rhythm', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rpgScene());
    const world = settingsOf(s, 'rpg');
    ((world['instances'] as AnyRec)['itm-1'] as AnyRec)['count'] = 150;
    add({ id: 'forged-rpg-instance-count', category: 'forged', domain: 'rpg', scene: s, expect: 'reject' });
  }
  {
    const s = clone(racingScene(true));
    const race = settingsOf(s, 'racing')['race'] as AnyRec;
    const racer = (race['racers'] as AnyRec[]) [0]!;
    racer['lapStartStep'] = (racer['lapStartStep'] as number) + 5;
    add({ id: 'forged-racing-lap-start', category: 'forged', domain: 'racing', scene: s, expect: 'reject' });
  }

  // truncated: cut text / missing required parts
  add({
    id: 'truncated-json-text', category: 'truncated', domain: 'structure',
    sceneText: JSON.stringify(rpgScene()).slice(0, 120), expect: 'reject',
  });
  {
    const s = clone(rpgScene()) as unknown as AnyRec;
    delete s['entities'];
    add({ id: 'truncated-entities-missing', category: 'truncated', domain: 'structure', scene: s as unknown as SceneData, expect: 'reject' });
  }
  {
    const s = clone(voxelScene());
    const world = comp(s, 'voxel-anchor', 'VoxelWorld')['world'] as AnyRec;
    const chunks = world['chunks'] as AnyRec;
    const rec = chunks[Object.keys(chunks)[0]!] as AnyRec;
    rec['data'] = (rec['data'] as string).slice(0, 40);
    add({ id: 'truncated-voxel-data', category: 'truncated', domain: 'voxel', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rpgScene()) as unknown as AnyRec;
    const hero = (s['entities'] as AnyRec)['hero'] as AnyRec;
    delete hero['name'];
    add({ id: 'truncated-entity-name', category: 'truncated', domain: 'structure', scene: s as unknown as SceneData, expect: 'reject' });
  }

  // out-of-range
  {
    const s = clone(rpgScene());
    comp(s, 'hero', 'RpgActor')['hp'] = 9999;
    add({ id: 'oor-rpg-hp', category: 'out-of-range', domain: 'rpg', scene: s, expect: 'reject' });
  }
  {
    const s = clone(racingScene(false));
    const db = settingsOf(s, 'racing')['database'] as AnyRec;
    ((db['vehicles'] as AnyRec[])[0]!['tuning'] as AnyRec)['mass'] = 99999;
    add({ id: 'oor-racing-tuning-mass', category: 'out-of-range', domain: 'racing', scene: s, expect: 'reject' });
  }
  {
    const s = clone(cardsScene());
    const db = settingsOf(s, 'cards')['database'] as AnyRec;
    (db['decks'] as AnyRec[])[0]!['cards'] = [{ cardId: 'imp', count: 3 }];
    add({ id: 'oor-cards-deck-total', category: 'out-of-range', domain: 'cards', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rtsScene(true));
    const match = comp(s, 'rts-anchor', 'RtsMatch')['match'] as AnyRec;
    (match['towers'] as AnyRec[])[0]!['cell'] = 9999;
    add({ id: 'oor-rts-tower-cell', category: 'out-of-range', domain: 'rts', scene: s, expect: 'reject' });
  }

  // illegal reference
  {
    const s = clone(rpgScene());
    const db = settingsOf(s, 'rpg')['database'] as AnyRec;
    ((db['quests'] as AnyRec[])[0]!['objectives'] as AnyRec[])[0]!['targetId'] = 'ghost';
    add({ id: 'ref-rpg-quest-kill-target', category: 'illegal-ref', domain: 'rpg', scene: s, expect: 'reject' });
  }
  {
    const s = clone(cardsScene());
    const db = settingsOf(s, 'cards')['database'] as AnyRec;
    ((db['decks'] as AnyRec[])[0]!['cards'] as AnyRec[])[1]!['cardId'] = 'ghost-card';
    add({ id: 'ref-cards-deck-card', category: 'illegal-ref', domain: 'cards', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rtsScene(false));
    const db = comp(s, 'rts-anchor', 'RtsMatch')['database'] as AnyRec;
    ((db['waves'] as AnyRec[])[0]!['groups'] as AnyRec[])[0]!['enemyId'] = 'ghost';
    add({ id: 'ref-rts-wave-enemy', category: 'illegal-ref', domain: 'rts', scene: s, expect: 'reject' });
  }
  {
    const s = clone(voxelScene());
    const world = comp(s, 'voxel-anchor', 'VoxelWorld')['world'] as AnyRec;
    const chunks = world['chunks'] as AnyRec;
    const rec = chunks[Object.keys(chunks)[0]!] as AnyRec;
    const blocks = new Array<number>(4096).fill(0);
    blocks[0] = 99;
    const encResult = encodeChunk(blocks);
    if (!encResult.ok) throw new Error(`encodeChunk: ${encResult.message}`);
    const enc = encResult.value;
    rec['palette'] = enc.palette;
    rec['data'] = enc.data;
    rec['checksum'] = chunkChecksum({
      cx: rec['cx'] as number, cy: rec['cy'] as number, cz: rec['cz'] as number,
      seedFingerprint: seedFingerprint(world['database'] as VoxelWorldDatabase),
      version: rec['version'] as number, palette: enc.palette, data: enc.data,
    });
    add({ id: 'ref-voxel-palette-block', category: 'illegal-ref', domain: 'voxel', scene: s, expect: 'reject' });
  }

  // wrong version
  {
    const s = clone(rpgScene());
    s.formatVersion = 3;
    add({ id: 'ver-format-3', category: 'wrong-version', domain: 'structure', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rpgScene());
    s.formatVersion = 1.5;
    add({ id: 'ver-format-1-5', category: 'wrong-version', domain: 'structure', scene: s, expect: 'reject' });
  }
  {
    const s = clone(voxelScene());
    const world = comp(s, 'voxel-anchor', 'VoxelWorld')['world'] as AnyRec;
    const chunks = world['chunks'] as AnyRec;
    const rec = chunks[Object.keys(chunks)[0]!] as AnyRec;
    rec['version'] = 2;
    add({ id: 'ver-voxel-chunk-2', category: 'wrong-version', domain: 'voxel', scene: s, expect: 'reject' });
  }
  {
    const s = clone(voxelScene());
    const world = comp(s, 'voxel-anchor', 'VoxelWorld')['world'] as AnyRec;
    (world['database'] as AnyRec)['generatorVersion'] = 2;
    add({ id: 'ver-voxel-generator-2', category: 'wrong-version', domain: 'voxel', scene: s, expect: 'reject' });
  }

  // cyclic references
  {
    const s = clone(rpgScene());
    const db = settingsOf(s, 'rpg')['database'] as AnyRec;
    (db['skills'] as AnyRec[]).push(
      { id: 'slash-2', name: 'Slash II', mpCost: 0, kind: 'damage', power: 20, stat: 'atk', target: 'enemy', unlockLevel: 2, pointCost: 1, prereqSkillId: 'slash-3' },
      { id: 'slash-3', name: 'Slash III', mpCost: 0, kind: 'damage', power: 30, stat: 'atk', target: 'enemy', unlockLevel: 3, pointCost: 1, prereqSkillId: 'slash-2' },
    );
    add({ id: 'cyc-rpg-skill-prereq', category: 'cyclic', domain: 'rpg', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rpgScene());
    const db = settingsOf(s, 'rpg')['database'] as AnyRec;
    (db['quests'] as AnyRec[]).push(
      { id: 'q2', title: 'Second', objectives: [{ kind: 'kill', targetId: 'slime', count: 1 }], rewards: { xp: 1, gold: 1, items: [] }, prereqQuestId: 'q3' },
      { id: 'q3', title: 'Third', objectives: [{ kind: 'kill', targetId: 'slime', count: 1 }], rewards: { xp: 1, gold: 1, items: [] }, prereqQuestId: 'q2' },
    );
    add({ id: 'cyc-rpg-quest-prereq', category: 'cyclic', domain: 'rpg', scene: s, expect: 'reject' });
  }

  // cross-domain / cross-component inconsistency
  {
    const s = clone(cardsScene());
    comp(s, 'seat-a', 'CardsSeat')['deckId'] = 'no-such-deck';
    add({ id: 'xdom-cards-seat-deck', category: 'cross-domain', domain: 'cards', scene: s, expect: 'reject' });
  }
  {
    const s = clone(racingScene(false));
    comp(s, 'entry-1', 'RacingEntry')['vehicleId'] = 'no-such-car';
    add({ id: 'xdom-racing-entry-vehicle', category: 'cross-domain', domain: 'racing', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rpgScene());
    comp(s, 'hero', 'RpgActor')['classId'] = 'no-such-class';
    add({ id: 'xdom-rpg-actor-class', category: 'cross-domain', domain: 'rpg', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rtsScene(false));
    (comp(s, 'rts-anchor', 'RtsMatch')['match'] as AnyRec)['databaseHash'] = 'e'.repeat(64);
    add({ id: 'xdom-rts-database-hash', category: 'cross-domain', domain: 'rts', scene: s, expect: 'reject' });
  }
  {
    const s = clone(rtsScene(false));
    const e = emptyEntity('rts-anchor-2', 'rts-anchor-2');
    e.components['RtsMatch'] = comp(s, 'rts-anchor', 'RtsMatch') as never;
    s.entities['rts-anchor-2'] = e;
    add({ id: 'xdom-rts-duplicate-anchor', category: 'cross-domain', domain: 'rts', scene: s, expect: 'reject' });
  }
  {
    const s = clone(voxelScene());
    const e = emptyEntity('voxel-anchor-2', 'voxel-anchor-2');
    e.components['VoxelWorld'] = comp(s, 'voxel-anchor', 'VoxelWorld') as never;
    s.entities['voxel-anchor-2'] = e;
    add({ id: 'xdom-voxel-duplicate-anchor', category: 'cross-domain', domain: 'voxel', scene: s, expect: 'reject' });
  }

  return cases;
}

// ---------- generation ----------

interface GoldenCase {
  id: string;
  category: string;
  domain: string;
  sceneText: string;
  expected: {
    decision: 'accept' | 'reject';
    code?: string;
    message?: string;
    stateHash?: string;
  };
}

function generate(): { cases: GoldenCase[] } {
  const out: GoldenCase[] = [];
  for (const c of buildCases()) {
    const sceneText = c.sceneText ?? JSON.stringify(c.scene);
    let expected: GoldenCase['expected'];
    try {
      const scene = deserializeScene(sceneText);
      expected = { decision: 'accept', stateHash: stateHash(scene) };
    } catch (e) {
      if (!(e instanceof AetherError)) {
        throw new Error(
          `case ${c.id}: TS load threw non-AetherError (${(e as Error).constructor.name}: ${(e as Error).message}); ` +
            'adjust the case to a shape TS rejects with a named code',
        );
      }
      expected = { decision: 'reject', code: e.code, message: e.message };
    }
    if (expected.decision !== c.expect) {
      throw new Error(`case ${c.id}: expected ${c.expect} but TS load decided ${expected.decision} (${expected.message ?? expected.stateHash})`);
    }
    out.push({ id: c.id, category: c.category, domain: c.domain, sceneText, expected });
  }
  return { cases: out };
}

const check = process.argv.includes('--check');
const doc = {
  generatedBy: 'native/tools/golden/generate-load-gap.mts',
  scope: 'A4 LOAD GAP: TS load decisions (structure + six deep domains) for Rust deserialize_scene parity',
  ...generate(),
};
const text = JSON.stringify(doc, null, 2) + '\n';
if (check) {
  if (!existsSync(OUT_FILE) || readFileSync(OUT_FILE, 'utf8') !== text) {
    console.log('load-gap golden: FAIL (regenerate with generate-load-gap.mts)');
    process.exit(1);
  }
  console.log(`load-gap golden: PASS (${doc.cases.length} cases)`);
} else {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_FILE, text);
  const byCat = new Map<string, number>();
  for (const c of doc.cases) byCat.set(c.category, (byCat.get(c.category) ?? 0) + 1);
  console.log(`load-gap golden: wrote ${doc.cases.length} cases`);
  for (const [k, v] of byCat) console.log(`  ${k}: ${v}`);
  for (const c of doc.cases) {
    console.log(`  ${c.id} [${c.domain}] -> ${c.expected.decision}${c.expected.code ? ` ${c.expected.code}: ${c.expected.message}` : ''}`);
  }
}
