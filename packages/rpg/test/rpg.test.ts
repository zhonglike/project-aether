// G1 @aether/rpg tests: dialogue runner, enemy/NPC AI intents,
// save-slice codec, view models. RPG-11 (authority) is proven
// here at the API level: dialogue/AI produce intents only, and
// gated dialogue choices cannot be forced by crafted indices.
import { describe, expect, it } from 'vitest';
import {
  createBattle, applyBattleAction, emptyRpgWorld,
  type RpgActorData, type RpgDatabase, type RpgWorldState,
} from '@aether/engine-core';
import {
  DialogueRunner, effectToCommand, chooseEnemyAction, chooseNpcIntent,
  encodeRpgSaveSlice, decodeRpgSaveSlice, worldFromSlice,
  buildHudView, buildInventoryView, buildQuestViews, buildShopView, buildBattleView,
} from '../src/index.js';

const DB: RpgDatabase = {
  classes: [{
    id: 'hero', name: 'Hero',
    base: { maxHp: 40, maxMp: 10, atk: 8, def: 4, mag: 6, spd: 5, luk: 3 },
    growth: { maxHp: 8, maxMp: 2, atk: 2, def: 1, mag: 2, spd: 1, luk: 0 },
    xpBase: 20, xpGrowthPct: 50, maxLevel: 10, skillPointsPerLevel: 1,
  }],
  items: [
    { id: 'potion', name: 'Potion', kind: 'consumable', stackable: true, maxStack: 10, effects: [{ kind: 'healHp', amount: 20 }], price: 10, sellable: true },
    { id: 'sword', name: 'Sword', kind: 'equipment', stackable: false, maxStack: 1, slot: 'weapon', mods: { flat: { atk: 5 } }, price: 50, sellable: true },
  ],
  skills: [
    { id: 'fire', name: 'Fire', mpCost: 3, kind: 'damage', power: 140, stat: 'mag', target: 'enemy', unlockLevel: 1, pointCost: 1 },
    { id: 'heal', name: 'Heal', mpCost: 4, kind: 'heal', power: 120, stat: 'mag', target: 'ally', unlockLevel: 1, pointCost: 1 },
    { id: 'poison-dart', name: 'Poison Dart', mpCost: 2, kind: 'status', power: 60, stat: 'atk', target: 'enemy', status: { kind: 'poison', turns: 3, power: 4, chancePct: 100 }, unlockLevel: 1, pointCost: 1 },
  ],
  enemies: [
    { id: 'slime', name: 'Slime', level: 1, stats: { maxHp: 18, maxMp: 0, atk: 5, def: 1, mag: 0, spd: 3, luk: 0 }, xpReward: 12, goldReward: 6, drops: [], ai: 'aggressive', skills: [] },
    { id: 'golem', name: 'Golem', level: 3, stats: { maxHp: 90, maxMp: 10, atk: 11, def: 6, mag: 4, spd: 2, luk: 0 }, xpReward: 60, goldReward: 40, drops: [], ai: 'cautious', skills: ['heal'] },
    { id: 'shaman', name: 'Shaman', level: 2, stats: { maxHp: 30, maxMp: 12, atk: 4, def: 2, mag: 8, spd: 4, luk: 0 }, xpReward: 20, goldReward: 10, drops: [], ai: 'support', skills: ['heal', 'poison-dart'] },
  ],
  quests: [{
    id: 'slime-trouble', title: 'Slime Trouble',
    objectives: [{ kind: 'kill', targetId: 'slime', count: 2 }],
    rewards: { xp: 25, gold: 30, items: [] },
  }],
  shops: [{ id: 'shop', name: 'Shop', sellRatePct: 50, stock: [{ itemId: 'potion', stock: null }, { itemId: 'sword', stock: 1 }] }],
  dialogues: [{
    id: 'elder', startNode: 'start',
    nodes: [
      {
        id: 'start', speaker: 'Elder', text: 'Slimes trouble us.',
        choices: [
          { text: 'Help', next: 'accepted', condition: { kind: 'questStatus', questId: 'slime-trouble', status: 'notAccepted' }, effects: [{ kind: 'acceptQuest', questId: 'slime-trouble' }] },
          { text: 'Done', next: 'thanks', condition: { kind: 'questStatus', questId: 'slime-trouble', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'slime-trouble' }, { kind: 'giveGold', amount: 5 }] },
          { text: 'Shop', next: 'end', effects: [{ kind: 'openShop', shopId: 'shop' }] },
          { text: 'Bye', next: 'end' },
        ],
      },
      { id: 'accepted', speaker: 'Elder', text: 'Thank you.', next: 'end' },
      { id: 'thanks', speaker: 'Elder', text: 'Splendid.', next: 'end', effects: [{ kind: 'setFlag', flag: 'elder-thanked', value: true }] },
      { id: 'end', speaker: 'Elder', text: 'Farewell.' },
    ],
  }],
};

