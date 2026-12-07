// G1 RPG framework core (2.3.0): serializable RPG definitions, the
// item-instance registry (single ownership authority), pure
// transactional operations, and validation. Zero DOM/Three deps.
//
// Authority model (bridge #34):
// - Every item instance has ONE registry record with ONE location
//   (inventory / equipment / storage / shop / ground). Ownership
//   changes only through create/transfer/terminate/merge/split
//   below — equip is a location change, never a copy. Consumed,
//   sold, merged-away and destroyed instances keep terminal records
//   (status + reason + ledger seq); nothing vanishes silently.
// - Derived stats have exactly one formula source (deriveStats):
//   class base + growth*(level-1) -> +equipment flat -> +equipment
//   pct -> +status pct -> clamp. Final stats are never stored, so
//   equipment bonuses can never double-apply.
// - Every economy operation is one M0 command (commands.ts rpg.*):
//   preconditions are validated before the WAL append, the WAL
//   record carries the commandId (transaction id), idempotency is
//   the executor's terminal dedup, and the in-state ledger gives
//   each settlement a deterministic sequence id. Crash windows
//   (before WAL / after WAL before apply / after apply before ACK)
//   converge to exactly one settlement via WAL recovery.
// - Quest rewards and battle settlements are single commands with
//   terminal state guards (turnedIn / settled), so a crash between
//   "boss died" and "rewards persisted" recovers to exactly one
//   settlement. Battle logic is turn-atomic: every persisted battle
//   state is a logic boundary; presentation never decides outcomes.
// - NPC/enemy AI (in @aether/rpg) only proposes intents; every
//   authoritative change is an rpg.* command validated here.

export interface RpgStats {
  maxHp: number;
  maxMp: number;
  atk: number;
  def: number;
  mag: number;
  spd: number;
  luk: number;
}

export const RPG_STAT_KEYS: (keyof RpgStats)[] = ['maxHp', 'maxMp', 'atk', 'def', 'mag', 'spd', 'luk'];

export interface StatMods {
  flat?: Partial<RpgStats>;
  /** Integer percents, e.g. 10 = +10%. */
  pct?: Partial<RpgStats>;
}

export interface RpgClassDef {
  id: string;
  name: string;
  base: RpgStats;
  /** Per-level growth added for each level above 1. */
  growth: RpgStats;
  /** XP needed for level 1 -> 2. */
  xpBase: number;
  /** Each next level needs floor(prev * (100 + xpGrowthPct) / 100). */
  xpGrowthPct: number;
  maxLevel: number;
  skillPointsPerLevel: number;
}

export type ItemKind = 'consumable' | 'equipment' | 'material' | 'key';
export type EquipSlot = 'weapon' | 'armor' | 'accessory';
export const EQUIP_SLOTS: EquipSlot[] = ['weapon', 'armor', 'accessory'];

export type StatusKind = 'poison' | 'regen' | 'atkUp' | 'defUp' | 'atkDown' | 'defDown';
export const STATUS_KINDS: StatusKind[] = ['poison', 'regen', 'atkUp', 'defUp', 'atkDown', 'defDown'];

export interface RpgStatusEffect {
  kind: StatusKind;
  turnsLeft: number;
  /** poison/regen: flat HP per round. atk/def up/down: percent. */
  power: number;
}

export interface RpgItemEffect {
  kind: 'healHp' | 'healMp' | 'cureStatus';
  amount?: number;
  statusKind?: StatusKind;
}

export interface RpgItemDef {
  id: string;
  name: string;
  kind: ItemKind;
  stackable: boolean;
  maxStack: number;
  slot?: EquipSlot;
  mods?: StatMods;
  effects?: RpgItemEffect[];
  price: number;
  sellable: boolean;
}

export interface RpgSkillDef {
  id: string;
  name: string;
  mpCost: number;
  kind: 'damage' | 'heal' | 'status';
  /** Percent scaling of the chosen stat (100 = 1.0x). */
  power: number;
  stat: 'atk' | 'mag';
  target: 'enemy' | 'ally' | 'self' | 'allEnemies' | 'allAllies';
  status?: { kind: StatusKind; turns: number; power: number; chancePct: number };
  unlockLevel: number;
  prereqSkillId?: string;
  pointCost: number;
}

export interface RpgEnemyDef {
  id: string;
  name: string;
  level: number;
  stats: RpgStats;
  xpReward: number;
  goldReward: number;
  drops: { itemId: string; chancePct: number; count: number }[];
  ai: 'aggressive' | 'cautious' | 'support';
  skills: string[];
}

export type QuestObjectiveKind = 'kill' | 'collect' | 'talk' | 'reach';

export interface RpgQuestDef {
  id: string;
  title: string;
  objectives: { kind: QuestObjectiveKind; targetId: string; count: number }[];
  rewards: { xp: number; gold: number; items: { itemId: string; count: number }[] };
  prereqQuestId?: string;
  /** Consume collect-objective items on turn-in (inventory first, then storage; never equipped). */
  consumeOnTurnIn?: boolean;
}

export interface RpgShopDef {
  id: string;
  name: string;
  stock: { itemId: string; price?: number; stock: number | null }[];
  sellRatePct: number;
}

export type DialogueCondition =
  | { kind: 'questStatus'; questId: string; status: QuestStatus }
  | { kind: 'hasItem'; itemId: string; count: number }
  | { kind: 'flag'; flag: string; value: boolean }
  | { kind: 'levelAtLeast'; level: number }
  | { kind: 'goldAtLeast'; gold: number };

export type DialogueEffect =
  | { kind: 'acceptQuest'; questId: string }
  | { kind: 'turnInQuest'; questId: string }
  | { kind: 'questProgress'; progressKind: 'kill' | 'talk' | 'reach'; targetId: string; amount: number }
  | { kind: 'giveItem'; itemId: string; count: number }
  | { kind: 'takeItem'; itemId: string; count: number }
  | { kind: 'giveGold'; amount: number }
  | { kind: 'setFlag'; flag: string; value: boolean }
  | { kind: 'openShop'; shopId: string }
  | { kind: 'rest'; cost: number }
  | { kind: 'startBattle'; enemyDefIds: string[]; encounterId: string; fleeAllowed?: boolean };

export interface RpgDialogueNode {
  id: string;
  speaker: string;
  text: string;
  textKey?: string;
  next?: string;
  choices?: { text: string; textKey?: string; next: string; condition?: DialogueCondition; effects?: DialogueEffect[] }[];
  effects?: DialogueEffect[];
}

export interface RpgDialogueDef {
  id: string;
  startNode: string;
  nodes: RpgDialogueNode[];
}

export type InstanceLocation =
  | { kind: 'inventory'; actorId: string }
  | { kind: 'equipment'; actorId: string; slot: EquipSlot }
  | { kind: 'storage'; actorId: string }
  | { kind: 'shop'; shopId: string }
  | { kind: 'ground'; sceneId: string; dropId: string; x: number; y: number };

export type InstanceStatus = 'active' | 'consumed' | 'sold' | 'destroyed' | 'merged';

export interface ItemInstance {
  instanceId: string;
  defId: string;
  count: number;
  status: InstanceStatus;
  location: InstanceLocation;
  /** Creation source: 'seed' | 'shop:<id>' | 'quest:<id>' | 'drop:<encounterId>' | 'dialogue' | 'split' | 'author' ... */
  origin: string;
  parentInstanceId?: string;
  terminal?: { reason: string; ledgerSeq: number };
}

export interface LedgerEntry {
  seq: number;
  op: string;
  actorId?: string;
  instanceId?: string;
  defId?: string;
  count?: number;
  from?: string;
  to?: string;
  goldDelta?: number;
  detail?: string;
}

export interface RpgDatabase {
  classes: RpgClassDef[];
  items: RpgItemDef[];
  skills: RpgSkillDef[];
  enemies: RpgEnemyDef[];
  quests: RpgQuestDef[];
  shops: RpgShopDef[];
  dialogues: RpgDialogueDef[];
  /** Instances materialized when the database is set (ground drops, starting gear). */
  initialInstances?: { defId: string; count: number; location: InstanceLocation }[];
}

export interface RpgWorldState {
  enabled: boolean;
  database: RpgDatabase | null;
  instances: Record<string, ItemInstance>;
  shopStock: Record<string, Record<string, number | null>>;
  nextInstanceSeq: number;
  ledgerSeq: number;
  ledger: LedgerEntry[];
  ledgerPruned: number;
  /** Gold percent lost on battle defeat (0..100). */
  defeatGoldLossPct: number;
}

export type QuestStatus = 'notAccepted' | 'active' | 'readyToTurnIn' | 'turnedIn';

export interface RpgQuestState {
  status: QuestStatus;
  progress: number[];
  rewardTxId?: string;
}

export interface RpgActorData {
  classId: string;
  level: number;
  xp: number;
  hp: number;
  mp: number;
  gold: number;
  capacity: number;
  storageCapacity: number;
  skillPoints: number;
  learnedSkills: string[];
  quests: Record<string, RpgQuestState>;
  flags: Record<string, boolean>;
  statusEffects: RpgStatusEffect[];
  battleSeq: number;
}

export interface Combatant {
  cid: string;
  side: 'party' | 'enemy';
  entityId?: string;
  defId?: string;
  name: string;
  level: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  /** Derived stats snapshot at battle start (equipment cannot change mid-battle). */
  stats: RpgStats;
  statusEffects: RpgStatusEffect[];
  alive: boolean;
  defending: boolean;
  skills: string[];
}

export type BattlePhase = 'idle' | 'active' | 'victory' | 'defeat' | 'fled';

export interface RpgBattleData {
  active: boolean;
  encounterId: string;
  seed: number;
  rngState: number;
  round: number;
  turnIndex: number;
  turnOrder: string[];
  combatants: Combatant[];
  phase: BattlePhase;
  settled: boolean;
  settleTxId?: string;
  kills: string[];
  enemyEntityIds: string[];
  fleeAllowed: boolean;
  log: string[];
}

export type BattleAction =
  | { kind: 'attack'; actorCid: string; targetCid: string }
  | { kind: 'skill'; actorCid: string; skillId: string; targetCid?: string }
  | { kind: 'item'; actorCid: string; instanceId: string; targetCid?: string }
  | { kind: 'defend'; actorCid: string }
  | { kind: 'flee'; actorCid: string };

// ---- result / error plumbing ----------------------------------------------

export type RpgResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

export function rpgOk<T>(value: T): RpgResult<T> { return { ok: true, value }; }
export function rpgErr<T>(code: string, message: string): RpgResult<T> { return { ok: false, code, message }; }

export const RPG_ERR = {
  UNKNOWN_DEF: 'RPG_UNKNOWN_DEF',
  INVALID_AMOUNT: 'RPG_INVALID_AMOUNT',
  INSUFFICIENT_GOLD: 'RPG_INSUFFICIENT_GOLD',
  INSUFFICIENT_MP: 'RPG_INSUFFICIENT_MP',
  INVENTORY_FULL: 'RPG_INVENTORY_FULL',
  STORAGE_FULL: 'RPG_STORAGE_FULL',
  INSTANCE_NOT_FOUND: 'RPG_INSTANCE_NOT_FOUND',
  INSTANCE_NOT_ACTIVE: 'RPG_INSTANCE_NOT_ACTIVE',
  INSTANCE_NOT_OWNED: 'RPG_INSTANCE_NOT_OWNED',
  INSTANCE_WRONG_LOCATION: 'RPG_INSTANCE_WRONG_LOCATION',
  NOT_EQUIPPABLE: 'RPG_NOT_EQUIPPABLE',
  SLOT_MISMATCH: 'RPG_SLOT_MISMATCH',
  NOT_CONSUMABLE: 'RPG_NOT_CONSUMABLE',
  NOT_SELLABLE: 'RPG_NOT_SELLABLE',
  OUT_OF_STOCK: 'RPG_OUT_OF_STOCK',
  INSUFFICIENT_ITEMS: 'RPG_INSUFFICIENT_ITEMS',
  SKILL_NOT_LEARNED: 'RPG_SKILL_NOT_LEARNED',
  SKILL_PREREQ: 'RPG_SKILL_PREREQ',
  SKILL_LEVEL: 'RPG_SKILL_LEVEL',
  SKILL_POINTS: 'RPG_SKILL_POINTS',
  QUEST_UNKNOWN: 'RPG_QUEST_UNKNOWN',
  QUEST_PREREQ: 'RPG_QUEST_PREREQ',
  QUEST_ALREADY_ACCEPTED: 'RPG_QUEST_ALREADY_ACCEPTED',
  QUEST_NOT_ACTIVE: 'RPG_QUEST_NOT_ACTIVE',
  QUEST_NOT_READY: 'RPG_QUEST_NOT_READY',
  QUEST_ALREADY_TURNED_IN: 'RPG_QUEST_ALREADY_TURNED_IN',
  QUEST_REWARD_NO_CAPACITY: 'RPG_QUEST_REWARD_NO_CAPACITY',
  BATTLE_NOT_ACTIVE: 'RPG_BATTLE_NOT_ACTIVE',
  BATTLE_ALREADY_ACTIVE: 'RPG_BATTLE_ALREADY_ACTIVE',
  BATTLE_OUT_OF_TURN: 'RPG_BATTLE_OUT_OF_TURN',
  BATTLE_NOT_SETTLEABLE: 'RPG_BATTLE_NOT_SETTLEABLE',
  BATTLE_ALREADY_SETTLED: 'RPG_BATTLE_ALREADY_SETTLED',
  BATTLE_FLEE_FORBIDDEN: 'RPG_BATTLE_FLEE_FORBIDDEN',
  BATTLE_INVALID_TARGET: 'RPG_BATTLE_INVALID_TARGET',
  ACTOR_DEAD: 'RPG_ACTOR_DEAD',
  EQUIP_DURING_BATTLE: 'RPG_EQUIP_DURING_BATTLE',
} as const;

// ---- deterministic RNG (mulberry32) ----------------------------------------

