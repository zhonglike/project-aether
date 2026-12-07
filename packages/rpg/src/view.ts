// G1 view models: pure projections of authoritative RPG state
// for the player HUD/panels and the editor. They read state and
// compute display values (including derived stats via the single
// deriveStats formula); they never write state.
import {
  deriveStats, equipmentOf, inventoryInstances, itemDef, questDef,
  shopDef, storageInstances, xpNeedForLevel, classDef,
  type Combatant, type EquipSlot, type RpgActorData, type RpgBattleData,
  type RpgDatabase, type ItemInstance, type RpgStats, type RpgWorldState,
} from '@aether/engine-core';

export interface HudView {
  level: number;
  xp: number;
  xpNeed: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  gold: number;
  skillPoints: number;
  stats: RpgStats;
  statusEffects: { kind: string; turnsLeft: number }[];
}

export function buildHudView(db: RpgDatabase, world: RpgWorldState, actorId: string, actor: RpgActorData): HudView {
  const stats = deriveStats(db, world, actorId, actor);
  const cls = classDef(db, actor.classId);
  return {
    level: actor.level,
    xp: actor.xp,
    xpNeed: cls ? xpNeedForLevel(cls, actor.level) : 0,
    hp: actor.hp,
    maxHp: stats.maxHp,
    mp: actor.mp,
    maxMp: stats.maxMp,
    gold: actor.gold,
    skillPoints: actor.skillPoints,
    stats,
    statusEffects: actor.statusEffects.map((s) => ({ kind: s.kind, turnsLeft: s.turnsLeft })),
  };
}

export interface InventoryEntry {
  instanceId: string;
  itemId: string;
  name: string;
  kind: string;
  count: number;
  slot: EquipSlot | null;
  sellable: boolean;
  price: number;
}

function entryOf(db: RpgDatabase, inst: ItemInstance): InventoryEntry {
  const def = itemDef(db, inst.defId);
  return {
    instanceId: inst.instanceId,
    itemId: inst.defId,
    name: def?.name ?? inst.defId,
    kind: def?.kind ?? 'material',
    count: inst.count,
    slot: def?.slot ?? null,
    sellable: def?.sellable ?? false,
    price: def?.price ?? 0,
  };
}

export interface InventoryView {
  items: InventoryEntry[];
  storage: InventoryEntry[];
  equipment: Record<EquipSlot, InventoryEntry | null>;
  capacity: number;
  usedSlots: number;
  storageCapacity: number;
  storageUsed: number;
}

export function buildInventoryView(db: RpgDatabase, world: RpgWorldState, actorId: string, actor: RpgActorData): InventoryView {
  const inv = inventoryInstances(world, actorId);
  const storage = storageInstances(world, actorId);
  const eq = equipmentOf(world, actorId);
  const equipment = {} as Record<EquipSlot, InventoryEntry | null>;
  for (const slot of Object.keys(eq) as EquipSlot[]) {
    equipment[slot] = eq[slot] ? entryOf(db, eq[slot]!) : null;
  }
  return {
    items: inv.map((i) => entryOf(db, i)),
    storage: storage.map((i) => entryOf(db, i)),
    equipment,
    capacity: actor.capacity,
    usedSlots: inv.length,
    storageCapacity: actor.storageCapacity,
    storageUsed: storage.length,
  };
}

export interface QuestView {
  questId: string;
  title: string;
  status: string;
  objectives: { kind: string; targetId: string; current: number; needed: number; done: boolean }[];
}

export function buildQuestViews(db: RpgDatabase, actor: RpgActorData): QuestView[] {
  const out: QuestView[] = [];
  for (const [questId, q] of Object.entries(actor.quests)) {
    const def = questDef(db, questId);
    if (!def) continue;
    out.push({
      questId,
      title: def.title,
      status: q.status,
      objectives: def.objectives.map((o, i) => ({
        kind: o.kind,
        targetId: o.targetId,
        current: Math.min(q.progress[i] ?? 0, o.count),
        needed: o.count,
        done: (q.progress[i] ?? 0) >= o.count,
      })),
    });
  }
  return out.sort((a, b) => a.questId.localeCompare(b.questId));
}

export interface ShopEntryView {
  itemId: string;
  name: string;
  price: number;
  stock: number | null;
  affordable: boolean;
}

export interface ShopView {
  shopId: string;
  name: string;
  gold: number;
  sellRatePct: number;
  entries: ShopEntryView[];
}

export function buildShopView(db: RpgDatabase, world: RpgWorldState, shopId: string, actor: RpgActorData): ShopView | null {
  const shop = shopDef(db, shopId);
  if (!shop) return null;
  return {
    shopId,
    name: shop.name,
    gold: actor.gold,
    sellRatePct: shop.sellRatePct,
    entries: shop.stock.map((s) => {
      const def = itemDef(db, s.itemId);
      const stock = s.stock === null ? null : (world.shopStock[shopId]?.[s.itemId] ?? s.stock);
      return {
        itemId: s.itemId,
        name: def?.name ?? s.itemId,
        price: def?.price ?? 0,
        stock,
        affordable: actor.gold >= (def?.price ?? 0),
      };
    }),
  };
}

export interface BattleCombatantView {
  cid: string;
  name: string;
  side: string;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  alive: boolean;
  isCurrent: boolean;
  statusEffects: { kind: string; turnsLeft: number }[];
}

export interface BattleView {
  phase: string;
  round: number;
  currentCid: string | null;
  combatants: BattleCombatantView[];
  log: string[];
  settled: boolean;
}

function combatantView(c: Combatant, currentCid: string | null): BattleCombatantView {
  return {
    cid: c.cid,
    name: c.name,
    side: c.side,
    hp: c.hp,
    maxHp: c.stats.maxHp,
    mp: c.mp,
    maxMp: c.stats.maxMp,
    alive: c.alive,
    isCurrent: c.cid === currentCid,
    statusEffects: c.statusEffects.map((s) => ({ kind: s.kind, turnsLeft: s.turnsLeft })),
  };
}

export function buildBattleView(battle: RpgBattleData): BattleView {
  const currentCid = battle.phase === 'active' ? (battle.turnOrder[battle.turnIndex] ?? null) : null;
  return {
    phase: battle.phase,
    round: battle.round,
    currentCid,
    combatants: battle.combatants.map((c) => combatantView(c, currentCid)),
    log: [...battle.log],
    settled: battle.settled,
  };
}
