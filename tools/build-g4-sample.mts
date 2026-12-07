// G4 cards sample builder (2.3.0): "Ember Duel" — a complete
// player-vs-AI card battle (hero-health win condition, mana-style
// resource growth, mulligan, taunt/charge, spells, tokens);
// "Gem Collector" — the reuse dataset (score win condition,
// different resource model, entirely different card/deck ids, same
// runtime); and a perf scene (large decks, both seats AI-driven
// by the player autoBot for the browser baseline). Card state is
// authored through real M0 commands (cards.setDatabase validates
// the database and seat decks); the pure-command authoring path
// from an empty scene is proven in tests/e2e-g4-cards.mts.
//
//   ./node_modules/.bin/tsx tools/build-g4-sample.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  serializeScene, validateSceneData,
  type CardsDatabase, type EntityData, type SceneData,
} from '../packages/engine-core/src/index.js';

function ent(id: string, name: string, components: EntityData['components'], tags: string[] = []): EntityData {
  return { id, name, parentId: null, tags, components };
}
function tf(x: number, y: number, sx = 1, sy = 1): Record<string, unknown> {
  return { position: { x, y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: sx, y: sy, z: 1 } };
}
function sprite(texture: string, layer = 'Default', order = 1): Record<string, unknown> {
  return {
    texture: { assetId: texture }, sheet: null,
    animation: '', frame: 0, flipX: false, flipY: false,
    layer, orderInLayer: order, ySort: false,
    pivotX: 0.5, pivotY: 0.5, playing: false, speed: 1, color: '#ffffff',
  };
}
function seat(id: string, name: string, playerId: string, deckId: string, isAi: boolean, x: number, y: number, portrait: string): EntityData {
  return ent(id, name, {
    Transform: tf(x, y, 2, 2),
    SpriteRenderer: sprite(portrait),
    CardsSeat: { playerId, deckId, isAi, displayName: name },
  });
}
function tableScene(id: string, title: string, background: string): SceneData {
  const scene = emptyScene(id, title);
  scene.settings = {
    twoD: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background },
    autoBot: 'cards',
  };
  scene.entities['table'] = ent('table', 'Duel Table', {
    Transform: tf(0, 0, 24, 13.5),
    SpriteRenderer: sprite('table', 'Background', 0),
  });
  return scene;
}

async function authorCards(scene: SceneData, db: CardsDatabase): Promise<SceneData> {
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
  await sub('cards.setDatabase', { database: db });
  const out = ex.getState();
  validateSceneData(structuredClone(out));
  return out;
}

// ---- Ember Duel ---------------------------------------------------------------