export function rngNext(state: number): { value: number; state: number } {
  const s = (state + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { value: ((t ^ (t >>> 14)) >>> 0) / 4294967296, state: s };
}

/** Inclusive integer roll. */
export function rngInt(state: number, min: number, max: number): { value: number; state: number } {
  const r = rngNext(state);
  return { value: min + Math.floor(r.value * (max - min + 1)), state: r.state };
}

/** Percent roll 0..99; success when value < chancePct. */
export function rngPct(state: number): { value: number; state: number } {
  return rngInt(state, 0, 99);
}

// ---- definition lookups ------------------------------------------------------

export function classDef(db: RpgDatabase, id: string): RpgClassDef | undefined {
  return db.classes.find((c) => c.id === id);
}
export function itemDef(db: RpgDatabase, id: string): RpgItemDef | undefined {
  return db.items.find((i) => i.id === id);
}
export function skillDef(db: RpgDatabase, id: string): RpgSkillDef | undefined {
  return db.skills.find((s) => s.id === id);
}
export function enemyDef(db: RpgDatabase, id: string): RpgEnemyDef | undefined {
  return db.enemies.find((e) => e.id === id);
}
export function questDef(db: RpgDatabase, id: string): RpgQuestDef | undefined {
  return db.quests.find((q) => q.id === id);
}
export function shopDef(db: RpgDatabase, id: string): RpgShopDef | undefined {
  return db.shops.find((s) => s.id === id);
}
export function dialogueDef(db: RpgDatabase, id: string): RpgDialogueDef | undefined {
  return db.dialogues.find((d) => d.id === id);
}

// ---- stats: the single derivation source -------------------------------------

/** XP required to advance from `level` to `level + 1`. */
export function xpNeedForLevel(cls: RpgClassDef, level: number): number {
  let need = cls.xpBase;
  for (let l = 1; l < level; l++) need = Math.floor((need * (100 + cls.xpGrowthPct)) / 100);
  return need;
}

function clampStat(key: keyof RpgStats, v: number): number {
  if (key === 'maxHp' || key === 'maxMp') return Math.max(1, Math.min(99999, Math.floor(v)));
  return Math.max(0, Math.min(9999, Math.floor(v)));
}

/**
 * The one stat formula. Order (binding):
 *   base(class, level) -> +equipment flat -> +equipment pct
 *   -> +status pct -> clamp.
 * Equipment mods come from registry instances located in the
 * actor's equipment slots; status pcts come from atkUp/atkDown/
 * defUp/defDown effects (power = percent). Nothing here reads or
 * writes stored final stats — there are none.
 */
export function deriveStats(
  db: RpgDatabase,
  world: RpgWorldState,
  actorId: string,
  actor: RpgActorData,
  statusEffects: RpgStatusEffect[] = actor.statusEffects,
): RpgStats {
  const cls = classDef(db, actor.classId);
  if (!cls) throw new Error(`unknown class '${actor.classId}'`);
  const out = {} as RpgStats;
  const equipFlat: Partial<RpgStats> = {};
  const equipPct: Partial<RpgStats> = {};
  for (const inst of Object.values(world.instances)) {
    if (inst.status !== 'active') continue;
    if (inst.location.kind !== 'equipment' || inst.location.actorId !== actorId) continue;
    const def = itemDef(db, inst.defId);
    if (!def?.mods) continue;
    for (const k of RPG_STAT_KEYS) {
      if (def.mods.flat?.[k]) equipFlat[k] = (equipFlat[k] ?? 0) + def.mods.flat[k]!;
      if (def.mods.pct?.[k]) equipPct[k] = (equipPct[k] ?? 0) + def.mods.pct[k]!;
    }
  }
  const statusPct: Partial<RpgStats> = {};
  for (const fx of statusEffects) {
    if (fx.kind === 'atkUp') statusPct.atk = (statusPct.atk ?? 0) + fx.power;
    else if (fx.kind === 'atkDown') statusPct.atk = (statusPct.atk ?? 0) - fx.power;
    else if (fx.kind === 'defUp') statusPct.def = (statusPct.def ?? 0) + fx.power;
    else if (fx.kind === 'defDown') statusPct.def = (statusPct.def ?? 0) - fx.power;
  }
  for (const k of RPG_STAT_KEYS) {
    let v = cls.base[k] + cls.growth[k] * (actor.level - 1);
    v += equipFlat[k] ?? 0;
    v = Math.floor((v * (100 + (equipPct[k] ?? 0))) / 100);
    v = Math.floor((v * (100 + (statusPct[k] ?? 0))) / 100);
    out[k] = clampStat(k, v);
  }
  return out;
}

/** Clamp current hp/mp into [0, derived max] after any stat-affecting change. */
export function clampVitals(stats: RpgStats, actor: RpgActorData): void {
  actor.hp = Math.max(0, Math.min(stats.maxHp, Math.floor(actor.hp)));
  actor.mp = Math.max(0, Math.min(stats.maxMp, Math.floor(actor.mp)));
}

export interface GainXpResult { levelsGained: number; skillPointsGained: number }

/**
 * Grant XP with atomic level-ups. On level-up, current hp/mp rise
 * by the derived-max increase (not a full heal). Pure: mutates the
 * passed actor clone; callers pass a draft.
 */
export function gainXp(db: RpgDatabase, world: RpgWorldState, actorId: string, actor: RpgActorData, amount: number): RpgResult<GainXpResult> {
  if (!Number.isInteger(amount) || amount < 0) return rpgErr(RPG_ERR.INVALID_AMOUNT, `xp amount must be a non-negative integer, got ${amount}`);
  const cls = classDef(db, actor.classId);
  if (!cls) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown class '${actor.classId}'`);
  const before = deriveStats(db, world, actorId, actor);
  actor.xp += amount;
  let levels = 0;
  while (actor.level < cls.maxLevel) {
    const need = xpNeedForLevel(cls, actor.level);
    if (actor.xp < need) break;
    actor.xp -= need;
    actor.level++;
    levels++;
  }
  if (actor.level >= cls.maxLevel) actor.xp = Math.min(actor.xp, xpNeedForLevel(cls, cls.maxLevel));
  const sp = levels * cls.skillPointsPerLevel;
  actor.skillPoints += sp;
  if (levels > 0) {
    const after = deriveStats(db, world, actorId, actor);
    actor.hp += Math.max(0, after.maxHp - before.maxHp);
    actor.mp += Math.max(0, after.maxMp - before.maxMp);
    clampVitals(after, actor);
  }
  return rpgOk({ levelsGained: levels, skillPointsGained: sp });
}

/**
 * Adjust gold by a signed delta (dialogue rewards, scripted
 * grants/fines). Rejects if the result would go negative — gold
 * never goes below zero through any path.
 */
export function adjustGold(world: RpgWorldState, actorId: string, actor: RpgActorData, delta: number, detail: string): RpgResult<{ gold: number }> {
  if (!Number.isInteger(delta)) return rpgErr(RPG_ERR.INVALID_AMOUNT, `gold delta must be an integer, got ${delta}`);
  if (actor.gold + delta < 0) {
    return rpgErr(RPG_ERR.INSUFFICIENT_GOLD, `gold delta ${delta} would take balance ${actor.gold} below zero`);
  }
  actor.gold += delta;
  appendLedger(world, { op: 'gold-adjust', actorId, goldDelta: delta, detail });
  return rpgOk({ gold: actor.gold });
}

// ---- ledger ------------------------------------------------------------------

export const LEDGER_CAP = 1000;

export function appendLedger(world: RpgWorldState, entry: Omit<LedgerEntry, 'seq'>): number {
  const seq = ++world.ledgerSeq;
  world.ledger.push({ ...entry, seq });
  if (world.ledger.length > LEDGER_CAP) {
    const drop = world.ledger.length - LEDGER_CAP;
    world.ledger.splice(0, drop);
    world.ledgerPruned += drop;
  }
  return seq;
}

// ---- item-instance registry: the single ownership path ------------------------

export function emptyRpgWorld(): RpgWorldState {
  return {
    enabled: false, database: null, instances: {}, shopStock: {},
    nextInstanceSeq: 1, ledgerSeq: 0, ledger: [], ledgerPruned: 0, defeatGoldLossPct: 10,
  };
}

export function locationLabel(loc: InstanceLocation): string {
  switch (loc.kind) {
    case 'inventory': return `inventory:${loc.actorId}`;
    case 'equipment': return `equipment:${loc.actorId}:${loc.slot}`;
    case 'storage': return `storage:${loc.actorId}`;
    case 'shop': return `shop:${loc.shopId}`;
    case 'ground': return `ground:${loc.sceneId}:${loc.dropId}`;
  }
}

/** Create a new active instance. The only way instances come into existence. */
export function createInstance(
  world: RpgWorldState, defId: string, count: number, location: InstanceLocation, origin: string,
  parentInstanceId?: string,
): ItemInstance {
  const instanceId = `itm-${world.nextInstanceSeq++}`;
  const inst: ItemInstance = {
    instanceId, defId, count, status: 'active', location: structuredClone(location), origin,
    ...(parentInstanceId ? { parentInstanceId } : {}),
  };
  world.instances[instanceId] = inst;
  appendLedger(world, {
    op: 'create', instanceId, defId, count, to: locationLabel(location),
    ...(location.kind === 'inventory' || location.kind === 'equipment' || location.kind === 'storage' ? { actorId: location.actorId } : {}),
    detail: origin,
  });
  return inst;
}

/** Move an active instance to a new location (equip/unequip/store/pickup/drop all funnel here). */
export function transferInstance(world: RpgWorldState, instanceId: string, to: InstanceLocation, op: string): RpgResult<ItemInstance> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status} (terminal)`);
  const from = locationLabel(inst.location);
  inst.location = structuredClone(to);
  appendLedger(world, {
    op, instanceId, defId: inst.defId, count: inst.count, from, to: locationLabel(to),
    ...(to.kind === 'inventory' || to.kind === 'equipment' || to.kind === 'storage' ? { actorId: to.actorId } : {}),
  });
  return rpgOk(inst);
}

/** End an instance's life with an auditable terminal record. Count must already be 0 for consumed/merged. */
export function terminateInstance(world: RpgWorldState, instanceId: string, status: Exclude<InstanceStatus, 'active'>, reason: string): RpgResult<ItemInstance> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is already ${inst.status}`);
  const from = locationLabel(inst.location);
  const count = inst.count;
  inst.status = status;
  inst.count = 0;
  const seq = appendLedger(world, {
    op: `terminate:${status}`, instanceId, defId: inst.defId, count, from, detail: reason,
    ...(inst.location.kind === 'inventory' || inst.location.kind === 'equipment' || inst.location.kind === 'storage' ? { actorId: inst.location.actorId } : {}),
  });
  inst.terminal = { reason, ledgerSeq: seq };
  return rpgOk(inst);
}

// ---- derived inventory views (never stored) -----------------------------------

export function activeInstances(world: RpgWorldState): ItemInstance[] {
  return Object.values(world.instances).filter((i) => i.status === 'active');
}

export function instancesAt(world: RpgWorldState, pred: (loc: InstanceLocation) => boolean): ItemInstance[] {
  return activeInstances(world)
    .filter((i) => pred(i.location))
    .sort((a, b) => a.instanceId.localeCompare(b.instanceId, undefined, { numeric: true }));
}

export function inventoryInstances(world: RpgWorldState, actorId: string): ItemInstance[] {
  return instancesAt(world, (l) => l.kind === 'inventory' && l.actorId === actorId);
}

export function storageInstances(world: RpgWorldState, actorId: string): ItemInstance[] {
  return instancesAt(world, (l) => l.kind === 'storage' && l.actorId === actorId);
}

export function equipmentOf(world: RpgWorldState, actorId: string): Record<EquipSlot, ItemInstance | null> {
  const out: Record<EquipSlot, ItemInstance | null> = { weapon: null, armor: null, accessory: null };
  for (const inst of activeInstances(world)) {
    if (inst.location.kind === 'equipment' && inst.location.actorId === actorId) {
      out[inst.location.slot] = inst;
    }
  }
  return out;
}

export function groundInstances(world: RpgWorldState, sceneId: string): ItemInstance[] {
  return instancesAt(world, (l) => l.kind === 'ground' && l.sceneId === sceneId);
}

/** Owned count across inventory + storage + equipment (collect-quest semantics). */
export function ownedCount(world: RpgWorldState, actorId: string, defId: string): number {
  let n = 0;
  for (const inst of activeInstances(world)) {
    if (inst.defId !== defId) continue;
    const l = inst.location;
    if ((l.kind === 'inventory' || l.kind === 'storage' || l.kind === 'equipment') && l.actorId === actorId) n += inst.count;
  }
  return n;
}

export function inventoryCount(world: RpgWorldState, actorId: string, defId: string): number {
  return inventoryInstances(world, actorId).filter((i) => i.defId === defId).reduce((s, i) => s + i.count, 0);
}

/** Slots used = number of inventory instances (a stack is one slot). */
export function inventorySlotsUsed(world: RpgWorldState, actorId: string): number {
  return inventoryInstances(world, actorId).length;
}

/**
 * Plan adding `count` of a def to an actor's inventory: merge into
 * existing stacks first (stackable), then new instances. Returns
 * the number of NEW slots required, or an error when capacity
 * would be exceeded. Pure planning — no mutation.
 */
export function planAddToInventory(
  db: RpgDatabase, world: RpgWorldState, actor: RpgActorData, actorId: string, defId: string, count: number,
): RpgResult<{ merges: { instanceId: string; add: number }[]; newInstances: number[] }> {
  const def = itemDef(db, defId);
  if (!def) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown item '${defId}'`);
  if (!Number.isInteger(count) || count <= 0) return rpgErr(RPG_ERR.INVALID_AMOUNT, `count must be a positive integer, got ${count}`);
  const merges: { instanceId: string; add: number }[] = [];
  const newInstances: number[] = [];
  let remaining = count;
  if (def.stackable) {
    for (const inst of inventoryInstances(world, actorId)) {
      if (remaining <= 0) break;
      if (inst.defId !== defId) continue;
      const room = def.maxStack - inst.count;
      if (room <= 0) continue;
      const add = Math.min(room, remaining);
      merges.push({ instanceId: inst.instanceId, add });
      remaining -= add;
    }
    while (remaining > 0) {
      const take = Math.min(def.maxStack, remaining);
      newInstances.push(take);
      remaining -= take;
    }
  } else {
    for (let i = 0; i < count; i++) newInstances.push(1);
  }
  const slotsAfter = inventorySlotsUsed(world, actorId) + newInstances.length;
  if (slotsAfter > actor.capacity) {
    return rpgErr(RPG_ERR.INVENTORY_FULL,
      `inventory full: adding ${count}x '${defId}' needs ${newInstances.length} new slot(s), capacity ${actor.capacity}, used ${inventorySlotsUsed(world, actorId)}`);
  }
  return rpgOk({ merges, newInstances });
}

