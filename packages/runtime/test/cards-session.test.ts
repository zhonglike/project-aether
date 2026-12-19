// G4 cards runtime tests: session match flow (human intents + AI
// driver through M0), mid-match save/load exactness (RNG + hidden
// zones, CARD-13), corrupt-save refusal, projection leak scan
// through the session state (CARD-01/02 at runtime level).
import { describe, expect, it } from 'vitest';
import {
  emptyScene, type CardsDatabase, type SceneData,
} from '@aether/engine-core';
import { GameRuntime, MemorySaveStorage, type InputFrame } from '../src/index.js';

const DB: CardsDatabase = {
  cards: [
    { id: 'imp', name: 'Imp', kind: 'minion', cost: 1, attack: 2, health: 1, effects: [], text: '', artSeed: 1 },
    { id: 'guard', name: 'Guard', kind: 'minion', cost: 2, attack: 1, health: 4, keywords: ['taunt'], effects: [], text: '', artSeed: 2 },
    { id: 'ogre', name: 'Ogre', kind: 'minion', cost: 4, attack: 5, health: 5, effects: [], text: '', artSeed: 3 },
    { id: 'bolt', name: 'Bolt', kind: 'spell', cost: 1, effects: [{ kind: 'damage', amount: 3, target: 'chosen' }], text: '', artSeed: 4 },
    { id: 'draw2', name: 'Insight', kind: 'spell', cost: 2, effects: [{ kind: 'draw', amount: 2, target: 'none' }], text: '', artSeed: 5 },
  ],
  decks: [
    { id: 'd1', name: 'D1', cards: [{ cardId: 'imp', count: 6 }, { cardId: 'guard', count: 5 }, { cardId: 'ogre', count: 5 }, { cardId: 'bolt', count: 5 }, { cardId: 'draw2', count: 4 }] },
    { id: 'd2', name: 'D2', cards: [{ cardId: 'imp', count: 6 }, { cardId: 'guard', count: 5 }, { cardId: 'ogre', count: 5 }, { cardId: 'bolt', count: 5 }, { cardId: 'draw2', count: 4 }] },
  ],
  rules: {
    startingHealth: 20, startingHand: 3, maxHand: 10,
    resourceStart: 1, resourceGainPerTurn: 1, resourceMax: 10,
    drawPerTurn: 1, maxBoard: 7, fatigueDamage: 1,
    winCondition: { kind: 'heroHealth' }, mulligan: true, maxTurns: 80,
  },
};

function buildCardsScene(): SceneData {
  const scene = emptyScene('cards-test', 'Cards Test');
  scene.settings['cards'] = { enabled: true, database: DB, match: null, matchSeq: 0 } as unknown as Record<string, unknown>;
  scene.entities['seat-p1'] = {
    id: 'seat-p1', name: 'Seat P1', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: -3, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      CardsSeat: { playerId: 'p1', deckId: 'd1', isAi: false, displayName: 'You' },
    },
  };
  scene.entities['seat-p2'] = {
    id: 'seat-p2', name: 'Seat P2', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: 3, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      CardsSeat: { playerId: 'p2', deckId: 'd2', isAi: true, displayName: 'Rival' },
    },
  };
  return scene;
}

function frame(): InputFrame {
  return { held: new Set() as InputFrame['held'], pressed: new Set() as InputFrame['pressed'], lookYaw: 0, lookPitch: 0 };
}

async function loadCards(): Promise<GameRuntime> {
  const rt = new GameRuntime();
  await rt.load(buildCardsScene());
  await rt.cardsPump();
  return rt;
}

/** Drive the human seat with the AI chooser (bot-vs-AI full match). */
async function botTurn(rt: GameRuntime): Promise<void> {
  const { chooseCardsAction } = await import('@aether/cards');
  const cards = rt.cards!;
  const m = cards.match()!;
  if (m.phase === 'mulligan') {
    if (!m.mulliganDone['p1']) {
      const proj = cards.projection('p1')!;
      const a = chooseCardsAction(DB, proj, 'p1');
      await cards.mulligan(a.kind === 'mulligan' ? a.instanceIds : []);
    }
    return;
  }
  if (m.activePlayer !== 'p1' || m.finished) return;
  for (let guard = 0; guard < 40; guard++) {
    const cur = cards.match()!;
    if (cur.finished || cur.activePlayer !== 'p1') return;
    const proj = cards.projection('p1')!;
    const a = chooseCardsAction(DB, proj, 'p1');
    let err: string | null;
    if (a.kind === 'play') err = await cards.playCard(a.instanceId, a.target);
    else if (a.kind === 'attack') err = await cards.attack(a.attackerInstanceId, a.target);
    else { await cards.endTurn(); return; }
    if (err) { await cards.endTurn(); return; }
  }
  await cards.endTurn();
}

async function playToFinish(rt: GameRuntime, maxRounds = 200): Promise<void> {
  for (let i = 0; i < maxRounds; i++) {
    const cards = rt.cards!;
    if (cards.match()?.finished) return;
    await botTurn(rt);
    await rt.cardsPump();
    // AI pacing: step the runtime so the AI driver acts.
    for (let s = 0; s < 40 && !cards.match()?.finished; s++) {
      rt.step(1 / 60, frame());
      await rt.cardsPump();
      const m = cards.match()!;
      if (m.phase === 'main' && m.activePlayer === 'p1') break;
      if (m.phase === 'mulligan' && !m.mulliganDone['p1']) break;
    }
  }
  throw new Error('match did not finish');
}