export const EMBER_DUEL_DB: CardsDatabase = {
  cards: [
    { id: 'ember-imp', name: 'Ember Imp', kind: 'minion', cost: 1, attack: 2, health: 1, effects: [], text: 'A spark with teeth.', artSeed: 11 },
    { id: 'cinder-scout', name: 'Cinder Scout', kind: 'minion', cost: 1, attack: 1, health: 2, effects: [], text: 'Fast on ash.', artSeed: 12 },
    { id: 'ash-guard', name: 'Ash Guard', kind: 'minion', cost: 2, attack: 1, health: 4, keywords: ['taunt'], effects: [], text: 'Taunt. Holds the line.', artSeed: 13 },
    { id: 'flame-lancer', name: 'Flame Lancer', kind: 'minion', cost: 3, attack: 3, health: 2, keywords: ['charge'], effects: [], text: 'Charge.', artSeed: 14 },
    { id: 'pyre-ogre', name: 'Pyre Ogre', kind: 'minion', cost: 4, attack: 5, health: 5, effects: [], text: 'Burns bright, hits hard.', artSeed: 15 },
    { id: 'forge-golem', name: 'Forge Golem', kind: 'minion', cost: 6, attack: 6, health: 8, keywords: ['taunt'], effects: [], text: 'Taunt.', artSeed: 16 },
    { id: 'kindle-caller', name: 'Kindle Caller', kind: 'minion', cost: 3, attack: 2, health: 3, effects: [{ kind: 'summon', tokenId: 'spark-token', amount: 1, target: 'none' }], text: 'Play: summon a Spark.', artSeed: 17 },
    { id: 'spark-token', name: 'Spark', kind: 'minion', cost: 0, attack: 1, health: 1, token: true, effects: [], text: 'Token.', artSeed: 18 },
    { id: 'ember-bolt', name: 'Ember Bolt', kind: 'spell', cost: 1, effects: [{ kind: 'damage', amount: 3, target: 'chosen' }], text: 'Deal 3 damage to any target.', artSeed: 19 },
    { id: 'ash-nova', name: 'Ash Nova', kind: 'spell', cost: 4, effects: [{ kind: 'damage', amount: 2, target: 'allEnemyMinions' }], text: 'Deal 2 damage to all enemy minions.', artSeed: 20 },
    { id: 'second-wind', name: 'Second Wind', kind: 'spell', cost: 2, effects: [{ kind: 'heal', amount: 5, target: 'ownHero' }], text: 'Restore 5 health to your hero.', artSeed: 21 },
    { id: 'deep-breath', name: 'Deep Breath', kind: 'spell', cost: 2, effects: [{ kind: 'draw', amount: 2, target: 'none' }], text: 'Draw 2 cards.', artSeed: 22 },
    { id: 'forge-blessing', name: 'Forge Blessing', kind: 'spell', cost: 2, effects: [{ kind: 'buff', atk: 2, hp: 2, target: 'chosen' }], text: 'Give a minion +2/+2.', artSeed: 23 },
    { id: 'wild-flare', name: 'Wild Flare', kind: 'spell', cost: 3, effects: [{ kind: 'damage', amount: 4, target: 'randomEnemyMinion' }], text: 'Deal 4 damage to a random enemy minion.', artSeed: 24 },
    { id: 'surge', name: 'Surge', kind: 'spell', cost: 0, effects: [{ kind: 'gainResource', amount: 2, target: 'none' }], text: 'Gain 2 resource this turn.', artSeed: 25 },
    { id: 'unmake', name: 'Unmake', kind: 'spell', cost: 5, effects: [{ kind: 'destroy', target: 'chosen' }], text: 'Destroy a minion.', artSeed: 26 },
  ],
  decks: [
    {
      id: 'ember-aggro', name: 'Ember Aggro',
      cards: [
        { cardId: 'ember-imp', count: 4 }, { cardId: 'cinder-scout', count: 3 },
        { cardId: 'ash-guard', count: 3 }, { cardId: 'flame-lancer', count: 3 },
        { cardId: 'pyre-ogre', count: 3 }, { cardId: 'kindle-caller', count: 2 },
        { cardId: 'ember-bolt', count: 4 }, { cardId: 'ash-nova', count: 2 },
        { cardId: 'deep-breath', count: 2 }, { cardId: 'forge-blessing', count: 2 },
        { cardId: 'surge', count: 2 },
      ],
    },
    {
      id: 'forge-control', name: 'Forge Control',
      cards: [
        { cardId: 'ember-imp', count: 2 }, { cardId: 'ash-guard', count: 4 },
        { cardId: 'pyre-ogre', count: 3 }, { cardId: 'forge-golem', count: 3 },
        { cardId: 'kindle-caller', count: 2 }, { cardId: 'ember-bolt', count: 3 },
        { cardId: 'ash-nova', count: 3 }, { cardId: 'second-wind', count: 3 },
        { cardId: 'deep-breath', count: 2 }, { cardId: 'wild-flare', count: 2 },
        { cardId: 'unmake', count: 3 },
      ],
    },
  ],
  rules: {
    startingHealth: 20, startingHand: 3, maxHand: 10,
    resourceStart: 1, resourceGainPerTurn: 1, resourceMax: 10,
    drawPerTurn: 1, maxBoard: 7, fatigueDamage: 1,
    winCondition: { kind: 'heroHealth' }, mulligan: true, maxTurns: 60,
  },
};

export async function buildEmberDuelScene(): Promise<SceneData> {
  const scene = tableScene('scene1', 'Ember Duel (G4 cards sample)', '#241a14');
  scene.entities['seat-p1'] = seat('seat-p1', 'You', 'p1', 'ember-aggro', false, -9.5, -4.2, 'portrait-hero');
  scene.entities['seat-p2'] = seat('seat-p2', 'Forge Warden', 'p2', 'forge-control', true, 9.5, 4.2, 'portrait-rival');
  return authorCards(scene, EMBER_DUEL_DB);
}

// ---- Gem Collector (reuse dataset: score race) ---------------------------------