/** Apply a successful plan (merges + creations), ledger-recorded. */
export function applyAddToInventory(
  world: RpgWorldState, actorId: string, defId: string,
  plan: { merges: { instanceId: string; add: number }[]; newInstances: number[] }, origin: string,
): string[] {
  const touched: string[] = [];
  for (const m of plan.merges) {
    const inst = world.instances[m.instanceId]!;
    inst.count += m.add;
    appendLedger(world, { op: 'merge-add', actorId, instanceId: m.instanceId, defId, count: m.add, to: locationLabel(inst.location), detail: origin });
    touched.push(m.instanceId);
  }
  for (const c of plan.newInstances) {
    const inst = createInstance(world, defId, c, { kind: 'inventory', actorId }, origin);
    touched.push(inst.instanceId);
  }
  return touched;
}

/** Atomic add: plan + apply, or named rejection with zero mutation. */
export function addToInventory(
  db: RpgDatabase, world: RpgWorldState, actor: RpgActorData, actorId: string, defId: string, count: number, origin: string,
): RpgResult<string[]> {
  const plan = planAddToInventory(db, world, actor, actorId, defId, count);
  if (!plan.ok) return plan;
  return rpgOk(applyAddToInventory(world, actorId, defId, plan.value, origin));
}

/**
 * Remove `count` of a def from inventory (then storage when
 * `includeStorage`), consuming stacks in instance-id order.
 * Emptied instances terminate as 'consumed' with the given reason.
 * Atomic: insufficient total rejects with zero mutation.
 */
export function removeOwned(
  world: RpgWorldState, actorId: string, defId: string, count: number, reason: string, includeStorage = false,
): RpgResult<void> {
  if (!Number.isInteger(count) || count <= 0) return rpgErr(RPG_ERR.INVALID_AMOUNT, `count must be a positive integer, got ${count}`);
  const pools = [
    ...inventoryInstances(world, actorId).filter((i) => i.defId === defId),
    ...(includeStorage ? storageInstances(world, actorId).filter((i) => i.defId === defId) : []),
  ];
  const total = pools.reduce((s, i) => s + i.count, 0);
  if (total < count) {
    return rpgErr(RPG_ERR.INSUFFICIENT_ITEMS, `need ${count}x '${defId}', have ${total} (inventory${includeStorage ? '+storage' : ''})`);
  }
  let remaining = count;
  for (const inst of pools) {
    if (remaining <= 0) break;
    const take = Math.min(inst.count, remaining);
    inst.count -= take;
    remaining -= take;
    appendLedger(world, { op: 'remove', actorId, instanceId: inst.instanceId, defId, count: take, from: locationLabel(inst.location), detail: reason });
    if (inst.count === 0) terminateInstance(world, inst.instanceId, 'consumed', reason);
  }
  return rpgOk(undefined);
}

/** Decrement one specific instance by `count` (use/sell paths). */
export function decrementInstance(world: RpgWorldState, instanceId: string, count: number, reason: string, terminalStatus: Exclude<InstanceStatus, 'active'> = 'consumed'): RpgResult<ItemInstance> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status}`);
  if (!Number.isInteger(count) || count <= 0 || count > inst.count) {
    return rpgErr(RPG_ERR.INVALID_AMOUNT, `count ${count} out of range for instance '${instanceId}' (has ${inst.count})`);
  }
  inst.count -= count;
  appendLedger(world, { op: 'decrement', instanceId, defId: inst.defId, count, from: locationLabel(inst.location), detail: reason });
  if (inst.count === 0) terminateInstance(world, instanceId, terminalStatus, reason);
  return rpgOk(inst);
}

/** Split `count` off a stack into a new instance at the same location. Total count conserved. */
export function splitInstance(world: RpgWorldState, instanceId: string, count: number): RpgResult<ItemInstance> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status}`);
  if (!Number.isInteger(count) || count <= 0 || count >= inst.count) {
    return rpgErr(RPG_ERR.INVALID_AMOUNT, `split count ${count} must be in [1, ${inst.count - 1}] for instance '${instanceId}'`);
  }
  inst.count -= count;
  const child = createInstance(world, inst.defId, count, structuredClone(inst.location), 'split', instanceId);
  appendLedger(world, { op: 'split', instanceId, defId: inst.defId, count, detail: `-> ${child.instanceId}` });
  return rpgOk(child);
}

// ---- equipment ---------------------------------------------------------------

/**
 * Equip an inventory instance. If the slot is occupied, the old
 * item swaps back to inventory in the same operation (slot count
 * unchanged, so capacity cannot overflow). Derived stats are
 * recomputed by callers via deriveStats; vitals clamp here.
 */
export function equipInstance(
  db: RpgDatabase, world: RpgWorldState, actor: RpgActorData, actorId: string, instanceId: string,
): RpgResult<{ swappedOut: string | null }> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status}`);
  if (inst.location.kind !== 'inventory' || inst.location.actorId !== actorId) {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION,
      `instance '${instanceId}' is at ${locationLabel(inst.location)}, not in ${actorId}'s inventory`);
  }
  const def = itemDef(db, inst.defId);
  if (!def) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown item '${inst.defId}'`);
  if (def.kind !== 'equipment' || !def.slot) {
    return rpgErr(RPG_ERR.NOT_EQUIPPABLE, `item '${def.id}' (${def.kind}) is not equippable`);
  }
  const current = equipmentOf(world, actorId)[def.slot];
  let swappedOut: string | null = null;
  if (current) {
    const t = transferInstance(world, current.instanceId, { kind: 'inventory', actorId }, 'unequip-swap');
    if (!t.ok) return t;
    swappedOut = current.instanceId;
  }
  const t2 = transferInstance(world, instanceId, { kind: 'equipment', actorId, slot: def.slot }, 'equip');
  if (!t2.ok) return t2;
  clampVitals(deriveStats(db, world, actorId, actor), actor);
  return rpgOk({ swappedOut });
}

export function unequipSlot(
  db: RpgDatabase, world: RpgWorldState, actor: RpgActorData, actorId: string, slot: EquipSlot,
): RpgResult<{ instanceId: string }> {
  const current = equipmentOf(world, actorId)[slot];
  if (!current) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `no item equipped in slot '${slot}'`);
  if (inventorySlotsUsed(world, actorId) + 1 > actor.capacity) {
    return rpgErr(RPG_ERR.INVENTORY_FULL, `inventory full: cannot unequip '${current.defId}' (capacity ${actor.capacity})`);
  }
  const t = transferInstance(world, current.instanceId, { kind: 'inventory', actorId }, 'unequip');
  if (!t.ok) return t;
  clampVitals(deriveStats(db, world, actorId, actor), actor);
  return rpgOk({ instanceId: current.instanceId });
}

// ---- item use ------------------------------------------------------------------

/**
 * Use a consumable instance on a target actor. Effects apply to the
 * target's vitals/status; the instance decrements (terminating as
 * 'consumed' at zero). Using a full-HP heal still consumes the item
 * (documented; no silent refund).
 */
export function useConsumable(
  db: RpgDatabase, world: RpgWorldState, userId: string, instanceId: string,
  targetId: string, target: RpgActorData,
): RpgResult<{ healedHp: number; healedMp: number; cured: StatusKind[] }> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status}`);
  if (inst.location.kind !== 'inventory' || inst.location.actorId !== userId) {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION, `instance '${instanceId}' is at ${locationLabel(inst.location)}, not in ${userId}'s inventory`);
  }
  const def = itemDef(db, inst.defId);
  if (!def) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown item '${inst.defId}'`);
  if (def.kind !== 'consumable' || !def.effects || def.effects.length === 0) {
    return rpgErr(RPG_ERR.NOT_CONSUMABLE, `item '${def.id}' is not a usable consumable`);
  }
  if (target.hp <= 0) return rpgErr(RPG_ERR.ACTOR_DEAD, `target '${targetId}' is dead and cannot use items`);
  const stats = deriveStats(db, world, targetId, target);
  let healedHp = 0;
  let healedMp = 0;
  const cured: StatusKind[] = [];
  for (const fx of def.effects) {
    if (fx.kind === 'healHp') {
      const before = target.hp;
      target.hp = Math.min(stats.maxHp, target.hp + (fx.amount ?? 0));
      healedHp += target.hp - before;
    } else if (fx.kind === 'healMp') {
      const before = target.mp;
      target.mp = Math.min(stats.maxMp, target.mp + (fx.amount ?? 0));
      healedMp += target.mp - before;
    } else if (fx.kind === 'cureStatus' && fx.statusKind) {
      const before = target.statusEffects.length;
      target.statusEffects = target.statusEffects.filter((s) => s.kind !== fx.statusKind);
      if (target.statusEffects.length < before) cured.push(fx.statusKind);
    }
  }
  const d = decrementInstance(world, instanceId, 1, `use:${def.id}`);
  if (!d.ok) return d;
  appendLedger(world, { op: 'use', actorId: userId, instanceId, defId: def.id, count: 1, detail: `target:${targetId} hp+${healedHp} mp+${healedMp}` });
  return rpgOk({ healedHp, healedMp, cured });
}

// ---- shop settlement ------------------------------------------------------------

export function shopPrice(db: RpgDatabase, shop: RpgShopDef, itemId: string): number | undefined {
  const entry = shop.stock.find((s) => s.itemId === itemId);
  if (!entry) return undefined;
  return entry.price ?? itemDef(db, itemId)?.price;
}

/**
 * Atomic purchase: stock, gold and inventory capacity are all
 * validated before any mutation; then gold, stock and instances
 * move together. A crash anywhere in the M0 commit converges via
 * WAL (see header) — there is no intermediate persisted state.
 */
export function buyItem(
  db: RpgDatabase, world: RpgWorldState, actor: RpgActorData, actorId: string,
  shopId: string, itemId: string, count: number,
): RpgResult<{ totalPrice: number; instanceIds: string[] }> {
  const shop = shopDef(db, shopId);
  if (!shop) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown shop '${shopId}'`);
  const entry = shop.stock.find((s) => s.itemId === itemId);
  if (!entry) return rpgErr(RPG_ERR.OUT_OF_STOCK, `shop '${shopId}' does not stock '${itemId}'`);
  if (!Number.isInteger(count) || count <= 0) return rpgErr(RPG_ERR.INVALID_AMOUNT, `count must be a positive integer, got ${count}`);
  const stockNow = world.shopStock[shopId]?.[itemId] ?? entry.stock;
  if (stockNow !== null && stockNow < count) {
    return rpgErr(RPG_ERR.OUT_OF_STOCK, `shop '${shopId}' has ${stockNow}x '${itemId}', need ${count}`);
  }
  const price = shopPrice(db, shop, itemId)!;
  const total = price * count;
  if (actor.gold < total) {
    return rpgErr(RPG_ERR.INSUFFICIENT_GOLD, `need ${total} gold for ${count}x '${itemId}', have ${actor.gold}`);
  }
  const plan = planAddToInventory(db, world, actor, actorId, itemId, count);
  if (!plan.ok) return plan;
  // All preconditions pass: settle.
  actor.gold -= total;
  if (stockNow !== null) {
    world.shopStock[shopId] = { ...(world.shopStock[shopId] ?? {}), [itemId]: stockNow - count };
  }
  const instanceIds = applyAddToInventory(world, actorId, itemId, plan.value, `shop:${shopId}`);
  appendLedger(world, { op: 'buy', actorId, defId: itemId, count, goldDelta: -total, detail: `shop:${shopId} instances:${instanceIds.join(',')}` });
  return rpgOk({ totalPrice: total, instanceIds });
}

export function sellItem(
  db: RpgDatabase, world: RpgWorldState, actor: RpgActorData, actorId: string,
  shopId: string, instanceId: string, count: number,
): RpgResult<{ totalPrice: number }> {
  const shop = shopDef(db, shopId);
  if (!shop) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown shop '${shopId}'`);
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status}`);
  if (inst.location.kind === 'equipment' && inst.location.actorId === actorId) {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION, `instance '${instanceId}' is equipped; unequip before selling`);
  }
  if (inst.location.kind !== 'inventory' || inst.location.actorId !== actorId) {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION, `instance '${instanceId}' is at ${locationLabel(inst.location)}, not in ${actorId}'s inventory`);
  }
  const def = itemDef(db, inst.defId);
  if (!def) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown item '${inst.defId}'`);
  if (!def.sellable) return rpgErr(RPG_ERR.NOT_SELLABLE, `item '${def.id}' cannot be sold`);
  if (!Number.isInteger(count) || count <= 0 || count > inst.count) {
    return rpgErr(RPG_ERR.INVALID_AMOUNT, `count ${count} out of range for instance '${instanceId}' (has ${inst.count})`);
  }
  const unit = Math.floor((def.price * shop.sellRatePct) / 100);
  const total = unit * count;
  const d = decrementInstance(world, instanceId, count, `sell:${shopId}`, 'sold');
  if (!d.ok) return d;
  actor.gold += total;
  const stockNow = world.shopStock[shopId]?.[def.id];
  if (stockNow !== null && stockNow !== undefined) {
    world.shopStock[shopId] = { ...(world.shopStock[shopId] ?? {}), [def.id]: stockNow + count };
  }
  appendLedger(world, { op: 'sell', actorId, instanceId, defId: def.id, count, goldDelta: total, detail: `shop:${shopId}` });
  return rpgOk({ totalPrice: total });
}

// ---- storage / ground transfers --------------------------------------------------

export function storeInstance(world: RpgWorldState, actor: RpgActorData, actorId: string, instanceId: string): RpgResult<ItemInstance> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.location.kind !== 'inventory' || inst.location.actorId !== actorId) {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION, `instance '${instanceId}' is at ${locationLabel(inst.location)}, not in ${actorId}'s inventory`);
  }
  if (storageInstances(world, actorId).length + 1 > actor.storageCapacity) {
    return rpgErr(RPG_ERR.STORAGE_FULL, `storage full (capacity ${actor.storageCapacity})`);
  }
  return transferInstance(world, instanceId, { kind: 'storage', actorId }, 'store');
}

