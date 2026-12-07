// G1 RPG E2E (2.3.0): M0 authoring from an empty scene → bridge
// #34 special tests RPG-01..12 (item uniqueness, transaction
// crash windows, stat derivation, idempotent settlement, mid-
// battle saves, NPC authority, dual-dataset reuse) → M18/M28
// restore exactness → deterministic full playthroughs of both
// datasets → fault injection → perf sim baseline.
//
//   ./node_modules/.bin/tsx tests/e2e-g1-rpg.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, stateHash, deriveStats,
  inventoryInstances, equipmentOf, ownedCount, activeInstances,
  type CommandEnvelope, type RpgActorData, type RpgWorldState, type SceneData,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import { GameRuntime, MemorySaveStorage, parseSave, type InputFrame } from '../packages/runtime/src/index.js';
import {
  buildVillageScene, buildFieldScene, buildFrostScene, buildPerfScene, EMBER_DB, FROST_DB,
} from '../tools/build-g1-sample.mts';

const evidence: Record<string, unknown> = {};
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'owner'): CommandEnvelope {
  return { commandId: `g1-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}
function worldOf(ex: CommandExecutor): RpgWorldState {
  return ex.getState().settings['rpg'] as unknown as RpgWorldState;
}
function actorOf(ex: CommandExecutor): RpgActorData {
  return ex.getState().entities['hero']!.components['RpgActor'] as unknown as RpgActorData;
}
function battleOf(ex: CommandExecutor) {
  return ex.getState().entities['hero']!.components['RpgBattle'] as unknown as {
    active: boolean; phase: string; settled: boolean; rngState: number;
    turnIndex: number; turnOrder: string[]; log: string[];
    combatants: { cid: string; side: string; hp: number; alive: boolean }[];
  };
}

/** Author a minimal RPG scene purely through M0 commands. */
async function authorScene(ex: CommandExecutor): Promise<void> {
  const sub = async (type: string, params: Record<string, unknown>) => {
    const r = await ex.submit(cmd(ex, type, params));
    assert(r.status === 'committed', `author ${type} committed`);
  };
  await sub('entity.create', { entityId: 'hero', name: 'Hero' });
  await sub('entity.create', { entityId: 'elder', name: 'Elder' });
  await sub('entity.create', { entityId: 'slime1', name: 'Slime' });
  await sub('component.set', { entityId: 'elder', componentType: 'RpgNpc', fields: { dialogueId: 'elder', displayName: 'Elder' } });
  await sub('component.set', { entityId: 'slime1', componentType: 'RpgEnemy', fields: { enemyDefId: 'slime', groupId: 'slimes' } });
  await sub('rpg.setDatabase', { database: EMBER_DB });
  await sub('rpg.setActor', {
    entityId: 'hero', classId: 'hero', level: 1, gold: 100, capacity: 8, storageCapacity: 4,
    inventory: [{ itemId: 'potion', count: 2 }],
  });
}

function makeMemoryExecutor(): CommandExecutor {
  const scene = emptyScene('g1-m0', 'G1 M0');
  return new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit', 'scene.admin', 'scene.force-undo'], viewer: [] },
  });
}

async function winBattleCmds(ex: CommandExecutor): Promise<void> {
  for (let i = 0; i < 80 && battleOf(ex).phase === 'active'; i++) {
    const b = battleOf(ex);
    const cur = b.turnOrder[b.turnIndex]!;
    const me = b.combatants.find((c) => c.cid === cur)!;
    const foe = b.combatants.find((c) => c.alive && c.side !== me.side)!;
    const r = await ex.submit(cmd(ex, 'rpg.battleAction', {
      entityId: 'hero', action: { kind: 'attack', actorCid: cur, targetCid: foe.cid },
    }));
    assert(r.status === 'committed', `battle action by ${cur} committed`);
  }
}

console.log('== M0 authoring path (empty scene -> playable RPG state) ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex);
  assert(actorOf(ex).gold === 100, 'actor seeded via rpg.setActor');
  assert(ownedCount(worldOf(ex), 'hero', 'potion') === 2, 'seed inventory present');
  // Faults: named rejections, hash unchanged.
  const hash = ex.getStateHash();
  let r = await ex.submit(cmd(ex, 'rpg.equip', { entityId: 'hero', instanceId: 'itm-ghost' }));
  assert(r.status === 'rejected' && /RPG_INSTANCE_NOT_FOUND/.test(r.message), 'equip nonexistent instance rejected by name');
  r = await ex.submit(cmd(ex, 'rpg.buy', { entityId: 'hero', shopId: 'ember-shop', itemId: 'potion', count: 11 }));
  assert(r.status === 'rejected' && /RPG_INSUFFICIENT_GOLD/.test(r.message), 'over-budget buy rejected');
  r = await ex.submit(cmd(ex, 'rpg.questTurnIn', { entityId: 'hero', questId: 'slime-trouble' }));
  assert(r.status === 'rejected' && /RPG_QUEST_NOT_ACTIVE/.test(r.message), 'turn-in before accept rejected');
  r = await ex.submit(cmd(ex, 'rpg.giveGold', { entityId: 'hero', amount: 500 }, 'viewer'));
  assert(r.status === 'rejected', 'RPG-11: viewer without scene.edit cannot grant gold');
  assert(actorOf(ex).gold === 100, 'RPG-11: gold unchanged after unauthorized attempt');
  assert(ex.getStateHash() === hash, 'state hash unchanged after all rejected commands');
  evidence['m0AuthoringHash'] = hash;
}

console.log('== RPG-01..05: uniqueness, transactions, stats, quest settlement ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex);
  // RPG-01: duplicate pickup.
  const ground = activeInstances(worldOf(ex)).find((i) => i.location.kind === 'ground')!;
  const pickup = cmd(ex, 'rpg.pickupItem', { entityId: 'hero', instanceId: ground.instanceId });
  let r = await ex.submit(pickup);
  assert(r.status === 'committed', 'RPG-01: first pickup committed');
  assert(ownedCount(worldOf(ex), 'hero', 'potion') === 4, 'RPG-01: 2 seeded + 2 picked up');
  r = await ex.submit(pickup);
  assert(r.status === 'committed' && ownedCount(worldOf(ex), 'hero', 'potion') === 4, 'RPG-01: same-commandId retry deduped');
  r = await ex.submit(cmd(ex, 'rpg.pickupItem', { entityId: 'hero', instanceId: ground.instanceId }));
  assert(r.status === 'rejected' && ownedCount(worldOf(ex), 'hero', 'potion') === 4, 'RPG-01: fresh pickup of consumed instance rejected');
  assert(worldOf(ex).instances[ground.instanceId]!.status === 'merged', 'RPG-01: terminal audit record retained');
  // RPG-02: equipped + inventory simultaneity.
  await ex.submit(cmd(ex, 'rpg.addItem', { entityId: 'hero', itemId: 'sword', count: 1 }));
  const sword = inventoryInstances(worldOf(ex), 'hero').find((i) => i.defId === 'sword')!;
  await ex.submit(cmd(ex, 'rpg.equip', { entityId: 'hero', instanceId: sword.instanceId }));
  assert(!inventoryInstances(worldOf(ex), 'hero').some((i) => i.instanceId === sword.instanceId)
    && equipmentOf(worldOf(ex), 'hero').weapon?.instanceId === sword.instanceId,
    'RPG-02: equipped instance exists in exactly one place');
  r = await ex.submit(cmd(ex, 'rpg.equip', { entityId: 'hero', instanceId: sword.instanceId }));
  assert(r.status === 'rejected', 'RPG-02: re-equip of equipped instance rejected');
  const crafted = structuredClone(worldOf(ex));
  crafted.instances['itm-fake'] = {
    instanceId: 'itm-fake', defId: 'sword', count: 1, status: 'active',
    location: { kind: 'equipment', actorId: 'hero', slot: 'weapon' }, origin: 'crafted',
  };
  r = await ex.submit(cmd(ex, 'scene.setSetting', { key: 'rpg', value: crafted }));
  assert(r.status === 'rejected' && /two active instances equipped/.test(r.message), 'RPG-02: crafted duplicate equipment rejected at M0');
  // RPG-03: same transaction resubmitted.
  const buy = cmd(ex, 'rpg.buy', { entityId: 'hero', shopId: 'ember-shop', itemId: 'armor', count: 1 });
  r = await ex.submit(buy);
  assert(r.status === 'committed' && actorOf(ex).gold === 40, 'RPG-03: buy settled (gold 100->40)');
  r = await ex.submit(buy);
  assert(r.status === 'committed' && actorOf(ex).gold === 40, 'RPG-03: resubmission settles once');
  r = await ex.submit(cmd(ex, 'rpg.buy', { entityId: 'hero', shopId: 'ember-shop', itemId: 'armor', count: 1 }));
  assert(r.status === 'rejected' && /RPG_OUT_OF_STOCK/.test(r.message) && actorOf(ex).gold === 40, 'RPG-03: distinct tx sees deducted stock');
  // RPG-04: equip/unequip cycles.
  const statsBefore = deriveStats(EMBER_DB, worldOf(ex), 'hero', actorOf(ex));
  const armor = inventoryInstances(worldOf(ex), 'hero').find((i) => i.defId === 'armor')!;
  for (let i = 0; i < 50; i++) {
    await ex.submit(cmd(ex, 'rpg.equip', { entityId: 'hero', instanceId: armor.instanceId }));
    await ex.submit(cmd(ex, 'rpg.unequip', { entityId: 'hero', slot: 'armor' }));
  }
  const statsAfter = deriveStats(EMBER_DB, worldOf(ex), 'hero', actorOf(ex));
  assert(JSON.stringify(statsAfter) === JSON.stringify(statsBefore), 'RPG-04: 50 equip/unequip cycles, zero stat pollution');
  assert(activeInstances(worldOf(ex)).filter((i) => i.defId === 'armor').length === 1, 'RPG-04: still exactly one armor instance');
  // RPG-05: quest reward once.
  await ex.submit(cmd(ex, 'rpg.questAccept', { entityId: 'hero', questId: 'slime-trouble' }));
  await ex.submit(cmd(ex, 'rpg.questProgress', { entityId: 'hero', kind: 'kill', targetId: 'slime', amount: 3 }));
  const turnIn = cmd(ex, 'rpg.questTurnIn', { entityId: 'hero', questId: 'slime-trouble' });
  r = await ex.submit(turnIn);
  assert(r.status === 'committed' && actorOf(ex).gold === 70, 'RPG-05: reward settled (40+30)');
  r = await ex.submit(turnIn);
  assert(r.status === 'committed' && actorOf(ex).gold === 70, 'RPG-05: same-commandId retry deduped');
  r = await ex.submit(cmd(ex, 'rpg.questTurnIn', { entityId: 'hero', questId: 'slime-trouble' }));
  assert(r.status === 'rejected' && /RPG_QUEST_ALREADY_TURNED_IN/.test(r.message) && actorOf(ex).gold === 70, 'RPG-05: second turn-in rejected, no double reward');
  evidence['rpg01to05'] = { gold: actorOf(ex).gold, instances: Object.keys(worldOf(ex).instances).length };
}

console.log('== RPG-06/07/09: crash windows (SceneStore WAL + fault hooks) ==');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g1-crash-'));
  {
    const seedStore = new SceneStore(dir);
    seedStore.create(emptyScene('g1-crash', 'Crash'));
    seedStore.close();
  }
  const openStore = async (hooks?: Parameters<typeof CommandExecutor>[0]['hooks']) => {
    const store = new SceneStore(dir);
    const ex = new CommandExecutor({
      initialScene: emptyScene('g1-crash', 'Crash'), registry: builtinRegistry(),
      persistence: store, initialGrants: { owner: ['scene.edit', 'scene.admin'] },
      ...(hooks ? { hooks } : {}),
    });
    await ex.recover();
    return { store, ex };
  };
  // Author + progress to a boss victory, unsettled.
  let { store, ex } = await openStore();
  await authorScene(ex);
  await ex.submit(cmd(ex, 'rpg.addItem', { entityId: 'hero', itemId: 'sword', count: 1 }));
  const sword = inventoryInstances(worldOf(ex), 'hero').find((i) => i.defId === 'sword')!;
  await ex.submit(cmd(ex, 'rpg.equip', { entityId: 'hero', instanceId: sword.instanceId }));
  await ex.submit(cmd(ex, 'rpg.questAccept', { entityId: 'hero', questId: 'slime-trouble' }));
  await ex.submit(cmd(ex, 'rpg.questProgress', { entityId: 'hero', kind: 'kill', targetId: 'slime', amount: 3 }));
  await ex.submit(cmd(ex, 'rpg.questTurnIn', { entityId: 'hero', questId: 'slime-trouble' }));
  await ex.submit(cmd(ex, 'rpg.questAccept', { entityId: 'hero', questId: 'golem-menace' }));
  await ex.submit(cmd(ex, 'rpg.battleStart', { entityId: 'hero', enemyDefIds: ['golem'], seed: 11, encounterId: 'boss', fleeAllowed: false }));
  await winBattleCmds(ex);
  assert(battleOf(ex).phase === 'victory' && !battleOf(ex).settled, 'RPG-06: boss victory reached, settlement pending');
  const goldBeforeSettle = actorOf(ex).gold;
  const hashBeforeSettle = ex.getStateHash();
  store.close();

  // Crash window A: process dies before settle (restart + recover).
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashBeforeSettle, 'RPG-06: restart recovers exact pre-crash hash');
  assert(battleOf(ex).phase === 'victory' && !battleOf(ex).settled, 'RPG-06: unsettled victory survives restart');
  const settle = cmd(ex, 'rpg.battleSettle', { entityId: 'hero' });
  let r = await ex.submit(settle);
  assert(r.status === 'committed', 'RPG-06: settle after recovery committed');
  assert(actorOf(ex).gold === goldBeforeSettle + 40, 'RPG-06: boss gold granted exactly once');
  assert(actorOf(ex).quests['golem-menace']!.status === 'readyToTurnIn', 'RPG-06: kill progress settled once');
  r = await ex.submit(settle);
  assert(r.status === 'committed' && actorOf(ex).gold === goldBeforeSettle + 40, 'RPG-06: settle retry deduped');
  r = await ex.submit(cmd(ex, 'rpg.battleSettle', { entityId: 'hero' }));
  assert(r.status === 'rejected' && actorOf(ex).gold === goldBeforeSettle + 40, 'RPG-06: second settle rejected');
  const hashAfterSettle = ex.getStateHash();
  store.close();

  // Crash window B: WAL written, crash before apply (RPG-07 + RPG-09).
  let armed = true;
  ({ store, ex } = await openStore({
    afterAppendBeforeApply: () => { if (armed) { armed = false; throw new Error('injected crash after WAL append'); } },
  }));
  assert(ex.getStateHash() === hashAfterSettle, 'RPG-07: reopened at settled hash');
  const buy = cmd(ex, 'rpg.buy', { entityId: 'hero', shopId: 'ember-shop', itemId: 'armor', count: 1 });
  const goldBeforeBuy = actorOf(ex).gold;
  r = await ex.submit(buy);
  assert(r.status === 'rejected', 'RPG-07: crash-window submit reports recovery-required');
  // Executor rebuilt from WAL internally: the durable decision is present.
  const goldAfterCrash = actorOf(ex).gold;
  assert(goldAfterCrash === goldBeforeBuy - 60, 'RPG-09: WAL-durable buy applied exactly once after rebuild');
  assert(worldOf(ex).shopStock['ember-shop']!['armor'] === 0, 'RPG-09: stock deducted exactly once');
  assert(ownedCount(worldOf(ex), 'hero', 'armor') === 1, 'RPG-09: exactly one armor instance');
  r = await ex.submit(buy);
  assert(r.status === 'committed' && actorOf(ex).gold === goldAfterCrash, 'RPG-09: same-commandId retry returns recorded decision, no double-charge');
  const hashAfterBuy = ex.getStateHash();
  store.close();

  // Crash window C: crash before WAL append (nothing durable).
  armed = true;
  ({ store, ex } = await openStore({
    beforeAppend: () => { if (armed) { armed = false; throw new Error('injected crash before WAL append'); } },
  }));
  assert(ex.getStateHash() === hashAfterBuy, 'RPG-07: reopened at post-buy hash');
  const buy2 = cmd(ex, 'rpg.buy', { entityId: 'hero', shopId: 'ember-shop', itemId: 'charm', count: 1 });
  const goldBeforeBuy2 = actorOf(ex).gold;
  r = await ex.submit(buy2);
  assert(r.status === 'rejected' && r.code === 'PERSISTENCE_FAULT', 'RPG-07: pre-append crash rejects submit (PERSISTENCE_FAULT)');
  assert(actorOf(ex).gold === goldBeforeBuy2 && ownedCount(worldOf(ex), 'hero', 'charm') === 0,
    'RPG-07: nothing applied when WAL append never happened');
  // Process restart: recovery clears the write-block; the
  // non-durable decision may be resubmitted and settles once.
  store.close();
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashAfterBuy, 'RPG-07: restart after pre-append crash reproduces exact hash');
  r = await ex.submit(buy2);
  assert(r.status === 'committed' && actorOf(ex).gold === goldBeforeBuy2 - 40 && ownedCount(worldOf(ex), 'hero', 'charm') === 1,
    'RPG-07: retry after recovery settles exactly once');
  const hashFinal = ex.getStateHash();
  store.close();

  // Full restart replay consistency.
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashFinal, 'RPG-07: restart replay reproduces exact hash');
  const ids = Object.keys(worldOf(ex).instances);
  assert(new Set(ids).size === ids.length, 'RPG-07: no duplicate instance ids after replay');
  store.close();
  evidence['crashWindows'] = { goldBeforeSettle, goldAfterCrash, hashFinal };
}

console.log('== RPG-08: M18 snapshot + M28 backup restore (inventory+equipment) ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex);
  await ex.submit(cmd(ex, 'rpg.addItem', { entityId: 'hero', itemId: 'sword', count: 1 }));
  const sword = inventoryInstances(worldOf(ex), 'hero').find((i) => i.defId === 'sword')!;
  await ex.submit(cmd(ex, 'rpg.equip', { entityId: 'hero', instanceId: sword.instanceId }));
  await ex.submit(cmd(ex, 'rpg.battleStart', { entityId: 'hero', enemyDefIds: ['slime'], seed: 7, encounterId: 'm18', fleeAllowed: true }));
  const b = battleOf(ex);
  const cur = b.turnOrder[b.turnIndex]!;
  await ex.submit(cmd(ex, 'rpg.battleAction', { entityId: 'hero', action: { kind: 'attack', actorCid: cur, targetCid: 'e:0:slime' } }));
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  const rngAtSnapshot = battleOf(ex).rngState;
  const instanceIdsAtSnapshot = Object.keys(worldOf(ex).instances).sort();
  // Mutate: finish battle + settle + buy.
  await winBattleCmds(ex);
  await ex.submit(cmd(ex, 'rpg.battleSettle', { entityId: 'hero' }));
  await ex.submit(cmd(ex, 'rpg.buy', { entityId: 'hero', shopId: 'ember-shop', itemId: 'potion', count: 2 }));
  assert(ex.getStateHash() !== hashAtSnapshot, 'state moved on after snapshot');
  const r = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(r.status === 'committed', 'M18 restoreVersion committed');
  assert(ex.getStateHash() === hashAtSnapshot, 'RPG-08: M18 restore hash exact');
  assert(battleOf(ex).rngState === rngAtSnapshot, 'RPG-08: mid-battle RNG restored exactly');
  assert(JSON.stringify(Object.keys(worldOf(ex).instances).sort()) === JSON.stringify(instanceIdsAtSnapshot),
    'RPG-08: instance registry identical (no duplicates, none lost)');
  assert(equipmentOf(worldOf(ex), 'hero').weapon?.instanceId === sword.instanceId, 'RPG-08: equipment restored with inventory');
  evidence['m18Hash'] = hashAtSnapshot;
}
{
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g1-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store = new SceneStore(sceneDir);
  const village = await buildVillageScene();
  // Stage sample assets so the store's asset validation passes
  // (same pattern as the G2 M28 test).
  const idMap = new Map<string, string>();
  for (const f of fs.readdirSync('samples/g1-rpg/assets').filter((x) => x.endsWith('.png'))) {
    const bytes = new Uint8Array(fs.readFileSync(path.join('samples/g1-rpg/assets', f)));
    const staged = store.assets.stage(bytes, f);
    store.assets.publish(staged.assetId);
    idMap.set(f.replace('.png', ''), staged.assetId);
  }
  const remapTex = (holder: Record<string, unknown> | undefined) => {
    const tex = holder?.['texture'] as { assetId?: string } | undefined;
    if (tex?.assetId && idMap.has(tex.assetId)) tex.assetId = idMap.get(tex.assetId)!;
  };
  for (const e of Object.values(village.entities)) {
    remapTex(e.components['SpriteRenderer']);
    remapTex(e.components['Tilemap']);
  }
  remapTex(village.settings['rpgDropSprite'] as Record<string, unknown> | undefined);
  store.create(village);
  const ex = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex.recover();
  const buyR = await ex.submit(cmd(ex, 'rpg.buy', { entityId: 'hero', shopId: 'ember-shop', itemId: 'sword', count: 1 }));
  assert(buyR.status === 'committed', `M28 setup buy committed (${buyR.status === 'rejected' ? buyR.message : buyR.status})`);
  const sw = inventoryInstances(worldOf(ex), 'hero').find((i) => i.defId === 'sword')!;
  await ex.submit(cmd(ex, 'rpg.equip', { entityId: 'hero', instanceId: sw.instanceId }));
  const cutHash = ex.getStateHash();
  const cutInstances = JSON.stringify(Object.keys(worldOf(ex).instances).sort());
  store.close();
  const backups = new BackupStore(projectDir, 'g1-demo');
  const manifest = await backups.createBackup({ actor: 'owner', label: 'g1-rpg' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'RPG-08: backup cut hash matches RPG scene hash');
  const store2 = new SceneStore(sceneDir);
  const ex2 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store2,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex2.recover();
  await ex2.submit(cmd(ex2, 'rpg.unequip', { entityId: 'hero', slot: 'weapon' }));
  await ex2.submit(cmd(ex2, 'rpg.giveGold', { entityId: 'hero', amount: -50 }));
  store2.close();
  const result = await backups.restoreBackup(manifest.backupId, { actor: 'owner' });
  assert(result.ok, 'RPG-08: M28 restore ok');
  const store3 = new SceneStore(sceneDir);
  const ex3 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store3,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex3.recover();
  assert(stateHash(ex3.getState()) === cutHash, 'RPG-08: restored hash equals backup cut hash');
  assert(JSON.stringify(Object.keys(worldOf(ex3).instances).sort()) === cutInstances, 'RPG-08: registry identical after M28 restore');
  assert(equipmentOf(worldOf(ex3), 'hero').weapon?.instanceId === sw.instanceId, 'RPG-08: sword still equipped after restore');
  store3.close();
  evidence['m28BackupId'] = manifest.backupId;
}

// ---- runtime playthrough helpers -------------------------------------------

function frame(held: string[] = [], pressed: string[] = []): InputFrame {
  return {
    held: new Set(held) as InputFrame['held'],
    pressed: new Set(pressed) as InputFrame['pressed'],
    lookYaw: 0, lookPitch: 0,
  };
}

async function walkTo(rt: GameRuntime, tx: number, ty: number, maxSteps = 900): Promise<void> {
  let lastX = 0; let lastY = 0; let stalled = 0;
  for (let i = 0; i < maxSteps; i++) {
    const p = rt.rpg!.position;
    const dx = tx - p.x;
    const dy = ty - p.y;
    if (Math.hypot(dx, dy) < 0.3) return;
    if (rt.rpg!.mode === 'battle') return;
    const held: string[] = [];
    if (Math.abs(dx) > 0.12) held.push(dx > 0 ? 'moveRight' : 'moveLeft');
    if (Math.abs(dy) > 0.12) held.push(dy > 0 ? 'moveForward' : 'moveBack');
    if (stalled > 25) {
      // Slide perpendicular to escape wall corners deterministically.
      held.length = 0;
      held.push(Math.abs(dx) >= Math.abs(dy) ? (dy >= 0 ? 'moveForward' : 'moveBack') : (dx >= 0 ? 'moveRight' : 'moveLeft'));
      if (stalled > 45) stalled = 0;
    }
    rt.step(1 / 60, frame(held));
    await rt.rpgPump();
    const np = rt.rpg!.position;
    stalled = Math.hypot(np.x - lastX, np.y - lastY) < 0.001 ? stalled + 1 : 0;
    lastX = np.x; lastY = np.y;
  }
  throw new Error(`walkTo(${tx},${ty}) stuck at ${JSON.stringify(rt.rpg!.position)} mode=${rt.rpg!.mode}`);
}

async function talkAndChoose(rt: GameRuntime, tx: number, ty: number, choiceText: string): Promise<void> {
  await walkTo(rt, tx, ty - 1);
  rt.step(1 / 60, frame([], ['interact']));
  await rt.rpgPump();
  assert(rt.rpg!.mode === 'dialogue', `dialogue opened at (${tx},${ty})`);
  const view = rt.rpg!.dialogueView()!;
  const choice = view.choices.find((c) => c.text === choiceText);
  assert(choice !== undefined, `choice '${choiceText}' visible (have: ${view.choices.map((c) => c.text).join('/')})`);
  const err = await rt.rpg!.chooseDialogue(choice!.index);
  assert(err === null, `choice '${choiceText}' applied${err ? `: ${err}` : ''}`);
  if (rt.rpg!.mode === 'dialogue') await rt.rpg!.advanceDialogue();
}

async function winBattle(rt: GameRuntime, potionItemId: string): Promise<void> {
  const rpg = rt.rpg!;
  for (let i = 0; i < 160; i++) {
    const b = rpg.battle;
    if (!b) throw new Error('winBattle: no battle');
    if (b.phase !== 'active') break;
    const cur = b.turnOrder[b.turnIndex]!;
    const me = b.combatants.find((c) => c.cid === cur)!;
    if (me.side === 'party') {
      const foe = b.combatants.find((c) => c.alive && c.side === 'enemy')!;
      const potion = rpg.state().inventory.items.find((it) => it.itemId === potionItemId);
      if (me.hp < me.stats.maxHp * 0.35 && potion) {
        assert(await rpg.battleAction({ kind: 'item', actorCid: cur, instanceId: potion.instanceId, targetCid: cur }) === null, 'potion used in battle');
      } else {
        assert(await rpg.battleAction({ kind: 'attack', actorCid: cur, targetCid: foe.cid }) === null, 'attack committed');
      }
    } else {
      await rt.rpgPump();
    }
  }
  assert(rpg.battle!.phase === 'victory', 'battle won');
  assert(await rpg.battleSettle() === null, 'battle settled');
}

async function playEmber(): Promise<{ rt: GameRuntime; finalHash: string }> {
  const rt = new GameRuntime();
  await rt.load(await buildVillageScene());
  // Ground chest pickup (walk-over).
  await walkTo(rt, 3.5, 3.5);
  assert(rt.rpgState()!.inventory.items.find((i) => i.itemId === 'potion')?.count === 4, 'chest pickup: potions 2+2');
  await talkAndChoose(rt, 5.5, 9.5, 'I will help');
  await talkAndChoose(rt, 19.5, 9.5, 'Browse wares');
  assert(rt.rpg!.mode === 'shop', 'shop opened');
  assert(await rt.rpg!.buy('sword', 1) === null, 'sword bought');
  rt.rpg!.closeShop();
  const sword = rt.rpgState()!.inventory.items.find((i) => i.itemId === 'sword')!;
  assert(await rt.rpg!.equip(sword.instanceId) === null, 'sword equipped');
  await walkTo(rt, 22.5, 6.5);
  assert(rt.pendingSceneSwitch === 'field', 'gate to field fired');
  await rt.load(await buildFieldScene(), { keepState: true });
  await walkTo(rt, 12.5, 7.5);
  assert(rt.rpg!.mode === 'battle', 'slime battle started');
  await winBattle(rt, 'potion');
  assert(rt.rpg!.actor.quests['slime-trouble']!.status === 'readyToTurnIn', 'slime quest ready');
  // Learn fire with the level-up skill point (skill system coverage).
  assert(await rt.rpg!.learnSkill('fire') === null, 'fire learned at level 2');
  await walkTo(rt, 1.5, 7.5);
  await rt.load(await buildVillageScene(), { keepState: true });
  await talkAndChoose(rt, 5.5, 9.5, 'The slimes are defeated');
  assert(rt.rpg!.actor.quests['golem-menace']!.status === 'active', 'golem quest accepted');
  // Buy armor with quest gold.
  await talkAndChoose(rt, 19.5, 9.5, 'Browse wares');
  assert(await rt.rpg!.buy('armor', 1) === null, 'armor bought');
  rt.rpg!.closeShop();
  const armor = rt.rpgState()!.inventory.items.find((i) => i.itemId === 'armor')!;
  assert(await rt.rpg!.equip(armor.instanceId) === null, 'armor equipped');
  await walkTo(rt, 22.5, 6.5);
  await rt.load(await buildFieldScene(), { keepState: true });
  assert(rt.rpgState()!.enemies.filter((e) => e.defeated).length === 3, 'slimes stay defeated across switches');
  await walkTo(rt, 25.5, 7.5);
  assert(rt.rpg!.mode === 'battle', 'golem battle started');
  await winBattle(rt, 'potion');
  await walkTo(rt, 1.5, 7.5);
  await rt.load(await buildVillageScene(), { keepState: true });
  await talkAndChoose(rt, 5.5, 9.5, 'The golem is defeated');
  assert(rt.rpg!.actor.quests['golem-menace']!.status === 'turnedIn', 'golem quest turned in');
  assert(rt.rpg!.actor.flags['game-complete'] === true, 'Ember Village completed (game-complete flag)');
  return { rt, finalHash: rt.rpg!.stateHash() };
}

async function playFrost(): Promise<{ rt: GameRuntime; finalHash: string }> {
  const rt = new GameRuntime();
  await rt.load(await buildFrostScene());
  await talkAndChoose(rt, 5.5, 9.5, 'Aye, captain');
  await talkAndChoose(rt, 11.5, 9.5, 'Browse wares');
  assert(await rt.rpg!.buy('frost-blade', 1) === null, 'frost blade bought');
  rt.rpg!.closeShop();
  const blade = rt.rpgState()!.inventory.items.find((i) => i.itemId === 'frost-blade')!;
  assert(await rt.rpg!.equip(blade.instanceId) === null, 'frost blade equipped');
  await walkTo(rt, 16.5, 7.5);
  assert(rt.rpg!.mode === 'battle', 'wolf battle started');
  await winBattle(rt, 'tonic');
  await talkAndChoose(rt, 5.5, 9.5, 'Wolves driven off');
  await talkAndChoose(rt, 11.5, 9.5, 'Browse wares');
  assert(await rt.rpg!.buy('parka', 1) === null, 'parka bought');
  rt.rpg!.closeShop();
  const parka = rt.rpgState()!.inventory.items.find((i) => i.itemId === 'parka')!;
  assert(await rt.rpg!.equip(parka.instanceId) === null, 'parka equipped');
  await walkTo(rt, 23.5, 10.5);
  assert(rt.rpg!.mode === 'battle', 'yeti battle started');
  await winBattle(rt, 'tonic');
  await talkAndChoose(rt, 5.5, 9.5, 'Yeti defeated');
  assert(rt.rpg!.actor.flags['game-complete'] === true, 'Frost Harbor completed (game-complete flag)');
  return { rt, finalHash: rt.rpg!.stateHash() };
}

console.log('== RPG-12: dual-dataset playthroughs (data-driven reuse) ==');
{
  const ember1 = await playEmber();
  evidence['emberPlaythrough'] = { finalHash: ember1.finalHash, gold: ember1.rt.rpgState()!.hud.gold, level: ember1.rt.rpgState()!.hud.level };
  const ember2 = await playEmber();
  assert(ember2.finalHash === ember1.finalHash, 'determinism: Ember rerun produces identical final state hash');
  const frost1 = await playFrost();
  evidence['frostPlaythrough'] = { finalHash: frost1.finalHash, gold: frost1.rt.rpgState()!.hud.gold, level: frost1.rt.rpgState()!.hud.level };
  const frost2 = await playFrost();
  assert(frost2.finalHash === frost1.finalHash, 'determinism: Frost rerun produces identical final state hash');
  // Dataset independence: disjoint content ids, same framework code.
  const emberIds = new Set([...EMBER_DB.items.map((i) => i.id), ...EMBER_DB.quests.map((q) => q.id), ...EMBER_DB.enemies.map((e) => e.id)]);
  const frostIds = [...FROST_DB.items.map((i) => i.id), ...FROST_DB.quests.map((q) => q.id), ...FROST_DB.enemies.map((e) => e.id)];
  assert(frostIds.every((id) => !emberIds.has(id)), 'RPG-12: Frost Harbor shares no item/quest/enemy ids with Ember Village');
}

console.log('== RPG-10: mid-battle save/load + continuation determinism ==');
{
  const rt = new GameRuntime();
  await rt.load(await buildFieldScene());
  await walkTo(rt, 12.5, 7.5);
  assert(rt.rpg!.mode === 'battle', 'battle started for save test');
  const b0 = rt.rpg!.battle!;
  const cur = b0.turnOrder[b0.turnIndex]!;
  await rt.rpg!.battleAction({ kind: 'attack', actorCid: cur, targetCid: 'e:0:slime' });
  const storage = new MemorySaveStorage();
  rt.save(storage);
  const savedHash = rt.rpg!.stateHash();
  const savedRng = rt.rpg!.battle!.rngState;
  const finishFromSave = async (): Promise<string> => {
    rt.loadSave(storage);
    assert(rt.rpg!.stateHash() === savedHash, 'RPG-10: load restores exact hash');
    assert(rt.rpg!.battle!.rngState === savedRng, 'RPG-10: RNG state restored');
    await winBattle(rt, 'potion');
    return rt.rpg!.stateHash();
  };
  const h1 = await finishFromSave();
  const h2 = await finishFromSave();
  assert(h1 === h2, 'RPG-10: two continuations from one save converge identically');
  // Corrupt save refused.
  const data = parseSave(storage.read('slot1')!);
  data.rpg!.actor.gold = 424242;
  storage.write('slot1', JSON.stringify(data));
  let threw = false;
  try { rt.loadSave(storage); } catch (e) { threw = /integrity hash mismatch/.test((e as Error).message); }
  assert(threw, 'RPG-10: tampered save refused by integrity hash');
  evidence['rpg10'] = { savedHash, continuationHash: h1 };
}

console.log('== RPG-11: NPC authority at runtime ==');
{
  const rt = new GameRuntime();
  await rt.load(await buildVillageScene());
  await walkTo(rt, 5.5, 8.5);
  rt.step(1 / 60, frame([], ['interact']));
  await rt.rpgPump();
  assert(rt.rpg!.mode === 'dialogue', 'elder dialogue open');
  const goldBefore = rt.rpgState()!.hud.gold;
  const err = await rt.rpg!.chooseDialogue(1); // gated turn-in choice (authored index 1)
  assert(err !== null && /gated/.test(err), 'RPG-11: gated dialogue choice cannot be forced');
  assert(rt.rpgState()!.hud.gold === goldBefore, 'RPG-11: no reward granted by forced choice');
  assert(rt.rpg!.actor.quests['slime-trouble'] === undefined, 'RPG-11: quest state untouched');
  rt.rpg!.closeDialogue();
  // Battle during dialogue/shop modes cannot start from NPC contact.
  await talkAndChoose(rt, 19.5, 9.5, 'Browse wares');
  assert(rt.rpg!.mode === 'shop', 'shop open');
  const buyErr = await rt.rpg!.buy('potion', 99);
  assert(buyErr !== null && /RPG_INSUFFICIENT_GOLD/.test(buyErr), 'RPG-11: shop rejects over-budget bulk buy atomically');
  assert(rt.rpgState()!.hud.gold === goldBefore, 'RPG-11: gold untouched by rejected buy');
}

console.log('== fault injection: corrupt RPG scene data ==');
{
  const scene = await buildVillageScene();
  const world = scene.settings['rpg'] as unknown as RpgWorldState;
  const swordId = Object.values(world.instances).find((i) => i.defId === 'potion')!.instanceId;
  void swordId;
  world.instances['itm-evil'] = {
    instanceId: 'itm-evil', defId: 'sword', count: 1, status: 'active',
    location: { kind: 'equipment', actorId: 'hero', slot: 'weapon' }, origin: 'crafted',
  };
  world.instances['itm-evil-2'] = {
    instanceId: 'itm-evil-2', defId: 'sword', count: 1, status: 'active',
    location: { kind: 'equipment', actorId: 'hero', slot: 'weapon' }, origin: 'crafted',
  };
  let threw = false;
  try { deserializeScene(serializeScene(scene), builtinRegistry()); } catch (e) { threw = /two active instances equipped/.test((e as Error).message); }
  assert(threw, 'corrupt scene (double equipment) refused at load with named error');
  // Dangling quest reward item in database.
  const scene2 = await buildVillageScene();
  const w2 = scene2.settings['rpg'] as unknown as RpgWorldState;
  w2.database!.quests[0]!.rewards.items.push({ itemId: 'ghost-item', count: 1 });
  threw = false;
  try { deserializeScene(serializeScene(scene2), builtinRegistry()); } catch (e) { threw = /ghost-item/.test((e as Error).message); }
  assert(threw, 'dangling quest reward reference refused at load');
  // Runtime keeps running when tilemap broken (session error, no crash).
  const scene3 = await buildVillageScene();
  (scene3.entities['map']!.components['Tilemap']!['layers'] as { tiles: number[] }[])[0]!.tiles = [1, 2, 3];
  const rt = new GameRuntime();
  await rt.load(scene3);
  assert(rt.rpgState()!.errors.length > 0, 'broken tilemap surfaces named session error');
  rt.step(1 / 60, frame(['moveRight']));
  await rt.rpgPump();
  assert(rt.phase === 'running', 'runtime survives broken tilemap');
}

console.log('== input residue (pause/resume) ==');
{
  const rt = new GameRuntime();
  await rt.load(await buildVillageScene());
  for (let i = 0; i < 20; i++) { rt.step(1 / 60, frame(['moveRight'])); await rt.rpgPump(); }
  rt.step(1 / 60, frame(['moveRight'], ['pause']));
  assert(rt.phase === 'paused', 'pause engages');
  rt.resume();
  const xPaused = rt.rpg!.position.x;
  for (let i = 0; i < 30; i++) { rt.step(1 / 60, frame(['moveRight'])); await rt.rpgPump(); }
  assert(Math.abs(rt.rpg!.position.x - xPaused) < 1e-9, 'held key inert after resume (no residue)');
  rt.step(1 / 60, frame([]));
  await rt.rpgPump();
  for (let i = 0; i < 10; i++) { rt.step(1 / 60, frame(['moveRight'])); await rt.rpgPump(); }
  assert(rt.rpg!.position.x > xPaused, 'fresh press moves again');
}

console.log('== perf sim baseline (headless CPU) ==');
{
  const rt = new GameRuntime();
  await rt.load(await buildPerfScene());
  const t0 = performance.now();
  const steps = 600;
  for (let i = 0; i < steps; i++) {
    rt.step(1 / 60, frame(i % 120 < 60 ? ['moveRight'] : ['moveLeft']));
  }
  await rt.rpgPump();
  const ms = performance.now() - t0;
  evidence['perfSim'] = { steps, totalMs: ms, perStepMs: ms / steps, note: 'headless CPU sim (60 NPCs + 20 patrolling enemies); browser frame baseline in e2e-g1-browser (SwiftShader, GPU NOT VERIFIED)' };
  assert(ms / steps < 8, `perf sim step avg ${(ms / steps).toFixed(3)}ms < 8ms`);
  assert(rt.rpgState()!.errors.length === 0, 'perf scene: no session errors');
  assert(rt.rpgState()!.npcs.length === 60 && rt.rpgState()!.enemies.length === 20, 'perf scene population as authored');
}

console.log(failures === 0 ? '\nG1 E2E: ALL PASS' : `\nG1 E2E: ${failures} FAILURES`);
fs.mkdirSync('docs/evidence/g1', { recursive: true });
fs.writeFileSync('docs/evidence/g1/e2e-g1-rpg.json', JSON.stringify({ failures, evidence }, null, 2));
process.exit(failures === 0 ? 0 : 1);