describe('cards runtime session', () => {
  it('loads a cards scene, auto-starts a match, human view is projection-based', async () => {
    const rt = await loadCards();
    expect(rt.cards).not.toBeNull();
    const state = rt.cardsState()!;
    expect(state.matchActive).toBe(true);
    expect(state.view).not.toBeNull();
    expect(state.view!.hand.length).toBe(3);
    expect(state.view!.opponent.handCount).toBe(3);
    expect(state.view!.self.deckCount).toBe(22);
    // CARD-01/02 at runtime level: serialized view contains no
    // opponent hand instance ids and no deck instance ids.
    const m = rt.cards!.match()!;
    const json = JSON.stringify(state.view);
    for (const id of m.handOrder['p2']!) expect(json).not.toContain(`"${id}"`);
    for (const id of m.deckOrder['p1']!) expect(json).not.toContain(`"${id}"`);
    for (const id of m.deckOrder['p2']!) expect(json).not.toContain(`"${id}"`);
  });

  it('human illegal play is rejected by name and leaves the match hash unchanged', async () => {
    const rt = await loadCards();
    const cards = rt.cards!;
    await cards.mulligan([]);
    await rt.cardsPump();
    // AI mulligan via pacing.
    for (let s = 0; s < 40; s++) { rt.step(1 / 60, frame()); await rt.cardsPump(); }
    const hash = cards.matchHashNow();
    const oppCard = cards.match()!.handOrder['p2']![0]!;
    const err = await cards.playCard(oppCard);
    expect(err).toContain('CARDS_');
    expect(cards.matchHashNow()).toBe(hash);
  });

  it('bot-vs-AI plays a full match to a winner through the session', async () => {
    const rt = await loadCards();
    await playToFinish(rt);
    const state = rt.cardsState()!;
    expect(state.finished).toBe(true);
    expect(state.winner === 'p1' || state.winner === 'p2' || state.winner === null).toBe(true);
    // The AI driver must never have needed its rejection fallback:
    // every AI action the core saw was legal (CARD-11 converse).
    expect(state.errors).toEqual([]);
    rt.step(1 / 60, frame()); // events translate on step (RPG pattern)
    expect(rt.events.some((e) => e.type === 'cards' && e.kind === 'matchFinished')).toBe(true);
  });

  it('mid-match save/load restores RNG + hidden zones exactly (CARD-13)', async () => {
    const rt = await loadCards();
    // Play a few rounds.
    for (let i = 0; i < 4; i++) {
      await botTurn(rt);
      await rt.cardsPump();
      for (let s = 0; s < 40; s++) { rt.step(1 / 60, frame()); await rt.cardsPump(); }
    }
    const storage = new MemorySaveStorage();
    rt.save(storage);
    const savedHash = rt.cards!.matchHashNow();
    const savedProjP1 = JSON.stringify(rt.cards!.projection('p1'));
    const savedProjP2 = JSON.stringify(rt.cards!.projection('p2'));
    // Continue the original: record the next draws via hand contents.
    await playToFinish(rt);
    const finalHash = rt.cards!.matchHashNow();

    // Fresh runtime, load the save, continue identically.
    const rt2 = await loadCards();
    rt2.loadSave(storage);
    expect(rt2.cards!.matchHashNow()).toBe(savedHash);
    expect(JSON.stringify(rt2.cards!.projection('p1'))).toBe(savedProjP1);
    expect(JSON.stringify(rt2.cards!.projection('p2'))).toBe(savedProjP2);
    await playToFinish(rt2);
    expect(rt2.cards!.matchHashNow()).toBe(finalHash);
  });

  it('corrupt cards save is refused with live state untouched', async () => {
    const rt = await loadCards();
    const storage = new MemorySaveStorage();
    rt.save(storage);
    const raw = JSON.parse(storage.read('slot1')!) as Record<string, unknown>;
    const slice = raw['cards'] as Record<string, unknown>;
    (slice['match'] as Record<string, unknown>)['rngState'] = 424242;
    storage.write('slot1', JSON.stringify(raw));
    const before = rt.cards!.matchHashNow();
    expect(() => rt.loadSave(storage)).toThrow(/integrity/);
    expect(rt.cards!.matchHashNow()).toBe(before);
  });

  it('concede ends the match with the opponent as winner', async () => {
    const rt = await loadCards();
    await rt.cards!.concede();
    const state = rt.cardsState()!;
    expect(state.finished).toBe(true);
    expect(state.winner).toBe('p2');
  });

  it('importSaveSlice over a read-cached session serves the imported match, not the cache', async () => {
    const { CardsSession } = await import('../src/cards-session.js');
    // Source: a started match, exported as a save slice.
    const src = new CardsSession(buildCardsScene());
    expect(await src.startMatch(7)).toBeNull();
    const slice = src.exportSaveSlice();
    expect(src.match()).not.toBeNull();
    // Target: populate the read cache with the no-match state at
    // revision 0, then import (executor swap; revision collides).
    const dst = new CardsSession(buildCardsScene());
    expect(dst.match()).toBeNull();
    expect(dst.importSaveSlice(slice)).toBeNull();
    expect(dst.match()).not.toBeNull();
    expect(dst.matchHashNow()).toBe(src.matchHashNow());
    // Repeated reads at one revision serve the same cached object.
    expect(dst.match()).toBe(dst.match());
  });
});