export function retrieveInstance(world: RpgWorldState, actor: RpgActorData, actorId: string, instanceId: string): RpgResult<ItemInstance> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.location.kind !== 'storage' || inst.location.actorId !== actorId) {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION, `instance '${instanceId}' is at ${locationLabel(inst.location)}, not in ${actorId}'s storage`);
  }
  if (inventorySlotsUsed(world, actorId) + 1 > actor.capacity) {
    return rpgErr(RPG_ERR.INVENTORY_FULL, `inventory full (capacity ${actor.capacity})`);
  }
  return transferInstance(world, instanceId, { kind: 'inventory', actorId }, 'retrieve');
}

/**
 * Pick up a ground instance. Stackable pickups merge into existing
 * stacks when possible (the ground instance terminates as 'merged'
 * when fully absorbed); capacity is checked against the post-merge
 * slot count, atomically.
 */
export function pickupInstance(
  db: RpgDatabase, world: RpgWorldState, actor: RpgActorData, actorId: string, instanceId: string,
): RpgResult<{ picked: number }> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status}`);
  if (inst.location.kind !== 'ground') {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION, `instance '${instanceId}' is at ${locationLabel(inst.location)}, not on the ground`);
  }
  const def = itemDef(db, inst.defId);
  if (!def) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown item '${inst.defId}'`);
  const total = inst.count;
  // Plan against inventory including merge room, but the ground
  // instance itself must not count as an existing stack.
  const plan = planAddToInventory(db, world, actor, actorId, inst.defId, total);
  if (!plan.ok) return plan;
  // Settle: terminate ground instance as merged into the planned stacks,
  // then apply the plan (creations carry origin 'pickup').
  terminateInstance(world, instanceId, 'merged', `pickup:${actorId}`);
  applyAddToInventory(world, actorId, inst.defId, plan.value, 'pickup');
  appendLedger(world, { op: 'pickup', actorId, instanceId, defId: inst.defId, count: total });
  return rpgOk({ picked: total });
}

export function dropInstance(
  world: RpgWorldState, actorId: string, instanceId: string, count: number,
  sceneId: string, x: number, y: number, dropId: string,
): RpgResult<{ groundInstanceId: string }> {
  const inst = world.instances[instanceId];
  if (!inst) return rpgErr(RPG_ERR.INSTANCE_NOT_FOUND, `item instance '${instanceId}' does not exist`);
  if (inst.status !== 'active') return rpgErr(RPG_ERR.INSTANCE_NOT_ACTIVE, `item instance '${instanceId}' is ${inst.status}`);
  if (inst.location.kind !== 'inventory' || inst.location.actorId !== actorId) {
    return rpgErr(RPG_ERR.INSTANCE_WRONG_LOCATION, `instance '${instanceId}' is at ${locationLabel(inst.location)}, not in ${actorId}'s inventory`);
  }
  if (!Number.isInteger(count) || count <= 0 || count > inst.count) {
    return rpgErr(RPG_ERR.INVALID_AMOUNT, `count ${count} out of range for instance '${instanceId}' (has ${inst.count})`);
  }
  const groundLoc: InstanceLocation = { kind: 'ground', sceneId, dropId, x, y };
  if (count === inst.count) {
    const t = transferInstance(world, instanceId, groundLoc, 'drop');
    if (!t.ok) return t;
    return rpgOk({ groundInstanceId: instanceId });
  }
  const child = splitInstance(world, instanceId, count);
  if (!child.ok) return child;
  const t = transferInstance(world, child.value.instanceId, groundLoc, 'drop');
  if (!t.ok) return t;
  return rpgOk({ groundInstanceId: child.value.instanceId });
}

// ---- skills -----------------------------------------------------------------------

