// G4 AI tests: projection-only decisions (CARD-12), illegal-action
// safety (CARD-11), deterministic full AI-vs-AI matches.
import { describe, expect, it } from 'vitest';
import {
  emptyCardsWorld, startMatch, applyAction, legalActions, projectForViewer,
  matchHash, validateCardsMatch,
  type CardsAction, type CardsDatabase, type CardsMatchState,
} from '@aether/engine-core';
import { chooseCardsAction, legalActionsFromProjection } from '../src/ai.js';
import { encodeCardsSaveSlice, decodeCardsSaveSlice } from '../src/save.js';

const DB: CardsDatabase = {
  cards: [
    { id: 'imp', name: 'Imp', kind: 'minion', cost: 1, attack: 2, health: 1, effects: [], text: '', artSeed: 1 },
    { id: 'guard', name: 'Guard', kind: 'minion', cost: 2, attack: 1, health: 4, keywords: ['taunt'], effects: [], text: '', artSeed: 2 },
    { id: 'ogre', name: 'Ogre', kind: 'minion', cost: 4, attack: 5, health: 5, effects: [], text: '', artSeed: 3 },
    { id: 'bolt', name: 'Bolt', kind: 'spell', cost: 1, effects: [{ kind: 'damage', amount: 3, target: 'chosen' }], text: '', artSeed: 4 },
    { id: 'draw2', name: 'Insight', kind: 'spell', cost: 2, effects: [{ kind: 'draw', amount: 2, target: 'none' }], text: '', artSeed: 5 },
    { id: 'secret', name: 'Secret', kind: 'spell', cost: 1, effects: [{ kind: 'heal', amount: 2, target: 'ownHero' }], text: '', artSeed: 6 },
  ],
  decks: [
    { id: 'd1', name: 'D1', cards: [{ cardId: 'imp', count: 5 }, { cardId: 'guard', count: 4 }, { cardId: 'ogre', count: 4 }, { cardId: 'bolt', count: 4 }, { cardId: 'draw2', count: 3 }] },
    { id: 'd2', name: 'D2', cards: [{ cardId: 'imp', count: 5 }, { cardId: 'guard', count: 4 }, { cardId: 'ogre', count: 4 }, { cardId: 'bolt', count: 4 }, { cardId: 'secret', count: 3 }] },
  ],
  rules: {
    startingHealth: 20, startingHand: 3, maxHand: 10,
    resourceStart: 1, resourceGainPerTurn: 1, resourceMax: 10,
    drawPerTurn: 1, maxBoard: 7, fatigueDamage: 1,
    winCondition: { kind: 'heroHealth' }, mulligan: true, maxTurns: 60,
  },
};
const SEATS = [{ playerId: 'p1', deckId: 'd1' }, { playerId: 'p2', deckId: 'd2' }];