export const GEM_DB: CardsDatabase = {
  cards: [
    { id: 'gem-shard', name: 'Gem Shard', kind: 'spell', cost: 1, effects: [{ kind: 'gainScore', amount: 1, target: 'none' }], text: '+1 score.', artSeed: 101 },
    { id: 'gem-cluster', name: 'Gem Cluster', kind: 'spell', cost: 3, effects: [{ kind: 'gainScore', amount: 2, target: 'none' }], text: '+2 score.', artSeed: 102 },
    { id: 'prospector', name: 'Prospector', kind: 'minion', cost: 2, attack: 1, health: 3, effects: [{ kind: 'gainScore', amount: 1, target: 'none' }], text: 'Play: +1 score.', artSeed: 103 },
    { id: 'tunnel-rat', name: 'Tunnel Rat', kind: 'minion', cost: 1, attack: 2, health: 1, keywords: ['charge'], effects: [], text: 'Charge.', artSeed: 104 },
    { id: 'vein-guard', name: 'Vein Guard', kind: 'minion', cost: 2, attack: 0, health: 5, keywords: ['taunt'], effects: [], text: 'Taunt.', artSeed: 105 },
    { id: 'deep-driller', name: 'Deep Driller', kind: 'minion', cost: 4, attack: 3, health: 4, effects: [{ kind: 'draw', amount: 1, target: 'none' }], text: 'Play: draw a card.', artSeed: 106 },
    { id: 'cave-in', name: 'Cave-In', kind: 'spell', cost: 2, effects: [{ kind: 'damage', amount: 2, target: 'allMinions' }], text: 'Deal 2 damage to all minions.', artSeed: 107 },
    { id: 'pick-swing', name: 'Pick Swing', kind: 'spell', cost: 1, effects: [{ kind: 'damage', amount: 2, target: 'chosen' }], text: 'Deal 2 damage to any target.', artSeed: 108 },
    { id: 'lantern-oil', name: 'Lantern Oil', kind: 'spell', cost: 0, effects: [{ kind: 'gainResource', amount: 2, target: 'none' }], text: 'Gain 2 energy this turn.', artSeed: 109 },
    { id: 'mother-lode', name: 'Mother Lode', kind: 'spell', cost: 5, effects: [{ kind: 'gainScore', amount: 3, target: 'none' }, { kind: 'draw', amount: 1, target: 'none' }], text: '+3 score. Draw a card.', artSeed: 110 },
  ],
  decks: [
    {
      id: 'gem-rush', name: 'Gem Rush',
      cards: [
        { cardId: 'gem-shard', count: 6 }, { cardId: 'gem-cluster', count: 4 },
        { cardId: 'prospector', count: 4 }, { cardId: 'tunnel-rat', count: 4 },
        { cardId: 'pick-swing', count: 3 }, { cardId: 'lantern-oil', count: 3 },
        { cardId: 'deep-driller', count: 3 }, { cardId: 'mother-lode', count: 3 },
      ],
    },
    {
      id: 'gem-denial', name: 'Gem Denial',
      cards: [
        { cardId: 'gem-shard', count: 4 }, { cardId: 'gem-cluster', count: 3 },
        { cardId: 'vein-guard', count: 4 }, { cardId: 'tunnel-rat', count: 3 },
        { cardId: 'cave-in', count: 4 }, { cardId: 'pick-swing', count: 4 },
        { cardId: 'deep-driller', count: 3 }, { cardId: 'prospector', count: 3 },
        { cardId: 'mother-lode', count: 2 },
      ],
    },
  ],
  rules: {
    startingHealth: 15, startingHand: 4, maxHand: 8,
    resourceStart: 3, resourceGainPerTurn: 2, resourceMax: 6,
    drawPerTurn: 1, maxBoard: 5, fatigueDamage: 2,
    winCondition: { kind: 'score', target: 8 }, mulligan: false, maxTurns: 40,
  },
};

export async function buildGemScene(): Promise<SceneData> {
  const scene = tableScene('scene1', 'Gem Collector (G4 reuse dataset)', '#14202a');
  scene.entities['seat-p1'] = seat('seat-p1', 'You', 'p1', 'gem-rush', false, -9.5, -4.2, 'portrait-hero');
  scene.entities['seat-p2'] = seat('seat-p2', 'Claim Jumper', 'p2', 'gem-denial', true, 9.5, 4.2, 'portrait-rival');
  return authorCards(scene, GEM_DB);
}

// ---- Perf scene ------------------------------------------------------------------

export async function buildPerfScene(): Promise<SceneData> {
  const db = structuredClone(EMBER_DUEL_DB);
  // 60-card decks + high health for long matches.
  for (const d of db.decks) for (const c of d.cards) c.count *= 2;
  db.rules.startingHealth = 60;
  db.rules.maxTurns = 200;
  const scene = tableScene('scene1', 'G4 Perf Baseline (60-card decks)', '#241a14');
  scene.entities['seat-p1'] = seat('seat-p1', 'Bot A', 'p1', 'ember-aggro', true, -9.5, -4.2, 'portrait-hero');
  scene.entities['seat-p2'] = seat('seat-p2', 'Bot B', 'p2', 'forge-control', true, 9.5, 4.2, 'portrait-rival');
  return authorCards(scene, db);
}

const isMain = process.argv[1]?.endsWith('build-g4-sample.mts');
if (isMain) {
  const base = path.resolve(process.cwd(), 'samples/g4-cards');
  const assetFiles = fs.readdirSync(path.join(base, 'assets')).filter((f) => f.endsWith('.png'));
  const index = Object.fromEntries(assetFiles.map((f) => [f.replace('.png', ''), f]));
  const projects: [string, [string, SceneData][]][] = [
    ['play', [['scene1', await buildEmberDuelScene()]]],
    ['reuse', [['scene1', await buildGemScene()]]],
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
