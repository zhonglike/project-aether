// G4 Card/board framework core (2.3.0): serializable card
// definitions, the card-instance registry (single zone authority),
// deterministic seeded randomness, pure transactional match
// operations, effect settlement with a hard step budget, replay,
// and per-viewer visibility projections. Zero DOM/Three deps.
//
// Authority & privacy model (bridges #29/#35/#36):
// - Authoritative match state lives in settings.cards (scene
//   settings, M0-governed). Every card instance has ONE registry
//   record with ONE zone (deck/hand/board/discard/exile) and ONE
//   owner; zone order arrays must agree with the registry
//   (validated on every scene load). Zone changes only through
//   moveInstance below. Summoned tokens are new instances with
//   new ids; a destroyed token ceases to exist (zone 'exile',
//   status 'destroyed') with its audit record retained. Copy and
//   transform effects are NOT in the G4 effect set (explicit
//   boundary); no instance id is ever reused.
// - Randomness: the match owns a mulberry32 RNG whose uint32
//   state is part of the match state (snapshots, WAL recovery and
//   save slices therefore restore the exact future sequence).
//   Shuffles happen only inside startMatch/mulligan settlements,
//   each carrying a monotonic shuffleSeq transaction id; there is
//   no standalone reshuffle operation, and a duplicate startMatch
//   is rejected while a match is active. The default seed is
//   derived by the authoritative simulator from scene+matchSeq;
//   an explicit seed param exists for tests/authoring. Competitive
//   seed generation (server entropy / commit-reveal) is G13 scope.
// - Effect settlement: effects resolve immediately in card-def
//   order; deaths are processed after each effect. There are NO
//   triggered abilities, response windows, chains or nested
//   triggers in G4 (explicit boundary). Settlement runs on a
//   clone with a hard step budget (MAX_EFFECT_STEPS target
//   applications); exceeding it, an illegal target, or an invalid
//   effect rejects the whole play with a named error and leaves
//   authoritative state byte-identical. One M0 command = one
//   settlement; exactly-once comes from executor commandId dedup
//   plus in-state guards (a played instance is no longer in hand,
//   an attacker is exhausted), so WAL crash windows converge to
//   exactly one settlement.
// - Visibility: clients, the AI and spectators only ever receive
//   projections (projectForViewer). A player's projection shows
//   their own hand in full and the opponent's hand as a count;
//   decks are counts only; board/discard/exile are public per
//   rules; seed/RNG state never appear. The AI decision API takes
//   a projection, never the match, so AI information access is
//   structurally limited to its declared visibility. The match
//   log records public events only (draws/mulligans as counts).
//   Raw scene state is authority-side only (local simulator /
//   future server); it is never a client view. Competitive
//   maturity is NOT VERIFIED until G13-Core + G13-Detection
//   integration (bridge #29 verdict 3); this module verifies
//   single-player rules + projection correctness only.
import { sha256Hex } from './hash.js';

export type CardKind = 'minion' | 'spell';
export type ZoneKind = 'deck' | 'hand' | 'board' | 'discard' | 'exile';
export const ZONE_KINDS: ZoneKind[] = ['deck', 'hand', 'board', 'discard', 'exile'];

export type EffectKind =
  | 'damage' | 'heal' | 'draw' | 'buff' | 'summon' | 'destroy' | 'gainScore' | 'gainResource';
export const EFFECT_KINDS: EffectKind[] = [
  'damage', 'heal', 'draw', 'buff', 'summon', 'destroy', 'gainScore', 'gainResource',
];

export type EffectTarget =
  | 'none' | 'chosen' | 'enemyHero' | 'ownHero' | 'selfMinion'
  | 'allEnemyMinions' | 'allOwnMinions' | 'allMinions'
  | 'randomEnemyMinion' | 'randomMinion';
export const EFFECT_TARGETS: EffectTarget[] = [
  'none', 'chosen', 'enemyHero', 'ownHero', 'selfMinion',
  'allEnemyMinions', 'allOwnMinions', 'allMinions',
  'randomEnemyMinion', 'randomMinion',
];

export interface CardEffectDef {
  kind: EffectKind;
  /** damage/heal/draw/gainScore/gainResource amount; summon count. */
  amount?: number;
  /** buff: attack modifier. */
  atk?: number;
  /** buff: health modifier. */
  hp?: number;
  /** summon: token card def id. */
  tokenId?: string;
  target: EffectTarget;
}

export type CardKeyword = 'taunt' | 'charge';
export const CARD_KEYWORDS: CardKeyword[] = ['taunt', 'charge'];

export interface CardDef {
  id: string;
  name: string;
  kind: CardKind;
  cost: number;
  /** minion only */
  attack?: number;
  /** minion only */
  health?: number;
  keywords?: CardKeyword[];
  /** Resolved immediately when played (minions: after entering board). */
  effects: CardEffectDef[];
  text: string;
  /** Procedural card-art seed (sample asset generation). */
  artSeed: number;
  /** Token defs are summon-only and never appear in decks. */
  token?: boolean;
}

export interface DeckDef {
  id: string;
  name: string;
  cards: { cardId: string; count: number }[];
}

export type WinCondition = { kind: 'heroHealth' } | { kind: 'score'; target: number };

export interface CardsRules {
  startingHealth: number;
  startingHand: number;
  maxHand: number;
  resourceStart: number;
  resourceGainPerTurn: number;
  resourceMax: number;
  drawPerTurn: number;
  maxBoard: number;
  /** Hero damage per fatigue draw, multiplied by fatigue count. */
  fatigueDamage: number;
  winCondition: WinCondition;
  mulligan: boolean;
  /** At maxTurns the match ends; higher health/score wins, tie draws. */
  maxTurns: number;
}

export interface CardsDatabase {
  cards: CardDef[];
  decks: DeckDef[];
  rules: CardsRules;
}

export interface CardInstance {
  instanceId: string;
  defId: string;
  owner: string;
  zone: ZoneKind;
  status: 'active' | 'destroyed';
  token: boolean;
  /** Board combat state (meaningful while zone === 'board'). */
  damage: number;
  atkMod: number;
  hpMod: number;
  exhausted: boolean;
  summonedTurn: number;
}

export interface CardsPlayerState {
  playerId: string;
  heroHp: number;
  resource: number;
  resourceMax: number;
  score: number;
  fatigue: number;
  turnsTaken: number;
  conceded: boolean;
}

export interface CardsSettlement {
  seq: number;
  kind: 'play' | 'attack' | 'turn' | 'mulligan' | 'concede' | 'start';
  playerId: string;
  detail: string;
}

export interface CardsMatchState {
  active: boolean;
  finished: boolean;
  winner: string | null;
  seed: number;
  rngState: number;
  matchSeq: number;
  shuffleSeq: number;
  players: CardsPlayerState[];
  instances: Record<string, CardInstance>;
  deckOrder: Record<string, string[]>;
  handOrder: Record<string, string[]>;
  boardOrder: Record<string, string[]>;
  discardOrder: Record<string, string[]>;
  exileOrder: Record<string, string[]>;
  activePlayer: string;
  turnNumber: number;
  phase: 'mulligan' | 'main' | 'finished';
  mulliganDone: Record<string, boolean>;
  playSeq: number;
  settlements: CardsSettlement[];
  settlementsPruned: number;
  log: string[];
}

export interface CardsWorldState {
  enabled: boolean;
  database: CardsDatabase | null;
  match: CardsMatchState | null;
  matchSeq: number;
}

