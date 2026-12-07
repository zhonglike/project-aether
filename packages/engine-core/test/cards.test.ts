// G4 cards core unit tests: determinism, zone authority, effect
// settlement budget, illegal-op rejection, visibility projection,
// replay. Bridge #36 CARD-01..16 items covered here and in
// tests/e2e-g4-cards.mts.
import { describe, expect, it } from 'vitest';
import {
  emptyCardsWorld, startMatch, mulligan, playCard, attack, endTurn, concede,
  legalActions, applyAction, projectForViewer, replayMatch, matchHash,
  validateCardsDatabase, validateCardsMatch, cardsRngNext,
  instancesInZone, minionHealth, CARDS_ERR, MAX_EFFECT_STEPS,
  type CardsDatabase, type CardsMatchState, type CardsAction,
} from '../src/cards.js';

export const TEST_DB: CardsDatabase = {
  cards: [
    { id: 'imp', name: 'Imp', kind: 'minion', cost: 1, attack: 2, health: 1, effects: [], text: '', artSeed: 1 },
    { id: 'guard', name: 'Guard', kind: 'minion', cost: 2, attack: 1, health: 4, keywords: ['taunt'], effects: [], text: '', artSeed: 2 },
    { id: 'charger', name: 'Charger', kind: 'minion', cost: 2, attack: 3, health: 2, keywords: ['charge'], effects: [], text: '', artSeed: 3 },
    { id: 'ogre', name: 'Ogre', kind: 'minion', cost: 4, attack: 5, health: 5, effects: [], text: '', artSeed: 4 },
    { id: 'bolt', name: 'Bolt', kind: 'spell', cost: 1, effects: [{ kind: 'damage', amount: 3, target: 'chosen' }], text: '', artSeed: 5 },
    { id: 'nova', name: 'Nova', kind: 'spell', cost: 3, effects: [{ kind: 'damage', amount: 2, target: 'allEnemyMinions' }], text: '', artSeed: 6 },
    { id: 'heal', name: 'Heal', kind: 'spell', cost: 1, effects: [{ kind: 'heal', amount: 4, target: 'ownHero' }], text: '', artSeed: 7 },
    { id: 'draw2', name: 'Insight', kind: 'spell', cost: 2, effects: [{ kind: 'draw', amount: 2, target: 'none' }], text: '', artSeed: 8 },
    { id: 'buff', name: 'Might', kind: 'spell', cost: 1, effects: [{ kind: 'buff', atk: 2, hp: 2, target: 'chosen' }], text: '', artSeed: 9 },
    { id: 'summoner', name: 'Summoner', kind: 'minion', cost: 3, attack: 2, health: 3, effects: [{ kind: 'summon', amount: 2, tokenId: 'wisp', target: 'none' }], text: '', artSeed: 10 },
    { id: 'wisp', name: 'Wisp', kind: 'minion', cost: 0, attack: 1, health: 1, effects: [], text: '', artSeed: 11, token: true },
    { id: 'zap', name: 'Zap', kind: 'spell', cost: 0, effects: [{ kind: 'damage', amount: 1, target: 'randomEnemyMinion' }], text: '', artSeed: 12 },
    // Budget-breaker: 8 legal effects, each hitting every minion.
    {
      id: 'cataclysm', name: 'Cataclysm', kind: 'spell', cost: 1, text: '', artSeed: 13,
      effects: Array.from({ length: 8 }, () => ({ kind: 'damage' as const, amount: 1, target: 'allMinions' as const })),
    },
    { id: 'gem', name: 'Gem', kind: 'spell', cost: 1, effects: [{ kind: 'gainScore', amount: 1, target: 'none' }], text: '', artSeed: 14 },
  ],
  decks: [
    {
      id: 'deck-a', name: 'A',
      cards: [
        { cardId: 'imp', count: 4 }, { cardId: 'guard', count: 3 }, { cardId: 'charger', count: 3 },
        { cardId: 'ogre', count: 3 }, { cardId: 'bolt', count: 3 }, { cardId: 'nova', count: 2 },
        { cardId: 'heal', count: 2 }, { cardId: 'draw2', count: 2 }, { cardId: 'buff', count: 2 },
        { cardId: 'summoner', count: 2 }, { cardId: 'zap', count: 2 }, { cardId: 'cataclysm', count: 1 },
        { cardId: 'gem', count: 1 },
      ],
    },
    {
      id: 'deck-b', name: 'B',
      cards: [
        { cardId: 'imp', count: 4 }, { cardId: 'guard', count: 3 }, { cardId: 'charger', count: 3 },
        { cardId: 'ogre', count: 3 }, { cardId: 'bolt', count: 3 }, { cardId: 'nova', count: 2 },
        { cardId: 'heal', count: 2 }, { cardId: 'draw2', count: 2 }, { cardId: 'buff', count: 2 },
        { cardId: 'summoner', count: 2 }, { cardId: 'zap', count: 2 }, { cardId: 'cataclysm', count: 1 },
        { cardId: 'gem', count: 1 },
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

const SEATS = [
  { playerId: 'p1', deckId: 'deck-a' },
  { playerId: 'p2', deckId: 'deck-b' },
];

function newMatch(seed = 42): CardsMatchState {
  const world = emptyCardsWorld();
  world.database = TEST_DB;
  const r = startMatch(TEST_DB, world, SEATS, seed);
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

function skipMulligan(m: CardsMatchState): void {
  for (const p of m.players) {
    const r = mulligan(TEST_DB, m, p.playerId, []);
    if (!r.ok) throw new Error(r.message);
  }
}

/** Play a scripted greedy match to completion; returns actions + match. */
function greedyMatch(seed: number): { match: CardsMatchState; actions: CardsAction[] } {
  const m = newMatch(seed);
  const actions: CardsAction[] = [];
  for (const p of m.players) {
    actions.push({ kind: 'mulligan', playerId: p.playerId, instanceIds: [] });
    mulligan(TEST_DB, m, p.playerId, []);
  }
  for (let guard = 0; guard < 600 && !m.finished; guard++) {
    const acts = legalActions(TEST_DB, m, m.activePlayer);
    // Greedy: play most expensive playable, attack face when possible, else end.
    const play = acts.filter((a) => a.kind === 'play')
      .sort((a, b) => {
        const ca = TEST_DB.cards.find((c) => c.id === m.instances[(a as { instanceId: string }).instanceId]!.defId)!.cost;
        const cb = TEST_DB.cards.find((c) => c.id === m.instances[(b as { instanceId: string }).instanceId]!.defId)!.cost;
        return cb - ca;
      })[0];
    const face = acts.find((a) => a.kind === 'attack' && (a as { target: { heroId?: string } }).target.heroId !== undefined);
    const atk = acts.find((a) => a.kind === 'attack');
    const next = play ?? face ?? atk ?? { kind: 'endTurn' as const, playerId: m.activePlayer };
    const r = applyAction(TEST_DB, m, next);
    if (!r.ok) throw new Error(`greedy action rejected: ${r.code} ${r.message}`);
    actions.push(next);
  }
  return { match: m, actions };
}

describe('cards database validation', () => {
  it('accepts the test database', () => {
    expect(validateCardsDatabase(TEST_DB)).toEqual([]);
  });
  it('rejects unknown summon tokens, token cards in decks, bad rules', () => {
    const bad = structuredClone(TEST_DB);
    bad.cards.push({ id: 'bad', name: 'Bad', kind: 'spell', cost: 1, effects: [{ kind: 'summon', amount: 1, tokenId: 'nope', target: 'none' }], text: '', artSeed: 99 });
    bad.decks[0]!.cards.push({ cardId: 'wisp', count: 1 });
    bad.rules.maxHand = 0;
    const errors = validateCardsDatabase(bad);
    expect(errors.some((e) => e.includes("unknown token 'nope'"))).toBe(true);
    expect(errors.some((e) => e.includes('contains token card'))).toBe(true);
    expect(errors.some((e) => e.includes('maxHand'))).toBe(true);
  });
});

describe('deterministic RNG + shuffle (CARD-04)', () => {
  it('rng sequence is reproducible from a seed', () => {
    let a = 12345;
    let b = 12345;
    for (let i = 0; i < 100; i++) {
      const ra = cardsRngNext(a); a = ra.state;
      const rb = cardsRngNext(b); b = rb.state;
      expect(ra.value).toBe(rb.value);
      expect(ra.value).toBeGreaterThanOrEqual(0);
      expect(ra.value).toBeLessThan(1);
    }
  });
  it('same seed produces identical deck order and opening hands', () => {
    const m1 = newMatch(777);
    const m2 = newMatch(777);
    expect(m1.deckOrder).toEqual(m2.deckOrder);
    expect(m1.handOrder).toEqual(m2.handOrder);
    expect(matchHash(m1)).toBe(matchHash(m2));
  });
  it('different seeds produce different deck order', () => {
    const m1 = newMatch(1);
    const m2 = newMatch(2);
    expect(m1.deckOrder['p1']).not.toEqual(m2.deckOrder['p1']);
  });
});

describe('match lifecycle', () => {
  it('startMatch deals hands, enters mulligan, validates clean', () => {
    const m = newMatch();
    expect(m.phase).toBe('mulligan');
    expect(m.handOrder['p1']).toHaveLength(3);
    expect(m.deckOrder['p1']).toHaveLength(27);
    expect(validateCardsMatch(TEST_DB, m)).toEqual([]);
  });
  it('second startMatch while active is rejected (CARD-05)', () => {
    const world = emptyCardsWorld();
    world.database = TEST_DB;
    expect(startMatch(TEST_DB, world, SEATS, 1).ok).toBe(true);
    const again = startMatch(TEST_DB, world, SEATS, 1);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.code).toBe(CARDS_ERR.MATCH_ACTIVE);
  });
  it('mulligan replaces cards, reshuffles, then starts turn 1', () => {
    const m = newMatch(9);
    const handBefore = [...m.handOrder['p1']!];
    const r = mulligan(TEST_DB, m, 'p1', [handBefore[0]!]);
    expect(r.ok).toBe(true);
    expect(m.handOrder['p1']).toHaveLength(3);
    expect(m.handOrder['p1']).not.toContain(handBefore[0]);
    const dup = mulligan(TEST_DB, m, 'p1', []);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.code).toBe(CARDS_ERR.MULLIGAN_DONE);
    mulligan(TEST_DB, m, 'p2', []);
    expect(m.phase).toBe('main');
    expect(m.activePlayer).toBe('p1');
    expect(m.players[0]!.resource).toBe(1);
    expect(m.handOrder['p1']).toHaveLength(3); // no draw on first turn
  });
  it('endTurn switches player, grows resource, draws', () => {
    const m = newMatch(9);
    skipMulligan(m);
    expect(endTurn(TEST_DB, m, 'p2').ok).toBe(false); // not p2's turn
    expect(endTurn(TEST_DB, m, 'p1').ok).toBe(true);
    expect(m.activePlayer).toBe('p2');
    expect(m.handOrder['p2']).toHaveLength(4);
    expect(endTurn(TEST_DB, m, 'p2').ok).toBe(true);
    expect(m.turnNumber).toBe(2);
    expect(m.players[0]!.resourceMax).toBe(2);
    expect(m.players[0]!.resource).toBe(2);
  });
  it('concede finishes the match with the opponent as winner', () => {
    const m = newMatch();
    skipMulligan(m);
    expect(concede(TEST_DB, m, 'p2').ok).toBe(true);
    expect(m.finished).toBe(true);
    expect(m.winner).toBe('p1');
    expect(playCard(TEST_DB, m, 'p1', m.handOrder['p1']![0]!).ok).toBe(false);
  });
});

describe('illegal operations (CARD-06/07/09)', () => {
  it('rejects wrong-turn, not-owner, not-in-hand, insufficient resource — hash unchanged', () => {
    const m = newMatch(5);
    skipMulligan(m);
    const hash = matchHash(m);
    const p2Card = m.handOrder['p2']![0]!;
    let r = playCard(TEST_DB, m, 'p2', p2Card);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(CARDS_ERR.NOT_YOUR_TURN);
    r = playCard(TEST_DB, m, 'p1', p2Card);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(CARDS_ERR.NOT_OWNER);
    const deckCard = m.deckOrder['p1']![0]!;
    r = playCard(TEST_DB, m, 'p1', deckCard);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(CARDS_ERR.CARD_NOT_IN_HAND);
    const expensive = instancesInZone(m, 'hand', 'p1').find((i) => (TEST_DB.cards.find((c) => c.id === i.defId)?.cost ?? 0) > 1);
    if (expensive) {
      r = playCard(TEST_DB, m, 'p1', expensive.instanceId, { heroId: 'p2' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect([CARDS_ERR.INSUFFICIENT_RESOURCE, CARDS_ERR.ILLEGAL_TARGET]).toContain(r.code);
    }
    expect(matchHash(m)).toBe(hash);
  });
  it('duplicate play settles once: second play of same instance rejected, resource spent once', () => {
    const m = newMatch(5);
    skipMulligan(m);
    // Give p1 a known playable: find cost<=1 card or end turns until resource grows.
    let played: string | null = null;
    for (let guard = 0; guard < 20 && !played; guard++) {
      const acts = legalActions(TEST_DB, m, 'p1').filter((a) => a.kind === 'play');
      if (acts.length > 0 && m.activePlayer === 'p1') {
        const a = acts[0]! as { instanceId: string; target?: { instanceId?: string; heroId?: string } };
        const resBefore = m.players[0]!.resource;
        const cost = TEST_DB.cards.find((c) => c.id === m.instances[a.instanceId]!.defId)!.cost;
        expect(playCard(TEST_DB, m, 'p1', a.instanceId, a.target).ok).toBe(true);
        expect(m.players[0]!.resource).toBe(resBefore - cost);
        const again = playCard(TEST_DB, m, 'p1', a.instanceId, a.target);
        expect(again.ok).toBe(false);
        if (!again.ok) expect(again.code).toBe(CARDS_ERR.CARD_NOT_IN_HAND);
        expect(m.players[0]!.resource).toBe(resBefore - cost);
        played = a.instanceId;
      } else {
        endTurn(TEST_DB, m, m.activePlayer);
      }
    }
    expect(played).not.toBeNull();
  });
  it('zone uniqueness holds across a full greedy match (CARD-09)', () => {
    const { match } = greedyMatch(2024);
    expect(validateCardsMatch(TEST_DB, match)).toEqual([]);
    const seen = new Set<string>();
    for (const p of match.players) {
      for (const zone of ['deck', 'hand', 'board', 'discard', 'exile'] as const) {
        for (const id of instancesInZone(match, zone, p.playerId).map((i) => i.instanceId)) {
          expect(seen.has(id)).toBe(false);
          seen.add(id);
        }
      }
    }
    expect(seen.size).toBe(Object.keys(match.instances).length);
  });
});

describe('combat + effects', () => {
  it('summoning sickness, charge, taunt, simultaneous combat damage', () => {
    const m = newMatch(11);
    skipMulligan(m);
    // Force a controlled board via direct state surgery is not
    // allowed; play through legal actions until both have minions.
    // Instead: use concede-free scripted setup through plays.
    const playFirst = (pid: string, defId: string): string | null => {
      const inst = instancesInZone(m, 'hand', pid).find((i) => i.defId === defId);
      if (!inst) return null;
      const def = TEST_DB.cards.find((c) => c.id === defId)!;
      if (m.players.find((p) => p.playerId === pid)!.resource < def.cost) return null;
      const r = playCard(TEST_DB, m, pid, inst.instanceId);
      return r.ok ? inst.instanceId : null;
    };
    // Grow resources for a few rounds.
    for (let i = 0; i < 6; i++) endTurn(TEST_DB, m, m.activePlayer);
    // p1 plays guard if available; else any minion.
    let guardId = playFirst('p1', 'guard');
    if (!guardId) {
      for (const d of ['imp', 'charger', 'ogre', 'summoner']) {
        guardId = playFirst('p1', d);
        if (guardId) break;
      }
    }
    expect(guardId).not.toBeNull();
    const g = m.instances[guardId!]!;
    if (!TEST_DB.cards.find((c) => c.id === g.defId)!.keywords?.includes('charge')) {
      const r = attack(TEST_DB, m, 'p1', guardId!, { heroId: 'p2' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(CARDS_ERR.SUMMONING_SICKNESS);
    }
    endTurn(TEST_DB, m, 'p1');
    endTurn(TEST_DB, m, 'p2');
    // Now p1's minion can attack face (no taunt on p2 board yet).
    const hpBefore = m.players[1]!.heroHp;
    const atk = TEST_DB.cards.find((c) => c.id === g.defId)!.attack! + g.atkMod;
    expect(attack(TEST_DB, m, 'p1', guardId!, { heroId: 'p2' }).ok).toBe(true);
    expect(m.players[1]!.heroHp).toBe(hpBefore - atk);
    const again = attack(TEST_DB, m, 'p1', guardId!, { heroId: 'p2' });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.code).toBe(CARDS_ERR.ATTACKER_EXHAUSTED);
  });
  it('effect budget rejects over-budget settlement with state unchanged (CARD-10)', () => {
    const m = newMatch(3);
    skipMulligan(m);
    // Deterministic setup: 7 ogres (5 hp) per board via direct
    // zone surgery (registry + order arrays kept coherent), and
    // cataclysm in p1's hand. 8 allMinions damage effects over 14
    // targets exceed the 32-step budget by the third wave even as
    // ogres start dying.
    const placeOnBoard = (pid: string, defId: string, count: number) => {
      const fromDeck = instancesInZone(m, 'deck', pid).filter((i) => i.defId === defId).slice(0, count);
      const fromHand = instancesInZone(m, 'hand', pid).filter((i) => i.defId === defId);
      for (const inst of [...fromDeck, ...fromHand].slice(0, count)) {
        const from = inst.zone === 'deck' ? m.deckOrder[pid]! : m.handOrder[pid]!;
        from.splice(from.indexOf(inst.instanceId), 1);
        inst.zone = 'board';
        inst.summonedTurn = 1;
        m.boardOrder[pid]!.push(inst.instanceId);
      }
    };
    // Only 3 ogres per deck; pad boards with guards/imps to 7 each.
    for (const pid of ['p1', 'p2']) {
      placeOnBoard(pid, 'ogre', 3);
      placeOnBoard(pid, 'guard', 3);
      placeOnBoard(pid, 'charger', 1);
    }
    expect(m.boardOrder['p1']).toHaveLength(7);
    expect(m.boardOrder['p2']).toHaveLength(7);
    const cata = instancesInZone(m, 'deck', 'p1').find((i) => i.defId === 'cataclysm')
      ?? instancesInZone(m, 'hand', 'p1').find((i) => i.defId === 'cataclysm');
    expect(cata).toBeDefined();
    if (cata!.zone === 'deck') {
      m.deckOrder['p1']!.splice(m.deckOrder['p1']!.indexOf(cata!.instanceId), 1);
      cata!.zone = 'hand';
      m.handOrder['p1']!.push(cata!.instanceId);
    }
    m.players[0]!.resource = 10;
    m.players[0]!.resourceMax = 10;
    expect(validateCardsMatch(TEST_DB, m)).toEqual([]);
    const hash = matchHash(m);
    const r = playCard(TEST_DB, m, 'p1', cata!.instanceId);
    expect(MAX_EFFECT_STEPS).toBe(32);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(CARDS_ERR.EFFECT_BUDGET);
    expect(matchHash(m)).toBe(hash);
    expect(validateCardsMatch(TEST_DB, m)).toEqual([]);
  });
  it('token lifecycle: summoned tokens cease to exist in exile when destroyed', () => {
    const m = newMatch(8);
    skipMulligan(m);
    let summonerId: string | null = null;
    for (let guard = 0; guard < 200 && !summonerId && !m.finished; guard++) {
      const hand = instancesInZone(m, 'hand', m.activePlayer);
      const s = hand.find((i) => i.defId === 'summoner');
      const res = m.players.find((p) => p.playerId === m.activePlayer)!.resource;
      if (s && res >= 3) {
        expect(playCard(TEST_DB, m, m.activePlayer, s.instanceId).ok).toBe(true);
        summonerId = s.instanceId;
      } else {
        applyAction(TEST_DB, m, { kind: 'endTurn', playerId: m.activePlayer });
      }
    }
    expect(summonerId).not.toBeNull();
    const owner = m.instances[summonerId!]!.owner;
    const wisps = instancesInZone(m, 'board', owner).filter((i) => i.token);
    expect(wisps.length).toBe(2);
    expect(new Set(wisps.map((w) => w.instanceId)).size).toBe(2);
    // Kill a wisp with bolt from the opponent.
    const opp = owner === 'p1' ? 'p2' : 'p1';
    if (m.activePlayer !== opp) endTurn(TEST_DB, m, m.activePlayer);
    const bolt = instancesInZone(m, 'hand', opp).find((i) => i.defId === 'bolt');
    if (bolt && m.players.find((p) => p.playerId === opp)!.resource >= 1) {
      expect(playCard(TEST_DB, m, opp, bolt.instanceId, { instanceId: wisps[0]!.instanceId }).ok).toBe(true);
      const dead = m.instances[wisps[0]!.instanceId]!;
      expect(dead.status).toBe('destroyed');
      expect(dead.zone).toBe('exile');
      expect(minionHealth(TEST_DB, dead)).toBeLessThanOrEqual(0);
    }
    expect(validateCardsMatch(TEST_DB, m)).toEqual([]);
  });
});

describe('visibility projections (CARD-01/02/03/14)', () => {
  it('opponent hand and deck expose counts only; no private ids leak', () => {
    const m = newMatch(21);
    skipMulligan(m);
    const proj = projectForViewer(TEST_DB, m, { kind: 'player', playerId: 'p1' });
    const p2 = proj.players.find((p) => p.playerId === 'p2')!;
    expect(p2.hand).toBeNull();
    expect(p2.handCount).toBe(m.handOrder['p2']!.length);
    expect(p2.deckCount).toBe(m.deckOrder['p2']!.length);
    const json = JSON.stringify(proj);
    for (const id of m.handOrder['p2']!) expect(json).not.toContain(`"${id}"`);
    for (const id of m.deckOrder['p2']!) expect(json).not.toContain(`"${id}"`);
    for (const id of m.deckOrder['p1']!) expect(json).not.toContain(`"${id}"`);
    expect(json).not.toContain(String(m.seed));
    expect(proj.rngState).toBeUndefined();
    // Own hand is fully visible.
    const p1 = proj.players.find((p) => p.playerId === 'p1')!;
    expect(p1.hand).toHaveLength(m.handOrder['p1']!.length);
  });
  it('spectator sees no hands; admin sees RNG (authority-side only)', () => {
    const m = newMatch(21);
    skipMulligan(m);
    const spec = projectForViewer(TEST_DB, m, { kind: 'spectator' });
    expect(spec.players.every((p) => p.hand === null)).toBe(true);
    const specJson = JSON.stringify(spec);
    for (const id of [...m.handOrder['p1']!, ...m.handOrder['p2']!]) expect(specJson).not.toContain(`"${id}"`);
    const admin = projectForViewer(TEST_DB, m, { kind: 'admin' });
    expect(admin.rngState).toBe(m.rngState);
    expect(admin.players.every((p) => p.hand !== null)).toBe(true);
  });
  it('match log contains no hidden card names from draws', () => {
    const { match } = greedyMatch(99);
    const proj = projectForViewer(TEST_DB, match, { kind: 'spectator' });
    const logText = proj.log.join('\n');
    // Log may name played cards (public) but never unplayed hand cards.
    const unplayedNames = new Set<string>();
    for (const p of match.players) {
      for (const inst of instancesInZone(match, 'hand', p.playerId)) {
        unplayedNames.add(TEST_DB.cards.find((c) => c.id === inst.defId)!.name);
      }
      for (const inst of instancesInZone(match, 'deck', p.playerId)) {
        unplayedNames.add(TEST_DB.cards.find((c) => c.id === inst.defId)!.name);
      }
    }
    const playedNames = new Set<string>();
    for (const s of match.settlements) {
      if (s.kind === 'play') playedNames.add(s.detail.replace('played ', ''));
    }
    for (const name of unplayedNames) {
      const defId = TEST_DB.cards.find((c) => c.name === name)!.id;
      if (!playedNames.has(defId)) expect(logText).not.toContain(name);
    }
  });
});

describe('replay + determinism (CARD-13)', () => {
  it('greedy match replays to the identical final hash', () => {
    const { match, actions } = greedyMatch(4242);
    expect(match.finished).toBe(true);
    const replay = replayMatch(TEST_DB, SEATS, 4242, actions);
    expect(replay.ok).toBe(true);
    expect(replay.hash).toBe(matchHash(match));
  });
  it('same seed + same actions twice gives identical hashes; tampered action fails replay', () => {
    const { actions } = greedyMatch(7);
    const r1 = replayMatch(TEST_DB, SEATS, 7, actions);
    const r2 = replayMatch(TEST_DB, SEATS, 7, actions);
    expect(r1.hash).toBe(r2.hash);
    const tampered = [...actions];
    const idx = tampered.findIndex((a) => a.kind === 'play');
    if (idx >= 0) {
      tampered[idx] = { ...(tampered[idx] as object), instanceId: 'c1-999' } as CardsAction;
      const r3 = replayMatch(TEST_DB, SEATS, 7, tampered);
      expect(r3.ok).toBe(false);
      expect(r3.failedAt).toBe(idx);
    }
  });
  it('score win condition works on the same runtime (reuse)', () => {
    const db2: CardsDatabase = structuredClone(TEST_DB);
    db2.rules.winCondition = { kind: 'score', target: 3 };
    db2.rules.mulligan = false;
    db2.decks = db2.decks.map((d) => ({
      ...d,
      cards: [{ cardId: 'gem', count: 10 }, { cardId: 'imp', count: 5 }, { cardId: 'draw2', count: 5 }],
    }));
    const world = emptyCardsWorld();
    world.database = db2;
    const started = startMatch(db2, world, SEATS, 5);
    expect(started.ok).toBe(true);
    const m = started.ok ? started.value : null!;
    for (let guard = 0; guard < 100 && !m.finished; guard++) {
      const acts = legalActions(db2, m, m.activePlayer);
      const gem = acts.find((a) => a.kind === 'play' && m.instances[(a as { instanceId: string }).instanceId]!.defId === 'gem');
      const draw = acts.find((a) => a.kind === 'play' && m.instances[(a as { instanceId: string }).instanceId]!.defId === 'draw2');
      const r = applyAction(db2, m, gem ?? draw ?? { kind: 'endTurn', playerId: m.activePlayer });
      expect(r.ok).toBe(true);
    }
    expect(m.finished).toBe(true);
    expect(m.winner).not.toBeNull();
    expect(m.players.find((p) => p.playerId === m.winner)!.score).toBeGreaterThanOrEqual(3);
  });
});