function makeActor(patch: Partial<RpgActorData> = {}): RpgActorData {
  return {
    classId: 'hero', level: 1, xp: 0, hp: 40, mp: 10, gold: 100, capacity: 5,
    storageCapacity: 3, skillPoints: 0, learnedSkills: [], quests: {}, flags: {},
    statusEffects: [], battleSeq: 0, ...patch,
  };
}
function makeWorld(): RpgWorldState {
  const w = emptyRpgWorld();
  w.database = DB;
  w.shopStock = { shop: { sword: 1 } };
  return w;
}

describe('dialogue runner', () => {
  it('filters choices by condition and returns intents, never mutates', () => {
    const actor = makeActor();
    const world = makeWorld();
    const runner = new DialogueRunner(DB.dialogues[0]!);
    const view = runner.view({ actor, world, actorId: 'hero' });
    expect(view.choices.map((c) => c.text)).toEqual(['Help', 'Shop', 'Bye']);
    const before = JSON.stringify({ actor, world });
    const { effects } = runner.choose(0, { actor, world, actorId: 'hero' });
    expect(effects).toEqual([{ kind: 'acceptQuest', questId: 'slime-trouble' }]);
    // Runner + context untouched: authority lives in M0 commands.
    expect(JSON.stringify({ actor, world })).toBe(before);
    expect(effectToCommand(effects[0]!, 'hero')).toEqual({
      type: 'rpg.questAccept', params: { entityId: 'hero', questId: 'slime-trouble' },
    });
  });

  it('RPG-11: a gated choice cannot be forced by index', () => {
    const runner = new DialogueRunner(DB.dialogues[0]!);
    // Index 1 is the turn-in choice, gated on readyToTurnIn.
    expect(() => runner.choose(1, { actor: makeActor(), world: makeWorld(), actorId: 'hero' }))
      .toThrow(/gated by an unmet condition/);
    // Once the quest is ready, the same index works and yields both intents.
    const actor = makeActor({ quests: { 'slime-trouble': { status: 'readyToTurnIn', progress: [2] } } });
    const { effects } = runner.choose(1, { actor, world: makeWorld(), actorId: 'hero' });
    expect(effects.map((e) => e.kind)).toEqual(['turnInQuest', 'giveGold']);
    expect(effectToCommand(effects[1]!, 'hero')!.type).toBe('rpg.giveGold');
    expect(effectToCommand({ kind: 'openShop', shopId: 'shop' }, 'hero')).toBeNull();
  });

  it('linear advance surfaces node entry effects and ends cleanly', () => {
    const runner = new DialogueRunner(DB.dialogues[0]!);
    runner.choose(0, { actor: makeActor(), world: makeWorld(), actorId: 'hero' });
    const step = runner.advance({ actor: makeActor(), world: makeWorld(), actorId: 'hero' });
    expect(step.view.nodeId).toBe('end');
    expect(step.view.ended).toBe(true);
  });
});