export const CARDS_ERR = {
  NOT_INITIALIZED: 'CARDS_NOT_INITIALIZED',
  INVALID_DATABASE: 'CARDS_INVALID_DATABASE',
  UNKNOWN_DEF: 'CARDS_UNKNOWN_DEF',
  NO_MATCH: 'CARDS_NO_MATCH',
  MATCH_ACTIVE: 'CARDS_MATCH_ACTIVE',
  MATCH_FINISHED: 'CARDS_MATCH_FINISHED',
  WRONG_PHASE: 'CARDS_WRONG_PHASE',
  NOT_YOUR_TURN: 'CARDS_NOT_YOUR_TURN',
  UNKNOWN_PLAYER: 'CARDS_UNKNOWN_PLAYER',
  INSTANCE_NOT_FOUND: 'CARDS_INSTANCE_NOT_FOUND',
  NOT_OWNER: 'CARDS_NOT_OWNER',
  CARD_NOT_IN_HAND: 'CARDS_CARD_NOT_IN_HAND',
  INSUFFICIENT_RESOURCE: 'CARDS_INSUFFICIENT_RESOURCE',
  BOARD_FULL: 'CARDS_BOARD_FULL',
  ILLEGAL_TARGET: 'CARDS_ILLEGAL_TARGET',
  TARGET_REQUIRED: 'CARDS_TARGET_REQUIRED',
  TAUNT_BLOCKS: 'CARDS_TAUNT_BLOCKS',
  ATTACKER_EXHAUSTED: 'CARDS_ATTACKER_EXHAUSTED',
  SUMMONING_SICKNESS: 'CARDS_SUMMONING_SICKNESS',
  NOT_ON_BOARD: 'CARDS_NOT_ON_BOARD',
  MULLIGAN_DONE: 'CARDS_MULLIGAN_DONE',
  EFFECT_BUDGET: 'CARDS_EFFECT_BUDGET',
  INVALID_EFFECT: 'CARDS_INVALID_EFFECT',
  SEATS_INVALID: 'CARDS_SEATS_INVALID',
} as const;

export type CardsResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

function ok<T>(value: T): CardsResult<T> { return { ok: true, value }; }
function err<T>(code: string, message: string): CardsResult<T> { return { ok: false, code, message }; }

/** Hard cap on effect target-applications per settlement (bridge #36 req 3). */
export const MAX_EFFECT_STEPS = 32;
/** Database validation cap on effects per card (defense in depth). */
export const MAX_EFFECTS_PER_CARD = 8;
export const MAX_LOG_ENTRIES = 200;
export const MAX_SETTLEMENTS_KEPT = 200;

// ---- Deterministic RNG (mulberry32) -----------------------------------------