function newMatch(seed: number): CardsMatchState {
  const world = emptyCardsWorld();
  world.database = DB;
  const r = startMatch(DB, world, SEATS, seed);
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

function aiStep(m: CardsMatchState): CardsAction {
  const pid = m.phase === 'mulligan'
    ? m.players.find((p) => !m.mulliganDone[p.playerId])!.playerId
    : m.activePlayer;
  const proj = projectForViewer(DB, m, { kind: 'player', playerId: pid });
  const action = chooseCardsAction(DB, proj, pid);
  const r = applyAction(DB, m, action);
  if (!r.ok) throw new Error(`AI action rejected: ${r.code} ${r.message}`);
  return action;
}

describe('cards AI', () => {
  it('AI-vs-AI completes a full match deterministically, all actions legal', () => {
    const run = (seed: number) => {
      const m = newMatch(seed);
      const actions: CardsAction[] = [];
      for (let guard = 0; guard < 800 && !m.finished; guard++) actions.push(aiStep(m));
      return { m, actions };
    };
    const a = run(1234);
    expect(a.m.finished).toBe(true);
    expect(a.m.winner).not.toBeNull();
    expect(validateCardsMatch(DB, a.m)).toEqual([]);
    const b = run(1234);
    expect(matchHash(b.m)).toBe(matchHash(a.m));
    expect(b.actions).toEqual(a.actions);
  });

  it('projection enumeration matches core enumeration for the active player', () => {
    const m = newMatch(77);
    aiStep(m); aiStep(m); // mulligans
    for (let i = 0; i < 12 && !m.finished; i++) {
      const pid = m.activePlayer;
      const proj = projectForViewer(DB, m, { kind: 'player', playerId: pid });
      const fromProj = legalActionsFromProjection(DB, proj, pid);
      const fromCore = legalActions(DB, m, pid);
      const key = (a: CardsAction) => JSON.stringify(a);
      expect(new Set(fromProj.map(key))).toEqual(new Set(fromCore.map(key)));
      aiStep(m);
    }
  });

  it('CARD-12: AI decision is invariant to opponent hidden-hand composition', () => {
    // Two matches identical in public state but with different
    // opponent hands (same count) must yield the same AI action.
    const base = newMatch(31);
    aiStep(base); aiStep(base);
    // Advance to a mid-game state.
    for (let i = 0; i < 8 && !base.finished; i++) aiStep(base);
    const pid = base.activePlayer;
    const opp = pid === 'p1' ? 'p2' : 'p1';
    const projA = projectForViewer(DB, base, { kind: 'player', playerId: pid });
    const actionA = chooseCardsAction(DB, projA, pid);
    // Swap opponent's hand cards with deck cards (hidden change).
    const mutated = structuredClone(base);
    const oppHand = [...mutated.handOrder[opp]!];
    const oppDeck = [...mutated.deckOrder[opp]!];
    if (oppHand.length > 0 && oppDeck.length > 0) {
      const h = oppHand[0]!;
      const d = oppDeck[0]!;
      mutated.instances[h]!.zone = 'deck';
      mutated.instances[d]!.zone = 'hand';
      mutated.handOrder[opp] = oppHand.map((x) => (x === h ? d : x));
      mutated.deckOrder[opp] = oppDeck.map((x) => (x === d ? h : x));
    }
    const projB = projectForViewer(DB, mutated, { kind: 'player', playerId: pid });
    expect(projB).toEqual(projA); // projection identical: hidden swap invisible
    const actionB = chooseCardsAction(DB, projB, pid);
    expect(actionB).toEqual(actionA);
    // And the projection handed to the AI contains no opponent hand ids.
    const json = JSON.stringify(projA);
    for (const id of base.handOrder[opp]!) expect(json).not.toContain(`"${id}"`);
  });

  it('CARD-11: a forged illegal AI action is rejected by the core, state unchanged', () => {
    const m = newMatch(9);
    aiStep(m); aiStep(m);
    const hash = matchHash(m);
    const oppCard = m.handOrder[m.activePlayer === 'p1' ? 'p2' : 'p1']![0]!;
    const forged: CardsAction = { kind: 'play', playerId: m.activePlayer, instanceId: oppCard };
    const r = applyAction(DB, m, forged);
    expect(r.ok).toBe(false);
    expect(matchHash(m)).toBe(hash);
  });
});

describe('cards save slice', () => {
  it('round-trips a mid-match state exactly (RNG + hidden zones)', () => {
    const m = newMatch(555);
    for (let i = 0; i < 10 && !m.finished; i++) aiStep(m);
    const slice = encodeCardsSaveSlice(m, 1);
    const decoded = decodeCardsSaveSlice(JSON.parse(JSON.stringify(slice)), DB);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(matchHash(decoded.slice.match!)).toBe(matchHash(m));
      // Continuation equality: next AI actions identical.
      const cont = structuredClone(decoded.slice.match!);
      for (let i = 0; i < 6 && !m.finished; i++) {
        const a1 = aiStep(m);
        const a2 = aiStep(cont);
        expect(a2).toEqual(a1);
      }
      expect(matchHash(cont)).toBe(matchHash(m));
    }
  });
  it('tampered slice is refused by integrity hash', () => {
    const m = newMatch(555);
    const slice = encodeCardsSaveSlice(m, 1) as unknown as Record<string, unknown>;
    const match = slice['match'] as Record<string, unknown>;
    match['rngState'] = 999;
    const decoded = decodeCardsSaveSlice(slice, DB);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error).toContain('integrity');
  });
});