describe('enemy AI intents', () => {
  function battleWith(enemies: string[]) {
    const world = makeWorld();
    const actor = makeActor({ learnedSkills: ['fire'] });
    const r = createBattle(DB, world, [{ entityId: 'hero', actor }], enemies, 42, 'enc');
    if (!r.ok) throw new Error(r.message);
    return { world, actor, battle: r.value.battle };
  }

  it('aggressive focuses the weakest party member deterministically', () => {
    const { battle } = battleWith(['slime', 'slime']);
    const a1 = chooseEnemyAction(DB, battle, 'e:0:slime');
    const a2 = chooseEnemyAction(DB, battle, 'e:0:slime');
    expect(a1).toEqual(a2);
    expect(a1).toEqual({ kind: 'attack', actorCid: 'e:0:slime', targetCid: 'p:hero' });
  });

  it('cautious heals a hurt ally, defends when critical without heal MP', () => {
    const { battle } = battleWith(['golem', 'slime']);
    const golem = battle.combatants.find((c) => c.cid === 'e:0:golem')!;
    golem.hp = 20; // 22% of 90
    expect(chooseEnemyAction(DB, battle, 'e:0:golem')).toEqual(
      { kind: 'skill', actorCid: 'e:0:golem', skillId: 'heal', targetCid: 'e:0:golem' });
    golem.mp = 0;
    expect(chooseEnemyAction(DB, battle, 'e:0:golem')).toEqual({ kind: 'defend', actorCid: 'e:0:golem' });
  });

  it('support heals below 60%, else applies status, else attacks', () => {
    const { battle } = battleWith(['shaman', 'slime']);
    expect(chooseEnemyAction(DB, battle, 'e:0:shaman')).toEqual(
      { kind: 'skill', actorCid: 'e:0:shaman', skillId: 'poison-dart', targetCid: 'p:hero' });
    const slime = battle.combatants.find((c) => c.cid === 'e:1:slime')!;
    slime.hp = 8; // 44%
    expect(chooseEnemyAction(DB, battle, 'e:0:shaman')).toEqual(
      { kind: 'skill', actorCid: 'e:0:shaman', skillId: 'heal', targetCid: 'e:1:slime' });
  });

  it('AI intents are validated by the battle core (out-of-turn rejected)', () => {
    const { world, actor, battle } = battleWith(['slime']);
    // Hero (spd 5) acts before slime (spd 3): enemy intent now is illegal.
    const intent = chooseEnemyAction(DB, battle, 'e:0:slime');
    const r = applyBattleAction(DB, world, { hero: actor }, battle, intent);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('RPG_BATTLE_OUT_OF_TURN');
  });

  it('NPC intents: chase in sense range, interact on contact, deterministic patrol', () => {
    const enemy = { hostile: true, senseRange: 3, patrolPoints: [] as { x: number; y: number }[], patrolIndex: 0 };
    expect(chooseNpcIntent(enemy, { x: 0, y: 0 }, { x: 0.3, y: 0 }, 0).kind).toBe('interact');
    expect(chooseNpcIntent(enemy, { x: 0, y: 0 }, { x: 2, y: 0 }, 0)).toEqual({ kind: 'move', dx: 1, dy: 0 });
    expect(chooseNpcIntent(enemy, { x: 0, y: 0 }, { x: 9, y: 9 }, 10))
      .toEqual(chooseNpcIntent(enemy, { x: 0, y: 0 }, { x: 9, y: 9 }, 10));
    const patroller = { hostile: true, senseRange: 3, patrolPoints: [{ x: 5, y: 0 }, { x: -5, y: 0 }], patrolIndex: 0 };
    expect(chooseNpcIntent(patroller, { x: 0, y: 0 }, { x: 9, y: 9 }, 0)).toEqual({ kind: 'move', dx: 1, dy: 0 });
    expect(chooseNpcIntent(patroller, { x: 4.9, y: 0 }, { x: 9, y: 9 }, 0)).toEqual({ kind: 'patrol', targetIndex: 1 });
    const friendly = { hostile: false, senseRange: 0, patrolPoints: [], patrolIndex: 0 };
    expect(chooseNpcIntent(friendly, { x: 0, y: 0 }, { x: 5, y: 5 }, 0)).toEqual({ kind: 'idle' });
    expect(chooseNpcIntent(friendly, { x: 0, y: 0 }, { x: 1, y: 0 }, 0).kind).toBe('interact');
  });
});