export function cardsRngNext(state: number): { state: number; value: number } {
  const s = (state + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { state: s, value: ((t ^ (t >>> 14)) >>> 0) / 4294967296 };
}

function rngInt(match: CardsMatchState, boundExclusive: number): number {
  const r = cardsRngNext(match.rngState);
  match.rngState = r.state;
  return Math.floor(r.value * boundExclusive);
}

/** Fisher-Yates in place; consumes RNG from the match. */
function shuffleInPlace(match: CardsMatchState, arr: string[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rngInt(match, i + 1);
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
}

// ---- Lookups -----------------------------------------------------------------

export function cardDef(db: CardsDatabase, id: string): CardDef | undefined {
  return db.cards.find((c) => c.id === id);
}
export function deckDef(db: CardsDatabase, id: string): DeckDef | undefined {
  return db.decks.find((d) => d.id === id);
}
export function emptyCardsWorld(): CardsWorldState {
  return { enabled: true, database: null, match: null, matchSeq: 0 };
}

/** Public scene accessor: the cards world in settings.cards, or null. */
export function cardsWorldOfScene(scene: { settings: Record<string, unknown> }): CardsWorldState | null {
  const w = scene.settings['cards'] as CardsWorldState | undefined;
  return w && typeof w === 'object' ? w : null;
}

export interface CardsSeatInfo {
  entityId: string;
  playerId: string;
  deckId: string;
  isAi: boolean;
  displayName: string;
}

/** Public seat accessor: CardsSeat components, sorted by playerId
 *  (the same turn order the command layer uses). Malformed seats
 *  (missing playerId/deckId) are skipped here; the command layer
 *  rejects them by name at match start. */
export function cardsSeatList(scene: { entities: Record<string, { id: string; components: Record<string, Record<string, unknown>> }> }): CardsSeatInfo[] {
  const seats: CardsSeatInfo[] = [];
  for (const e of Object.values(scene.entities)) {
    const s = e.components['CardsSeat'];
    if (!s) continue;
    const playerId = s['playerId'];
    const deckId = s['deckId'];
    if (typeof playerId !== 'string' || playerId.length === 0 || typeof deckId !== 'string' || deckId.length === 0) continue;
    seats.push({
      entityId: e.id, playerId, deckId,
      isAi: s['isAi'] === true,
      displayName: typeof s['displayName'] === 'string' && s['displayName'].length > 0 ? s['displayName'] : playerId,
    });
  }
  seats.sort((a, b) => a.playerId.localeCompare(b.playerId));
  return seats;
}
export function playerOf(match: CardsMatchState, playerId: string): CardsPlayerState | undefined {
  return match.players.find((p) => p.playerId === playerId);
}
export function opponentOf(match: CardsMatchState, playerId: string): CardsPlayerState | undefined {
  return match.players.find((p) => p.playerId !== playerId);
}
export function zoneOrder(match: CardsMatchState, zone: ZoneKind, playerId: string): string[] {
  switch (zone) {
    case 'deck': return match.deckOrder[playerId] ?? [];
    case 'hand': return match.handOrder[playerId] ?? [];
    case 'board': return match.boardOrder[playerId] ?? [];
    case 'discard': return match.discardOrder[playerId] ?? [];
    case 'exile': return match.exileOrder[playerId] ?? [];
  }
}
export function instancesInZone(match: CardsMatchState, zone: ZoneKind, playerId: string): CardInstance[] {
  return zoneOrder(match, zone, playerId).map((id) => match.instances[id]!).filter(Boolean);
}
export function minionAttack(db: CardsDatabase, inst: CardInstance): number {
  const def = cardDef(db, inst.defId);
  return Math.max(0, (def?.attack ?? 0) + inst.atkMod);
}
export function minionHealth(db: CardsDatabase, inst: CardInstance): number {
  const def = cardDef(db, inst.defId);
  return (def?.health ?? 0) + inst.hpMod - inst.damage;
}
export function hasKeyword(db: CardsDatabase, inst: CardInstance, kw: CardKeyword): boolean {
  return (cardDef(db, inst.defId)?.keywords ?? []).includes(kw);
}

/** The single zone-transfer path. Every zone change goes through here. */
function moveInstance(match: CardsMatchState, inst: CardInstance, to: ZoneKind): void {
  const fromArr = zoneOrder(match, inst.zone, inst.owner);
  const idx = fromArr.indexOf(inst.instanceId);
  if (idx >= 0) fromArr.splice(idx, 1);
  inst.zone = to;
  zoneOrder(match, to, inst.owner).push(inst.instanceId);
}

function pushLog(match: CardsMatchState, entry: string): void {
  match.log.push(entry);
  if (match.log.length > MAX_LOG_ENTRIES) match.log.splice(0, match.log.length - MAX_LOG_ENTRIES);
}

function recordSettlement(match: CardsMatchState, kind: CardsSettlement['kind'], playerId: string, detail: string): void {
  match.playSeq += 1;
  match.settlements.push({ seq: match.playSeq, kind, playerId, detail });
  if (match.settlements.length > MAX_SETTLEMENTS_KEPT) {
    const drop = match.settlements.length - MAX_SETTLEMENTS_KEPT;
    match.settlements.splice(0, drop);
    match.settlementsPruned += drop;
  }
}

// ---- Validation --------------------------------------------------------------

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

export function validateCardsDatabase(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['cards database must be an object'];
  const db = raw as CardsDatabase;
  if (!Array.isArray(db.cards)) errors.push('database.cards must be an array');
  if (!Array.isArray(db.decks)) errors.push('database.decks must be an array');
  if (!db.rules || typeof db.rules !== 'object') errors.push('database.rules must be an object');
  if (errors.length > 0) return errors;

  const cardIds = new Set<string>();
  for (const c of db.cards) {
    if (!c || typeof c.id !== 'string' || c.id.length === 0) { errors.push('card def missing id'); continue; }
    if (cardIds.has(c.id)) errors.push(`duplicate card id '${c.id}'`);
    cardIds.add(c.id);
    if (typeof c.name !== 'string' || c.name.length === 0) errors.push(`card '${c.id}' missing name`);
    if (c.kind !== 'minion' && c.kind !== 'spell') errors.push(`card '${c.id}' kind must be minion|spell`);
    if (!isInt(c.cost) || c.cost < 0 || c.cost > 30) errors.push(`card '${c.id}' cost must be an integer 0..30`);
    if (c.kind === 'minion') {
      if (!isInt(c.attack) || c.attack < 0 || c.attack > 30) errors.push(`card '${c.id}' attack must be an integer 0..30`);
      if (!isInt(c.health) || c.health < 1 || c.health > 30) errors.push(`card '${c.id}' health must be an integer 1..30`);
    }
    if (c.keywords !== undefined) {
      if (!Array.isArray(c.keywords) || c.keywords.some((k) => !CARD_KEYWORDS.includes(k))) {
        errors.push(`card '${c.id}' keywords must be a subset of ${CARD_KEYWORDS.join('|')}`);
      }
    }
    if (!Array.isArray(c.effects)) { errors.push(`card '${c.id}' effects must be an array`); continue; }
    if (c.effects.length > MAX_EFFECTS_PER_CARD) errors.push(`card '${c.id}' has more than ${MAX_EFFECTS_PER_CARD} effects`);
    for (const [i, e] of c.effects.entries()) {
      if (!e || !EFFECT_KINDS.includes(e.kind)) { errors.push(`card '${c.id}' effect ${i} has unknown kind`); continue; }
      if (!EFFECT_TARGETS.includes(e.target)) errors.push(`card '${c.id}' effect ${i} has unknown target`);
      if (['damage', 'heal', 'draw', 'gainScore', 'gainResource', 'summon'].includes(e.kind)) {
        if (!isInt(e.amount) || e.amount < 1 || e.amount > 30) errors.push(`card '${c.id}' effect ${i} amount must be an integer 1..30`);
      }
      if (e.kind === 'summon' && (typeof e.tokenId !== 'string' || e.tokenId.length === 0)) {
        errors.push(`card '${c.id}' effect ${i} summon requires tokenId`);
      }
      if (e.kind === 'buff' && !isInt(e.atk) && !isInt(e.hp)) {
        errors.push(`card '${c.id}' effect ${i} buff requires atk and/or hp`);
      }
      if (e.target === 'selfMinion' && c.kind !== 'minion') {
        errors.push(`card '${c.id}' effect ${i} selfMinion target requires a minion card`);
      }
    }
    if (typeof c.text !== 'string') errors.push(`card '${c.id}' text must be a string`);
    if (!isInt(c.artSeed)) errors.push(`card '${c.id}' artSeed must be an integer`);
  }
  // Summon token references resolve to token defs.
  for (const c of db.cards) {
    for (const e of c.effects ?? []) {
      if (e.kind === 'summon' && e.tokenId) {
        const tok = db.cards.find((x) => x.id === e.tokenId);
        if (!tok) errors.push(`card '${c.id}' summons unknown token '${e.tokenId}'`);
        else if (tok.token !== true || tok.kind !== 'minion') errors.push(`card '${c.id}' summon target '${e.tokenId}' must be a token minion`);
      }
    }
  }
  const deckIds = new Set<string>();
  for (const d of db.decks) {
    if (!d || typeof d.id !== 'string' || d.id.length === 0) { errors.push('deck def missing id'); continue; }
    if (deckIds.has(d.id)) errors.push(`duplicate deck id '${d.id}'`);
    deckIds.add(d.id);
    if (!Array.isArray(d.cards) || d.cards.length === 0) { errors.push(`deck '${d.id}' must list cards`); continue; }
    let total = 0;
    for (const entry of d.cards) {
      const def = db.cards.find((c) => c.id === entry.cardId);
      if (!def) errors.push(`deck '${d.id}' references unknown card '${entry.cardId}'`);
      else if (def.token === true) errors.push(`deck '${d.id}' contains token card '${entry.cardId}'`);
      if (!isInt(entry.count) || entry.count < 1 || entry.count > 10) errors.push(`deck '${d.id}' count for '${entry.cardId}' must be 1..10`);
      else total += entry.count;
    }
    if (total < 5 || total > 60) errors.push(`deck '${d.id}' total cards ${total} outside 5..60`);
  }
  const r = db.rules;
  const numField = (k: keyof CardsRules, min: number, max: number) => {
    if (!isInt(r[k]) || (r[k] as number) < min || (r[k] as number) > max) errors.push(`rules.${k} must be an integer ${min}..${max}`);
  };
  numField('startingHealth', 1, 999);
  numField('startingHand', 0, 20);
  numField('maxHand', 1, 30);
  numField('resourceStart', 0, 30);
  numField('resourceGainPerTurn', 0, 10);
  numField('resourceMax', 1, 30);
  numField('drawPerTurn', 0, 10);
  numField('maxBoard', 1, 20);
  numField('fatigueDamage', 0, 30);
  numField('maxTurns', 1, 500);
  if (isInt(r.startingHand) && isInt(r.maxHand) && r.startingHand > r.maxHand) errors.push('rules.startingHand exceeds maxHand');
  if (isInt(r.resourceStart) && isInt(r.resourceMax) && r.resourceStart > r.resourceMax) errors.push('rules.resourceStart exceeds resourceMax');
  if (!r.winCondition || (r.winCondition.kind !== 'heroHealth' && r.winCondition.kind !== 'score')) {
    errors.push('rules.winCondition.kind must be heroHealth|score');
  } else if (r.winCondition.kind === 'score' && (!isInt(r.winCondition.target) || r.winCondition.target < 1)) {
    errors.push('rules.winCondition.target must be a positive integer');
  }
  if (typeof r.mulligan !== 'boolean') errors.push('rules.mulligan must be boolean');
  return errors;
}

export function validateCardsMatch(db: CardsDatabase, match: CardsMatchState): string[] {
  const errors: string[] = [];
  if (!match || typeof match !== 'object') return ['match must be an object'];
  if (!Array.isArray(match.players) || match.players.length !== 2) {
    errors.push('match must have exactly 2 players');
    return errors;
  }
  const playerIds = new Set<string>();
  for (const p of match.players) {
    if (playerIds.has(p.playerId)) errors.push(`duplicate player '${p.playerId}'`);
    playerIds.add(p.playerId);
    if (!isInt(p.heroHp)) errors.push(`player '${p.playerId}' heroHp must be an integer`);
    if (!isInt(p.resource) || p.resource < 0) errors.push(`player '${p.playerId}' resource invalid`);
    if (!isInt(p.resourceMax) || p.resourceMax < 0 || p.resourceMax > db.rules.resourceMax) {
      errors.push(`player '${p.playerId}' resourceMax outside rules`);
    }
    if (p.resource > p.resourceMax && !match.finished) {
      // gainResource may exceed max temporarily within a turn; only flag gross excess.
      if (p.resource > p.resourceMax + 30) errors.push(`player '${p.playerId}' resource grossly exceeds max`);
    }
    if (!isInt(p.score) || p.score < 0) errors.push(`player '${p.playerId}' score invalid`);
    if (!isInt(p.fatigue) || p.fatigue < 0) errors.push(`player '${p.playerId}' fatigue invalid`);
  }
  if (!playerIds.has(match.activePlayer)) errors.push('activePlayer is not a match player');
  if (!isInt(match.rngState) || match.rngState < 0 || match.rngState > 0xffffffff) errors.push('rngState must be uint32');
  if (!isInt(match.seed) || match.seed < 0 || match.seed > 0xffffffff) errors.push('seed must be uint32');
  if (!isInt(match.turnNumber) || match.turnNumber < 1) errors.push('turnNumber invalid');
  if (match.finished && match.phase !== 'finished') errors.push('finished match must be in finished phase');
  if (match.winner !== null && !playerIds.has(match.winner)) errors.push('winner is not a match player');
  if (match.winner !== null && !match.finished) errors.push('winner set but match not finished');

  // Zone/registry coherence: every instance in exactly one order
  // array, matching its zone and owner; every order entry resolves.
  const seen = new Map<string, string>();
  for (const pid of playerIds) {
    for (const zone of ZONE_KINDS) {
      for (const id of zoneOrder(match, zone, pid)) {
        const inst = match.instances[id];
        if (!inst) { errors.push(`zone ${zone} of ${pid} references missing instance '${id}'`); continue; }
        if (seen.has(id)) errors.push(`instance '${id}' appears in two zones (${seen.get(id)} and ${zone}/${pid})`);
        seen.set(id, `${zone}/${pid}`);
        if (inst.zone !== zone) errors.push(`instance '${id}' zone field ${inst.zone} != order zone ${zone}`);
        if (inst.owner !== pid) errors.push(`instance '${id}' owner ${inst.owner} != order owner ${pid}`);
      }
    }
    if (zoneOrder(match, 'hand', pid).length > db.rules.maxHand) errors.push(`player '${pid}' hand exceeds maxHand`);
    if (zoneOrder(match, 'board', pid).length > db.rules.maxBoard) errors.push(`player '${pid}' board exceeds maxBoard`);
  }
  for (const inst of Object.values(match.instances)) {
    if (!seen.has(inst.instanceId)) errors.push(`instance '${inst.instanceId}' is in no zone order`);
    if (!cardDef(db, inst.defId)) errors.push(`instance '${inst.instanceId}' has unknown def '${inst.defId}'`);
    if (!playerIds.has(inst.owner)) errors.push(`instance '${inst.instanceId}' has unknown owner`);
    if (!isInt(inst.damage) || inst.damage < 0) errors.push(`instance '${inst.instanceId}' damage invalid`);
    if (inst.status === 'destroyed' && inst.zone !== 'discard' && inst.zone !== 'exile') {
      errors.push(`destroyed instance '${inst.instanceId}' must be in discard or exile`);
    }
    if (inst.zone === 'board') {
      const def = cardDef(db, inst.defId);
      if (def && def.kind !== 'minion') errors.push(`non-minion instance '${inst.instanceId}' on board`);
      if (def && minionHealth(db, inst) <= 0 && !match.finished) {
        errors.push(`dead minion '${inst.instanceId}' still on board`);
      }
    }
  }
  return errors;
}

export function validateCardsWorld(world: CardsWorldState): string[] {
  const errors: string[] = [];
  if (!world || typeof world !== 'object') return ['cards world must be an object'];
  if (world.database) errors.push(...validateCardsDatabase(world.database));
  if (world.match) {
    if (!world.database) errors.push('match present without database');
    else errors.push(...validateCardsMatch(world.database, world.match));
  }
  if (!isInt(world.matchSeq) || world.matchSeq < 0) errors.push('matchSeq invalid');
  return errors;
}

export function validateCardsSeat(raw: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (typeof raw['playerId'] !== 'string' || (raw['playerId'] as string).length === 0) errors.push('CardsSeat.playerId must be a non-empty string');
  if (typeof raw['deckId'] !== 'string' || (raw['deckId'] as string).length === 0) errors.push('CardsSeat.deckId must be a non-empty string');
  if (typeof raw['isAi'] !== 'boolean') errors.push('CardsSeat.isAi must be boolean');
  return errors;
}

// ---- Match lifecycle -----------------------------------------------------------

export interface CardsSeatConfig { playerId: string; deckId: string }

function drawCards(db: CardsDatabase, match: CardsMatchState, playerId: string, count: number): void {
  const player = playerOf(match, playerId)!;
  for (let i = 0; i < count; i++) {
    const deck = zoneOrder(match, 'deck', playerId);
    if (deck.length === 0) {
      player.fatigue += 1;
      const dmg = db.rules.fatigueDamage * player.fatigue;
      player.heroHp -= dmg;
      pushLog(match, `${playerId} fatigue ${player.fatigue} (-${dmg})`);
      continue;
    }
    const id = deck[0]!;
    const inst = match.instances[id]!;
    if (zoneOrder(match, 'hand', playerId).length >= db.rules.maxHand) {
      // Burned: publicly discarded (the card becomes public).
      moveInstance(match, inst, 'discard');
      pushLog(match, `${playerId} burned a card (hand full)`);
    } else {
      moveInstance(match, inst, 'hand');
    }
  }
}

function beginTurn(db: CardsDatabase, match: CardsMatchState, firstTurnOfMatch: boolean): void {
  const player = playerOf(match, match.activePlayer)!;
  player.turnsTaken += 1;
  if (player.turnsTaken > 1) {
    player.resourceMax = Math.min(db.rules.resourceMax, player.resourceMax + db.rules.resourceGainPerTurn);
  }
  player.resource = player.resourceMax;
  for (const inst of instancesInZone(match, 'board', player.playerId)) inst.exhausted = false;
  if (!firstTurnOfMatch) drawCards(db, match, player.playerId, db.rules.drawPerTurn);
  pushLog(match, `turn ${match.turnNumber}: ${player.playerId}`);
}

function finishMatch(match: CardsMatchState, winner: string | null, reason: string): void {
  match.finished = true;
  match.active = false;
  match.winner = winner;
  match.phase = 'finished';
  pushLog(match, winner ? `${winner} wins (${reason})` : `draw (${reason})`);
}

/** Win/lose judgement after any settlement. Returns true if finished. */
export function checkWin(db: CardsDatabase, match: CardsMatchState): boolean {
  if (match.finished) return true;
  const [a, b] = match.players as [CardsPlayerState, CardsPlayerState];
  if (db.rules.winCondition.kind === 'score') {
    const target = db.rules.winCondition.target;
    const aWin = a.score >= target;
    const bWin = b.score >= target;
    if (aWin && bWin) { finishMatch(match, null, 'both reached score target'); return true; }
    if (aWin) { finishMatch(match, a.playerId, 'score target'); return true; }
    if (bWin) { finishMatch(match, b.playerId, 'score target'); return true; }
  }
  const aDead = a.heroHp <= 0;
  const bDead = b.heroHp <= 0;
  if (aDead && bDead) { finishMatch(match, null, 'both heroes fell'); return true; }
  if (aDead) { finishMatch(match, b.playerId, 'hero health'); return true; }
  if (bDead) { finishMatch(match, a.playerId, 'hero health'); return true; }
  return false;
}

export function startMatch(
  db: CardsDatabase, world: CardsWorldState, seats: CardsSeatConfig[], seed: number,
): CardsResult<CardsMatchState> {
  if (world.match?.active) {
    return err(CARDS_ERR.MATCH_ACTIVE, 'a match is already active; finish or concede it before starting another');
  }
  if (seats.length !== 2) return err(CARDS_ERR.SEATS_INVALID, `exactly 2 seats required, got ${seats.length}`);
  if (seats[0]!.playerId === seats[1]!.playerId) return err(CARDS_ERR.SEATS_INVALID, 'seat playerIds must differ');
  for (const s of seats) {
    if (!deckDef(db, s.deckId)) return err(CARDS_ERR.UNKNOWN_DEF, `unknown deck '${s.deckId}'`);
  }
  world.matchSeq += 1;
  const match: CardsMatchState = {
    active: true, finished: false, winner: null,
    seed: seed >>> 0, rngState: seed >>> 0,
    matchSeq: world.matchSeq, shuffleSeq: 0,
    players: seats.map((s) => ({
      playerId: s.playerId, heroHp: db.rules.startingHealth,
      resource: db.rules.resourceStart, resourceMax: db.rules.resourceStart,
      score: 0, fatigue: 0, turnsTaken: 0, conceded: false,
    })),
    instances: {},
    deckOrder: {}, handOrder: {}, boardOrder: {}, discardOrder: {}, exileOrder: {},
    activePlayer: seats[0]!.playerId, turnNumber: 1,
    phase: db.rules.mulligan ? 'mulligan' : 'main',
    mulliganDone: {}, playSeq: 0, settlements: [], settlementsPruned: 0, log: [],
  };
  let n = 0;
  for (const seat of seats) {
    match.deckOrder[seat.playerId] = [];
    match.handOrder[seat.playerId] = [];
    match.boardOrder[seat.playerId] = [];
    match.discardOrder[seat.playerId] = [];
    match.exileOrder[seat.playerId] = [];
    match.mulliganDone[seat.playerId] = !db.rules.mulligan;
    const deck = deckDef(db, seat.deckId)!;
    for (const entry of deck.cards) {
      for (let i = 0; i < entry.count; i++) {
        n += 1;
        const instanceId = `c${match.matchSeq}-${n}`;
        match.instances[instanceId] = {
          instanceId, defId: entry.cardId, owner: seat.playerId, zone: 'deck',
          status: 'active', token: false, damage: 0, atkMod: 0, hpMod: 0,
          exhausted: false, summonedTurn: 0,
        };
        match.deckOrder[seat.playerId]!.push(instanceId);
      }
    }
    match.shuffleSeq += 1;
    shuffleInPlace(match, match.deckOrder[seat.playerId]!);
    drawCards(db, match, seat.playerId, db.rules.startingHand);
  }
  recordSettlement(match, 'start', seats[0]!.playerId, `match ${match.matchSeq} seed ${match.seed}`);
  pushLog(match, `match ${match.matchSeq} started`);
  if (!db.rules.mulligan) beginTurn(db, match, true);
  world.match = match;
  return ok(match);
}

export function mulligan(
  db: CardsDatabase, match: CardsMatchState, playerId: string, instanceIds: string[],
): CardsResult<void> {
  if (match.finished) return err(CARDS_ERR.MATCH_FINISHED, 'match is finished');
  if (match.phase !== 'mulligan') return err(CARDS_ERR.WRONG_PHASE, 'mulligan is only allowed in the mulligan phase');
  const player = playerOf(match, playerId);
  if (!player) return err(CARDS_ERR.UNKNOWN_PLAYER, `unknown player '${playerId}'`);
  if (match.mulliganDone[playerId]) return err(CARDS_ERR.MULLIGAN_DONE, `player '${playerId}' already mulliganed`);
  const hand = zoneOrder(match, 'hand', playerId);
  for (const id of instanceIds) {
    const inst = match.instances[id];
    if (!inst) return err(CARDS_ERR.INSTANCE_NOT_FOUND, `instance '${id}' does not exist`);
    if (inst.owner !== playerId) return err(CARDS_ERR.NOT_OWNER, `instance '${id}' is not owned by '${playerId}'`);
    if (!hand.includes(id)) return err(CARDS_ERR.CARD_NOT_IN_HAND, `instance '${id}' is not in hand`);
  }
  if (new Set(instanceIds).size !== instanceIds.length) {
    return err(CARDS_ERR.ILLEGAL_TARGET, 'mulligan instance list contains duplicates');
  }
  for (const id of instanceIds) moveInstance(match, match.instances[id]!, 'deck');
  match.shuffleSeq += 1;
  shuffleInPlace(match, zoneOrder(match, 'deck', playerId));
  drawCards(db, match, playerId, instanceIds.length);
  match.mulliganDone[playerId] = true;
  recordSettlement(match, 'mulligan', playerId, `replaced ${instanceIds.length}`);
  pushLog(match, `${playerId} mulliganed ${instanceIds.length}`);
  if (match.players.every((p) => match.mulliganDone[p.playerId])) {
    match.phase = 'main';
    beginTurn(db, match, true);
  }
  return ok(undefined);
}

export function endTurn(db: CardsDatabase, match: CardsMatchState, playerId: string): CardsResult<void> {
  if (match.finished) return err(CARDS_ERR.MATCH_FINISHED, 'match is finished');
  if (match.phase !== 'main') return err(CARDS_ERR.WRONG_PHASE, 'endTurn requires the main phase');
  if (!playerOf(match, playerId)) return err(CARDS_ERR.UNKNOWN_PLAYER, `unknown player '${playerId}'`);
  if (match.activePlayer !== playerId) return err(CARDS_ERR.NOT_YOUR_TURN, `it is ${match.activePlayer}'s turn`);
  recordSettlement(match, 'turn', playerId, `end turn ${match.turnNumber}`);
  const next = opponentOf(match, playerId)!;
  match.activePlayer = next.playerId;
  if (next.playerId === match.players[0]!.playerId) {
    match.turnNumber += 1;
    if (match.turnNumber > db.rules.maxTurns) {
      const [a, b] = match.players as [CardsPlayerState, CardsPlayerState];
      const key = db.rules.winCondition.kind === 'score'
        ? (p: CardsPlayerState) => p.score
        : (p: CardsPlayerState) => p.heroHp;
      const winner = key(a) === key(b) ? null : (key(a) > key(b) ? a.playerId : b.playerId);
      finishMatch(match, winner, 'turn limit');
      return ok(undefined);
    }
  }
  beginTurn(db, match, false);
  checkWin(db, match);
  return ok(undefined);
}

export function concede(db: CardsDatabase, match: CardsMatchState, playerId: string): CardsResult<void> {
  if (match.finished) return err(CARDS_ERR.MATCH_FINISHED, 'match is finished');
  const player = playerOf(match, playerId);
  if (!player) return err(CARDS_ERR.UNKNOWN_PLAYER, `unknown player '${playerId}'`);
  player.conceded = true;
  recordSettlement(match, 'concede', playerId, 'conceded');
  finishMatch(match, opponentOf(match, playerId)!.playerId, 'concede');
  void db;
  return ok(undefined);
}

// ---- Effect settlement ---------------------------------------------------------
// Settlement runs on a clone of the match with a step counter. Any
// failure (budget, illegal target discovered mid-chain, invalid
// effect) rejects the whole play; the authoritative match is only
// replaced on success, so a failed settlement never leaves partial
// modifications (bridge #36 requirement 3).

interface SettleCtx {
  db: CardsDatabase;
  match: CardsMatchState;
  actorId: string;
  steps: number;
  /** The minion just played (for selfMinion effects), if any. */
  selfInstanceId: string | null;
  chosen: { instanceId?: string; heroId?: string } | null;
}

function spendStep(ctx: SettleCtx): CardsResult<void> {
  ctx.steps += 1;
  if (ctx.steps > MAX_EFFECT_STEPS) {
    return err(CARDS_ERR.EFFECT_BUDGET, `effect settlement exceeded ${MAX_EFFECT_STEPS} steps; play rejected without state change`);
  }
  return ok(undefined);
}

function processDeaths(ctx: SettleCtx): CardsResult<void> {
  for (const p of ctx.match.players) {
    for (const inst of [...instancesInZone(ctx.match, 'board', p.playerId)]) {
      if (minionHealth(ctx.db, inst) <= 0) {
        const s = spendStep(ctx);
        if (!s.ok) return s;
        inst.status = 'destroyed';
        // Tokens cease to exist (exile with audit record); real
        // cards go to their owner's discard.
        moveInstance(ctx.match, inst, inst.token ? 'exile' : 'discard');
        pushLog(ctx.match, `${cardDef(ctx.db, inst.defId)?.name ?? inst.defId} destroyed`);
      }
    }
  }
  return ok(undefined);
}

type TargetRef =
  | { kind: 'minion'; instanceId: string }
  | { kind: 'hero'; playerId: string }
  | { kind: 'none' };

function resolveTargets(ctx: SettleCtx, effect: CardEffectDef): CardsResult<TargetRef[]> {
  const { db, match, actorId } = ctx;
  const opp = opponentOf(match, actorId)!;
  const boardOf = (pid: string) => instancesInZone(match, 'board', pid).map((i) => ({ kind: 'minion' as const, instanceId: i.instanceId }));
  switch (effect.target) {
    case 'none': return ok([{ kind: 'none' }]);
    case 'enemyHero': return ok([{ kind: 'hero', playerId: opp.playerId }]);
    case 'ownHero': return ok([{ kind: 'hero', playerId: actorId }]);
    case 'selfMinion': {
      if (!ctx.selfInstanceId) return err(CARDS_ERR.INVALID_EFFECT, 'selfMinion effect without a played minion');
      const inst = match.instances[ctx.selfInstanceId];
      if (!inst || inst.zone !== 'board') return ok([]);
      return ok([{ kind: 'minion', instanceId: inst.instanceId }]);
    }
    case 'allEnemyMinions': return ok(boardOf(opp.playerId));
    case 'allOwnMinions': return ok(boardOf(actorId));
    case 'allMinions': return ok([...boardOf(actorId), ...boardOf(opp.playerId)]);
    case 'randomEnemyMinion': {
      const cands = boardOf(opp.playerId);
      if (cands.length === 0) return ok([]);
      return ok([cands[rngInt(match, cands.length)]!]);
    }
    case 'randomMinion': {
      const cands = [...boardOf(actorId), ...boardOf(opp.playerId)];
      if (cands.length === 0) return ok([]);
      return ok([cands[rngInt(match, cands.length)]!]);
    }
    case 'chosen': {
      if (!ctx.chosen) return err(CARDS_ERR.TARGET_REQUIRED, 'effect requires a chosen target');
      if (ctx.chosen.heroId !== undefined) {
        if (!playerOf(match, ctx.chosen.heroId)) return err(CARDS_ERR.ILLEGAL_TARGET, `unknown hero '${ctx.chosen.heroId}'`);
        return ok([{ kind: 'hero', playerId: ctx.chosen.heroId }]);
      }
      if (ctx.chosen.instanceId !== undefined) {
        const inst = match.instances[ctx.chosen.instanceId];
        if (!inst) return err(CARDS_ERR.INSTANCE_NOT_FOUND, `instance '${ctx.chosen.instanceId}' does not exist`);
        if (inst.zone !== 'board') return err(CARDS_ERR.ILLEGAL_TARGET, 'chosen target is not on the board');
        return ok([{ kind: 'minion', instanceId: inst.instanceId }]);
      }
      return err(CARDS_ERR.TARGET_REQUIRED, 'effect requires a chosen target');
    }
  }
}

function applyEffect(ctx: SettleCtx, effect: CardEffectDef): CardsResult<void> {
  const { db, match, actorId } = ctx;
  const actor = playerOf(match, actorId)!;
  const targets = resolveTargets(ctx, effect);
  if (!targets.ok) return targets;
  for (const t of targets.value) {
    const s = spendStep(ctx);
    if (!s.ok) return s;
    switch (effect.kind) {
      case 'damage': {
        if (t.kind === 'hero') playerOf(match, t.playerId)!.heroHp -= effect.amount!;
        else if (t.kind === 'minion') match.instances[t.instanceId]!.damage += effect.amount!;
        else return err(CARDS_ERR.INVALID_EFFECT, 'damage effect requires a target');
        break;
      }
      case 'heal': {
        if (t.kind === 'hero') {
          const p = playerOf(match, t.playerId)!;
          p.heroHp = Math.min(db.rules.startingHealth, p.heroHp + effect.amount!);
        } else if (t.kind === 'minion') {
          const inst = match.instances[t.instanceId]!;
          inst.damage = Math.max(0, inst.damage - effect.amount!);
        } else return err(CARDS_ERR.INVALID_EFFECT, 'heal effect requires a target');
        break;
      }
      case 'draw': {
        drawCards(db, match, actorId, effect.amount!);
        break;
      }
      case 'buff': {
        if (t.kind !== 'minion') return err(CARDS_ERR.INVALID_EFFECT, 'buff effect requires a minion target');
        const inst = match.instances[t.instanceId]!;
        inst.atkMod += effect.atk ?? 0;
        inst.hpMod += effect.hp ?? 0;
        break;
      }
      case 'destroy': {
        if (t.kind !== 'minion') return err(CARDS_ERR.INVALID_EFFECT, 'destroy effect requires a minion target');
        const inst = match.instances[t.instanceId]!;
        inst.damage = minionHealth(db, inst) + inst.damage; // lethal
        break;
      }
      case 'summon': {
        const tokenDef = cardDef(db, effect.tokenId!);
        if (!tokenDef) return err(CARDS_ERR.UNKNOWN_DEF, `unknown token '${effect.tokenId}'`);
        for (let i = 0; i < effect.amount!; i++) {
          const ss = spendStep(ctx);
          if (!ss.ok) return ss;
          if (zoneOrder(match, 'board', actorId).length >= db.rules.maxBoard) break;
          const instanceId = `c${match.matchSeq}-t${match.playSeq}-${ctx.steps}`;
          match.instances[instanceId] = {
            instanceId, defId: tokenDef.id, owner: actorId, zone: 'board',
            status: 'active', token: true, damage: 0, atkMod: 0, hpMod: 0,
            exhausted: !(tokenDef.keywords ?? []).includes('charge'),
            summonedTurn: match.turnNumber,
          };
          zoneOrder(match, 'board', actorId).push(instanceId);
        }
        break;
      }
      case 'gainScore': {
        actor.score += effect.amount!;
        break;
      }
      case 'gainResource': {
        actor.resource += effect.amount!;
        break;
      }
    }
  }
  return processDeaths(ctx);
}

/**
 * Chosen-target legality per effect kind: damage/heal accept a
 * minion or a hero; buff/destroy require a minion. Enumeration
 * and play validation share this rule so legalActions never
 * offers an action the core would reject.
 */
export function chosenTargetLegal(def: CardDef, target: PlayTarget): boolean {
  for (const e of def.effects) {
    if (e.target !== 'chosen') continue;
    if ((e.kind === 'buff' || e.kind === 'destroy') && target.instanceId === undefined) return false;
    if ((e.kind === 'damage' || e.kind === 'heal') && target.instanceId === undefined && target.heroId === undefined) return false;
  }
  return true;
}

export interface PlayTarget { instanceId?: string; heroId?: string }

export function playCard(
  db: CardsDatabase, match: CardsMatchState, playerId: string, instanceId: string, target?: PlayTarget,
): CardsResult<void> {
  if (match.finished) return err(CARDS_ERR.MATCH_FINISHED, 'match is finished');
  if (match.phase !== 'main') return err(CARDS_ERR.WRONG_PHASE, 'playCard requires the main phase');
  const player = playerOf(match, playerId);
  if (!player) return err(CARDS_ERR.UNKNOWN_PLAYER, `unknown player '${playerId}'`);
  if (match.activePlayer !== playerId) return err(CARDS_ERR.NOT_YOUR_TURN, `it is ${match.activePlayer}'s turn`);
  const inst = match.instances[instanceId];
  if (!inst) return err(CARDS_ERR.INSTANCE_NOT_FOUND, `instance '${instanceId}' does not exist`);
  if (inst.owner !== playerId) return err(CARDS_ERR.NOT_OWNER, `instance '${instanceId}' is not owned by '${playerId}'`);
  if (inst.zone !== 'hand') return err(CARDS_ERR.CARD_NOT_IN_HAND, `instance '${instanceId}' is not in hand`);
  const def = cardDef(db, inst.defId);
  if (!def) return err(CARDS_ERR.UNKNOWN_DEF, `unknown card def '${inst.defId}'`);
  if (player.resource < def.cost) {
    return err(CARDS_ERR.INSUFFICIENT_RESOURCE, `card costs ${def.cost}, player has ${player.resource}`);
  }
  if (def.kind === 'minion' && zoneOrder(match, 'board', playerId).length >= db.rules.maxBoard) {
    return err(CARDS_ERR.BOARD_FULL, 'board is full');
  }
  const needsChosen = def.effects.some((e) => e.target === 'chosen');
  if (needsChosen && !target) return err(CARDS_ERR.TARGET_REQUIRED, `card '${def.id}' requires a chosen target`);
  if (!needsChosen && target) return err(CARDS_ERR.ILLEGAL_TARGET, `card '${def.id}' takes no chosen target`);
  if (target?.instanceId !== undefined) {
    const t = match.instances[target.instanceId];
    if (!t) return err(CARDS_ERR.INSTANCE_NOT_FOUND, `target instance '${target.instanceId}' does not exist`);
    if (t.zone !== 'board') return err(CARDS_ERR.ILLEGAL_TARGET, 'chosen target is not on the board');
  }
  if (target?.heroId !== undefined && !playerOf(match, target.heroId)) {
    return err(CARDS_ERR.ILLEGAL_TARGET, `unknown hero '${target.heroId}'`);
  }
  if (target && !chosenTargetLegal(def, target)) {
    return err(CARDS_ERR.ILLEGAL_TARGET, `chosen target is not legal for card '${def.id}' effects`);
  }

  // Settle on a clone; commit only on full success.
  const work = structuredClone(match);
  const wPlayer = playerOf(work, playerId)!;
  const wInst = work.instances[instanceId]!;
  wPlayer.resource -= def.cost;
  let selfInstanceId: string | null = null;
  if (def.kind === 'minion') {
    moveInstance(work, wInst, 'board');
    wInst.summonedTurn = work.turnNumber;
    wInst.exhausted = !(def.keywords ?? []).includes('charge');
    selfInstanceId = instanceId;
  }
  const ctx: SettleCtx = {
    db, match: work, actorId: playerId, steps: 0,
    selfInstanceId, chosen: target ?? null,
  };
  for (const effect of def.effects) {
    const r = applyEffect(ctx, effect);
    if (!r.ok) return r;
    if (checkWin(db, work)) break;
  }
  if (def.kind === 'spell') {
    moveInstance(work, wInst, 'discard');
  }
  recordSettlement(work, 'play', playerId, `played ${def.id}`);
  pushLog(work, `${playerId} played ${def.name}`);
  checkWin(db, work);
  // Commit clone into the authoritative match object (identity kept
  // so callers holding the reference see the settled state).
  Object.assign(match, work);
  return ok(undefined);
}

export function attack(
  db: CardsDatabase, match: CardsMatchState, playerId: string,
  attackerInstanceId: string, target: PlayTarget,
): CardsResult<void> {
  if (match.finished) return err(CARDS_ERR.MATCH_FINISHED, 'match is finished');
  if (match.phase !== 'main') return err(CARDS_ERR.WRONG_PHASE, 'attack requires the main phase');
  const player = playerOf(match, playerId);
  if (!player) return err(CARDS_ERR.UNKNOWN_PLAYER, `unknown player '${playerId}'`);
  if (match.activePlayer !== playerId) return err(CARDS_ERR.NOT_YOUR_TURN, `it is ${match.activePlayer}'s turn`);
  const attacker = match.instances[attackerInstanceId];
  if (!attacker) return err(CARDS_ERR.INSTANCE_NOT_FOUND, `instance '${attackerInstanceId}' does not exist`);
  if (attacker.owner !== playerId) return err(CARDS_ERR.NOT_OWNER, `instance '${attackerInstanceId}' is not owned by '${playerId}'`);
  if (attacker.zone !== 'board') return err(CARDS_ERR.NOT_ON_BOARD, `instance '${attackerInstanceId}' is not on the board`);
  // Sickness is the more specific reason and is reported first.
  if (attacker.summonedTurn === match.turnNumber && !hasKeyword(db, attacker, 'charge')) {
    return err(CARDS_ERR.SUMMONING_SICKNESS, 'minion cannot attack the turn it was summoned');
  }
  if (attacker.exhausted) return err(CARDS_ERR.ATTACKER_EXHAUSTED, 'attacker already attacked this turn');
  const opp = opponentOf(match, playerId)!;
  const taunts = instancesInZone(match, 'board', opp.playerId).filter((i) => hasKeyword(db, i, 'taunt'));
  let targetInst: CardInstance | null = null;
  if (target.instanceId !== undefined) {
    targetInst = match.instances[target.instanceId] ?? null;
    if (!targetInst) return err(CARDS_ERR.INSTANCE_NOT_FOUND, `target instance '${target.instanceId}' does not exist`);
    if (targetInst.zone !== 'board' || targetInst.owner !== opp.playerId) {
      return err(CARDS_ERR.ILLEGAL_TARGET, 'attack target must be an enemy minion');
    }
    if (taunts.length > 0 && !hasKeyword(db, targetInst, 'taunt')) {
      return err(CARDS_ERR.TAUNT_BLOCKS, 'a taunt minion must be attacked first');
    }
  } else if (target.heroId !== undefined) {
    if (target.heroId !== opp.playerId) return err(CARDS_ERR.ILLEGAL_TARGET, 'attack target hero must be the opponent');
    if (taunts.length > 0) return err(CARDS_ERR.TAUNT_BLOCKS, 'a taunt minion must be attacked first');
  } else {
    return err(CARDS_ERR.TARGET_REQUIRED, 'attack requires a target');
  }

  const work = structuredClone(match);
  const wAttacker = work.instances[attackerInstanceId]!;
  const atk = minionAttack(db, wAttacker);
  wAttacker.exhausted = true;
  if (targetInst) {
    const wTarget = work.instances[targetInst.instanceId]!;
    const back = minionAttack(db, wTarget);
    wTarget.damage += atk;
    wAttacker.damage += back;
    pushLog(work, `${cardDef(db, wAttacker.defId)?.name} attacks ${cardDef(db, wTarget.defId)?.name}`);
  } else {
    playerOf(work, opp.playerId)!.heroHp -= atk;
    pushLog(work, `${cardDef(db, wAttacker.defId)?.name} attacks ${opp.playerId} hero for ${atk}`);
  }
  const ctx: SettleCtx = { db, match: work, actorId: playerId, steps: 0, selfInstanceId: null, chosen: null };
  const deaths = processDeaths(ctx);
  if (!deaths.ok) return deaths;
  recordSettlement(work, 'attack', playerId, `${attackerInstanceId} -> ${target.instanceId ?? target.heroId}`);
  checkWin(db, work);
  Object.assign(match, work);
  return ok(undefined);
}

// ---- Legal action enumeration --------------------------------------------------

export type CardsAction =
  | { kind: 'mulligan'; playerId: string; instanceIds: string[] }
  | { kind: 'play'; playerId: string; instanceId: string; target?: PlayTarget }
  | { kind: 'attack'; playerId: string; attackerInstanceId: string; target: PlayTarget }
  | { kind: 'endTurn'; playerId: string }
  | { kind: 'concede'; playerId: string };

/**
 * Enumerate every legal action for a player. This is the ONLY
 * action source the AI and UI hints use; the core re-validates on
 * submission, so enumeration bugs cannot create illegal state.
 */
export function legalActions(db: CardsDatabase, match: CardsMatchState, playerId: string): CardsAction[] {
  const actions: CardsAction[] = [];
  if (match.finished) return actions;
  const player = playerOf(match, playerId);
  if (!player) return actions;
  if (match.phase === 'mulligan') {
    if (!match.mulliganDone[playerId]) actions.push({ kind: 'mulligan', playerId, instanceIds: [] });
    return actions;
  }
  if (match.activePlayer !== playerId) return actions;
  const opp = opponentOf(match, playerId)!;
  const allBoard = [
    ...instancesInZone(match, 'board', playerId),
    ...instancesInZone(match, 'board', opp.playerId),
  ];
  for (const inst of instancesInZone(match, 'hand', playerId)) {
    const def = cardDef(db, inst.defId);
    if (!def || player.resource < def.cost) continue;
    if (def.kind === 'minion' && zoneOrder(match, 'board', playerId).length >= db.rules.maxBoard) continue;
    const needsChosen = def.effects.some((e) => e.target === 'chosen');
    if (!needsChosen) {
      actions.push({ kind: 'play', playerId, instanceId: inst.instanceId });
    } else {
      for (const t of allBoard) {
        const target = { instanceId: t.instanceId };
        if (chosenTargetLegal(def, target)) actions.push({ kind: 'play', playerId, instanceId: inst.instanceId, target });
      }
      for (const p of match.players) {
        const target = { heroId: p.playerId };
        if (chosenTargetLegal(def, target)) actions.push({ kind: 'play', playerId, instanceId: inst.instanceId, target });
      }
    }
  }
  const taunts = instancesInZone(match, 'board', opp.playerId).filter((i) => hasKeyword(db, i, 'taunt'));
  for (const inst of instancesInZone(match, 'board', playerId)) {
    if (inst.exhausted) continue;
    if (inst.summonedTurn === match.turnNumber && !hasKeyword(db, inst, 'charge')) continue;
    const targets = taunts.length > 0 ? taunts : instancesInZone(match, 'board', opp.playerId);
    for (const t of targets) {
      actions.push({ kind: 'attack', playerId, attackerInstanceId: inst.instanceId, target: { instanceId: t.instanceId } });
    }
    if (taunts.length === 0) {
      actions.push({ kind: 'attack', playerId, attackerInstanceId: inst.instanceId, target: { heroId: opp.playerId } });
    }
  }
  actions.push({ kind: 'endTurn', playerId });
  return actions;
}

export function applyAction(db: CardsDatabase, match: CardsMatchState, action: CardsAction): CardsResult<void> {
  switch (action.kind) {
    case 'mulligan': return mulligan(db, match, action.playerId, action.instanceIds);
    case 'play': return playCard(db, match, action.playerId, action.instanceId, action.target);
    case 'attack': return attack(db, match, action.playerId, action.attackerInstanceId, action.target);
    case 'endTurn': return endTurn(db, match, action.playerId);
    case 'concede': return concede(db, match, action.playerId);
  }
}

// ---- Visibility projections ------------------------------------------------------

export type CardsViewer =
  | { kind: 'player'; playerId: string }
  | { kind: 'spectator' }
  | { kind: 'admin' };

export interface ProjectedMinion {
  instanceId: string;
  defId: string;
  name: string;
  attack: number;
  health: number;
  maxHealth: number;
  exhausted: boolean;
  /** Core-computed: may legally attack right now (not exhausted,
   *  not summoning-sick). Lets projection-only consumers (AI, UI)
   *  enumerate attacks without seeing authoritative state. */
  canAttack: boolean;
  keywords: CardKeyword[];
  token: boolean;
}

export interface ProjectedHandCard {
  instanceId: string;
  defId: string;
  name: string;
  kind: CardKind;
  cost: number;
  attack: number | null;
  health: number | null;
  text: string;
  playable: boolean;
}

export interface ProjectedPlayer {
  playerId: string;
  heroHp: number;
  resource: number;
  resourceMax: number;
  score: number;
  fatigue: number;
  deckCount: number;
  handCount: number;
  /** Full hand only when the viewer owns it (or admin). */
  hand: ProjectedHandCard[] | null;
  board: ProjectedMinion[];
  /** Public: defIds of discarded cards. */
  discard: string[];
  exileCount: number;
}

export interface CardsProjection {
  viewer: CardsViewer;
  finished: boolean;
  winner: string | null;
  phase: CardsMatchState['phase'];
  activePlayer: string;
  turnNumber: number;
  players: ProjectedPlayer[];
  log: string[];
  /** Present only for admin viewers (authority-side debugging). */
  rngState?: number;
  seed?: number;
}

function projectMinion(db: CardsDatabase, match: CardsMatchState, inst: CardInstance): ProjectedMinion {
  const def = cardDef(db, inst.defId)!;
  const canAttack = match.phase === 'main' && !match.finished
    && match.activePlayer === inst.owner
    && !inst.exhausted
    && !(inst.summonedTurn === match.turnNumber && !hasKeyword(db, inst, 'charge'));
  return {
    instanceId: inst.instanceId, defId: inst.defId, name: def.name,
    attack: minionAttack(db, inst), health: minionHealth(db, inst),
    maxHealth: (def.health ?? 0) + inst.hpMod,
    exhausted: inst.exhausted, canAttack, keywords: [...(def.keywords ?? [])], token: inst.token,
  };
}

/**
 * The only client-bound view of a match. Private zones (hands,
 * decks) expose counts unless the viewer owns the hand; seed and
 * RNG state appear only for admin viewers. The AI consumes the
 * player projection for its own seat — it never receives the
 * match (bridge #36 requirement 1/5).
 */
export function projectForViewer(db: CardsDatabase, match: CardsMatchState, viewer: CardsViewer): CardsProjection {
  const players: ProjectedPlayer[] = match.players.map((p) => {
    const seesHand = viewer.kind === 'admin' || (viewer.kind === 'player' && viewer.playerId === p.playerId);
    return {
      playerId: p.playerId,
      heroHp: p.heroHp, resource: p.resource, resourceMax: p.resourceMax,
      score: p.score, fatigue: p.fatigue,
      deckCount: zoneOrder(match, 'deck', p.playerId).length,
      handCount: zoneOrder(match, 'hand', p.playerId).length,
      hand: seesHand
        ? instancesInZone(match, 'hand', p.playerId).map((inst) => {
          const def = cardDef(db, inst.defId)!;
          return {
            instanceId: inst.instanceId, defId: inst.defId, name: def.name,
            kind: def.kind, cost: def.cost,
            attack: def.attack ?? null, health: def.health ?? null,
            text: def.text,
            playable: match.phase === 'main' && match.activePlayer === p.playerId
              && p.resource >= def.cost
              && (def.kind !== 'minion' || zoneOrder(match, 'board', p.playerId).length < db.rules.maxBoard),
          };
        })
        : null,
      board: instancesInZone(match, 'board', p.playerId).map((i) => projectMinion(db, match, i)),
      discard: instancesInZone(match, 'discard', p.playerId).map((i) => i.defId),
      exileCount: zoneOrder(match, 'exile', p.playerId).length,
    };
  });
  const proj: CardsProjection = {
    viewer, finished: match.finished, winner: match.winner,
    phase: match.phase, activePlayer: match.activePlayer,
    turnNumber: match.turnNumber, players, log: [...match.log],
  };
  if (viewer.kind === 'admin') {
    proj.rngState = match.rngState;
    proj.seed = match.seed;
  }
  return proj;
}

// ---- Hashing & replay --------------------------------------------------------------

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

export function matchHash(match: CardsMatchState): string {
  return sha256Hex(canonical(match));
}

export interface ReplayOutcome {
  ok: boolean;
  hash: string;
  failedAt: number;
  code?: string;
  message?: string;
}

/**
 * Replay a recorded action list from a fresh match. Deterministic
 * rules + seeded RNG make the final hash reproducible; any
 * divergence is a hard failure (HF-03/HF-05).
 */
export function replayMatch(
  db: CardsDatabase, seats: CardsSeatConfig[], seed: number, actions: CardsAction[],
): ReplayOutcome {
  const world = emptyCardsWorld();
  world.database = db;
  const started = startMatch(db, world, seats, seed);
  if (!started.ok) return { ok: false, hash: '', failedAt: -1, code: started.code, message: started.message };
  const match = started.value;
  for (let i = 0; i < actions.length; i++) {
    const r = applyAction(db, match, actions[i]!);
    if (!r.ok) return { ok: false, hash: matchHash(match), failedAt: i, code: r.code, message: r.message };
  }
  return { ok: true, hash: matchHash(match), failedAt: -1 };
}
