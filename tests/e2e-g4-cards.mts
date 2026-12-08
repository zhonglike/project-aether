// G4 cards E2E (2.3.0): M0 authoring from an empty scene →
// bridge #36 special tests CARD-01..16 (hidden-information
// projections, shuffle/RNG reproducibility, settlement exactly-
// once across crash windows, zone uniqueness, effect budget, AI
// isolation, RNG restore, dual-dataset reuse + replay) →
// M18/M28 restore exactness → perf sim baseline.
//
//   ./node_modules/.bin/tsx tests/e2e-g4-cards.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, stateHash, projectForViewer,
  matchHash, validateCardsMatch, replayMatch, applyAction, legalActions,
  type CardsAction, type CardsDatabase, type CardsMatchState,
  type CardsWorldState, type CommandEnvelope, type SceneData,
} from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';
import { BackupStore } from '../packages/versioning/src/index.js';
import { GameRuntime, MemorySaveStorage, type InputFrame } from '../packages/runtime/src/index.js';
import { chooseCardsAction } from '../packages/cards/src/index.js';
import {
  buildEmberDuelScene, buildGemScene, EMBER_DUEL_DB, GEM_DB,
} from '../tools/build-g4-sample.mts';

const evidence: Record<string, unknown> = {};
let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'owner'): CommandEnvelope {
  return { commandId: `g4-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}
function worldOf(ex: CommandExecutor): CardsWorldState {
  return ex.getState().settings['cards'] as unknown as CardsWorldState;
}
function matchOf(ex: CommandExecutor): CardsMatchState {
  return worldOf(ex).match!;
}
function makeMemoryExecutor(): CommandExecutor {
  const scene = emptyScene('g4-m0', 'G4 M0');
  return new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit', 'scene.admin', 'scene.force-undo'], viewer: [] },
  });
}

/** Author a cards scene purely through M0 commands. */
async function authorScene(ex: CommandExecutor, db: CardsDatabase): Promise<void> {
  const sub = async (type: string, params: Record<string, unknown>) => {
    const r = await ex.submit(cmd(ex, type, params));
    assert(r.status === 'committed', `author ${type} committed`);
  };
  await sub('entity.create', { entityId: 'seat-p1', name: 'You' });
  await sub('entity.create', { entityId: 'seat-p2', name: 'Rival' });
  await sub('component.set', { entityId: 'seat-p1', componentType: 'CardsSeat', fields: { playerId: 'p1', deckId: db.decks[0]!.id, isAi: false, displayName: 'You' } });
  await sub('component.set', { entityId: 'seat-p2', componentType: 'CardsSeat', fields: { playerId: 'p2', deckId: db.decks[1]!.id, isAi: true, displayName: 'Rival' } });
  await sub('cards.setDatabase', { database: db });
}

async function startSeeded(ex: CommandExecutor, seed: number): Promise<void> {
  const r = await ex.submit(cmd(ex, 'cards.startMatch', { seed }));
  assert(r.status === 'committed', `startMatch(seed ${seed}) committed`);
}

function targetParams(t?: { instanceId?: string; heroId?: string }): Record<string, string> {
  if (!t) return {};
  const out: Record<string, string> = {};
  if (t.instanceId) out['targetInstanceId'] = t.instanceId;
  if (t.heroId) out['targetHeroId'] = t.heroId;
  return out;
}

function aiActionFor(db: CardsDatabase, m: CardsMatchState): CardsAction {
  const pid = m.phase === 'mulligan'
    ? m.players.find((p) => !m.mulliganDone[p.playerId])!.playerId
    : m.activePlayer;
  return chooseCardsAction(db, projectForViewer(db, m, { kind: 'player', playerId: pid }), pid);
}

async function submitAction(ex: CommandExecutor, a: CardsAction): Promise<void> {
  let r;
  if (a.kind === 'mulligan') r = await ex.submit(cmd(ex, 'cards.mulligan', { playerId: a.playerId, instanceIds: a.instanceIds }));
  else if (a.kind === 'play') r = await ex.submit(cmd(ex, 'cards.playCard', { playerId: a.playerId, instanceId: a.instanceId, ...targetParams(a.target) }));
  else if (a.kind === 'attack') r = await ex.submit(cmd(ex, 'cards.attack', { playerId: a.playerId, attackerInstanceId: a.attackerInstanceId, ...targetParams(a.target) }));
  else if (a.kind === 'concede') r = await ex.submit(cmd(ex, 'cards.concede', { playerId: a.playerId }));
  else r = await ex.submit(cmd(ex, 'cards.endTurn', { playerId: a.playerId }));
  assert(r.status === 'committed', `AI action ${a.kind} committed (${r.status === 'rejected' ? r.message : r.status})`);
}

async function playAiMatch(ex: CommandExecutor, db: CardsDatabase, maxActions = 900): Promise<CardsAction[]> {
  const actions: CardsAction[] = [];
  for (let i = 0; i < maxActions && !matchOf(ex).finished; i++) {
    const a = aiActionFor(db, matchOf(ex));
    actions.push(a);
    await submitAction(ex, a);
  }
  return actions;
}

function leakScan(label: string, json: string, hiddenIds: string[]): void {
  for (const id of hiddenIds) {
    assert(!json.includes(`"${id}"`), `${label}: no hidden id ${id}`);
  }
}

console.log('== M0 authoring path (empty scene -> playable cards state) ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 42);
  const m = matchOf(ex);
  assert(m.phase === 'mulligan' && m.players.length === 2, 'match started in mulligan phase');
  assert(m.handOrder['p1']!.length === 3 && m.deckOrder['p1']!.length === 27, 'opening hands dealt from 30-card decks');
  // Faults: named rejections, hash unchanged.
  const hash = ex.getStateHash();
  let r = await ex.submit(cmd(ex, 'cards.playCard', { playerId: 'p1', instanceId: m.handOrder['p1']![0]! }));
  assert(r.status === 'rejected' && /CARDS_WRONG_PHASE/.test(r.message), 'play during mulligan rejected by name');
  r = await ex.submit(cmd(ex, 'cards.endTurn', { playerId: 'p1' }, 'viewer'));
  assert(r.status === 'rejected', 'viewer without scene.edit cannot act');
  r = await ex.submit(cmd(ex, 'cards.startMatch', { seed: 7 }));
  assert(r.status === 'rejected' && /CARDS_MATCH_ACTIVE/.test(r.message), 'CARD-05: duplicate startMatch while active rejected (no reshuffle)');
  assert(ex.getStateHash() === hash, 'state hash unchanged after all rejected commands');
  evidence['m0AuthoringHash'] = hash;
}

console.log('== CARD-01/02/03/14: projection isolation + side channels ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 123);
  await playAiMatch(ex, EMBER_DUEL_DB, 14);
  const m = matchOf(ex);
  const projP1 = projectForViewer(EMBER_DUEL_DB, m, { kind: 'player', playerId: 'p1' });
  const jsonP1 = JSON.stringify(projP1);
  leakScan('CARD-01 p1 view', jsonP1, [...m.handOrder['p2']!]);
  leakScan('CARD-02 p1 view decks', jsonP1, [...m.deckOrder['p1']!, ...m.deckOrder['p2']!]);
  const p2View = projP1.players.find((p) => p.playerId === 'p2')!;
  assert(p2View.hand === null && p2View.handCount === m.handOrder['p2']!.length, 'CARD-01: opponent hand is count-only');
  assert(!('seed' in projP1) && !('rngState' in projP1), 'CARD-02: player projection carries no seed/RNG');
  const spec = projectForViewer(EMBER_DUEL_DB, m, { kind: 'spectator' });
  const jsonSpec = JSON.stringify(spec);
  leakScan('CARD-14 spectator', jsonSpec, [...m.handOrder['p1']!, ...m.handOrder['p2']!, ...m.deckOrder['p1']!, ...m.deckOrder['p2']!]);
  assert(spec.players.every((p) => p.hand === null), 'CARD-14: spectator sees no hands');
  const admin = projectForViewer(EMBER_DUEL_DB, m, { kind: 'admin' });
  assert(admin.seed === m.seed && admin.rngState === m.rngState, 'admin projection (authority-side only) carries seed/RNG for audit');
  // CARD-03: log + error messages carry no hidden identities.
  const logJson = JSON.stringify(m.log);
  leakScan('CARD-03 match log', logJson, [...m.handOrder['p1']!, ...m.handOrder['p2']!, ...m.deckOrder['p1']!, ...m.deckOrder['p2']!]);
  const hiddenDefIds = new Set([...m.handOrder['p2']!, ...m.deckOrder['p2']!].map((id) => m.instances[id]!.defId));
  const publicDefIds = new Set<string>([
    ...m.handOrder['p1']!.map((id) => m.instances[id]!.defId),
    ...Object.values(m.instances).filter((i) => i.zone === 'board' || i.zone === 'discard').map((i) => i.defId),
  ]);
  for (const defId of hiddenDefIds) {
    if (!publicDefIds.has(defId)) {
      assert(!logJson.includes(defId), `CARD-03: log never names hidden card def ${defId}`);
    }
  }
  const errR = await ex.submit(cmd(ex, 'cards.playCard', { playerId: m.activePlayer, instanceId: m.handOrder[m.activePlayer === 'p1' ? 'p2' : 'p1']![0]! }));
  assert(errR.status === 'rejected', 'CARD-03 setup: forged play rejected');
  const errMsg = errR.status === 'rejected' ? errR.message : '';
  for (const defId of hiddenDefIds) {
    if (!publicDefIds.has(defId)) assert(!errMsg.includes(defId), `CARD-03: error message does not name hidden def ${defId}`);
  }
  evidence['projectionScan'] = { p1Hand: m.handOrder['p1']!.length, p2Hand: m.handOrder['p2']!.length, logEntries: m.log.length };
}

console.log('== CARD-04/05: shuffle reproducibility + duplicate-shuffle safety ==');
{
  const run = async () => {
    const ex = makeMemoryExecutor();
    await authorScene(ex, EMBER_DUEL_DB);
    await startSeeded(ex, 2024);
    return ex;
  };
  const a = await run();
  const b = await run();
  assert(matchHash(matchOf(a)) === matchHash(matchOf(b)), 'CARD-04: same seed -> identical match hash');
  assert(JSON.stringify(matchOf(a).deckOrder) === JSON.stringify(matchOf(b).deckOrder), 'CARD-04: same seed -> identical deck order');
  const c = await (async () => {
    const ex = makeMemoryExecutor();
    await authorScene(ex, EMBER_DUEL_DB);
    await startSeeded(ex, 2025);
    return ex;
  })();
  assert(matchHash(matchOf(c)) !== matchHash(matchOf(a)), 'CARD-04: different seed -> different shuffle');
  // Same-commandId retry of startMatch: deduped, no reshuffle.
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  const start = cmd(ex, 'cards.startMatch', { seed: 99 });
  let r = await ex.submit(start);
  assert(r.status === 'committed', 'CARD-05: first startMatch committed');
  const order1 = JSON.stringify(matchOf(ex).deckOrder);
  const shuffleSeq1 = matchOf(ex).shuffleSeq;
  r = await ex.submit(start);
  assert(r.status === 'committed' && JSON.stringify(matchOf(ex).deckOrder) === order1 && matchOf(ex).shuffleSeq === shuffleSeq1,
    'CARD-05: same-commandId startMatch retry deduped (deck order + shuffleSeq unchanged)');
  // Mulligan twice: second rejected by name.
  r = await ex.submit(cmd(ex, 'cards.mulligan', { playerId: 'p1', instanceIds: [] }));
  assert(r.status === 'committed', 'first mulligan committed');
  const seqAfterMulligan = matchOf(ex).shuffleSeq;
  r = await ex.submit(cmd(ex, 'cards.mulligan', { playerId: 'p1', instanceIds: [] }));
  assert(r.status === 'rejected' && /CARDS_MULLIGAN_DONE/.test(r.message) && matchOf(ex).shuffleSeq === seqAfterMulligan,
    'CARD-05: second mulligan rejected, no reshuffle');
  evidence['shuffle'] = { hash2024: matchHash(matchOf(a)), shuffleSeq: shuffleSeq1 };
}

console.log('== CARD-06/07/11: illegal plays + duplicate settlement ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 7);
  await ex.submit(cmd(ex, 'cards.mulligan', { playerId: 'p1', instanceIds: [] }));
  await ex.submit(cmd(ex, 'cards.mulligan', { playerId: 'p2', instanceIds: [] }));
  const m = matchOf(ex);
  assert(m.phase === 'main' && m.activePlayer === 'p1', 'main phase, p1 to act');
  const hash0 = ex.getStateHash();
  const rejects: [string, Record<string, unknown>, RegExp][] = [
    ['wrong turn', { playerId: 'p2', instanceId: m.handOrder['p2']![0]! }, /CARDS_NOT_YOUR_TURN/],
    ['not owner', { playerId: 'p1', instanceId: m.handOrder['p2']![0]! }, /CARDS_NOT_OWNER/],
    ['not in hand', { playerId: 'p1', instanceId: m.deckOrder['p1']![0]! }, /CARDS_CARD_NOT_IN_HAND/],
    ['unknown instance', { playerId: 'p1', instanceId: 'c9-999' }, /CARDS_INSTANCE_NOT_FOUND/],
  ];
  for (const [label, params, re] of rejects) {
    const r = await ex.submit(cmd(ex, 'cards.playCard', params));
    assert(r.status === 'rejected' && re.test(r.message), `CARD-06: ${label} rejected by name`);
    assert(ex.getStateHash() === hash0, `CARD-06: state unchanged after ${label}`);
  }
  // Insufficient resource: find a card costing more than 1 in p1 hand after draws; force via endTurn cycles if needed.
  const pricey = m.handOrder['p1']!.map((id) => m.instances[id]!).find((i) => {
    const def = EMBER_DUEL_DB.cards.find((c) => c.id === i.defId)!;
    return def.cost > 1;
  });
  if (pricey) {
    const r = await ex.submit(cmd(ex, 'cards.playCard', { playerId: 'p1', instanceId: pricey.instanceId }));
    assert(r.status === 'rejected' && /CARDS_INSUFFICIENT_RESOURCE/.test(r.message), 'CARD-06: insufficient resource rejected');
    assert(ex.getStateHash() === hash0, 'CARD-06: state unchanged after insufficient-resource play');
  }
  // CARD-07: duplicate play settles once. Advance turns until a
  // legal play exists for p1 (opening hand may be all expensive).
  let playable = legalActions(EMBER_DUEL_DB, matchOf(ex), 'p1').find((a) => a.kind === 'play');
  for (let guard = 0; guard < 12 && !playable; guard++) {
    await ex.submit(cmd(ex, 'cards.endTurn', { playerId: 'p1' }));
    await ex.submit(cmd(ex, 'cards.endTurn', { playerId: 'p2' }));
    playable = legalActions(EMBER_DUEL_DB, matchOf(ex), 'p1').find((a) => a.kind === 'play');
  }
  assert(!!playable, 'CARD-07 setup: a legal play exists for p1');
  const playCmd = cmd(ex, 'cards.playCard', {
    playerId: 'p1', instanceId: (playable as { instanceId: string }).instanceId,
    ...targetParams((playable as { target?: { instanceId?: string; heroId?: string } }).target),
  });
  const resBefore = matchOf(ex).players[0]!.resource;
  let r = await ex.submit(playCmd);
  assert(r.status === 'committed', 'CARD-07: first play committed');
  const resAfter = matchOf(ex).players[0]!.resource;
  const settlementsAfter = matchOf(ex).settlements.length;
  r = await ex.submit(playCmd);
  assert(r.status === 'committed' && matchOf(ex).players[0]!.resource === resAfter && matchOf(ex).settlements.length === settlementsAfter,
    'CARD-07: same-commandId play retry deduped (charged + settled once)');
  r = await ex.submit(cmd(ex, 'cards.playCard', { playerId: 'p1', instanceId: (playable as { instanceId: string }).instanceId }));
  assert(r.status === 'rejected' && /CARDS_CARD_NOT_IN_HAND/.test(r.message), 'CARD-07: fresh duplicate play rejected (card already left hand)');
  // CARD-11: forged AI-seat action (attack with a nonexistent minion) rejected, state unchanged.
  const hash1 = ex.getStateHash();
  r = await ex.submit(cmd(ex, 'cards.attack', { playerId: 'p2', attackerInstanceId: 'c9-999', targetHeroId: 'p1' }));
  assert(r.status === 'rejected' && ex.getStateHash() === hash1, 'CARD-11: illegal AI-seat action rejected, state unchanged');
  evidence['illegalPlays'] = { resBefore, resAfter, settlements: settlementsAfter };
}

console.log('== CARD-08: settlement crash windows (SceneStore WAL + fault hooks) ==');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g4-crash-'));
  {
    const seedStore = new SceneStore(dir);
    seedStore.create(emptyScene('g4-crash', 'Crash'));
    seedStore.close();
  }
  const openStore = async (hooks?: Parameters<typeof CommandExecutor>[0]['hooks']) => {
    const store = new SceneStore(dir);
    const ex = new CommandExecutor({
      initialScene: emptyScene('g4-crash', 'Crash'), registry: builtinRegistry(),
      persistence: store, initialGrants: { owner: ['scene.edit', 'scene.admin'] },
      ...(hooks ? { hooks } : {}),
    });
    await ex.recover();
    return { store, ex };
  };
  // Setup: authored match, mulligans done, p1 to act with a playable card.
  let { store, ex } = await openStore();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 31337);
  await ex.submit(cmd(ex, 'cards.mulligan', { playerId: 'p1', instanceIds: [] }));
  await ex.submit(cmd(ex, 'cards.mulligan', { playerId: 'p2', instanceIds: [] }));
  // Advance until p1 has a legal play (deterministic given seed).
  const advanceToPlay = async (e: CommandExecutor) => {
    let p = legalActions(EMBER_DUEL_DB, matchOf(e), 'p1').find((a) => a.kind === 'play') as
      { kind: 'play'; playerId: string; instanceId: string; target?: { instanceId?: string; heroId?: string } } | undefined;
    for (let guard = 0; guard < 12 && !p; guard++) {
      await e.submit(cmd(e, 'cards.endTurn', { playerId: 'p1' }));
      await e.submit(cmd(e, 'cards.endTurn', { playerId: 'p2' }));
      p = legalActions(EMBER_DUEL_DB, matchOf(e), 'p1').find((a) => a.kind === 'play') as typeof p;
    }
    return p;
  };
  const playable = await advanceToPlay(ex);
  assert(!!playable, 'CARD-08 setup: a legal play exists for p1');
  const setupHash = ex.getStateHash();
  const playParams = { playerId: 'p1', instanceId: playable!.instanceId, ...targetParams(playable!.target) };
  const settlementsBefore = matchOf(ex).settlements.length;
  store.close();

  // Reference: uninterrupted run.
  const ref = makeMemoryExecutor();
  await authorScene(ref, EMBER_DUEL_DB);
  await startSeeded(ref, 31337);
  await ref.submit(cmd(ref, 'cards.mulligan', { playerId: 'p1', instanceIds: [] }));
  await ref.submit(cmd(ref, 'cards.mulligan', { playerId: 'p2', instanceIds: [] }));
  await advanceToPlay(ref);
  await ref.submit(cmd(ref, 'cards.playCard', playParams));
  const refMatchHash = matchHash(matchOf(ref));
  const refSettlements = matchOf(ref).settlements.length;

  // Window A: crash after WAL append, before apply.
  let armed = true;
  ({ store, ex } = await openStore({
    afterAppendBeforeApply: () => { if (armed) { armed = false; throw new Error('injected crash after WAL append'); } },
  }));
  assert(ex.getStateHash() === setupHash, 'CARD-08: reopened at setup hash');
  const crashPlay = cmd(ex, 'cards.playCard', playParams);
  let r = await ex.submit(crashPlay);
  assert(r.status === 'rejected', 'CARD-08: crash-window submit reports recovery-required');
  assert(matchHash(matchOf(ex)) === refMatchHash, 'CARD-08: WAL-durable play settled exactly once after rebuild (hash = uninterrupted)');
  assert(matchOf(ex).settlements.length === refSettlements, 'CARD-08: exactly one settlement recorded');
  r = await ex.submit(crashPlay);
  assert(r.status === 'committed' && matchHash(matchOf(ex)) === refMatchHash, 'CARD-08: same-commandId retry deduped after crash');
  const hashA = ex.getStateHash();
  store.close();

  // Window B: crash before WAL append (nothing durable).
  armed = true;
  ({ store, ex } = await openStore({
    beforeAppend: () => { if (armed) { armed = false; throw new Error('injected crash before WAL append'); } },
  }));
  assert(ex.getStateHash() === hashA, 'CARD-08: reopened at post-crash-A hash');
  const endTurnCmd = cmd(ex, 'cards.endTurn', { playerId: 'p1' });
  r = await ex.submit(endTurnCmd);
  assert(r.status === 'rejected' && r.code === 'PERSISTENCE_FAULT', 'CARD-08: pre-append crash rejects submit (PERSISTENCE_FAULT)');
  assert(ex.getStateHash() === hashA, 'CARD-08: nothing applied when WAL append never happened');
  store.close();
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashA, 'CARD-08: restart after pre-append crash reproduces exact hash');
  r = await ex.submit(endTurnCmd);
  assert(r.status === 'committed' && matchOf(ex).activePlayer === 'p2', 'CARD-08: retry after recovery applies exactly once');
  // Window B's endTurn adds exactly one 'turn' settlement on top of
  // the reference count — nothing from window A was duplicated.
  assert(matchOf(ex).settlements.length === refSettlements + 1, 'CARD-08: no settlement duplicated across both windows');
  assert(matchOf(ex).settlements.filter((s) => s.kind === 'play').length === 1, 'CARD-08: exactly one play settlement in the whole crash sequence');
  assert(settlementsBefore >= 3, 'CARD-08: settlement baseline sane (start + 2 mulligans recorded)');
  const hashFinal = ex.getStateHash();
  store.close();
  ({ store, ex } = await openStore());
  assert(ex.getStateHash() === hashFinal, 'CARD-08: restart replay reproduces exact hash');
  store.close();
  evidence['crashWindows'] = { refMatchHash, settlements: refSettlements, hashFinal };
}

console.log('== CARD-09: zone uniqueness ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 555);
  const actions = await playAiMatch(ex, EMBER_DUEL_DB);
  const m = matchOf(ex);
  assert(m.finished, 'AI-vs-AI match finished');
  assert(validateCardsMatch(EMBER_DUEL_DB, m).length === 0, 'CARD-09: full-match state validates (zone registry coherent)');
  const zoneCount = new Map<string, number>();
  for (const p of m.players) {
    for (const id of [...m.deckOrder[p.playerId]!, ...m.handOrder[p.playerId]!, ...m.boardOrder[p.playerId]!, ...m.discardOrder[p.playerId]!, ...m.exileOrder[p.playerId]!]) {
      zoneCount.set(id, (zoneCount.get(id) ?? 0) + 1);
    }
  }
  assert([...zoneCount.values()].every((n) => n === 1), 'CARD-09: every instance in exactly one zone order array');
  assert(zoneCount.size === Object.keys(m.instances).length, 'CARD-09: zone arrays cover the whole registry');
  // Crafted duplicate instance via scene.setSetting must be refused.
  const hash = ex.getStateHash();
  const crafted = structuredClone(worldOf(ex));
  const someId = Object.keys(crafted.match!.instances)[0]!;
  crafted.match!.handOrder['p1'] = [...crafted.match!.handOrder['p1']!, someId];
  const r = await ex.submit(cmd(ex, 'scene.setSetting', { key: 'cards', value: crafted }));
  assert(r.status === 'rejected' && ex.getStateHash() === hash, 'CARD-09: crafted duplicate-zone state refused at load validation');
  evidence['zoneUniqueness'] = { actions: actions.length, instances: zoneCount.size, winner: m.winner };
}

console.log('== CARD-10: effect budget (legal-play construction) ==');
{
  const budgetDb: CardsDatabase = {
    cards: [
      { id: 'pawn', name: 'Pawn', kind: 'minion', cost: 0, attack: 0, health: 9, effects: [], text: '', artSeed: 1 },
      {
        id: 'flood', name: 'Flood of Mending', kind: 'spell', cost: 0,
        effects: Array.from({ length: 8 }, () => ({ kind: 'heal' as const, amount: 1, target: 'allMinions' as const })),
        text: 'Heal all minions 8 times.', artSeed: 2,
      },
    ],
    decks: [
      { id: 'bd1', name: 'BD1', cards: [{ cardId: 'pawn', count: 10 }, { cardId: 'flood', count: 10 }] },
      { id: 'bd2', name: 'BD2', cards: [{ cardId: 'pawn', count: 10 }, { cardId: 'flood', count: 10 }] },
    ],
    rules: {
      startingHealth: 30, startingHand: 10, maxHand: 10,
      resourceStart: 10, resourceGainPerTurn: 0, resourceMax: 10,
      drawPerTurn: 1, maxBoard: 7, fatigueDamage: 1,
      winCondition: { kind: 'heroHealth' }, mulligan: false, maxTurns: 30,
    },
  };
  const ex = makeMemoryExecutor();
  await authorScene(ex, budgetDb);
  await startSeeded(ex, 1);
  // Both players fill their boards with 0-cost pawns via legal plays.
  for (let round = 0; round < 12; round++) {
    if (matchOf(ex).boardOrder['p1']!.length === 7 && matchOf(ex).boardOrder['p2']!.length === 7) break;
    for (const pid of ['p1', 'p2']) {
      const m = matchOf(ex);
      if (m.activePlayer !== pid) continue;
      for (const id of [...m.handOrder[pid]!]) {
        const inst = matchOf(ex).instances[id]!;
        if (inst.defId === 'pawn' && matchOf(ex).boardOrder[pid]!.length < 7) {
          await ex.submit(cmd(ex, 'cards.playCard', { playerId: pid, instanceId: id }));
        }
      }
      await ex.submit(cmd(ex, 'cards.endTurn', { playerId: pid }));
    }
  }
  const m = matchOf(ex);
  assert(m.boardOrder['p1']!.length === 7 && m.boardOrder['p2']!.length === 7, 'CARD-10 setup: both boards full (14 minions)');
  // Ensure p1 to act with a flood in hand (draw until found).
  for (let guard = 0; guard < 10 && matchOf(ex).activePlayer !== 'p1'; guard++) {
    await ex.submit(cmd(ex, 'cards.endTurn', { playerId: matchOf(ex).activePlayer }));
  }
  let floodId = matchOf(ex).handOrder['p1']!.find((id) => matchOf(ex).instances[id]!.defId === 'flood');
  for (let guard = 0; guard < 12 && !floodId; guard++) {
    await ex.submit(cmd(ex, 'cards.endTurn', { playerId: 'p1' }));
    await ex.submit(cmd(ex, 'cards.endTurn', { playerId: 'p2' }));
    floodId = matchOf(ex).handOrder['p1']!.find((id) => matchOf(ex).instances[id]!.defId === 'flood');
  }
  assert(!!floodId, 'CARD-10 setup: flood card in hand');
  const hash = ex.getStateHash();
  const r = await ex.submit(cmd(ex, 'cards.playCard', { playerId: 'p1', instanceId: floodId! }));
  assert(r.status === 'rejected' && /CARDS_EFFECT_BUDGET/.test(r.message), 'CARD-10: over-budget settlement rejected by name (8 effects x 14 targets > 32 steps)');
  assert(ex.getStateHash() === hash, 'CARD-10: authoritative state unpolluted by failed settlement');
  assert(matchOf(ex).instances[floodId!]!.zone === 'hand', 'CARD-10: rejected card remains in hand (no partial settlement)');
  evidence['budget'] = { board: 14, rejected: true };
}

console.log('== CARD-12: AI information isolation (sample dataset) ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 8080);
  await playAiMatch(ex, EMBER_DUEL_DB, 12);
  const m = matchOf(ex);
  const pid = m.activePlayer;
  const opp = pid === 'p1' ? 'p2' : 'p1';
  const projA = projectForViewer(EMBER_DUEL_DB, m, { kind: 'player', playerId: pid });
  const actionA = chooseCardsAction(EMBER_DUEL_DB, projA, pid);
  const mutated = structuredClone(m);
  const oppHand = [...mutated.handOrder[opp]!];
  const oppDeck = [...mutated.deckOrder[opp]!];
  assert(oppHand.length > 0 && oppDeck.length > 0, 'CARD-12 setup: opponent has hidden cards to swap');
  const h = oppHand[0]!;
  const d = oppDeck[0]!;
  mutated.instances[h]!.zone = 'deck';
  mutated.instances[d]!.zone = 'hand';
  mutated.handOrder[opp] = oppHand.map((x) => (x === h ? d : x));
  mutated.deckOrder[opp] = oppDeck.map((x) => (x === d ? h : x));
  const projB = projectForViewer(EMBER_DUEL_DB, mutated, { kind: 'player', playerId: pid });
  assert(JSON.stringify(projB) === JSON.stringify(projA), 'CARD-12: hidden-hand swap leaves AI projection identical');
  const actionB = chooseCardsAction(EMBER_DUEL_DB, projB, pid);
  assert(JSON.stringify(actionB) === JSON.stringify(actionA), 'CARD-12: AI action invariant to opponent hidden-hand composition');
  evidence['aiIsolation'] = { action: actionA.kind };
}

console.log('== CARD-13 + M18/M28: RNG + private-info restore exactness ==');
{
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 60606);
  await playAiMatch(ex, EMBER_DUEL_DB, 16);
  const snapshot = deserializeScene(serializeScene(ex.getState()), builtinRegistry());
  const hashAtSnapshot = ex.getStateHash();
  const mAtSnapshot = structuredClone(matchOf(ex));
  const projAtSnapshot = {
    p1: JSON.stringify(projectForViewer(EMBER_DUEL_DB, mAtSnapshot, { kind: 'player', playerId: 'p1' })),
    p2: JSON.stringify(projectForViewer(EMBER_DUEL_DB, mAtSnapshot, { kind: 'player', playerId: 'p2' })),
    spectator: JSON.stringify(projectForViewer(EMBER_DUEL_DB, mAtSnapshot, { kind: 'spectator' })),
  };
  // Record the uninterrupted continuation: next 10 AI actions + hashes.
  const continuation: string[] = [];
  for (let i = 0; i < 10 && !matchOf(ex).finished; i++) {
    const a = aiActionFor(EMBER_DUEL_DB, matchOf(ex));
    continuation.push(JSON.stringify(a));
    await submitAction(ex, a);
  }
  const continuedHash = matchHash(matchOf(ex));
  assert(ex.getStateHash() !== hashAtSnapshot, 'state moved on after snapshot');
  // M18 restore.
  const r = await ex.submit(cmd(ex, 'scene.restoreVersion', { scene: snapshot, expectedCurrentHash: ex.getStateHash() }));
  assert(r.status === 'committed', 'M18 restoreVersion committed');
  assert(ex.getStateHash() === hashAtSnapshot, 'CARD-13: M18 restore hash exact');
  const mRestored = matchOf(ex);
  assert(mRestored.rngState === mAtSnapshot.rngState, 'CARD-13: RNG state restored exactly');
  assert(JSON.stringify(mRestored.handOrder) === JSON.stringify(mAtSnapshot.handOrder)
    && JSON.stringify(mRestored.deckOrder) === JSON.stringify(mAtSnapshot.deckOrder),
    'CARD-13: hidden hands/decks restored exactly');
  assert(JSON.stringify(projectForViewer(EMBER_DUEL_DB, mRestored, { kind: 'player', playerId: 'p1' })) === projAtSnapshot.p1
    && JSON.stringify(projectForViewer(EMBER_DUEL_DB, mRestored, { kind: 'player', playerId: 'p2' })) === projAtSnapshot.p2
    && JSON.stringify(projectForViewer(EMBER_DUEL_DB, mRestored, { kind: 'spectator' })) === projAtSnapshot.spectator,
    'CARD-13: per-player + spectator projections identical after restore');
  assert(mRestored.settlements.length === mAtSnapshot.settlements.length, 'CARD-13: restore does not re-execute settlements');
  // Continuation equality (next draws identical).
  const continuation2: string[] = [];
  for (let i = 0; i < 10 && !matchOf(ex).finished; i++) {
    const a = aiActionFor(EMBER_DUEL_DB, matchOf(ex));
    continuation2.push(JSON.stringify(a));
    await submitAction(ex, a);
  }
  assert(JSON.stringify(continuation2) === JSON.stringify(continuation), 'CARD-13: post-restore continuation actions identical (next draws match)');
  assert(matchHash(matchOf(ex)) === continuedHash, 'CARD-13: post-restore continuation hash identical');
  evidence['m18'] = { hashAtSnapshot, continuedHash };
}
{
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-g4-m28-'));
  const sceneDir = path.join(projectDir, 'scenes', 'main');
  fs.mkdirSync(sceneDir, { recursive: true });
  const store = new SceneStore(sceneDir);
  const scene = await buildEmberDuelScene();
  const idMap = new Map<string, string>();
  for (const f of fs.readdirSync('samples/g4-cards/assets').filter((x) => x.endsWith('.png'))) {
    const bytes = new Uint8Array(fs.readFileSync(path.join('samples/g4-cards/assets', f)));
    const staged = store.assets.stage(bytes, f);
    store.assets.publish(staged.assetId);
    idMap.set(f.replace('.png', ''), staged.assetId);
  }
  for (const e of Object.values(scene.entities)) {
    const tex = e.components['SpriteRenderer']?.['texture'] as { assetId?: string } | undefined;
    if (tex?.assetId && idMap.has(tex.assetId)) tex.assetId = idMap.get(tex.assetId)!;
  }
  store.create(scene);
  const ex = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex.recover();
  await startSeeded(ex, 4242);
  await playAiMatch(ex, EMBER_DUEL_DB, 10);
  const cutHash = ex.getStateHash();
  const cutMatchHash = matchHash(matchOf(ex));
  const cutRng = matchOf(ex).rngState;
  store.close();
  const backups = new BackupStore(projectDir, 'g4-demo');
  const manifest = await backups.createBackup({ actor: 'owner', label: 'g4-cards' });
  assert(manifest.scenes[0]!.stateHash === cutHash, 'M28: backup cut hash matches cards scene hash');
  const store2 = new SceneStore(sceneDir);
  const ex2 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store2,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex2.recover();
  await playAiMatch(ex2, EMBER_DUEL_DB, 6);
  assert(ex2.getStateHash() !== cutHash, 'M28: state moved on after backup');
  store2.close();
  const result = await backups.restoreBackup(manifest.backupId, { actor: 'owner' });
  assert(result.ok, 'M28: restore ok');
  const store3 = new SceneStore(sceneDir);
  const ex3 = new CommandExecutor({
    initialScene: emptyScene('scene1', 'x'), registry: builtinRegistry(), persistence: store3,
    initialGrants: { owner: ['scene.edit', 'scene.admin'] },
  });
  await ex3.recover();
  assert(stateHash(ex3.getState()) === cutHash, 'CARD-13: M28 restored hash equals backup cut hash');
  assert(matchHash(matchOf(ex3)) === cutMatchHash && matchOf(ex3).rngState === cutRng, 'CARD-13: M28 match + RNG restored exactly');
  store3.close();
  evidence['m28'] = { backupId: manifest.backupId, cutHash };
}

console.log('== CARD-15: second dataset reuse + replay consistency ==');
{
  // Ember Duel replay.
  const ex = makeMemoryExecutor();
  await authorScene(ex, EMBER_DUEL_DB);
  await startSeeded(ex, 777);
  const actions = await playAiMatch(ex, EMBER_DUEL_DB);
  const liveHash = matchHash(matchOf(ex));
  const replay = replayMatch(EMBER_DUEL_DB, [{ playerId: 'p1', deckId: 'ember-aggro' }, { playerId: 'p2', deckId: 'forge-control' }], 777, actions);
  assert(replay.ok && replay.hash === liveHash, `CARD-15: Ember Duel replay reproduces live final hash (failedAt ${replay.failedAt}${replay.code ? ` ${replay.code}: ${replay.message}` : ''})`);
  // Gem Collector: zero shared ids with Ember Duel.
  const emberIds = new Set([...EMBER_DUEL_DB.cards.map((c) => c.id), ...EMBER_DUEL_DB.decks.map((d) => d.id)]);
  const gemIds = [...GEM_DB.cards.map((c) => c.id), ...GEM_DB.decks.map((d) => d.id)];
  assert(gemIds.every((id) => !emberIds.has(id)), 'CARD-15: reuse dataset shares zero card/deck ids with Ember Duel');
  const ex2 = makeMemoryExecutor();
  await authorScene(ex2, GEM_DB);
  await startSeeded(ex2, 888);
  const gemActions = await playAiMatch(ex2, GEM_DB);
  const gemMatch = matchOf(ex2);
  assert(gemMatch.finished, 'CARD-15: Gem Collector match finished on the same runtime');
  assert(gemMatch.winner !== null, 'CARD-15: Gem Collector produced a winner (score race)');
  const gemReplay = replayMatch(GEM_DB, [{ playerId: 'p1', deckId: 'gem-rush' }, { playerId: 'p2', deckId: 'gem-denial' }], 888, gemActions);
  assert(gemReplay.ok && gemReplay.hash === matchHash(gemMatch), `CARD-15: Gem Collector replay reproduces live final hash (failedAt ${gemReplay.failedAt}${gemReplay.code ? ` ${gemReplay.code}: ${gemReplay.message}` : ''})`);
  assert(validateCardsMatch(GEM_DB, gemMatch).length === 0, 'CARD-15: Gem final state validates');
  evidence['reuse'] = { emberHash: liveHash, gemWinner: gemMatch.winner, gemActions: gemActions.length, emberActions: actions.length };
}

console.log('== runtime playthrough: sample scene via GameRuntime ==');
function frame(): InputFrame {
  return { held: new Set() as InputFrame['held'], pressed: new Set() as InputFrame['pressed'], lookYaw: 0, lookPitch: 0 };
}
async function runtimePlaythrough(scene: SceneData, db: CardsDatabase): Promise<{ winner: string | null; hash: string | null; actions: number }> {
  const rt = new GameRuntime();
  await rt.load(scene);
  await rt.cardsPump();
  const cards = rt.cards!;
  let actions = 0;
  for (let round = 0; round < 300 && !cards.match()?.finished; round++) {
    const m = cards.match()!;
    const pid = cards.humanPlayerId;
    if (m.phase === 'mulligan' && !m.mulliganDone[pid]) {
      const a = chooseCardsAction(db, cards.projection(pid)!, pid);
      await cards.mulligan(a.kind === 'mulligan' ? a.instanceIds : []);
      actions++;
    } else if (m.phase === 'main' && m.activePlayer === pid) {
      for (let guard = 0; guard < 40; guard++) {
        const cur = cards.match()!;
        if (cur.finished || cur.activePlayer !== pid) break;
        const a = chooseCardsAction(db, cards.projection(pid)!, pid);
        actions++;
        if (a.kind === 'play') await cards.playCard(a.instanceId, a.target);
        else if (a.kind === 'attack') await cards.attack(a.attackerInstanceId, a.target);
        else { await cards.endTurn(); break; }
      }
    }
    for (let s = 0; s < 40 && !cards.match()?.finished; s++) {
      rt.step(1 / 60, frame());
      await rt.cardsPump();
      const mm = cards.match()!;
      if ((mm.phase === 'main' && mm.activePlayer === pid) || (mm.phase === 'mulligan' && !mm.mulliganDone[pid])) break;
    }
  }
  const state = rt.cardsState()!;
  return { winner: state.winner, hash: state.matchHash, actions };
}
{
  const ember = await runtimePlaythrough(await buildEmberDuelScene(), EMBER_DUEL_DB);
  assert(ember.winner === 'p1' || ember.winner === 'p2', `runtime Ember Duel finished with winner ${ember.winner}`);
  const gem = await runtimePlaythrough(await buildGemScene(), GEM_DB);
  assert(gem.winner === 'p1' || gem.winner === 'p2', `runtime Gem Collector finished with winner ${gem.winner}`);
  evidence['runtimePlaythrough'] = { ember, gem };
}

console.log('== CARD-16: competitive maturity boundary ==');
{
  const manifestPath = 'docs/ai-authoring/capability-manifest.json';
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  const manifestJson = JSON.stringify(manifest);
  for (const c of ['cards.setDatabase', 'cards.startMatch', 'cards.mulligan', 'cards.playCard', 'cards.attack', 'cards.endTurn', 'cards.concede']) {
    assert(manifestJson.includes(c), `CARD-16: capability manifest registers ${c}`);
  }
  assert(manifestJson.includes('CardsSeat'), 'CARD-16: capability manifest registers CardsSeat component');
  const manifestPositiveClaims = manifestJson.replace(/NOT VERIFIED/g, '');
  const claimMatches = [...manifestPositiveClaims.matchAll(/(competitive|networked)[^"]{0,80}VERIFIED/gi)];
  assert(claimMatches.every((m) => /LAN|AC-T2[56]/.test(m[0])), `CARD-16: every competitive VERIFIED mention is LAN/AC-T scoped (${claimMatches.length} matches)`);
  assert(manifestJson.includes('public-internet competitive play NOT VERIFIED'), 'CARD-16: manifest explicitly registers public competitive play as NOT VERIFIED');
  const cardAreas = ((manifest['verification'] as { areas?: { area: string; status: string }[] } | undefined)?.areas ?? []);
  assert(cardAreas.find((a) => /cards/i.test(a.area) && /LAN/i.test(a.area))?.status === 'VERIFIED', 'CARD-16: cards LAN-host competitive integration area registered VERIFIED (AC-T25)');
  assert(cardAreas.find((a) => /anticheat public/i.test(a.area))?.status === 'NOT VERIFIED', 'CARD-16: anticheat public deployment registered NOT VERIFIED');
  evidence['card16'] = { manifestChecked: true };
}

console.log('== perf sim baseline: AI-vs-AI core matches ==');
{
  const t0 = performance.now();
  let totalActions = 0;
  let p1Wins = 0;
  let p2Wins = 0;
  let draws = 0;
  for (let i = 0; i < 20; i++) {
    const world = { enabled: true, database: EMBER_DUEL_DB, match: null, matchSeq: 0 };
    const { startMatch } = await import('../packages/engine-core/src/index.js');
    const started = startMatch(EMBER_DUEL_DB, world, [{ playerId: 'p1', deckId: 'ember-aggro' }, { playerId: 'p2', deckId: 'forge-control' }], 1000 + i);
    if (!started.ok) throw new Error(started.message);
    const m = started.value;
    for (let guard = 0; guard < 900 && !m.finished; guard++) {
      const a = aiActionFor(EMBER_DUEL_DB, m);
      const r = applyAction(EMBER_DUEL_DB, m, a);
      if (!r.ok) throw new Error(`perf sim action rejected: ${r.code}`);
      totalActions++;
    }
    if (m.winner === 'p1') p1Wins++; else if (m.winner === 'p2') p2Wins++; else draws++;
  }
  const ms = performance.now() - t0;
  evidence['perfSim'] = {
    matches: 20, totalActions, ms: Math.round(ms),
    actionsPerSec: Math.round(totalActions / (ms / 1000)),
    p1Wins, p2Wins, draws,
  };
  console.log(`  perf: 20 matches, ${totalActions} actions in ${Math.round(ms)}ms (${Math.round(totalActions / (ms / 1000))} actions/s), p1 ${p1Wins} / p2 ${p2Wins} / draws ${draws}`);
  assert(totalActions > 0, 'perf sim completed');
}

fs.mkdirSync('docs/evidence/g4', { recursive: true });
fs.writeFileSync('docs/evidence/g4/e2e-g4-cards.json', JSON.stringify({ failures, evidence }, null, 2));
console.log(failures === 0 ? '\nALL G4 E2E CHECKS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