describe('save slice codec', () => {
  function sliceFixture() {
    const world = makeWorld();
    world.instances['itm-1'] = {
      instanceId: 'itm-1', defId: 'potion', count: 3, status: 'active',
      location: { kind: 'inventory', actorId: 'hero' }, origin: 'test',
    };
    world.instances['itm-2'] = {
      instanceId: 'itm-2', defId: 'potion', count: 0, status: 'consumed',
      location: { kind: 'inventory', actorId: 'hero' }, origin: 'test',
      terminal: { reason: 'use:potion', ledgerSeq: 4 },
    };
    world.nextInstanceSeq = 3;
    world.ledgerSeq = 4;
    const actor = makeActor({ quests: { 'slime-trouble': { status: 'active', progress: [1] } } });
    const b = createBattle(DB, world, [{ entityId: 'hero', actor }], ['slime'], 1234, 'enc-1');
    if (!b.ok) throw new Error(b.message);
    return encodeRpgSaveSlice({
      leaderEntityId: 'hero', actor, battle: b.value.battle, world,
      defeatedByScene: { field: ['slime-1'] }, playerPos: { sceneId: 'field', x: 4, y: 5 },
    });
  }

  it('round-trips exactly, including mid-battle RNG state (RPG-10 core)', () => {
    const slice = sliceFixture();
    const decoded = decodeRpgSaveSlice(structuredClone(slice), DB);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.slice).toEqual(slice);
    expect(decoded.slice.battle!.rngState).toBe(slice.battle!.rngState);
    const world = worldFromSlice(decoded.slice, DB);
    expect(world.instances['itm-2']!.status).toBe('consumed');
  });

  it('rejects tampered, dangling, and incoherent saves explicitly', () => {
    const slice = sliceFixture();
    const tampered = structuredClone(slice);
    tampered.actor.gold = 99999;
    const r1 = decodeRpgSaveSlice(tampered, DB);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toMatch(/integrity hash mismatch/);

    const dangling = structuredClone(slice);
    dangling.instances['itm-1']!.defId = 'ghost-item';
    // Re-sign so the structural validator (not the hash) must catch it.
    const resigned = encodeRpgSaveSlice({
      leaderEntityId: 'hero', actor: dangling.actor, battle: dangling.battle,
      world: { ...makeWorld(), instances: dangling.instances, nextInstanceSeq: 3, ledgerSeq: 4 },
      defeatedByScene: {}, playerPos: null,
    });
    const r2 = decodeRpgSaveSlice(resigned, DB);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toMatch(/defId 'ghost-item' does not exist/);

    expect(decodeRpgSaveSlice({ format: 2 }, DB).ok).toBe(false);
    expect(decodeRpgSaveSlice(null, DB).ok).toBe(false);
    expect(decodeRpgSaveSlice('garbage', DB).ok).toBe(false);
  });
});

describe('view models', () => {
  it('HUD/inventory/quest/shop/battle projections agree with core state', () => {
    const world = makeWorld();
    world.instances['itm-1'] = {
      instanceId: 'itm-1', defId: 'sword', count: 1, status: 'active',
      location: { kind: 'equipment', actorId: 'hero', slot: 'weapon' }, origin: 'test',
    };
    world.instances['itm-2'] = {
      instanceId: 'itm-2', defId: 'potion', count: 2, status: 'active',
      location: { kind: 'inventory', actorId: 'hero' }, origin: 'test',
    };
    const actor = makeActor({ quests: { 'slime-trouble': { status: 'active', progress: [1] } } });
    const hud = buildHudView(DB, world, 'hero', actor);
    expect(hud.stats.atk).toBe(13); // 8 + 5 sword
    expect(hud.xpNeed).toBe(20);
    const inv = buildInventoryView(DB, world, 'hero', actor);
    expect(inv.equipment.weapon?.itemId).toBe('sword');
    expect(inv.usedSlots).toBe(1);
    expect(inv.items[0]).toMatchObject({ itemId: 'potion', count: 2 });
    const quests = buildQuestViews(DB, actor);
    expect(quests[0]!.objectives[0]).toMatchObject({ current: 1, needed: 2, done: false });
    const shop = buildShopView(DB, world, 'shop', actor)!;
    expect(shop.entries.find((e) => e.itemId === 'sword')).toMatchObject({ stock: 1, affordable: true });
    const b = createBattle(DB, world, [{ entityId: 'hero', actor }], ['slime'], 9, 'enc');
    if (!b.ok) throw new Error(b.message);
    const bv = buildBattleView(b.value.battle);
    expect(bv.currentCid).toBe('p:hero');
    expect(bv.combatants).toHaveLength(2);
  });
});