export function learnSkill(db: RpgDatabase, actor: RpgActorData, skillId: string): RpgResult<{ skillPointsLeft: number }> {
  const def = skillDef(db, skillId);
  if (!def) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown skill '${skillId}'`);
  if (actor.learnedSkills.includes(skillId)) {
    return rpgErr(RPG_ERR.SKILL_PREREQ, `skill '${skillId}' already learned`);
  }
  if (actor.level < def.unlockLevel) {
    return rpgErr(RPG_ERR.SKILL_LEVEL, `skill '${skillId}' unlocks at level ${def.unlockLevel}, actor is level ${actor.level}`);
  }
  if (def.prereqSkillId && !actor.learnedSkills.includes(def.prereqSkillId)) {
    return rpgErr(RPG_ERR.SKILL_PREREQ, `skill '${skillId}' requires '${def.prereqSkillId}' first`);
  }
  if (actor.skillPoints < def.pointCost) {
    return rpgErr(RPG_ERR.SKILL_POINTS, `skill '${skillId}' costs ${def.pointCost} skill point(s), have ${actor.skillPoints}`);
  }
  actor.skillPoints -= def.pointCost;
  actor.learnedSkills.push(skillId);
  return rpgOk({ skillPointsLeft: actor.skillPoints });
}

// ---- validation -------------------------------------------------------------------

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function finiteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function nonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}
function posInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}
function str(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function validateStatsShape(v: unknown, path: string, errors: string[]): void {
  if (!isObj(v)) { errors.push(`${path} must be an object`); return; }
  for (const k of RPG_STAT_KEYS) {
    if (!finiteNum(v[k])) errors.push(`${path}.${k} must be a finite number`);
  }
}

function validateMods(v: unknown, path: string, errors: string[]): void {
  if (v === undefined) return;
  if (!isObj(v)) { errors.push(`${path} must be an object`); return; }
  for (const part of ['flat', 'pct'] as const) {
    const m = v[part];
    if (m === undefined) continue;
    if (!isObj(m)) { errors.push(`${path}.${part} must be an object`); continue; }
    for (const [k, val] of Object.entries(m)) {
      if (!(RPG_STAT_KEYS as string[]).includes(k)) errors.push(`${path}.${part}.${k} is not a stat key`);
      else if (!finiteNum(val)) errors.push(`${path}.${part}.${k} must be a finite number`);
    }
  }
}

/** Validate an RPG database: shapes, duplicate ids, cross-references, prereq cycles. */
export function validateRpgDatabase(db: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(db)) return ['rpg database must be an object'];
  const lists = ['classes', 'items', 'skills', 'enemies', 'quests', 'shops', 'dialogues'] as const;
  for (const key of lists) {
    if (!Array.isArray(db[key])) errors.push(`database.${key} must be an array`);
  }
  if (errors.length > 0) return errors;
  const d = db as unknown as RpgDatabase;

  const checkIds = (list: { id?: unknown }[], name: string): Set<string> => {
    const seen = new Set<string>();
    list.forEach((e, i) => {
      if (!isObj(e) || !str(e['id'])) { errors.push(`${name}[${i}].id must be a non-empty string`); return; }
      if (seen.has(e['id'] as string)) errors.push(`duplicate ${name} id '${e['id'] as string}'`);
      seen.add(e['id'] as string);
    });
    return seen;
  };
  const classIds = checkIds(d.classes, 'classes');
  const itemIds = checkIds(d.items, 'items');
  const skillIds = checkIds(d.skills, 'skills');
  const enemyIds = checkIds(d.enemies, 'enemies');
  const questIds = checkIds(d.quests, 'quests');
  const shopIds = checkIds(d.shops, 'shops');
  checkIds(d.dialogues, 'dialogues');

  for (const c of d.classes) {
    if (!str(c.name)) errors.push(`class '${c.id}' name must be a non-empty string`);
    validateStatsShape(c.base, `class '${c.id}'.base`, errors);
    validateStatsShape(c.growth, `class '${c.id}'.growth`, errors);
    if (isObj(c.base) && finiteNum(c.base.maxHp) && (c.base.maxHp as number) < 1) errors.push(`class '${c.id}' base.maxHp must be >= 1`);
    if (!posInt(c.xpBase)) errors.push(`class '${c.id}' xpBase must be a positive integer`);
    if (!nonNegInt(c.xpGrowthPct) || c.xpGrowthPct > 1000) errors.push(`class '${c.id}' xpGrowthPct must be an integer in [0, 1000]`);
    if (!posInt(c.maxLevel) || c.maxLevel > 999) errors.push(`class '${c.id}' maxLevel must be an integer in [1, 999]`);
    if (!nonNegInt(c.skillPointsPerLevel)) errors.push(`class '${c.id}' skillPointsPerLevel must be a non-negative integer`);
  }
  for (const it of d.items) {
    if (!str(it.name)) errors.push(`item '${it.id}' name must be a non-empty string`);
    if (!['consumable', 'equipment', 'material', 'key'].includes(it.kind)) errors.push(`item '${it.id}' kind must be consumable|equipment|material|key`);
    if (typeof it.stackable !== 'boolean') errors.push(`item '${it.id}' stackable must be a boolean`);
    if (!posInt(it.maxStack) || it.maxStack > 9999) errors.push(`item '${it.id}' maxStack must be an integer in [1, 9999]`);
    if (it.stackable === false && it.maxStack !== 1) errors.push(`item '${it.id}' is non-stackable but maxStack is ${it.maxStack} (must be 1)`);
    if (it.kind === 'equipment') {
      if (!it.slot || !(EQUIP_SLOTS as string[]).includes(it.slot)) errors.push(`equipment '${it.id}' slot must be weapon|armor|accessory`);
      if (it.stackable) errors.push(`equipment '${it.id}' must not be stackable`);
    } else if (it.slot !== undefined) {
      errors.push(`item '${it.id}' has slot but kind is ${it.kind} (only equipment has slots)`);
    }
    validateMods(it.mods, `item '${it.id}'.mods`, errors);
    if (it.kind === 'consumable') {
      if (!Array.isArray(it.effects) || it.effects.length === 0) errors.push(`consumable '${it.id}' must have at least one effect`);
      else for (const fx of it.effects) {
        if (!['healHp', 'healMp', 'cureStatus'].includes(fx.kind)) errors.push(`consumable '${it.id}' effect kind '${fx.kind}' invalid`);
        if ((fx.kind === 'healHp' || fx.kind === 'healMp') && !posInt(fx.amount)) errors.push(`consumable '${it.id}' ${fx.kind} amount must be a positive integer`);
        if (fx.kind === 'cureStatus' && (!fx.statusKind || !(STATUS_KINDS as string[]).includes(fx.statusKind))) errors.push(`consumable '${it.id}' cureStatus needs a valid statusKind`);
      }
    }
    if (!nonNegInt(it.price)) errors.push(`item '${it.id}' price must be a non-negative integer`);
    if (typeof it.sellable !== 'boolean') errors.push(`item '${it.id}' sellable must be a boolean`);
  }
  for (const s of d.skills) {
    if (!str(s.name)) errors.push(`skill '${s.id}' name must be a non-empty string`);
    if (!nonNegInt(s.mpCost)) errors.push(`skill '${s.id}' mpCost must be a non-negative integer`);
    if (!['damage', 'heal', 'status'].includes(s.kind)) errors.push(`skill '${s.id}' kind must be damage|heal|status`);
    if (!posInt(s.power) || s.power > 10000) errors.push(`skill '${s.id}' power must be an integer in [1, 10000]`);
    if (s.stat !== 'atk' && s.stat !== 'mag') errors.push(`skill '${s.id}' stat must be atk|mag`);
    if (!['enemy', 'ally', 'self', 'allEnemies', 'allAllies'].includes(s.target)) errors.push(`skill '${s.id}' target invalid`);
    if (s.kind === 'damage' && s.target !== 'enemy' && s.target !== 'allEnemies') errors.push(`damage skill '${s.id}' must target enemy|allEnemies`);
    if (s.kind === 'heal' && s.target !== 'ally' && s.target !== 'self' && s.target !== 'allAllies') errors.push(`heal skill '${s.id}' must target ally|self|allAllies`);
    if (s.status !== undefined) {
      if (!(STATUS_KINDS as string[]).includes(s.status.kind)) errors.push(`skill '${s.id}' status.kind invalid`);
      if (!posInt(s.status.turns)) errors.push(`skill '${s.id}' status.turns must be a positive integer`);
      if (!posInt(s.status.power)) errors.push(`skill '${s.id}' status.power must be a positive integer`);
      if (!nonNegInt(s.status.chancePct) || s.status.chancePct > 100) errors.push(`skill '${s.id}' status.chancePct must be in [0, 100]`);
    }
    if (s.kind === 'status' && !s.status) errors.push(`status skill '${s.id}' must define status`);
    if (!posInt(s.unlockLevel)) errors.push(`skill '${s.id}' unlockLevel must be a positive integer`);
    if (s.prereqSkillId !== undefined && !skillIds.has(s.prereqSkillId)) errors.push(`skill '${s.id}' prereqSkillId '${s.prereqSkillId}' does not exist`);
    if (!nonNegInt(s.pointCost)) errors.push(`skill '${s.id}' pointCost must be a non-negative integer`);
  }
  // Skill prereq cycle check.
  for (const s of d.skills) {
    const seen = new Set<string>();
    let cur: RpgSkillDef | undefined = s;
    while (cur?.prereqSkillId) {
      if (seen.has(cur.prereqSkillId)) { errors.push(`skill prereq cycle involving '${s.id}'`); break; }
      seen.add(cur.prereqSkillId);
      cur = skillDef(d, cur.prereqSkillId);
    }
  }
  for (const e of d.enemies) {
    if (!str(e.name)) errors.push(`enemy '${e.id}' name must be a non-empty string`);
    if (!posInt(e.level)) errors.push(`enemy '${e.id}' level must be a positive integer`);
    validateStatsShape(e.stats, `enemy '${e.id}'.stats`, errors);
    if (isObj(e.stats) && finiteNum(e.stats.maxHp) && (e.stats.maxHp as number) < 1) errors.push(`enemy '${e.id}' stats.maxHp must be >= 1`);
    if (!nonNegInt(e.xpReward)) errors.push(`enemy '${e.id}' xpReward must be a non-negative integer`);
    if (!nonNegInt(e.goldReward)) errors.push(`enemy '${e.id}' goldReward must be a non-negative integer`);
    if (!Array.isArray(e.drops)) errors.push(`enemy '${e.id}' drops must be an array`);
    else for (const dr of e.drops) {
      if (!itemIds.has(dr.itemId)) errors.push(`enemy '${e.id}' drop item '${dr.itemId}' does not exist`);
      if (!nonNegInt(dr.chancePct) || dr.chancePct > 100) errors.push(`enemy '${e.id}' drop chancePct must be in [0, 100]`);
      if (!posInt(dr.count)) errors.push(`enemy '${e.id}' drop count must be a positive integer`);
    }
    if (!['aggressive', 'cautious', 'support'].includes(e.ai)) errors.push(`enemy '${e.id}' ai must be aggressive|cautious|support`);
    if (!Array.isArray(e.skills)) errors.push(`enemy '${e.id}' skills must be an array`);
    else for (const sid of e.skills) if (!skillIds.has(sid)) errors.push(`enemy '${e.id}' skill '${sid}' does not exist`);
  }
  for (const q of d.quests) {
    if (!str(q.title)) errors.push(`quest '${q.id}' title must be a non-empty string`);
    if (!Array.isArray(q.objectives) || q.objectives.length === 0) errors.push(`quest '${q.id}' must have at least one objective`);
    else for (const o of q.objectives) {
      if (!['kill', 'collect', 'talk', 'reach'].includes(o.kind)) errors.push(`quest '${q.id}' objective kind '${o.kind}' invalid`);
      if (!str(o.targetId)) errors.push(`quest '${q.id}' objective targetId must be a non-empty string`);
      if (o.kind === 'kill' && !enemyIds.has(o.targetId)) errors.push(`quest '${q.id}' kill target '${o.targetId}' is not an enemy def`);
      if (o.kind === 'collect' && !itemIds.has(o.targetId)) errors.push(`quest '${q.id}' collect target '${o.targetId}' is not an item def`);
      if (!posInt(o.count)) errors.push(`quest '${q.id}' objective count must be a positive integer`);
    }
    if (!isObj(q.rewards)) errors.push(`quest '${q.id}' rewards must be an object`);
    else {
      if (!nonNegInt(q.rewards.xp)) errors.push(`quest '${q.id}' rewards.xp must be a non-negative integer`);
      if (!nonNegInt(q.rewards.gold)) errors.push(`quest '${q.id}' rewards.gold must be a non-negative integer`);
      if (!Array.isArray(q.rewards.items)) errors.push(`quest '${q.id}' rewards.items must be an array`);
      else for (const ri of q.rewards.items) {
        if (!itemIds.has(ri.itemId)) errors.push(`quest '${q.id}' reward item '${ri.itemId}' does not exist`);
        if (!posInt(ri.count)) errors.push(`quest '${q.id}' reward item count must be a positive integer`);
      }
    }
    if (q.prereqQuestId !== undefined && !questIds.has(q.prereqQuestId)) errors.push(`quest '${q.id}' prereqQuestId '${q.prereqQuestId}' does not exist`);
    if (q.consumeOnTurnIn !== undefined && typeof q.consumeOnTurnIn !== 'boolean') errors.push(`quest '${q.id}' consumeOnTurnIn must be a boolean`);
  }
  for (const q of d.quests) {
    const seen = new Set<string>();
    let cur: RpgQuestDef | undefined = q;
    while (cur?.prereqQuestId) {
      if (seen.has(cur.prereqQuestId)) { errors.push(`quest prereq cycle involving '${q.id}'`); break; }
      seen.add(cur.prereqQuestId);
      cur = questDef(d, cur.prereqQuestId);
    }
  }
  for (const s of d.shops) {
    if (!str(s.name)) errors.push(`shop '${s.id}' name must be a non-empty string`);
    if (!Array.isArray(s.stock)) errors.push(`shop '${s.id}' stock must be an array`);
    else {
      const seen = new Set<string>();
      for (const e of s.stock) {
        if (!itemIds.has(e.itemId)) errors.push(`shop '${s.id}' stock item '${e.itemId}' does not exist`);
        if (seen.has(e.itemId)) errors.push(`shop '${s.id}' duplicate stock entry '${e.itemId}'`);
        seen.add(e.itemId);
        if (e.price !== undefined && !nonNegInt(e.price)) errors.push(`shop '${s.id}' stock '${e.itemId}' price must be a non-negative integer`);
        if (e.stock !== null && !nonNegInt(e.stock)) errors.push(`shop '${s.id}' stock '${e.itemId}' stock must be null or a non-negative integer`);
      }
    }
    if (!nonNegInt(s.sellRatePct) || s.sellRatePct > 100) errors.push(`shop '${s.id}' sellRatePct must be in [0, 100]`);
  }
  for (const dlg of d.dialogues) {
    if (!Array.isArray(dlg.nodes) || dlg.nodes.length === 0) { errors.push(`dialogue '${dlg.id}' must have nodes`); continue; }
    const nodeIds = new Set<string>();
    for (const n of dlg.nodes) {
      if (!str(n.id)) { errors.push(`dialogue '${dlg.id}' node id must be a non-empty string`); continue; }
      if (nodeIds.has(n.id)) errors.push(`dialogue '${dlg.id}' duplicate node '${n.id}'`);
      nodeIds.add(n.id);
      if (typeof n.speaker !== 'string') errors.push(`dialogue '${dlg.id}' node '${n.id}' speaker must be a string`);
      if (typeof n.text !== 'string') errors.push(`dialogue '${dlg.id}' node '${n.id}' text must be a string`);
    }
    if (!nodeIds.has(dlg.startNode)) errors.push(`dialogue '${dlg.id}' startNode '${dlg.startNode}' does not exist`);
    const checkEffect = (fx: DialogueEffect, where: string): void => {
      switch (fx.kind) {
        case 'acceptQuest': case 'turnInQuest':
          if (!questIds.has(fx.questId)) errors.push(`${where} quest '${fx.questId}' does not exist`); break;
        case 'giveItem': case 'takeItem':
          if (!itemIds.has(fx.itemId)) errors.push(`${where} item '${fx.itemId}' does not exist`);
          if (!posInt(fx.count)) errors.push(`${where} count must be a positive integer`); break;
        case 'giveGold':
          if (!Number.isInteger(fx.amount)) errors.push(`${where} giveGold amount must be an integer`); break;
        case 'questProgress':
          if (!['kill', 'talk', 'reach'].includes(fx.progressKind)) errors.push(`${where} questProgress kind must be kill|talk|reach`);
          if (!str(fx.targetId)) errors.push(`${where} questProgress targetId must be a non-empty string`);
          if (!posInt(fx.amount)) errors.push(`${where} questProgress amount must be a positive integer`); break;
        case 'openShop':
          if (!shopIds.has(fx.shopId)) errors.push(`${where} shop '${fx.shopId}' does not exist`); break;
        case 'rest':
          if (!nonNegInt(fx.cost)) errors.push(`${where} rest cost must be a non-negative integer`); break;
        case 'startBattle':
          if (!Array.isArray(fx.enemyDefIds) || fx.enemyDefIds.length === 0) errors.push(`${where} startBattle needs enemyDefIds`);
          else for (const eid of fx.enemyDefIds) if (!enemyIds.has(eid)) errors.push(`${where} enemy '${eid}' does not exist`);
          if (!str(fx.encounterId)) errors.push(`${where} startBattle encounterId must be a non-empty string`); break;
        case 'setFlag':
          if (!str(fx.flag)) errors.push(`${where} setFlag flag must be a non-empty string`); break;
        default:
          errors.push(`${where} unknown effect kind '${(fx as { kind: string }).kind}'`);
      }
    };
    const checkCondition = (c: DialogueCondition, where: string): void => {
      switch (c.kind) {
        case 'questStatus':
          if (!questIds.has(c.questId)) errors.push(`${where} quest '${c.questId}' does not exist`);
          if (!['notAccepted', 'active', 'readyToTurnIn', 'turnedIn'].includes(c.status)) errors.push(`${where} quest status invalid`); break;
        case 'hasItem':
          if (!itemIds.has(c.itemId)) errors.push(`${where} item '${c.itemId}' does not exist`);
          if (!posInt(c.count)) errors.push(`${where} count must be a positive integer`); break;
        case 'flag':
          if (!str(c.flag)) errors.push(`${where} flag must be a non-empty string`); break;
        case 'levelAtLeast':
          if (!posInt(c.level)) errors.push(`${where} level must be a positive integer`); break;
        case 'goldAtLeast':
          if (!nonNegInt(c.gold)) errors.push(`${where} gold must be a non-negative integer`); break;
        default:
          errors.push(`${where} unknown condition kind '${(c as { kind: string }).kind}'`);
      }
    };
    for (const n of dlg.nodes) {
      if (n.next !== undefined && !nodeIds.has(n.next)) errors.push(`dialogue '${dlg.id}' node '${n.id}' next '${n.next}' does not exist`);
      for (const fx of n.effects ?? []) checkEffect(fx, `dialogue '${dlg.id}' node '${n.id}'`);
      for (const ch of n.choices ?? []) {
        if (typeof ch.text !== 'string' || ch.text.length === 0) errors.push(`dialogue '${dlg.id}' node '${n.id}' choice text must be non-empty`);
        if (!nodeIds.has(ch.next)) errors.push(`dialogue '${dlg.id}' node '${n.id}' choice next '${ch.next}' does not exist`);
        if (ch.condition) checkCondition(ch.condition, `dialogue '${dlg.id}' node '${n.id}' choice`);
        for (const fx of ch.effects ?? []) checkEffect(fx, `dialogue '${dlg.id}' node '${n.id}' choice`);
      }
    }
  }
  if (d.initialInstances !== undefined) {
    if (!Array.isArray(d.initialInstances)) errors.push('database.initialInstances must be an array');
    else d.initialInstances.forEach((ii, i) => {
      if (!itemIds.has(ii.defId)) errors.push(`initialInstances[${i}] defId '${ii.defId}' does not exist`);
      if (!posInt(ii.count)) errors.push(`initialInstances[${i}] count must be a positive integer`);
      const def = itemDef(d, ii.defId);
      if (def && !def.stackable && ii.count !== 1) errors.push(`initialInstances[${i}] '${ii.defId}' is non-stackable, count must be 1`);
      if (def && def.stackable && ii.count > def.maxStack) errors.push(`initialInstances[${i}] count ${ii.count} exceeds maxStack ${def.maxStack}`);
      errors.push(...validateInstanceLocation(ii.location, `initialInstances[${i}]`));
      if (ii.location?.kind === 'equipment' && def && def.slot !== ii.location.slot) {
        errors.push(`initialInstances[${i}] equipment slot '${ii.location.slot}' does not match item slot '${def.slot}'`);
      }
      if (ii.location?.kind === 'shop' && !shopIds.has(ii.location.shopId)) errors.push(`initialInstances[${i}] shop '${ii.location.shopId}' does not exist`);
    });
  }
  void classIds;
  return errors;
}

export function validateInstanceLocation(loc: unknown, path: string): string[] {
  const errors: string[] = [];
  if (!isObj(loc)) return [`${path}.location must be an object`];
  switch (loc['kind']) {
    case 'inventory': case 'storage':
      if (!str(loc['actorId'])) errors.push(`${path}.location.actorId must be a non-empty string`); break;
    case 'equipment':
      if (!str(loc['actorId'])) errors.push(`${path}.location.actorId must be a non-empty string`);
      if (!(EQUIP_SLOTS as string[]).includes(loc['slot'] as string)) errors.push(`${path}.location.slot must be weapon|armor|accessory`); break;
    case 'shop':
      if (!str(loc['shopId'])) errors.push(`${path}.location.shopId must be a non-empty string`); break;
    case 'ground':
      if (!str(loc['sceneId'])) errors.push(`${path}.location.sceneId must be a non-empty string`);
      if (!str(loc['dropId'])) errors.push(`${path}.location.dropId must be a non-empty string`);
      if (!finiteNum(loc['x']) || !finiteNum(loc['y'])) errors.push(`${path}.location x/y must be finite numbers`); break;
    default:
      errors.push(`${path}.location.kind must be inventory|equipment|storage|shop|ground`);
  }
  return errors;
}

/** Validate world registry coherence against a database (single-location invariant etc.). */
export function validateRpgWorld(world: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(world)) return ['rpg world must be an object'];
  const w = world as unknown as RpgWorldState;
  if (typeof w.enabled !== 'boolean') errors.push('rpg.enabled must be a boolean');
  if (w.database !== null && w.database !== undefined) errors.push(...validateRpgDatabase(w.database));
  if (!isObj(w.instances)) errors.push('rpg.instances must be an object');
  if (!posInt(w.nextInstanceSeq)) errors.push('rpg.nextInstanceSeq must be a positive integer');
  if (!nonNegInt(w.ledgerSeq)) errors.push('rpg.ledgerSeq must be a non-negative integer');
  if (!Array.isArray(w.ledger)) errors.push('rpg.ledger must be an array');
  if (!nonNegInt(w.defeatGoldLossPct) || w.defeatGoldLossPct > 100) errors.push('rpg.defeatGoldLossPct must be in [0, 100]');
  if (errors.length > 0) return errors;
  const db = w.database;
  const equipSeen = new Set<string>();
  for (const [id, inst] of Object.entries(w.instances)) {
    if (!isObj(inst)) { errors.push(`instance '${id}' must be an object`); continue; }
    if (inst.instanceId !== id) errors.push(`instance key '${id}' != instanceId '${inst.instanceId}'`);
    const def = db ? itemDef(db, inst.defId) : undefined;
    if (db && !def) errors.push(`instance '${id}' defId '${inst.defId}' does not exist in database`);
    if (!['active', 'consumed', 'sold', 'destroyed', 'merged'].includes(inst.status)) errors.push(`instance '${id}' status invalid`);
    errors.push(...validateInstanceLocation(inst.location, `instance '${id}'`));
    if (inst.status === 'active') {
      if (!posInt(inst.count)) errors.push(`active instance '${id}' count must be a positive integer`);
      if (def && def.stackable && inst.count > def.maxStack) errors.push(`instance '${id}' count ${inst.count} exceeds maxStack ${def.maxStack}`);
      if (def && !def.stackable && inst.count !== 1) errors.push(`instance '${id}' is non-stackable but count is ${inst.count}`);
      if (inst.location.kind === 'equipment') {
        if (def && def.slot !== inst.location.slot) errors.push(`instance '${id}' equipped in '${inst.location.slot}' but item slot is '${def.slot}'`);
        const key = `${inst.location.actorId}:${inst.location.slot}`;
        if (equipSeen.has(key)) errors.push(`two active instances equipped at ${key} (instance '${id}')`);
        equipSeen.add(key);
      }
    } else {
      if (inst.count !== 0) errors.push(`terminal instance '${id}' count must be 0`);
      if (!isObj(inst.terminal) || !str(inst.terminal.reason) || !posInt(inst.terminal.ledgerSeq)) {
        errors.push(`terminal instance '${id}' must carry terminal {reason, ledgerSeq}`);
      }
    }
  }
  if (db) {
    for (const [shopId, stock] of Object.entries(w.shopStock ?? {})) {
      const shop = shopDef(db, shopId);
      if (!shop) { errors.push(`shopStock references unknown shop '${shopId}'`); continue; }
      for (const [itemId, n] of Object.entries(stock)) {
        if (!shop.stock.some((s) => s.itemId === itemId)) errors.push(`shopStock '${shopId}.${itemId}' is not a stock entry`);
        if (n !== null && !nonNegInt(n)) errors.push(`shopStock '${shopId}.${itemId}' must be null or a non-negative integer`);
      }
    }
  }
  return errors;
}

/** Validate an RpgActor component payload against database + world. */
export function validateRpgActor(db: RpgDatabase | null, world: RpgWorldState | null, actorId: string, data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const a = data as unknown as RpgActorData;
  if (typeof a.classId !== 'string') errors.push('RpgActor.classId must be a string');
  if (!posInt(a.level)) errors.push('RpgActor.level must be a positive integer');
  if (!nonNegInt(a.xp)) errors.push('RpgActor.xp must be a non-negative integer');
  if (!nonNegInt(a.hp)) errors.push('RpgActor.hp must be a non-negative integer');
  if (!nonNegInt(a.mp)) errors.push('RpgActor.mp must be a non-negative integer');
  if (!nonNegInt(a.gold)) errors.push('RpgActor.gold must be a non-negative integer');
  if (!posInt(a.capacity) || a.capacity > 10000) errors.push('RpgActor.capacity must be an integer in [1, 10000]');
  if (!nonNegInt(a.storageCapacity) || a.storageCapacity > 100000) errors.push('RpgActor.storageCapacity must be an integer in [0, 100000]');
  if (!nonNegInt(a.skillPoints)) errors.push('RpgActor.skillPoints must be a non-negative integer');
  if (!nonNegInt(a.battleSeq)) errors.push('RpgActor.battleSeq must be a non-negative integer');
  if (!Array.isArray(a.learnedSkills) || !a.learnedSkills.every((s) => typeof s === 'string')) errors.push('RpgActor.learnedSkills must be string[]');
  if (!isObj(a.quests)) errors.push('RpgActor.quests must be an object');
  if (!isObj(a.flags) || !Object.values(a.flags).every((v) => typeof v === 'boolean')) errors.push('RpgActor.flags must be a boolean record');
  if (!Array.isArray(a.statusEffects)) errors.push('RpgActor.statusEffects must be an array');
  else for (const fx of a.statusEffects) {
    if (!(STATUS_KINDS as string[]).includes(fx.kind)) errors.push(`RpgActor status effect kind '${fx.kind}' invalid`);
    if (!posInt(fx.turnsLeft)) errors.push('RpgActor status effect turnsLeft must be a positive integer');
    if (!posInt(fx.power)) errors.push('RpgActor status effect power must be a positive integer');
  }
  if (errors.length > 0 || !db) return errors;
  const cls = classDef(db, a.classId);
  if (a.classId !== '' && !cls) errors.push(`RpgActor classId '${a.classId}' does not exist in database`);
  if (cls && a.level > cls.maxLevel) errors.push(`RpgActor level ${a.level} exceeds class maxLevel ${cls.maxLevel}`);
  const learned = new Set<string>();
  for (const sid of a.learnedSkills ?? []) {
    if (learned.has(sid)) errors.push(`RpgActor learnedSkills duplicate '${sid}'`);
    learned.add(sid);
    const def = skillDef(db, sid);
    if (!def) { errors.push(`RpgActor learned skill '${sid}' does not exist`); continue; }
    if (def.prereqSkillId && !learned.has(def.prereqSkillId) && !a.learnedSkills.includes(def.prereqSkillId)) {
      errors.push(`RpgActor skill '${sid}' learned without prereq '${def.prereqSkillId}'`);
    }
  }
  for (const [qid, qs] of Object.entries(a.quests ?? {})) {
    const def = questDef(db, qid);
    if (!def) { errors.push(`RpgActor quest '${qid}' does not exist in database`); continue; }
    if (!['notAccepted', 'active', 'readyToTurnIn', 'turnedIn'].includes(qs.status)) errors.push(`quest '${qid}' status invalid`);
    if (!Array.isArray(qs.progress) || qs.progress.length !== def.objectives.length) {
      errors.push(`quest '${qid}' progress must have ${def.objectives.length} entries`);
    } else {
      qs.progress.forEach((p, i) => {
        if (!nonNegInt(p) || p > def.objectives[i]!.count) errors.push(`quest '${qid}' progress[${i}] ${p} out of range [0, ${def.objectives[i]!.count}]`);
      });
    }
    if (qs.status === 'turnedIn' && !str(qs.rewardTxId)) errors.push(`quest '${qid}' turnedIn without rewardTxId (settlement record missing)`);
  }
  if (world && cls) {
    const stats = deriveStats(db, world, actorId, a);
    if (a.hp > stats.maxHp) errors.push(`RpgActor hp ${a.hp} exceeds derived maxHp ${stats.maxHp}`);
    if (a.mp > stats.maxMp) errors.push(`RpgActor mp ${a.mp} exceeds derived maxMp ${stats.maxMp}`);
    if (inventorySlotsUsed(world, actorId) > a.capacity) errors.push(`RpgActor inventory slots ${inventorySlotsUsed(world, actorId)} exceed capacity ${a.capacity}`);
    if (storageInstances(world, actorId).length > a.storageCapacity) errors.push(`RpgActor storage exceeds storageCapacity ${a.storageCapacity}`);
  }
  return errors;
}

/** Validate an RpgBattle component payload. */
export function validateRpgBattle(db: RpgDatabase | null, data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const b = data as unknown as RpgBattleData;
  if (typeof b.active !== 'boolean') errors.push('RpgBattle.active must be a boolean');
  if (!['idle', 'active', 'victory', 'defeat', 'fled'].includes(b.phase)) errors.push('RpgBattle.phase invalid');
  if (!nonNegInt(b.rngState) || b.rngState > 0xffffffff) errors.push('RpgBattle.rngState must be a uint32');
  if (!posInt(b.round)) errors.push('RpgBattle.round must be a positive integer');
  if (!nonNegInt(b.turnIndex)) errors.push('RpgBattle.turnIndex must be a non-negative integer');
  if (!Array.isArray(b.combatants)) errors.push('RpgBattle.combatants must be an array');
  if (!Array.isArray(b.turnOrder)) errors.push('RpgBattle.turnOrder must be an array');
  if (!Array.isArray(b.log) || !b.log.every((l) => typeof l === 'string')) errors.push('RpgBattle.log must be string[]');
  if (errors.length > 0) return errors;
  const cids = new Set<string>();
  for (const c of b.combatants) {
    if (!str(c.cid)) { errors.push('combatant cid must be a non-empty string'); continue; }
    if (cids.has(c.cid)) errors.push(`duplicate combatant '${c.cid}'`);
    cids.add(c.cid);
    if (c.side !== 'party' && c.side !== 'enemy') errors.push(`combatant '${c.cid}' side invalid`);
    if (!nonNegInt(c.hp) || c.hp > c.maxHp) errors.push(`combatant '${c.cid}' hp ${c.hp} out of range [0, ${c.maxHp}]`);
    if (!nonNegInt(c.mp) || c.mp > c.maxMp) errors.push(`combatant '${c.cid}' mp out of range`);
    if (c.alive !== (c.hp > 0)) errors.push(`combatant '${c.cid}' alive flag inconsistent with hp ${c.hp}`);
    validateStatsShape(c.stats, `combatant '${c.cid}'.stats`, errors);
    if (db && c.defId && !enemyDef(db, c.defId)) errors.push(`combatant '${c.cid}' defId '${c.defId}' does not exist`);
    if (db) for (const sid of c.skills ?? []) if (!skillDef(db, sid)) errors.push(`combatant '${c.cid}' skill '${sid}' does not exist`);
  }
  for (const cid of b.turnOrder) if (!cids.has(cid)) errors.push(`turnOrder references unknown combatant '${cid}'`);
  if (b.active) {
    if (b.combatants.length === 0) errors.push('active battle must have combatants');
    if (!b.combatants.some((c) => c.side === 'party')) errors.push('active battle must have a party side');
    if (!b.combatants.some((c) => c.side === 'enemy')) errors.push('active battle must have an enemy side');
    if (b.turnIndex >= Math.max(1, b.turnOrder.length)) errors.push('RpgBattle.turnIndex out of range');
  }
  if (b.settled && b.active) errors.push('settled battle must not be active');
  if (b.settled && !str(b.settleTxId)) errors.push('settled battle must carry settleTxId');
  return errors;
}

export function validateRpgNpc(data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (data['dialogueId'] !== undefined && typeof data['dialogueId'] !== 'string') errors.push('RpgNpc.dialogueId must be a string');
  if (data['shopId'] !== undefined && typeof data['shopId'] !== 'string') errors.push('RpgNpc.shopId must be a string');
  if (data['displayName'] !== undefined && typeof data['displayName'] !== 'string') errors.push('RpgNpc.displayName must be a string');
  if (data['innCost'] !== undefined && !nonNegInt(data['innCost'])) errors.push('RpgNpc.innCost must be a non-negative integer');
  return errors;
}

export function validateRpgEnemy(db: RpgDatabase | null, data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (data['enemyDefId'] !== undefined && typeof data['enemyDefId'] !== 'string') errors.push('RpgEnemy.enemyDefId must be a string');
  if (db && typeof data['enemyDefId'] === 'string' && data['enemyDefId'] !== '' && !enemyDef(db, data['enemyDefId'])) {
    errors.push(`RpgEnemy.enemyDefId '${data['enemyDefId']}' does not exist in database`);
  }
  if (data['behavior'] !== undefined && !['patrol', 'chase', 'idle'].includes(data['behavior'] as string)) errors.push('RpgEnemy.behavior must be patrol|chase|idle');
  if (data['senseRange'] !== undefined && (!finiteNum(data['senseRange']) || (data['senseRange'] as number) < 0)) errors.push('RpgEnemy.senseRange must be a number >= 0');
  if (data['speed'] !== undefined && (!finiteNum(data['speed']) || (data['speed'] as number) < 0)) errors.push('RpgEnemy.speed must be a number >= 0');
  if (data['respawn'] !== undefined && typeof data['respawn'] !== 'boolean') errors.push('RpgEnemy.respawn must be a boolean');
  if (data['fleeAllowed'] !== undefined && typeof data['fleeAllowed'] !== 'boolean') errors.push('RpgEnemy.fleeAllowed must be a boolean');
  return errors;
}

/** Validate settings.rpg as a whole (database + registry coherence). */
export function validateRpgSettings(settings: unknown): string[] {
  if (settings === undefined || settings === null) return [];
  return validateRpgWorld(settings);
}

// ---- quests ------------------------------------------------------------------------

export function questStateOf(actor: RpgActorData, questId: string): RpgQuestState {
  return actor.quests[questId] ?? { status: 'notAccepted', progress: [] };
}

/** Recompute collect-objective progress from owned counts; promote to readyToTurnIn. */
export function refreshQuestStates(db: RpgDatabase, world: RpgWorldState, actorId: string, actor: RpgActorData): string[] {
  const readyNow: string[] = [];
  for (const [qid, qs] of Object.entries(actor.quests)) {
    if (qs.status !== 'active') continue;
    const def = questDef(db, qid);
    if (!def) continue;
    def.objectives.forEach((o, i) => {
      if (o.kind === 'collect') qs.progress[i] = Math.min(o.count, ownedCount(world, actorId, o.targetId));
    });
    if (def.objectives.every((o, i) => (qs.progress[i] ?? 0) >= o.count)) {
      qs.status = 'readyToTurnIn';
      readyNow.push(qid);
    }
  }
  return readyNow;
}

export function acceptQuest(db: RpgDatabase, world: RpgWorldState, actorId: string, actor: RpgActorData, questId: string): RpgResult<{ readyImmediately: boolean }> {
  const def = questDef(db, questId);
  if (!def) return rpgErr(RPG_ERR.QUEST_UNKNOWN, `unknown quest '${questId}'`);
  const cur = questStateOf(actor, questId);
  if (cur.status === 'turnedIn') return rpgErr(RPG_ERR.QUEST_ALREADY_TURNED_IN, `quest '${questId}' already turned in`);
  if (cur.status === 'active' || cur.status === 'readyToTurnIn') {
    return rpgErr(RPG_ERR.QUEST_ALREADY_ACCEPTED, `quest '${questId}' already accepted (${cur.status})`);
  }
  if (def.prereqQuestId) {
    const pre = questStateOf(actor, def.prereqQuestId);
    if (pre.status !== 'turnedIn') {
      return rpgErr(RPG_ERR.QUEST_PREREQ, `quest '${questId}' requires '${def.prereqQuestId}' turned in first (currently ${pre.status})`);
    }
  }
  actor.quests[questId] = { status: 'active', progress: def.objectives.map(() => 0) };
  appendLedger(world, { op: 'quest-accept', actorId, detail: questId });
  const ready = refreshQuestStates(db, world, actorId, actor);
  return rpgOk({ readyImmediately: ready.includes(questId) });
}

/** Record kill/talk/reach progress against active quests. Returns quests that became ready. */
export function questProgressEvent(
  db: RpgDatabase, world: RpgWorldState, actorId: string, actor: RpgActorData,
  kind: Exclude<QuestObjectiveKind, 'collect'>, targetId: string, amount = 1,
): RpgResult<{ readyNow: string[] }> {
  if (!Number.isInteger(amount) || amount <= 0) return rpgErr(RPG_ERR.INVALID_AMOUNT, `amount must be a positive integer, got ${amount}`);
  for (const [qid, qs] of Object.entries(actor.quests)) {
    if (qs.status !== 'active') continue;
    const def = questDef(db, qid);
    if (!def) continue;
    def.objectives.forEach((o, i) => {
      if (o.kind === kind && o.targetId === targetId) {
        qs.progress[i] = Math.min(o.count, (qs.progress[i] ?? 0) + amount);
      }
    });
  }
  appendLedger(world, { op: 'quest-progress', actorId, detail: `${kind}:${targetId}x${amount}` });
  return rpgOk({ readyNow: refreshQuestStates(db, world, actorId, actor) });
}

/**
 * Turn in a ready quest: rewards settle atomically in this one
 * operation. The quest's rewardTxId is the unique settlement
 * identifier; status turnedIn is terminal, so a second turn-in
 * (retry, double-click, replay after crash) is rejected and
 * rewards can never double-grant. If item rewards do not fit the
 * inventory, the whole turn-in rejects and the quest stays ready.
 */
export function turnInQuest(
  db: RpgDatabase, world: RpgWorldState, actorId: string, actor: RpgActorData, questId: string,
): RpgResult<{ rewardTxId: string; levelsGained: number; itemsGranted: string[] }> {
  const def = questDef(db, questId);
  if (!def) return rpgErr(RPG_ERR.QUEST_UNKNOWN, `unknown quest '${questId}'`);
  const qs = questStateOf(actor, questId);
  if (qs.status === 'turnedIn') {
    return rpgErr(RPG_ERR.QUEST_ALREADY_TURNED_IN, `quest '${questId}' already turned in (settlement ${qs.rewardTxId ?? '?'})`);
  }
  if (qs.status === 'notAccepted') return rpgErr(RPG_ERR.QUEST_NOT_ACTIVE, `quest '${questId}' has not been accepted`);
  refreshQuestStates(db, world, actorId, actor);
  const cur = actor.quests[questId]!;
  if (cur.status !== 'readyToTurnIn') {
    const missing = def.objectives
      .map((o, i) => `${o.kind}:${o.targetId} ${cur.progress[i] ?? 0}/${o.count}`)
      .join(', ');
    return rpgErr(RPG_ERR.QUEST_NOT_READY, `quest '${questId}' objectives incomplete (${missing})`);
  }
  // Pre-validate reward capacity + consumption before mutating.
  if (def.consumeOnTurnIn) {
    for (const o of def.objectives) {
      if (o.kind !== 'collect') continue;
      const have = inventoryCount(world, actorId, o.targetId)
        + storageInstances(world, actorId).filter((i) => i.defId === o.targetId).reduce((s, i) => s + i.count, 0);
      if (have < o.count) {
        return rpgErr(RPG_ERR.QUEST_NOT_READY,
          `quest '${questId}' needs ${o.count}x '${o.targetId}' unequipped to consume, have ${have} (equipped copies do not count)`);
      }
    }
  }
  const plans: { itemId: string; count: number; plan: { merges: { instanceId: string; add: number }[]; newInstances: number[] } }[] = [];
  // Simulate capacity across all reward items (consumption frees slots first).
  let slotsFreed = 0;
  if (def.consumeOnTurnIn) {
    const simWorld = structuredClone(world);
    for (const o of def.objectives) {
      if (o.kind !== 'collect') continue;
      const r = removeOwned(simWorld, actorId, o.targetId, o.count, 'quest-consume-sim', true);
      if (!r.ok) return r;
    }
    slotsFreed = inventorySlotsUsed(world, actorId) - inventorySlotsUsed(simWorld, actorId);
  }
  let extraSlots = 0;
  for (const ri of def.rewards.items) {
    const plan = planAddToInventory(db, world, actor, actorId, ri.itemId, ri.count);
    if (!plan.ok) {
      // Re-plan against capacity adjusted for consumption-freed slots and prior reward slots.
      const adjActor = { ...actor, capacity: actor.capacity + slotsFreed - extraSlots };
      const retry = planAddToInventory(db, world, adjActor, actorId, ri.itemId, ri.count);
      if (!retry.ok) {
        return rpgErr(RPG_ERR.QUEST_REWARD_NO_CAPACITY,
          `quest '${questId}' reward '${ri.itemId}' does not fit inventory; turn-in deferred, quest remains ready`);
      }
      plans.push({ itemId: ri.itemId, count: ri.count, plan: retry.value });
      extraSlots += retry.value.newInstances.length;
    } else {
      plans.push({ itemId: ri.itemId, count: ri.count, plan: plan.value });
      extraSlots += plan.value.newInstances.length;
    }
  }
  // Settle: consume, grant, mark terminal — one operation.
  if (def.consumeOnTurnIn) {
    for (const o of def.objectives) {
      if (o.kind !== 'collect') continue;
      const r = removeOwned(world, actorId, o.targetId, o.count, `quest-turnin:${questId}`, true);
      if (!r.ok) return r; // unreachable after pre-validation; kept as a guard
    }
  }
  const itemsGranted: string[] = [];
  for (const p of plans) {
    itemsGranted.push(...applyAddToInventory(world, actorId, p.itemId, p.plan, `quest:${questId}`));
  }
  actor.gold += def.rewards.gold;
  const xpRes = gainXp(db, world, actorId, actor, def.rewards.xp);
  if (!xpRes.ok) return xpRes;
  const seq = appendLedger(world, {
    op: 'quest-turnin', actorId, goldDelta: def.rewards.gold,
    detail: `${questId} xp+${def.rewards.xp} items:${itemsGranted.join(',') || '-'}`,
  });
  cur.status = 'turnedIn';
  cur.rewardTxId = `qr-${seq}`;
  return rpgOk({ rewardTxId: cur.rewardTxId, levelsGained: xpRes.value.levelsGained, itemsGranted });
}

// ---- battle ------------------------------------------------------------------------

export const BATTLE_LOG_CAP = 200;

function pushLog(battle: RpgBattleData, line: string): void {
  battle.log.push(line);
  if (battle.log.length > BATTLE_LOG_CAP) battle.log.splice(0, battle.log.length - BATTLE_LOG_CAP);
}

function combatantStats(c: Combatant): RpgStats {
  // Effective stats = start-of-battle snapshot with status pcts applied.
  const out = { ...c.stats };
  let atkPct = 0;
  let defPct = 0;
  for (const fx of c.statusEffects) {
    if (fx.kind === 'atkUp') atkPct += fx.power;
    else if (fx.kind === 'atkDown') atkPct -= fx.power;
    else if (fx.kind === 'defUp') defPct += fx.power;
    else if (fx.kind === 'defDown') defPct -= fx.power;
  }
  out.atk = Math.max(0, Math.floor((out.atk * (100 + atkPct)) / 100));
  out.def = Math.max(0, Math.floor((out.def * (100 + defPct)) / 100));
  return out;
}

export interface BattleStartResult { battle: RpgBattleData }

/**
 * Create a battle. Party combatants snapshot derived stats now;
 * equipment changes are rejected while a battle is active, so the
 * snapshot cannot go stale. Turn order: spd desc, party before
 * enemies on ties, then cid. The RNG state lives in the battle
 * record — saves store it, so a restored battle continues the
 * exact same random stream (RPG-10).
 */
export function createBattle(
  db: RpgDatabase, world: RpgWorldState,
  party: { entityId: string; actor: RpgActorData }[],
  enemyDefIds: string[], seed: number, encounterId: string,
  enemyEntityIds: string[] = [], fleeAllowed = true,
): RpgResult<BattleStartResult> {
  if (party.length === 0) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, 'battle needs at least one party member');
  if (enemyDefIds.length === 0) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, 'battle needs at least one enemy');
  if (!nonNegInt(seed) || seed > 0xffffffff) return rpgErr(RPG_ERR.INVALID_AMOUNT, `seed must be a uint32, got ${seed}`);
  const combatants: Combatant[] = [];
  for (const p of party) {
    if (p.actor.hp <= 0) return rpgErr(RPG_ERR.ACTOR_DEAD, `party member '${p.entityId}' is dead and cannot battle`);
    const stats = deriveStats(db, world, p.entityId, p.actor);
    combatants.push({
      cid: `p:${p.entityId}`, side: 'party', entityId: p.entityId,
      name: p.entityId, level: p.actor.level,
      hp: p.actor.hp, maxHp: stats.maxHp, mp: p.actor.mp, maxMp: stats.maxMp,
      stats, statusEffects: structuredClone(p.actor.statusEffects),
      alive: true, defending: false, skills: [...p.actor.learnedSkills],
    });
  }
  enemyDefIds.forEach((defId, i) => {
    const def = enemyDef(db, defId);
    if (!def) throw new Error(`unknown enemy '${defId}'`);
    combatants.push({
      cid: `e:${i}:${defId}`, side: 'enemy', defId,
      name: def.name, level: def.level,
      hp: def.stats.maxHp, maxHp: def.stats.maxHp, mp: def.stats.maxMp, maxMp: def.stats.maxMp,
      stats: structuredClone(def.stats), statusEffects: [],
      alive: true, defending: false, skills: [...def.skills],
    });
  });
  const turnOrder = [...combatants]
    .sort((a, b) => (b.stats.spd - a.stats.spd) || (a.side === b.side ? a.cid.localeCompare(b.cid) : a.side === 'party' ? -1 : 1))
    .map((c) => c.cid);
  const battle: RpgBattleData = {
    active: true, encounterId, seed: seed >>> 0, rngState: seed >>> 0,
    round: 1, turnIndex: 0, turnOrder, combatants,
    phase: 'active', settled: false, kills: [], enemyEntityIds: [...enemyEntityIds],
    fleeAllowed, log: [],
  };
  pushLog(battle, `battle start: ${encounterId} (seed ${seed >>> 0})`);
  return rpgOk({ battle });
}

export function currentCombatant(battle: RpgBattleData): Combatant | null {
  if (!battle.active || battle.phase !== 'active') return null;
  const cid = battle.turnOrder[battle.turnIndex];
  return battle.combatants.find((c) => c.cid === cid) ?? null;
}

function aliveSide(battle: RpgBattleData, side: 'party' | 'enemy'): Combatant[] {
  return battle.combatants.filter((c) => c.side === side && c.alive);
}

function syncPartyVitals(battle: RpgBattleData, actors: Record<string, RpgActorData>): void {
  for (const c of battle.combatants) {
    if (c.side !== 'party' || !c.entityId) continue;
    const actor = actors[c.entityId];
    if (!actor) continue;
    actor.hp = c.hp;
    actor.mp = c.mp;
    actor.statusEffects = structuredClone(c.statusEffects);
  }
}

function applyDamage(battle: RpgBattleData, target: Combatant, raw: number): number {
  let dmg = Math.max(1, Math.floor(raw));
  if (target.defending) dmg = Math.max(1, Math.floor(dmg / 2));
  target.hp = Math.max(0, target.hp - dmg);
  if (target.hp === 0 && target.alive) {
    target.alive = false;
    target.defending = false;
    pushLog(battle, `${target.name} is defeated`);
    if (target.side === 'enemy' && target.defId) battle.kills.push(target.defId);
  }
  return dmg;
}

function applyHeal(target: Combatant, amount: number): number {
  const before = target.hp;
  target.hp = Math.min(target.maxHp, target.hp + Math.max(0, Math.floor(amount)));
  return target.hp - before;
}

function applyStatus(battle: RpgBattleData, target: Combatant, status: { kind: StatusKind; turns: number; power: number; chancePct: number }): boolean {
  const roll = rngPct(battle.rngState);
  battle.rngState = roll.state;
  if (roll.value >= status.chancePct) {
    pushLog(battle, `${target.name} resists ${status.kind} (roll ${roll.value})`);
    return false;
  }
  const existing = target.statusEffects.find((s) => s.kind === status.kind);
  if (existing) {
    existing.turnsLeft = Math.max(existing.turnsLeft, status.turns);
    existing.power = Math.max(existing.power, status.power);
  } else {
    target.statusEffects.push({ kind: status.kind, turnsLeft: status.turns, power: status.power });
  }
  pushLog(battle, `${target.name} afflicted with ${status.kind} (roll ${roll.value})`);
  return true;
}

/** Round-end status ticks: poison/regen apply, durations decrement, expired removed. */
function tickStatusEffects(battle: RpgBattleData): void {
  for (const c of battle.combatants) {
    if (!c.alive) { c.statusEffects = []; continue; }
    for (const fx of c.statusEffects) {
      if (fx.kind === 'poison') {
        const dmg = applyDamage(battle, c, fx.power);
        pushLog(battle, `${c.name} takes ${dmg} poison damage`);
        if (!c.alive) break;
      } else if (fx.kind === 'regen') {
        const healed = applyHeal(c, fx.power);
        pushLog(battle, `${c.name} regenerates ${healed} HP`);
      }
    }
    c.statusEffects = c.statusEffects
      .map((fx) => ({ ...fx, turnsLeft: fx.turnsLeft - 1 }))
      .filter((fx) => fx.turnsLeft > 0);
  }
}

function checkBattleEnd(battle: RpgBattleData): void {
  if (battle.phase !== 'active') return;
  if (aliveSide(battle, 'enemy').length === 0) {
    battle.phase = 'victory';
    pushLog(battle, 'victory');
  } else if (aliveSide(battle, 'party').length === 0) {
    battle.phase = 'defeat';
    pushLog(battle, 'defeat');
  }
}

function advanceTurn(battle: RpgBattleData): void {
  checkBattleEnd(battle);
  if (battle.phase !== 'active') return;
  for (let i = 0; i < battle.turnOrder.length; i++) {
    battle.turnIndex++;
    if (battle.turnIndex >= battle.turnOrder.length) {
      battle.turnIndex = 0;
      battle.round++;
      tickStatusEffects(battle);
      checkBattleEnd(battle);
      if (battle.phase !== 'active') return;
      pushLog(battle, `round ${battle.round}`);
    }
    const c = battle.combatants.find((x) => x.cid === battle.turnOrder[battle.turnIndex]);
    if (c?.alive) {
      c.defending = false;
      return;
    }
  }
}

function resolveHit(
  battle: RpgBattleData, attacker: Combatant, target: Combatant, stat: 'atk' | 'mag', power: number, label: string,
): void {
  const aStats = combatantStats(attacker);
  const tStats = combatantStats(target);
  const varRoll = rngInt(battle.rngState, -10, 10);
  battle.rngState = varRoll.state;
  const critRoll = rngPct(battle.rngState);
  battle.rngState = critRoll.state;
  const critChance = 5 + Math.floor(aStats.luk / 10);
  const crit = critRoll.value < critChance;
  let raw = Math.floor((Math.floor((aStats[stat] * power) / 100) * (100 + varRoll.value)) / 100) - Math.floor(tStats.def / 2);
  if (crit) raw = Math.floor((raw * 150) / 100);
  const dmg = applyDamage(battle, target, raw);
  pushLog(battle, `${attacker.name} ${label} ${target.name} for ${dmg}${crit ? ' (critical)' : ''} [var ${varRoll.value}, crit roll ${critRoll.value}]`);
}

function resolveHeal(battle: RpgBattleData, caster: Combatant, target: Combatant, power: number, label: string): void {
  const stats = combatantStats(caster);
  const varRoll = rngInt(battle.rngState, -10, 10);
  battle.rngState = varRoll.state;
  const amount = Math.floor((Math.floor((stats.mag * power) / 100) * (100 + varRoll.value)) / 100);
  const healed = applyHeal(target, amount);
  pushLog(battle, `${caster.name} ${label} ${target.name} for ${healed} [var ${varRoll.value}]`);
}

/**
 * Resolve ONE combatant action. Turn order is enforced: acting
 * out of turn is a named rejection, so NPC/AI intents can never
 * write authoritative battle results directly (RPG-11). Party
 * vitals write back to actor records inside the same operation, so
 * every persisted state is consistent (mid-battle save semantics:
 * save points are exactly these turn-atomic boundaries).
 */
export function applyBattleAction(
  db: RpgDatabase, world: RpgWorldState,
  actors: Record<string, RpgActorData>, battle: RpgBattleData, action: BattleAction,
): RpgResult<{ phase: BattlePhase }> {
  if (!battle.active) return rpgErr(RPG_ERR.BATTLE_NOT_ACTIVE, 'no active battle');
  if (battle.phase !== 'active') return rpgErr(RPG_ERR.BATTLE_NOT_SETTLEABLE, `battle phase is ${battle.phase}; settle it first`);
  const current = currentCombatant(battle);
  if (!current) return rpgErr(RPG_ERR.BATTLE_NOT_ACTIVE, 'battle has no current combatant');
  if (action.actorCid !== current.cid) {
    return rpgErr(RPG_ERR.BATTLE_OUT_OF_TURN, `it is ${current.cid}'s turn, not ${action.actorCid}'s`);
  }
  const actor = current;
  const findTarget = (cid: string | undefined, wantSide: 'party' | 'enemy' | 'any'): RpgResult<Combatant> => {
    if (!cid) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, 'action needs a target');
    const t = battle.combatants.find((c) => c.cid === cid);
    if (!t) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, `target '${cid}' does not exist`);
    if (!t.alive) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, `target '${cid}' is already defeated`);
    if (wantSide !== 'any' && t.side !== wantSide) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, `target '${cid}' must be on the ${wantSide} side`);
    return rpgOk(t);
  };

  switch (action.kind) {
    case 'attack': {
      const t = findTarget(action.targetCid, actor.side === 'party' ? 'enemy' : 'party');
      if (!t.ok) return t;
      resolveHit(battle, actor, t.value, 'atk', 100, 'attacks');
      break;
    }
    case 'defend': {
      actor.defending = true;
      pushLog(battle, `${actor.name} defends`);
      break;
    }
    case 'flee': {
      if (!battle.fleeAllowed) return rpgErr(RPG_ERR.BATTLE_FLEE_FORBIDDEN, `cannot flee from encounter '${battle.encounterId}'`);
      if (actor.side !== 'party') return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, 'only the party can flee');
      const avg = (list: Combatant[]): number => list.reduce((s, c) => s + c.stats.spd, 0) / Math.max(1, list.length);
      const chance = Math.max(10, Math.min(95, 50 + Math.floor((avg(aliveSide(battle, 'party')) - avg(aliveSide(battle, 'enemy'))) * 2)));
      const roll = rngPct(battle.rngState);
      battle.rngState = roll.state;
      if (roll.value < chance) {
        battle.phase = 'fled';
        pushLog(battle, `party fled (roll ${roll.value} < ${chance})`);
      } else {
        pushLog(battle, `flee failed (roll ${roll.value} >= ${chance})`);
      }
      break;
    }
    case 'skill': {
      const def = skillDef(db, action.skillId);
      if (!def) return rpgErr(RPG_ERR.UNKNOWN_DEF, `unknown skill '${action.skillId}'`);
      if (!actor.skills.includes(action.skillId)) {
        return rpgErr(RPG_ERR.SKILL_NOT_LEARNED, `${actor.name} has not learned '${action.skillId}'`);
      }
      if (actor.mp < def.mpCost) {
        return rpgErr(RPG_ERR.INSUFFICIENT_MP, `skill '${def.id}' costs ${def.mpCost} MP, ${actor.name} has ${actor.mp}`);
      }
      const foes = aliveSide(battle, actor.side === 'party' ? 'enemy' : 'party');
      const allies = aliveSide(battle, actor.side);
      let targets: Combatant[] = [];
      if (def.target === 'allEnemies') targets = foes;
      else if (def.target === 'allAllies') targets = allies;
      else if (def.target === 'self') targets = [actor];
      else {
        const want = def.target === 'enemy' ? (actor.side === 'party' ? 'enemy' : 'party') : actor.side;
        const t = findTarget(action.targetCid, want);
        if (!t.ok) return t;
        targets = [t.value];
      }
      actor.mp -= def.mpCost;
      for (const t of targets) {
        if (def.kind === 'damage') resolveHit(battle, actor, t, def.stat, def.power, `uses ${def.name} on`);
        else if (def.kind === 'heal') resolveHeal(battle, actor, t, def.power, `uses ${def.name} on`);
        if (def.status && t.alive) applyStatus(battle, t, def.status);
        if (def.kind === 'status' && !def.status) pushLog(battle, `${actor.name} uses ${def.name}`);
      }
      break;
    }
    case 'item': {
      if (actor.side !== 'party' || !actor.entityId) {
        return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, 'only party members can use items');
      }
      const targetCid = action.targetCid ?? actor.cid;
      const t = findTarget(targetCid, 'party');
      if (!t.ok) return t;
      const userActor = actors[actor.entityId];
      const targetActor = t.value.entityId ? actors[t.value.entityId] : undefined;
      if (!userActor || !targetActor) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, 'item target actor record missing');
      // Mirror combatant vitals into actor records, use, mirror back.
      syncPartyVitals(battle, actors);
      const used = useConsumable(db, world, actor.entityId, action.instanceId, t.value.entityId!, targetActor);
      if (!used.ok) return used;
      t.value.hp = targetActor.hp;
      t.value.mp = targetActor.mp;
      t.value.statusEffects = structuredClone(targetActor.statusEffects);
      pushLog(battle, `${actor.name} uses item on ${t.value.name} (hp+${used.value.healedHp} mp+${used.value.healedMp})`);
      break;
    }
    default:
      return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, `unknown battle action '${(action as { kind: string }).kind}'`);
  }

  syncPartyVitals(battle, actors);
  if (battle.phase === 'active') advanceTurn(battle);
  syncPartyVitals(battle, actors);
  return rpgOk({ phase: battle.phase });
}

export interface BattleSettleResult {
  outcome: 'victory' | 'defeat' | 'fled';
  settleTxId: string;
  xpGained: number;
  levelsGained: number;
  goldDelta: number;
  dropsGranted: string[];
  dropsOnGround: string[];
  questsReady: string[];
}

/**
 * Settle a finished battle exactly once. Victory: XP/gold/drops/
 * kill-quest progress land atomically; drops that do not fit the
 * inventory become ground instances at the battle location
 * (ledger-recorded, never lost). Defeat: documented gold loss +
 * vitals floor. Fled: vitals as-is. A second settle is rejected —
 * including after a crash+recovery, because `settled` and the
 * rewards are written by the same WAL-committed command.
 */
export function settleBattle(
  db: RpgDatabase, world: RpgWorldState,
  actors: Record<string, RpgActorData>, battle: RpgBattleData,
  leaderId: string, groundSceneId: string, groundX: number, groundY: number,
): RpgResult<BattleSettleResult> {
  if (!battle.active) return rpgErr(RPG_ERR.BATTLE_NOT_ACTIVE, 'no active battle to settle');
  if (battle.settled) return rpgErr(RPG_ERR.BATTLE_ALREADY_SETTLED, `battle '${battle.encounterId}' already settled (${battle.settleTxId ?? '?'})`);
  if (battle.phase === 'active' || battle.phase === 'idle') {
    return rpgErr(RPG_ERR.BATTLE_NOT_SETTLEABLE, `battle phase is ${battle.phase}; finish the battle first`);
  }
  const leader = actors[leaderId];
  if (!leader) return rpgErr(RPG_ERR.BATTLE_INVALID_TARGET, `party leader '${leaderId}' actor record missing`);
  const outcome = battle.phase;
  let xpGained = 0;
  let levelsGained = 0;
  let goldDelta = 0;
  const dropsGranted: string[] = [];
  const dropsOnGround: string[] = [];
  const questsReady: string[] = [];

  syncPartyVitals(battle, actors);
  if (outcome === 'victory') {
    let xp = 0;
    let gold = 0;
    for (const c of battle.combatants) {
      if (c.side !== 'enemy' || !c.defId) continue;
      const def = enemyDef(db, c.defId)!;
      xp += def.xpReward;
      gold += def.goldReward;
    }
    // Drops rolled with the battle RNG in combatant/drop order.
    const dropPlan: { itemId: string; count: number }[] = [];
    for (const c of battle.combatants) {
      if (c.side !== 'enemy' || !c.defId) continue;
      const def = enemyDef(db, c.defId)!;
      for (const dr of def.drops) {
        const roll = rngPct(battle.rngState);
        battle.rngState = roll.state;
        pushLog(battle, `drop roll ${dr.itemId}: ${roll.value} vs ${dr.chancePct}`);
        if (roll.value < dr.chancePct) dropPlan.push({ itemId: dr.itemId, count: dr.count });
      }
    }
    xpGained = xp;
    goldDelta = gold;
    leader.gold += gold;
    const xr = gainXp(db, world, leaderId, leader, xp);
    if (!xr.ok) return xr;
    levelsGained = xr.value.levelsGained;
    for (const dp of dropPlan) {
      const add = addToInventory(db, world, leader, leaderId, dp.itemId, dp.count, `drop:${battle.encounterId}`);
      if (add.ok) {
        dropsGranted.push(...add.value);
      } else {
        // Inventory full: the drop lands on the ground, never lost.
        const g = createInstance(world, dp.itemId, dp.count,
          { kind: 'ground', sceneId: groundSceneId, dropId: `drop-${battle.encounterId}-${world.nextInstanceSeq}`, x: groundX, y: groundY },
          `drop:${battle.encounterId}`);
        dropsOnGround.push(g.instanceId);
        appendLedger(world, { op: 'drop-ground', actorId: leaderId, instanceId: g.instanceId, defId: dp.itemId, count: dp.count, detail: 'inventory full at settle' });
      }
    }
    for (const killDefId of battle.kills) {
      const pr = questProgressEvent(db, world, leaderId, leader, 'kill', killDefId, 1);
      if (pr.ok) questsReady.push(...pr.value.readyNow);
    }
  } else if (outcome === 'defeat') {
    const loss = Math.floor((leader.gold * world.defeatGoldLossPct) / 100);
    leader.gold -= loss;
    goldDelta = -loss;
    const stats = deriveStats(db, world, leaderId, leader);
    leader.hp = Math.max(1, Math.floor(stats.maxHp / 2));
    leader.mp = Math.floor(stats.maxMp / 2);
    leader.statusEffects = [];
    pushLog(battle, `defeat penalty: -${loss} gold, vitals restored to half`);
  }
  const seq = appendLedger(world, {
    op: 'battle-settle', actorId: leaderId, goldDelta,
    detail: `${battle.encounterId} ${outcome} xp+${xpGained} drops:${dropsGranted.join(',') || '-'} ground:${dropsOnGround.join(',') || '-'}`,
  });
  battle.settled = true;
  battle.settleTxId = `bs-${seq}`;
  battle.active = false;
  pushLog(battle, `settled (${battle.settleTxId})`);
  return rpgOk({
    outcome, settleTxId: battle.settleTxId, xpGained, levelsGained, goldDelta,
    dropsGranted, dropsOnGround, questsReady: [...new Set(questsReady)],
  });
}
