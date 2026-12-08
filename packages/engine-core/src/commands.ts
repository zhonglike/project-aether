// Command definitions: canonical footprint derivation, validation, application.
// Apply functions mutate a draft state; the executor diffs drafts into deltas.
import { AetherError, ERR } from './errors.js';
import type { ComponentRegistry, EntityData, SceneData } from './scene.js';
import { emptyEntity } from './scene.js';
import {
  terrainHeightAt, applyBrush, paintSplat, carveChannel, flattenPath, flattenBasin,
  gridFromArray, gridWorldRect, setVertex, worldToVertex, flattenRect, rectCornerHeights, sampleHeight,
  type BrushMode, type PathPoint,
} from './terrain.js';
import { riverWaterLevel, bridgeDeckHeight, planTown, type BuildingPlan } from './world-plan.js';
import { generateTerrain, terrainFromDescription, type TerrainPreset } from './terrain-gen.js';
import type { Footprint, Scope } from './footprints.js';
import { stateHash, validateSceneData } from './serialize.js';
import {
  validateStateMachine, validateAnimatorComponent, normalizeStateMachine,
  defaultAnimParameters, type AnimStateMachineDef,
} from './animation.js';
import {
  validateTileset, validateTilemapData, validateSpriteRenderer,
  validateCamera2D, validateCollider2D, validatePaintEdits,
  type TilemapData, type TilesetDef, type PaintEdit,
} from './two-d.js';
import {
  emptyRpgWorld, validateRpgDatabase, validateRpgWorld, validateRpgActor,
  validateRpgBattle, validateRpgNpc, validateRpgEnemy, validateRpgSettings,
  deriveStats, clampVitals, gainXp, adjustGold, addToInventory, removeOwned, equipInstance,
  unequipSlot, useConsumable, buyItem, sellItem, storeInstance, retrieveInstance,
  pickupInstance, dropInstance, splitInstance, learnSkill, acceptQuest,
  questProgressEvent, turnInQuest, refreshQuestStates, createBattle,
  applyBattleAction, settleBattle, createInstance, terminateInstance,
  inventoryInstances, equipmentOf, appendLedger, classDef, itemDef, questDef,
  RPG_ERR, type RpgWorldState, type RpgDatabase, type RpgActorData,
  type RpgBattleData, type BattleAction, type EquipSlot, type RpgResult,
} from './rpg.js';
import {
  emptyCardsWorld, validateCardsDatabase, validateCardsWorld,
  startMatch, mulligan, playCard, attack, endTurn, concede,
  CARDS_ERR, type CardsWorldState, type CardsDatabase, type CardsResult,
  type CardsSeatConfig, type PlayTarget,
} from './cards.js';
import {
  emptyRacingWorld, validateRacingDatabase, racingWorldOfScene, writeRacingWorld,
  createRace, recordCheckpointPassAt, pauseRaceAt, resumeRaceAt, recordRespawn, settleRaceAt,
  RACING_ERR, type RacingWorldState, type RacingDatabase, type RacingResult,
  type RaceState, type RacingEntryConfig,
} from './racing.js';
import {
  validateRtsDatabase, createRtsMatch, buildTower, sellTower, upgradeTower,
  startWave, settleKill, settleLeak, clearWave, pauseMatch, resumeMatch,
  settleMatch, applyRtsSessionStep, rtsAnchorsOfScene, writeRtsMatch,
  RTS_ERR, type RtsDatabase, type RtsMatchState, type RtsResult,
  type RtsSessionStepArgs,
} from './rts.js';
import {
  emptyRhythmWorld, setRhythmDatabase, upsertRhythmChart, deleteRhythmChart,
  startRhythmPlay, applyRhythmSessionStep, abandonRhythmPlay,
  RHY_ERR, type RhythmWorldState, type RhythmDatabase, type RhythmChart,
  type RhythmResult, type RhythmInput,
} from './rhythm.js';
import {
  validateVoxelDatabase, createVoxelWorld, setVoxelWorldDatabase,
  setBlockInWorld, applyBlockEdits, clearChunkEdits, applyVoxelSessionStep,
  voxelAnchorsOfScene, writeVoxelWorld,
  VOX_ERR, type VoxelWorldDatabase, type VoxelWorld, type VoxelResult,
  type BlockEdit, type VoxelSessionEdit,
} from './voxel.js';

export interface AssetRef { assetId: string; contentHash?: string | undefined }

export type Precondition =
  | { kind: 'fieldEquals'; entityId: string; componentType: string; field: string; value: unknown }
  | { kind: 'entityExists'; entityId: string }
  | { kind: 'entityAbsent'; entityId: string }
  | { kind: 'settingEquals'; key: string; value: unknown }
  | { kind: 'terrainHeightEquals'; x: number; z: number; value: number };

export interface CommandContext {
  registry: ComponentRegistry;
}

export interface CommandDef {
  type: string;
  capability: string;
  determinism: 'DETERMINISTIC' | 'RESULT_RECORDED';
  /** Resolve params that must be canonical before footprinting (e.g. generated IDs). */
  canonicalize?: (params: Record<string, unknown>, state: SceneData) => Record<string, unknown>;
  footprint: (params: Record<string, unknown>, state: SceneData) => Footprint;
  validate: (params: Record<string, unknown>, state: SceneData, ctx: CommandContext) => void;
  apply: (params: Record<string, unknown>, state: SceneData, ctx: CommandContext) => void;
  /** Recompute params against current state for rebase; return null if impossible. */
  revalidate?: (params: Record<string, unknown>, state: SceneData) => Record<string, unknown> | null;
  assetRefs?: (params: Record<string, unknown>) => AssetRef[];
}

export function checkPrecondition(p: Precondition, state: SceneData): boolean {
  switch (p.kind) {
    case 'entityExists': return p.entityId in state.entities;
    case 'entityAbsent': return !(p.entityId in state.entities);
    case 'settingEquals': return JSON.stringify(state.settings[p.key]) === JSON.stringify(p.value);
    case 'terrainHeightEquals': return terrainHeight(state, p.x, p.z) === p.value;
    case 'fieldEquals': {
      const e = state.entities[p.entityId];
      if (!e) return false;
      const v = p.componentType === '@entity'
        ? (e as unknown as Record<string, unknown>)[p.field]
        : e.components[p.componentType]?.[p.field];
      return JSON.stringify(v) === JSON.stringify(p.value);
    }
  }
}

export function terrainHeight(state: SceneData, x: number, z: number): number {
  return terrainHeightAt(state.terrain, x, z);
}

function mustEntity(state: SceneData, id: string): EntityData {
  const e = state.entities[id];
  if (!e) throw new AetherError(ERR.UNKNOWN_ENTITY, `entity ${id} does not exist`, { entityId: id });
  return e;
}

/** M9 lock guard: locked entities reject edits (Undo applies deltas directly, unaffected). */
function mustUnlocked(state: SceneData, id: string): void {
  const e = mustEntity(state, id);
  if (e.locked === true) throw new AetherError(ERR.VALIDATION, `entity ${id} is locked`, { entityId: id });
}

function str(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== 'string' || v.length === 0) throw new AetherError(ERR.VALIDATION, `param ${key} must be a non-empty string`);
  return v;
}
function num(params: Record<string, unknown>, key: string): number {
  const v = params[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new AetherError(ERR.VALIDATION, `param ${key} must be a finite number`);
  return v;
}

const cell = (x: number, z: number) => ({ x0: Math.floor(x), z0: Math.floor(z), x1: Math.floor(x), z1: Math.floor(z) });

function pathPoints(params: Record<string, unknown>): PathPoint[] {
  const raw = params['points'];
  if (!Array.isArray(raw)) throw new AetherError(ERR.VALIDATION, 'param points must be an array of {x,z}');
  return raw.map((p, i) => {
    const r = p as Record<string, unknown>;
    if (typeof r?.['x'] !== 'number' || typeof r?.['z'] !== 'number') {
      throw new AetherError(ERR.VALIDATION, `points[${i}] must have numeric x and z`);
    }
    return { x: r['x'] as number, z: r['z'] as number };
  });
}

function mustAbsent(state: SceneData, id: string): void {
  if (state.entities[id]) throw new AetherError(ERR.VALIDATION, `entity ${id} already exists`);
}

function pointParam(params: Record<string, unknown>, key: string): PathPoint {
  const r = params[key] as Record<string, unknown> | undefined;
  if (!r || typeof r['x'] !== 'number' || typeof r['z'] !== 'number') {
    throw new AetherError(ERR.VALIDATION, `param ${key} must be {x,z}`);
  }
  return { x: r['x'] as number, z: r['z'] as number };
}

/** Place a building: flatten its pad, sink a foundation to the lowest corner. */
function applyBuilding(state: SceneData, ctx: CommandContext, entityId: string, plan: BuildingPlan, name: string): void {
  const grid = state.terrain.grid!;
  const rotRad = (plan.rotationY * Math.PI) / 180;
  const cornersBefore = rectCornerHeights(grid, plan.x, plan.z, plan.width / 2, plan.depth / 2, rotRad);
  const target = sampleHeight(grid, plan.x, plan.z);
  flattenRect(grid, plan.x, plan.z, plan.width / 2 + 2.0, plan.depth / 2 + 2.0, rotRad, target, 3);
  const foundationDepth = Math.max(0.5, target - Math.min(...cornersBefore) + 0.5);
  const e = emptyEntity(entityId, name);
  e.components['Transform'] = ctx.registry.create('Transform', {
    position: { x: plan.x, y: target, z: plan.z },
    rotation: { x: 0, y: plan.rotationY, z: 0 },
  });
  e.components['Building'] = ctx.registry.create('Building', {
    width: plan.width, depth: plan.depth, height: plan.height, foundationDepth,
    roofStyle: plan.roofStyle, wallColor: plan.wallColor, roofColor: plan.roofColor,
  });
  e.components['Collider'] = ctx.registry.create('Collider', {
    shape: 'box', size: { x: plan.width, y: plan.height, z: plan.depth },
  });
  state.entities[e.id] = e;
}


// ---- M9 Prefab -------------------------------------------------------------
export interface PrefabTemplateNode {
  localId: string;
  name: string;
  parentLocalId: string | null;
  tags: string[];
  visible?: boolean;
  layer?: string;
  components: Record<string, Record<string, unknown>>;
}
export interface PrefabDef {
  name: string;
  version: number;
  rootLocalId: string;
  template: PrefabTemplateNode[];
}
export type PrefabOverrides = Record<string, Record<string, Record<string, unknown>>>;

function prefabsOf(state: SceneData): Record<string, PrefabDef> {
  const p = state.settings['prefabs'];
  return (p && typeof p === 'object' ? p : {}) as Record<string, PrefabDef>;
}
function mustPrefab(state: SceneData, prefabId: string): PrefabDef {
  const def = prefabsOf(state)[prefabId];
  if (!def) throw new AetherError(ERR.VALIDATION, `prefab ${prefabId} not found`, { prefabId });
  return def;
}
function snapshotTemplate(state: SceneData, sourceId: string): PrefabTemplateNode[] {
  const nodes: PrefabTemplateNode[] = [];
  const walk = (id: string, parentLocalId: string | null) => {
    const e = mustEntity(state, id);
    const components: Record<string, Record<string, unknown>> = {};
    for (const [type, data] of Object.entries(e.components)) {
      if (type === 'PrefabInstance' || type === 'PrefabMember') continue; // flatten nested instances
      components[type] = structuredClone(data);
    }
    const node: PrefabTemplateNode = {
      localId: id, name: e.name, parentLocalId, tags: [...e.tags], components,
    };
    if (e.visible !== undefined) node.visible = e.visible;
    if (e.layer !== undefined) node.layer = e.layer;
    nodes.push(node);
    for (const child of Object.values(state.entities)) {
      if (child.parentId === id) walk(child.id, id);
    }
  };
  walk(sourceId, null);
  return nodes;
}
function memberIdOf(instanceId: string, rootLocalId: string, localId: string): string {
  return localId === rootLocalId ? instanceId : `${instanceId}:${localId}`;
}
function buildMemberComponents(
  node: PrefabTemplateNode,
  overrides: PrefabOverrides,
  ctx: CommandContext,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  const ov = overrides[node.localId] ?? {};
  const types = new Set([...Object.keys(node.components), ...Object.keys(ov)]);
  for (const type of types) {
    const base = node.components[type] ? structuredClone(node.components[type]) : ctx.registry.create(type);
    const fields = ov[type] ?? {};
    for (const [f, v] of Object.entries(fields)) base[f] = structuredClone(v);
    out[type] = base;
  }
  return out;
}
function prefabFootprint(params: Record<string, unknown>, state: SceneData, extra: Scope[] = []): Footprint {
  const write: Scope[] = [
    { kind: 'sceneSetting', key: 'prefabs' },
    { kind: 'collection', name: 'scene.entities' },
    ...extra,
  ];
  const prefabId = typeof params['prefabId'] === 'string' ? params['prefabId'] : '';
  const def = prefabsOf(state)[prefabId];
  if (def) {
    for (const e of Object.values(state.entities)) {
      const pi = e.components['PrefabInstance'];
      if (pi && pi['prefabId'] === prefabId) {
        const members = (pi['members'] ?? {}) as Record<string, string>;
        for (const mid of Object.values(members)) write.push({ kind: 'existence', entityId: mid });
      }
    }
  }
  return { read: [{ kind: 'sceneSetting', key: 'prefabs' }], write };
}
function mustInstance(state: SceneData, instanceId: string): { root: EntityData; def: PrefabDef; members: Record<string, string>; overrides: PrefabOverrides } {
  const root = mustEntity(state, instanceId);
  const pi = root.components['PrefabInstance'];
  if (!pi || typeof pi['prefabId'] !== 'string') throw new AetherError(ERR.VALIDATION, `entity ${instanceId} is not a prefab instance`, { entityId: instanceId });
  const def = mustPrefab(state, pi['prefabId'] as string);
  return {
    root, def,
    members: (pi['members'] ?? {}) as Record<string, string>,
    overrides: (pi['overrides'] ?? {}) as PrefabOverrides,
  };
}

// ---- G1 RPG command helpers -------------------------------------------------
// Every rpg.* command validates by dry-running the pure core op on
// clones; apply re-runs the same op on the draft. Validation and
// application therefore cannot diverge, and a rejected command
// leaves the state hash untouched.

function rpgWorldOf(state: SceneData): RpgWorldState {
  const w = state.settings['rpg'] as RpgWorldState | undefined;
  if (!w || typeof w !== 'object') {
    throw new AetherError(ERR.VALIDATION, 'RPG is not initialized in this scene; run rpg.setDatabase first');
  }
  return w;
}

function mustRpg(state: SceneData): { world: RpgWorldState; db: RpgDatabase } {
  const world = rpgWorldOf(state);
  if (!world.database) throw new AetherError(ERR.VALIDATION, 'RPG database is not set; run rpg.setDatabase first');
  return { world, db: world.database };
}

function mustRpgActor(state: SceneData, entityId: string): RpgActorData {
  const e = mustEntity(state, entityId);
  const a = e.components['RpgActor'];
  if (!a) throw new AetherError(ERR.VALIDATION, `entity ${entityId} has no RpgActor component`);
  return a as unknown as RpgActorData;
}

function throwRpg<T>(r: RpgResult<T>): T {
  if (!r.ok) throw new AetherError(ERR.VALIDATION, `${r.code}: ${r.message}`, { rpgCode: r.code });
  return r.value;
}

function rpgFootprint(params: Record<string, unknown>, components: string[] = ['RpgActor']): Footprint {
  const id = str(params, 'entityId');
  return {
    read: [{ kind: 'existence', entityId: id }, { kind: 'sceneSetting', key: 'rpg' }],
    write: [
      ...components.map((c) => ({ kind: 'component', entityId: id, componentType: c } as Scope)),
      { kind: 'sceneSetting', key: 'rpg' },
    ],
  };
}

/** Economy/equipment changes are locked while the actor is in an active battle. */
function assertNotInBattle(state: SceneData, entityId: string): void {
  const b = state.entities[entityId]?.components['RpgBattle'] as unknown as RpgBattleData | undefined;
  if (b?.active) {
    throw new AetherError(ERR.VALIDATION,
      `${RPG_ERR.EQUIP_DURING_BATTLE}: entity ${entityId} is in active battle '${b.encounterId}'; economy and equipment changes are locked until settle`,
      { rpgCode: RPG_ERR.EQUIP_DURING_BATTLE });
  }
}

function writeActor(state: SceneData, entityId: string, actor: RpgActorData): void {
  state.entities[entityId]!.components['RpgActor'] = structuredClone(actor) as unknown as Record<string, unknown>;
}

function writeBattle(state: SceneData, entityId: string, battle: RpgBattleData): void {
  state.entities[entityId]!.components['RpgBattle'] = structuredClone(battle) as unknown as Record<string, unknown>;
}

function writeWorld(state: SceneData, world: RpgWorldState): void {
  state.settings['rpg'] = structuredClone(world) as unknown as Record<string, unknown>;
}

// ---- G4 card command helpers -------------------------------------------------
// Same discipline as rpg.*: validate dry-runs the pure core op on a
// clone; apply re-runs it on the draft. A rejected cards.* command
// leaves the state hash untouched.

function cardsWorldOf(state: SceneData): CardsWorldState {
  const w = state.settings['cards'] as CardsWorldState | undefined;
  if (!w || typeof w !== 'object') {
    throw new AetherError(ERR.VALIDATION, `${CARDS_ERR.NOT_INITIALIZED}: cards are not initialized in this scene; run cards.setDatabase first`, { cardsCode: CARDS_ERR.NOT_INITIALIZED });
  }
  return w;
}

function mustCards(state: SceneData): { world: CardsWorldState; db: CardsDatabase } {
  const world = cardsWorldOf(state);
  if (!world.database) {
    throw new AetherError(ERR.VALIDATION, `${CARDS_ERR.NOT_INITIALIZED}: cards database is not set; run cards.setDatabase first`, { cardsCode: CARDS_ERR.NOT_INITIALIZED });
  }
  return { world, db: world.database };
}

function mustMatch(state: SceneData): { world: CardsWorldState; db: CardsDatabase; match: NonNullable<CardsWorldState['match']> } {
  const { world, db } = mustCards(state);
  if (!world.match) {
    throw new AetherError(ERR.VALIDATION, `${CARDS_ERR.NO_MATCH}: no match has been started; run cards.startMatch first`, { cardsCode: CARDS_ERR.NO_MATCH });
  }
  return { world, db, match: world.match };
}

function throwCards<T>(r: CardsResult<T>): T {
  if (!r.ok) throw new AetherError(ERR.VALIDATION, `${r.code}: ${r.message}`, { cardsCode: r.code });
  return r.value;
}

function cardsFootprint(): Footprint {
  return {
    read: [{ kind: 'sceneSetting', key: 'cards' }, { kind: 'collection', name: 'scene.entities' }],
    write: [{ kind: 'sceneSetting', key: 'cards' }],
  };
}

function writeCardsWorld(state: SceneData, world: CardsWorldState): void {
  state.settings['cards'] = structuredClone(world) as unknown as Record<string, unknown>;
}

function cardsSeats(state: SceneData): CardsSeatConfig[] {
  const seats: CardsSeatConfig[] = [];
  for (const e of Object.values(state.entities)) {
    const s = e.components['CardsSeat'];
    if (!s) continue;
    const playerId = s['playerId'];
    const deckId = s['deckId'];
    if (typeof playerId !== 'string' || playerId.length === 0 || typeof deckId !== 'string' || deckId.length === 0) {
      throw new AetherError(ERR.VALIDATION, `${CARDS_ERR.SEATS_INVALID}: CardsSeat on entity '${e.id}' needs playerId and deckId`, { cardsCode: CARDS_ERR.SEATS_INVALID });
    }
    seats.push({ playerId, deckId });
  }
  seats.sort((a, b) => a.playerId.localeCompare(b.playerId));
  return seats;
}

function defaultMatchSeed(state: SceneData, matchSeq: number): number {
  let h = 2166136261;
  const s = `${state.sceneId}:cards:${matchSeq}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---- G10 rhythm command helpers ----------------------------------------------
// Same discipline as cards.*: validate dry-runs the pure core op
// on a clone; apply re-runs it on the draft. Judgement derives
// only from the chart timeline + input log (logical us); audio
// playback never feeds it (bridge #29 clock separation).

function rhythmWorldOf(state: SceneData): RhythmWorldState {
  const w = state.settings['rhythm'] as RhythmWorldState | undefined;
  if (!w || typeof w !== 'object') {
    throw new AetherError(ERR.VALIDATION, `${RHY_ERR.NOT_INITIALIZED}: rhythm is not initialized in this scene; run rhythm.setDatabase first`, { rhythmCode: RHY_ERR.NOT_INITIALIZED });
  }
  return w;
}

function throwRhythm<T>(r: RhythmResult<T>): T {
  if (!r.ok) throw new AetherError(ERR.VALIDATION, `${r.code}: ${r.message}`, { rhythmCode: r.code });
  return r.value;
}

function rhythmFootprint(): Footprint {
  return {
    read: [{ kind: 'sceneSetting', key: 'rhythm' }],
    write: [{ kind: 'sceneSetting', key: 'rhythm' }],
  };
}

function writeRhythmWorld(state: SceneData, world: RhythmWorldState): void {
  state.settings['rhythm'] = structuredClone(world) as unknown as Record<string, unknown>;
}

function rhythmInputsParam(params: Record<string, unknown>): RhythmInput[] {
  const raw = params['inputs'];
  if (!Array.isArray(raw)) throw new AetherError(ERR.VALIDATION, 'inputs must be an array');
  return raw.map((x) => {
    const o = x as Record<string, unknown>;
    return { tUs: o['tUs'] as number, lane: o['lane'] as number, kind: o['kind'] as 'down' | 'up' };
  });
}

function playTargetParam(params: Record<string, unknown>): PlayTarget | undefined {
  const t: PlayTarget = {};
  if (typeof params['targetInstanceId'] === 'string') t.instanceId = params['targetInstanceId'];
  if (typeof params['targetHeroId'] === 'string') t.heroId = params['targetHeroId'];
  return t.instanceId !== undefined || t.heroId !== undefined ? t : undefined;
}

// ---- G5 racing command helpers ------------------------------------------------
// Same discipline as cards.*: validate dry-runs the pure core op
// on a clone; apply re-runs it on the draft. Event commands carry
// an absolute atStep (race steps since the green light) and the
// core *At operations advance the race clock to it, so WAL replay
// of the same command stream reproduces the race exactly.

function racingWorldOf(state: SceneData): RacingWorldState {
  const w = racingWorldOfScene(state);
  if (!w) {
    throw new AetherError(ERR.VALIDATION, `${RACING_ERR.NOT_INITIALIZED}: racing is not initialized in this scene; run racing.setDatabase first`, { racingCode: RACING_ERR.NOT_INITIALIZED });
  }
  return w;
}

function mustRacing(state: SceneData): { world: RacingWorldState; db: RacingDatabase } {
  const world = racingWorldOf(state);
  if (!world.database) {
    throw new AetherError(ERR.VALIDATION, `${RACING_ERR.NOT_INITIALIZED}: racing database is not set; run racing.setDatabase first`, { racingCode: RACING_ERR.NOT_INITIALIZED });
  }
  return { world, db: world.database };
}

function mustRace(state: SceneData): { world: RacingWorldState; db: RacingDatabase; race: RaceState } {
  const { world, db } = mustRacing(state);
  if (!world.race) {
    throw new AetherError(ERR.VALIDATION, `${RACING_ERR.NO_RACE}: no race has been started; run racing.startRace first`, { racingCode: RACING_ERR.NO_RACE });
  }
  return { world, db, race: world.race };
}

function throwRacing<T>(r: RacingResult<T>): T {
  if (!r.ok) throw new AetherError(ERR.VALIDATION, `${r.code}: ${r.message}`, { racingCode: r.code });
  return r.value;
}

function racingFootprint(): Footprint {
  return {
    read: [{ kind: 'sceneSetting', key: 'racing' }, { kind: 'collection', name: 'scene.entities' }],
    write: [{ kind: 'sceneSetting', key: 'racing' }],
  };
}

function racingEntries(state: SceneData): RacingEntryConfig[] {
  const entries: RacingEntryConfig[] = [];
  for (const e of Object.values(state.entities)) {
    const s = e.components['RacingEntry'];
    if (!s) continue;
    const racerId = s['racerId'];
    const vehicleId = s['vehicleId'];
    if (typeof racerId !== 'string' || racerId.length === 0 || typeof vehicleId !== 'string' || vehicleId.length === 0) {
      throw new AetherError(ERR.VALIDATION, `${RACING_ERR.INVALID_ARGUMENT}: RacingEntry on entity '${e.id}' needs racerId and vehicleId`, { racingCode: RACING_ERR.INVALID_ARGUMENT });
    }
    if (typeof s['isAi'] !== 'boolean') {
      throw new AetherError(ERR.VALIDATION, `${RACING_ERR.INVALID_ARGUMENT}: RacingEntry on entity '${e.id}' needs boolean isAi`, { racingCode: RACING_ERR.INVALID_ARGUMENT });
    }
    entries.push({ racerId, vehicleId, isAi: s['isAi'] });
  }
  entries.sort((a, b) => a.racerId.localeCompare(b.racerId));
  return entries;
}

function atStepParam(params: Record<string, unknown>): number {
  const v = params['atStep'];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new AetherError(ERR.VALIDATION, 'param atStep must be a non-negative integer');
  }
  return v;
}

function numParam(params: Record<string, unknown>, key: string): number {
  const v = params[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new AetherError(ERR.VALIDATION, `param ${key} must be a finite number`);
  return v;
}

// ---- G8 RTS command helpers -------------------------------------------------
// Same discipline as racing.*: validate dry-runs the pure core op
// (core ops never mutate their input, so the dry run needs no
// clone); apply re-runs it on the draft and writes the resulting
// match state into the RtsMatch anchor component. Domain codes
// travel as the message prefix ("RTS_...: ...") plus
// details.rtsCode, because the executor surfaces only code +
// message on rejection — the prefix keeps every named core code
// reachable from test assertions (G5 lesson).
//
// Anchor resolution: commands accept an optional entityId naming
// the RtsMatch anchor entity. Without it, the scene's single
// RtsMatch component is the anchor (zero anchors ->
// RTS_NOT_INITIALIZED, more than one -> RTS_DUPLICATE_MATCH).
// rts.setDatabase additionally creates the anchor entity when
// none exists (id: params.entityId, else 'rts-match').

const RTS_DEFAULT_ANCHOR_ID = 'rts-match';

function throwRts<T>(r: RtsResult<T>): { state: RtsMatchState; value?: T } {
  if (!r.ok) throw new AetherError(ERR.VALIDATION, `${r.code}: ${r.message}`, { rtsCode: r.code });
  return r;
}

function rtsInvalidArg(message: string): AetherError {
  return new AetherError(ERR.VALIDATION, `${RTS_ERR.INVALID_ARGUMENT}: ${message}`, { rtsCode: RTS_ERR.INVALID_ARGUMENT });
}

function rtsStepParam(params: Record<string, unknown>): number {
  const v = params['step'];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw rtsInvalidArg(`param step must be a non-negative integer, got ${v}`);
  }
  return v;
}

function rtsStrParam(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== 'string' || v.length === 0) throw rtsInvalidArg(`param ${key} must be a non-empty string`);
  return v;
}

function rtsIntParam(params: Record<string, unknown>, key: string): number {
  const v = params[key];
  if (typeof v !== 'number' || !Number.isInteger(v)) throw rtsInvalidArg(`param ${key} must be an integer, got ${v}`);
  return v;
}

interface RtsResolvedAnchor {
  entityId: string;
  database: RtsDatabase;
  match: RtsMatchState;
}

function rtsAnchorEntityId(params: Record<string, unknown>, state: SceneData): string {
  const named = params['entityId'];
  if (named !== undefined) {
    if (typeof named !== 'string' || named.length === 0) throw rtsInvalidArg('param entityId must be a non-empty string');
    return named;
  }
  const anchors = rtsAnchorsOfScene(state);
  if (anchors.length === 0) return RTS_DEFAULT_ANCHOR_ID;
  if (anchors.length > 1) {
    throw new AetherError(ERR.VALIDATION,
      `${RTS_ERR.DUPLICATE_MATCH}: scene carries ${anchors.length} RtsMatch components (${anchors.map((a) => a.entityId).join(', ')})`,
      { rtsCode: RTS_ERR.DUPLICATE_MATCH });
  }
  return anchors[0]!.entityId;
}

function mustRtsAnchor(params: Record<string, unknown>, state: SceneData): RtsResolvedAnchor {
  const entityId = rtsAnchorEntityId(params, state);
  const entity = state.entities[entityId];
  const comp = entity?.components['RtsMatch'] as { database?: unknown; match?: unknown } | undefined;
  if (!comp) {
    throw new AetherError(ERR.VALIDATION,
      `${RTS_ERR.NOT_INITIALIZED}: no RtsMatch component on entity '${entityId}'; run rts.setDatabase first`,
      { rtsCode: RTS_ERR.NOT_INITIALIZED });
  }
  if (!comp.database || typeof comp.database !== 'object') {
    throw new AetherError(ERR.VALIDATION,
      `${RTS_ERR.NOT_INITIALIZED}: rts database is not set on entity '${entityId}'; run rts.setDatabase first`,
      { rtsCode: RTS_ERR.NOT_INITIALIZED });
  }
  if (!comp.match || typeof comp.match !== 'object') {
    throw new AetherError(ERR.VALIDATION,
      `${RTS_ERR.NO_MATCH}: no rts match on entity '${entityId}'; run rts.setDatabase first`,
      { rtsCode: RTS_ERR.NO_MATCH });
  }
  return { entityId, database: comp.database as RtsDatabase, match: comp.match as RtsMatchState };
}

function rtsFootprint(params: Record<string, unknown>, state: SceneData): Footprint {
  let entityId = RTS_DEFAULT_ANCHOR_ID;
  try {
    entityId = rtsAnchorEntityId(params, state);
  } catch {
    // Duplicate anchors: footprint stays broad; validate rejects by name.
  }
  return {
    read: [{ kind: 'collection', name: 'scene.entities' }],
    write: [
      { kind: 'collection', name: 'scene.entities' },
      { kind: 'existence', entityId },
      { kind: 'component', entityId, componentType: 'RtsMatch' },
    ],
  };
}

function rtsSessionStepArgs(params: Record<string, unknown>): RtsSessionStepArgs {
  const args: RtsSessionStepArgs = { step: rtsStepParam(params) };
  if (params['spawns'] !== undefined) {
    if (!Array.isArray(params['spawns'])) throw rtsInvalidArg('param spawns must be an array');
    args.spawns = params['spawns'] as string[];
  }
  for (const key of ['progresses', 'damages', 'cooldowns'] as const) {
    if (params[key] !== undefined) {
      if (!Array.isArray(params[key])) throw rtsInvalidArg(`param ${key} must be an array`);
      args[key] = params[key] as never;
    }
  }
  return args;
}

// ---- G6 voxel command helpers -------------------------------------------------
// Same error-carrier convention as the rts helpers above: the
// named VOX_* core code travels as the message prefix
// ("VOX_...: ...") plus details.voxCode, because the executor
// surfaces only code + message on rejection.
//
// Anchor resolution mirrors rts: commands accept an optional
// entityId naming the VoxelWorld anchor entity. Without it,
// the scene's single VoxelWorld component is the anchor (zero
// anchors -> VOX_NOT_INITIALIZED, more than one ->
// VOX_DUPLICATE_WORLD). voxel.setWorld additionally creates
// the anchor entity when none exists (id: params.entityId,
// else 'voxel-world').

const VOXEL_DEFAULT_ANCHOR_ID = 'voxel-world';

function throwVoxel<T>(r: VoxelResult<T>): T {
  if (!r.ok) throw new AetherError(ERR.VALIDATION, `${r.code}: ${r.message}`, { voxCode: r.code });
  return r.value;
}

function voxelInvalidArg(message: string): AetherError {
  return new AetherError(ERR.VALIDATION, `${VOX_ERR.INVALID_ARGUMENT}: ${message}`, { voxCode: VOX_ERR.INVALID_ARGUMENT });
}

function voxelIntParam(params: Record<string, unknown>, key: string): number {
  const v = params[key];
  if (typeof v !== 'number' || !Number.isInteger(v)) throw voxelInvalidArg(`param ${key} must be an integer, got ${v}`);
  return v;
}

function voxelStepParam(params: Record<string, unknown>): number {
  const v = params['step'];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw voxelInvalidArg(`param step must be a non-negative integer, got ${v}`);
  }
  return v;
}

function voxelAnchorEntityId(params: Record<string, unknown>, state: SceneData): string {
  const named = params['entityId'];
  if (named !== undefined) {
    if (typeof named !== 'string' || named.length === 0) throw voxelInvalidArg('param entityId must be a non-empty string');
    return named;
  }
  const anchors = voxelAnchorsOfScene(state);
  if (anchors.length === 0) return VOXEL_DEFAULT_ANCHOR_ID;
  if (anchors.length > 1) {
    throw new AetherError(ERR.VALIDATION,
      `${VOX_ERR.DUPLICATE_WORLD}: scene carries ${anchors.length} VoxelWorld components (${anchors.map((a) => a.entityId).join(', ')})`,
      { voxCode: VOX_ERR.DUPLICATE_WORLD });
  }
  return anchors[0]!.entityId;
}

interface VoxelResolvedAnchor {
  entityId: string;
  world: VoxelWorld;
}

function mustVoxelAnchor(params: Record<string, unknown>, state: SceneData): VoxelResolvedAnchor {
  const entityId = voxelAnchorEntityId(params, state);
  const entity = state.entities[entityId];
  const comp = entity?.components['VoxelWorld'] as { world?: unknown } | undefined;
  if (!comp) {
    throw new AetherError(ERR.VALIDATION,
      `${VOX_ERR.NOT_INITIALIZED}: no VoxelWorld component on entity '${entityId}'; run voxel.setWorld first`,
      { voxCode: VOX_ERR.NOT_INITIALIZED });
  }
  const world = comp.world as VoxelWorld | null | undefined;
  if (!world || typeof world !== 'object' || !world.database || typeof world.database !== 'object') {
    throw new AetherError(ERR.VALIDATION,
      `${VOX_ERR.NOT_INITIALIZED}: voxel world database is not set on entity '${entityId}'; run voxel.setWorld first`,
      { voxCode: VOX_ERR.NOT_INITIALIZED });
  }
  return { entityId, world };
}

function voxelFootprint(params: Record<string, unknown>, state: SceneData): Footprint {
  let entityId = VOXEL_DEFAULT_ANCHOR_ID;
  try {
    entityId = voxelAnchorEntityId(params, state);
  } catch {
    // Duplicate anchors: footprint stays broad; validate rejects by name.
  }
  return {
    read: [{ kind: 'collection', name: 'scene.entities' }],
    write: [
      { kind: 'collection', name: 'scene.entities' },
      { kind: 'existence', entityId },
      { kind: 'component', entityId, componentType: 'VoxelWorld' },
    ],
  };
}

/** Shape-check a voxel.setBlocks edits array; the core validates semantics. */
function voxelBlockEditsParam(params: Record<string, unknown>): BlockEdit[] {
  const raw = params['edits'];
  if (!Array.isArray(raw)) throw voxelInvalidArg('param edits must be an array');
  return raw.map((e, i) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      throw voxelInvalidArg(`edits[${i}] must be an object {x,y,z,block}`);
    }
    const o = e as Record<string, unknown>;
    for (const key of ['x', 'y', 'z', 'block'] as const) {
      if (typeof o[key] !== 'number' || !Number.isInteger(o[key])) {
        throw voxelInvalidArg(`edits[${i}].${key} must be an integer, got ${o[key]}`);
      }
    }
    return { x: o['x'] as number, y: o['y'] as number, z: o['z'] as number, block: o['block'] as number };
  });
}

/**
 * Session-step edits pass through to the core, which validates
 * per item and records rejections; the command layer only
 * guarantees the array shape.
 */
function voxelSessionEditsParam(params: Record<string, unknown>): VoxelSessionEdit[] {
  const raw = params['edits'];
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw voxelInvalidArg('param edits must be an array');
  return raw as VoxelSessionEdit[];
}

function voxelSetWorldNext(params: Record<string, unknown>, state: SceneData): VoxelWorld {
  const issues = validateVoxelDatabase(params['database']);
  if (issues.length > 0) {
    throw new AetherError(ERR.VALIDATION,
      `${issues[0]!.code}: invalid voxel database: ${issues.map((i) => i.message).join('; ')}`,
      { voxCode: issues[0]!.code, errors: issues });
  }
  if (params['reset'] !== undefined && typeof params['reset'] !== 'boolean') {
    throw voxelInvalidArg('param reset must be a boolean');
  }
  const db = structuredClone(params['database']) as VoxelWorldDatabase;
  const entityId = voxelAnchorEntityId(params, state);
  const comp = state.entities[entityId]?.components['VoxelWorld'] as { world?: VoxelWorld | null } | undefined;
  const existing = comp?.world ?? null;
  if (!existing) return throwVoxel(createVoxelWorld(db));
  return throwVoxel(setVoxelWorldDatabase(existing, db, { reset: params['reset'] === true }));
}

function defaultBattleSeed(state: SceneData, leaderId: string, encounterId: string): number {
  const actor = state.entities[leaderId]?.components['RpgActor'] as unknown as RpgActorData | undefined;
  let h = 2166136261;
  const s = `${state.sceneId}:${encounterId}:${actor?.battleSeq ?? 0}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function battleGroundPos(params: Record<string, unknown>, state: SceneData, leaderId: string): { x: number; y: number } {
  if (typeof params['groundX'] === 'number' && typeof params['groundY'] === 'number') {
    return { x: params['groundX'], y: params['groundY'] };
  }
  const t = state.entities[leaderId]?.components['Transform']?.['position'] as { x?: number; y?: number } | undefined;
  return { x: typeof t?.x === 'number' ? t.x : 0, y: typeof t?.y === 'number' ? t.y : 0 };
}

/**
 * rpg.setActor application (shared by validate dry-run and apply).
 * Authoring semantics: scalar fields merge; `inventory`/`equipment`
 * seeds replace the actor's held instances — replaced instances
 * terminate as 'destroyed' with reason 'actor-reseed' so the audit
 * trail survives authoring. Vitals clamp to derived maxima.
 */
function applySetActor(params: Record<string, unknown>, state: SceneData, ctx: CommandContext): void {
  const entityId = str(params, 'entityId');
  const { world, db } = mustRpg(state);
  assertNotInBattle(state, entityId);
  const e = mustEntity(state, entityId);
  // Merge registry defaults under any partially-authored component
  // so hand-built scenes cannot crash derivation with missing fields.
  const existing = {
    ...(ctx.registry.create('RpgActor') as unknown as RpgActorData),
    ...((e.components['RpgActor'] ?? {}) as unknown as RpgActorData),
  };
  const actor: RpgActorData = structuredClone(existing);
  if (params['classId'] !== undefined) {
    const cid = str(params, 'classId');
    if (cid !== '' && !classDef(db, cid)) {
      throw new AetherError(ERR.VALIDATION, `${RPG_ERR.UNKNOWN_DEF}: unknown class '${cid}'`, { rpgCode: RPG_ERR.UNKNOWN_DEF });
    }
    actor.classId = cid;
  }
  for (const f of ['level', 'xp', 'gold', 'capacity', 'storageCapacity', 'skillPoints'] as const) {
    if (params[f] !== undefined) actor[f] = numParam(params, f);
  }
  if (params['learnedSkills'] !== undefined) {
    if (!Array.isArray(params['learnedSkills'])) throw new AetherError(ERR.VALIDATION, 'learnedSkills must be an array');
    actor.learnedSkills = [...(params['learnedSkills'] as string[])];
  }
  if (params['flags'] !== undefined) actor.flags = structuredClone(params['flags']) as Record<string, boolean>;
  if (params['quests'] !== undefined) actor.quests = structuredClone(params['quests']) as RpgActorData['quests'];
  if (params['statusEffects'] !== undefined) actor.statusEffects = structuredClone(params['statusEffects']) as RpgActorData['statusEffects'];

  const reseeding = params['inventory'] !== undefined || params['equipment'] !== undefined;
  if (reseeding) {
    for (const inst of [...inventoryInstances(world, entityId), ...Object.values(equipmentOf(world, entityId)).filter((i) => i !== null)]) {
      throwRpg(terminateInstance(world, inst.instanceId, 'destroyed', 'actor-reseed'));
    }
  }
  if (params['inventory'] !== undefined) {
    if (!Array.isArray(params['inventory'])) throw new AetherError(ERR.VALIDATION, 'inventory seed must be an array of {itemId, count}');
    for (const seed of params['inventory'] as { itemId: string; count: number }[]) {
      throwRpg(addToInventory(db, world, actor, entityId, seed.itemId, seed.count, 'author-seed'));
    }
  }
  if (params['equipment'] !== undefined) {
    if (!params['equipment'] || typeof params['equipment'] !== 'object') throw new AetherError(ERR.VALIDATION, 'equipment seed must be an object {slot: itemId}');
    for (const [slot, itemId] of Object.entries(params['equipment'] as Record<string, string>)) {
      const def = itemDef(db, itemId);
      if (!def) throw new AetherError(ERR.VALIDATION, `${RPG_ERR.UNKNOWN_DEF}: unknown item '${itemId}'`, { rpgCode: RPG_ERR.UNKNOWN_DEF });
      if (def.slot !== slot) {
        throw new AetherError(ERR.VALIDATION, `${RPG_ERR.SLOT_MISMATCH}: item '${itemId}' belongs in slot '${def.slot}', not '${slot}'`, { rpgCode: RPG_ERR.SLOT_MISMATCH });
      }
      const inst = createInstance(world, itemId, 1, { kind: 'inventory', actorId: entityId }, 'author-seed');
      throwRpg(equipInstance(db, world, actor, entityId, inst.instanceId));
    }
  }
  if (actor.classId) {
    const stats = deriveStats(db, world, entityId, actor);
    actor.hp = params['hp'] !== undefined ? numParam(params, 'hp') : (existing.classId ? actor.hp : stats.maxHp);
    actor.mp = params['mp'] !== undefined ? numParam(params, 'mp') : (existing.classId ? actor.mp : stats.maxMp);
    clampVitals(stats, actor);
  } else {
    if (params['hp'] !== undefined) actor.hp = numParam(params, 'hp');
    if (params['mp'] !== undefined) actor.mp = numParam(params, 'mp');
  }
  appendLedger(world, { op: 'set-actor', actorId: entityId, detail: reseeding ? 'reseed' : 'fields' });
  writeActor(state, entityId, actor);
  writeWorld(state, world);
}

export const BUILTIN_COMMANDS: CommandDef[] = [
  {
    type: 'entity.create',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    canonicalize: (params) => {
      // entityId must be canonical before footprinting; executor injects it when absent.
      return params;
    },
    footprint: (params) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [{ kind: 'existence', entityId: id }, { kind: 'collection', name: 'scene.entities' }];
      const read: Scope[] = [];
      const parentId = params['parentId'];
      if (typeof parentId === 'string') {
        write.push({ kind: 'hierarchy', entityId: parentId });
        read.push({ kind: 'existence', entityId: parentId });
      }
      const tags = Array.isArray(params['tags']) ? (params['tags'] as string[]) : [];
      for (const t of tags) write.push({ kind: 'collection', name: `tag:${t}` });
      return { read, write };
    },
    validate: (params, state, ctx) => {
      const id = str(params, 'entityId');
      if (id in state.entities) throw new AetherError(ERR.ENTITY_EXISTS, `entity ${id} already exists`, { entityId: id });
      str(params, 'name');
      const parentId = params['parentId'];
      if (typeof parentId === 'string') mustEntity(state, parentId);
      // G1: RPG components entering via entity.create get the same
      // deep validation as component.set (no creation-path bypass).
      const comps = params['components'];
      if (comps && typeof comps === 'object') {
        const world = (state.settings['rpg'] ?? null) as RpgWorldState | null;
        const db = world?.database ?? null;
        for (const [type, data] of Object.entries(comps as Record<string, Record<string, unknown>>)) {
          if (type !== 'RpgActor' && type !== 'RpgBattle' && type !== 'RpgNpc' && type !== 'RpgEnemy') continue;
          const merged = ctx.registry.create(type, data ?? {});
          const deep: string[] = [];
          if (type === 'RpgActor') deep.push(...validateRpgActor(db, world, id, merged));
          else if (type === 'RpgBattle') deep.push(...validateRpgBattle(db, merged));
          else if (type === 'RpgNpc') deep.push(...validateRpgNpc(merged));
          else deep.push(...validateRpgEnemy(db, merged));
          if (deep.length > 0) throw new AetherError(ERR.VALIDATION, deep.join('; '), { errors: deep });
        }
      }
    },
    apply: (params, state, ctx) => {
      const id = str(params, 'entityId');
      const e = emptyEntity(id, str(params, 'name'), typeof params['parentId'] === 'string' ? params['parentId'] : null);
      if (Array.isArray(params['tags'])) e.tags = [...(params['tags'] as string[])];
      const comps = params['components'];
      if (comps && typeof comps === 'object') {
        for (const [type, data] of Object.entries(comps as Record<string, Record<string, unknown>>)) {
          e.components[type] = ctx.registry.create(type, data ?? {});
        }
      }
      if (!e.components['Transform']) e.components['Transform'] = ctx.registry.create('Transform');
      state.entities[id] = e;
    },
  },
  {
    type: 'entity.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [
        { kind: 'existence', entityId: id },
        { kind: 'collection', name: 'scene.entities' },
        { kind: 'hierarchy', entityId: id },
      ];
      const e = state.entities[id];
      if (e?.parentId) write.push({ kind: 'hierarchy', entityId: e.parentId });
      for (const child of Object.values(state.entities)) {
        if (child.parentId === id) {
          write.push({ kind: 'field', entityId: child.id, componentType: '@entity', field: 'parentId' });
        }
      }
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => { mustUnlocked(state, str(params, 'entityId')); },
    apply: (params, state) => {
      const id = str(params, 'entityId');
      const e = mustEntity(state, id);
      // Children are reparented to the deleted entity's parent (no silent subtree loss).
      for (const child of Object.values(state.entities)) {
        if (child.parentId === id) child.parentId = e.parentId;
      }
      delete state.entities[id];
    },
  },
  {
    type: 'entity.rename',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [{ kind: 'field', entityId: id, componentType: '@entity', field: 'name' }],
      };
    },
    validate: (params, state) => { mustUnlocked(state, str(params, 'entityId')); str(params, 'name'); },
    apply: (params, state) => { mustEntity(state, str(params, 'entityId')).name = str(params, 'name'); },
  },
  {
    type: 'entity.setParent',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [
        { kind: 'field', entityId: id, componentType: '@entity', field: 'parentId' },
        { kind: 'hierarchy', entityId: id },
      ];
      const oldParent = state.entities[id]?.parentId;
      if (oldParent) write.push({ kind: 'hierarchy', entityId: oldParent });
      const newParent = params['parentId'];
      if (typeof newParent === 'string') write.push({ kind: 'hierarchy', entityId: newParent });
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => {
      const id = str(params, 'entityId');
      mustUnlocked(state, id);
      const parentId = params['parentId'];
      if (parentId !== null && typeof parentId !== 'string') throw new AetherError(ERR.VALIDATION, 'parentId must be string|null');
      if (typeof parentId === 'string') {
        mustEntity(state, parentId);
        // cycle check
        let cur: string | null = parentId;
        while (cur) {
          if (cur === id) throw new AetherError(ERR.VALIDATION, 'parent cycle');
          cur = state.entities[cur]?.parentId ?? null;
        }
      }
    },
    apply: (params, state) => {
      mustEntity(state, str(params, 'entityId')).parentId = (params['parentId'] as string | null) ?? null;
    },
  },
  {
    type: 'entity.setTags',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [{ kind: 'field', entityId: id, componentType: '@entity', field: 'tags' }];
      const oldTags = state.entities[id]?.tags ?? [];
      const newTags = Array.isArray(params['tags']) ? (params['tags'] as string[]) : [];
      for (const t of new Set([...oldTags, ...newTags])) write.push({ kind: 'collection', name: `tag:${t}` });
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => {
      mustEntity(state, str(params, 'entityId'));
      if (!Array.isArray(params['tags']) || !(params['tags'] as unknown[]).every((t) => typeof t === 'string')) {
        throw new AetherError(ERR.VALIDATION, 'tags must be string[]');
      }
    },
    apply: (params, state) => { mustEntity(state, str(params, 'entityId')).tags = [...(params['tags'] as string[])]; },
  },
  {
    type: 'entity.setFlags',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      const write: Scope[] = [];
      if (typeof params['visible'] === 'boolean') write.push({ kind: 'field', entityId: id, componentType: '@entity', field: 'visible' });
      if (typeof params['locked'] === 'boolean') write.push({ kind: 'field', entityId: id, componentType: '@entity', field: 'locked' });
      if (typeof params['layer'] === 'string') write.push({ kind: 'field', entityId: id, componentType: '@entity', field: 'layer' });
      return { read: [{ kind: 'existence', entityId: id }], write };
    },
    validate: (params, state) => {
      mustEntity(state, str(params, 'entityId'));
      if (params['visible'] !== undefined && typeof params['visible'] !== 'boolean') throw new AetherError(ERR.VALIDATION, 'visible must be boolean');
      if (params['locked'] !== undefined && typeof params['locked'] !== 'boolean') throw new AetherError(ERR.VALIDATION, 'locked must be boolean');
      if (params['layer'] !== undefined && (typeof params['layer'] !== 'string' || (params['layer'] as string).length === 0)) throw new AetherError(ERR.VALIDATION, 'layer must be a non-empty string');
      if (params['visible'] === undefined && params['locked'] === undefined && params['layer'] === undefined) throw new AetherError(ERR.VALIDATION, 'setFlags requires at least one of visible/locked/layer');
    },
    apply: (params, state) => {
      const e = mustEntity(state, str(params, 'entityId'));
      if (typeof params['visible'] === 'boolean') e.visible = params['visible'];
      if (typeof params['locked'] === 'boolean') e.locked = params['locked'];
      if (typeof params['layer'] === 'string') e.layer = params['layer'];
    },
  },
  {
    type: 'component.set',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      const type = str(params, 'componentType');
      const fields = params['fields'] && typeof params['fields'] === 'object' ? Object.keys(params['fields'] as object) : [];
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: fields.length > 0
          ? fields.map((f) => ({ kind: 'field', entityId: id, componentType: type, field: f } as Scope))
          : [{ kind: 'component', entityId: id, componentType: type }],
      };
    },
    validate: (params, state, ctx) => {
      mustUnlocked(state, str(params, 'entityId'));
      const type = str(params, 'componentType');
      const fields = params['fields'];
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new AetherError(ERR.VALIDATION, 'fields must be an object');
      const errors = ctx.registry.validate(type, fields as Record<string, unknown>);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      // G2: deep validation for components whose payloads carry nested
      // definitions (schema types alone cannot check them). The merged
      // component must stay valid, so component.set cannot bypass the
      // dedicated twod.*/animation.* validation.
      const e = mustEntity(state, str(params, 'entityId'));
      const merged = { ...(e.components[type] ?? ctx.registry.create(type)), ...(fields as Record<string, unknown>) };
      const deep: string[] = [];
      if (type === 'Animator') deep.push(...validateAnimatorComponent(merged));
      else if (type === 'SpriteRenderer') deep.push(...validateSpriteRenderer(merged));
      else if (type === 'Camera2D') deep.push(...validateCamera2D(merged));
      else if (type === 'Collider2D') deep.push(...validateCollider2D(merged));
      else if (type === 'RpgActor' || type === 'RpgBattle' || type === 'RpgNpc' || type === 'RpgEnemy') {
        // G1: RPG payloads are validated against the scene database +
        // instance registry, so component.set cannot craft duplicate
        // instances, phantom equipment or unsettled quest states.
        const world = (state.settings['rpg'] ?? null) as RpgWorldState | null;
        const db = world?.database ?? null;
        const entityId = str(params, 'entityId');
        if (type === 'RpgActor') deep.push(...validateRpgActor(db, world, entityId, merged));
        else if (type === 'RpgBattle') deep.push(...validateRpgBattle(db, merged));
        else if (type === 'RpgNpc') deep.push(...validateRpgNpc(merged));
        else deep.push(...validateRpgEnemy(db, merged));
      }
      else if (type === 'Tilemap') {
        const tileset = merged['tileset'] as TilesetDef | null;
        if (tileset !== null && tileset !== undefined) deep.push(...validateTileset(tileset));
        deep.push(...validateTilemapData(merged, tileset ?? undefined));
      }
      if (deep.length > 0) throw new AetherError(ERR.VALIDATION, deep.join('; '), { errors: deep });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const type = str(params, 'componentType');
      const existing = e.components[type] ?? ctx.registry.create(type);
      e.components[type] = { ...existing, ...structuredClone(params['fields'] as Record<string, unknown>) };
    },
  },
  {
    type: 'component.remove',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [{ kind: 'component', entityId: id, componentType: str(params, 'componentType') }],
      };
    },
    validate: (params, state) => { mustUnlocked(state, str(params, 'entityId')); str(params, 'componentType'); },
    apply: (params, state) => {
      const e = mustEntity(state, str(params, 'entityId'));
      delete e.components[str(params, 'componentType')];
    },
  },
  {
    type: 'scene.setSetting',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({ read: [], write: [{ kind: 'sceneSetting', key: str(params, 'key') }] }),
    validate: (params) => {
      str(params, 'key');
      // G1: wholesale settings.rpg replacement gets the same deep
      // validation as rpg.setDatabase (registry coherence included).
      if (params['key'] === 'rpg') {
        const errors = validateRpgSettings(params['value']);
        if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      }
      // G4: wholesale settings.cards replacement gets the same deep
      // validation (zone coherence, RNG state, winner consistency).
      if (params['key'] === 'cards') {
        const v = params['value'];
        const errors = v && typeof v === 'object' && !Array.isArray(v)
          ? validateCardsWorld(v as CardsWorldState)
          : ['cards settings must be an object'];
        if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      }
    },
    apply: (params, state) => { state.settings[str(params, 'key')] = structuredClone(params['value']); },
  },
  {
    // M14: script graphs live in settings.graphs, edited only via M0 commands.
    // Core performs light structural validation; full compile validation is
    // @aether/scripting's job (editor blocks save on compile errors, runtime
    // disables invalid graphs). Stored version is bumped authoritatively.
    type: 'graph.save',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({ read: [{ kind: 'sceneSetting', key: 'graphs' }], write: [{ kind: 'sceneSetting', key: 'graphs' }] }),
    validate: (params) => {
      const graphId = str(params, 'graphId');
      const g = params['graph'];
      if (!g || typeof g !== 'object' || Array.isArray(g)) throw new AetherError(ERR.VALIDATION, 'graph must be an object');
      const doc = g as Record<string, unknown>;
      if (doc['format'] !== 'aether-graph') throw new AetherError(ERR.VALIDATION, 'graph format must be aether-graph');
      if (doc['graphId'] !== graphId) throw new AetherError(ERR.VALIDATION, 'graphId mismatch');
      if (!Array.isArray(doc['nodes']) || !Array.isArray(doc['edges']) || !Array.isArray(doc['variables'])) {
        throw new AetherError(ERR.VALIDATION, 'graph nodes/edges/variables must be arrays');
      }
      if ((doc['nodes'] as unknown[]).length > 2000 || (doc['edges'] as unknown[]).length > 8000) {
        throw new AetherError(ERR.VALIDATION, 'graph too large');
      }
      const ids = new Set<string>();
      for (const n of doc['nodes'] as Record<string, unknown>[]) {
        if (!n || typeof n['id'] !== 'string' || typeof n['type'] !== 'string') throw new AetherError(ERR.VALIDATION, 'graph node missing id/type');
        if (ids.has(n['id'])) throw new AetherError(ERR.VALIDATION, `duplicate graph node id ${n['id']}`);
        ids.add(n['id']);
      }
    },
    apply: (params, state) => {
      const graphId = str(params, 'graphId');
      const graphs = (state.settings['graphs'] ??= {}) as Record<string, Record<string, unknown>>;
      const prev = graphs[graphId];
      const prevVersion = typeof prev?.['version'] === 'number' ? (prev['version'] as number) : 0;
      graphs[graphId] = { ...structuredClone(params['graph'] as Record<string, unknown>), version: prevVersion + 1 };
    },
  },
  {
    type: 'graph.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [{ kind: 'sceneSetting', key: 'graphs' }], write: [{ kind: 'sceneSetting', key: 'graphs' }] }),
    validate: (params, state) => {
      const graphId = str(params, 'graphId');
      const graphs = state.settings['graphs'] as Record<string, unknown> | undefined;
      if (!graphs || !(graphId in graphs)) throw new AetherError(ERR.VALIDATION, `graph ${graphId} not found`);
    },
    apply: (params, state) => {
      const graphs = state.settings['graphs'] as Record<string, unknown>;
      delete graphs[str(params, 'graphId')];
    },
  },
  {
    type: 'scene.incrementCounter',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const key = str(params, 'key');
      return { read: [{ kind: 'sceneSetting', key }], write: [{ kind: 'sceneSetting', key }] };
    },
    validate: (params, state) => {
      const key = str(params, 'key');
      const cur = state.settings[key];
      if (cur !== undefined && typeof cur !== 'number') throw new AetherError(ERR.VALIDATION, `setting ${key} is not a number`);
    },
    apply: (params, state) => {
      const key = str(params, 'key');
      const by = typeof params['by'] === 'number' ? params['by'] : 1;
      state.settings[key] = ((state.settings[key] as number | undefined) ?? 0) + by;
    },
    // No revalidate: incrementing from a stale read would lose updates; the
    // executor rejects stale-read increments (CP-T13) unless preconditions pass.
  },
  {
    type: 'terrain.setHeight',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const rect = { x0: num(params, 'x0'), z0: num(params, 'z0'), x1: num(params, 'x1'), z1: num(params, 'z1') };
      return { read: [], write: [{ kind: 'terrainRegion', rect }] };
    },
    validate: (params) => { num(params, 'height'); },
    apply: (params, state) => {
      const x0 = Math.floor(num(params, 'x0')), z0 = Math.floor(num(params, 'z0'));
      const x1 = Math.floor(num(params, 'x1')), z1 = Math.floor(num(params, 'z1'));
      const h = num(params, 'height');
      if (state.terrain.grid) {
        const grid = state.terrain.grid;
        const a = worldToVertex(grid, x0, z0), b = worldToVertex(grid, x1, z1);
        for (let z = Math.floor(Math.min(a.z, b.z)); z <= Math.ceil(Math.max(a.z, b.z)); z++) {
          for (let x = Math.floor(Math.min(a.x, b.x)); x <= Math.ceil(Math.max(a.x, b.x)); x++) setVertex(grid, x, z, h);
        }
      } else {
        for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) state.terrain.heights[`${x},${z}`] = h;
      }
    },
  },
  {
    type: 'terrain.generate',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const width = num(params, 'width'), depth = num(params, 'depth'), cellSize = num(params, 'cellSize');
      const ox = typeof params['originX'] === 'number' ? params['originX'] : 0;
      const oz = typeof params['originZ'] === 'number' ? params['originZ'] : 0;
      const rect = { x0: ox, z0: oz, x1: ox + (width - 1) * cellSize, z1: oz + (depth - 1) * cellSize };
      void state;
      return { read: [], write: [{ kind: 'terrainRegion', rect }] };
    },
    validate: (params) => {
      const width = num(params, 'width'), depth = num(params, 'depth');
      if (width < 2 || depth < 2 || width > 1025 || depth > 1025) throw new AetherError(ERR.VALIDATION, 'terrain dimensions out of range (2..1025)');
      num(params, 'seed'); num(params, 'cellSize'); num(params, 'amplitude');
      const preset = str(params, 'preset');
      if (!['plains', 'hills', 'mountains', 'canyon', 'island', 'valley'].includes(preset)) {
        throw new AetherError(ERR.VALIDATION, `unknown terrain preset ${preset}`);
      }
    },
    apply: (params, state) => {
      state.terrain.grid = generateTerrain({
        seed: num(params, 'seed'),
        preset: str(params, 'preset') as TerrainPreset,
        width: num(params, 'width'),
        depth: num(params, 'depth'),
        cellSize: num(params, 'cellSize'),
        amplitude: num(params, 'amplitude'),
        originX: typeof params['originX'] === 'number' ? params['originX'] : 0,
        originZ: typeof params['originZ'] === 'number' ? params['originZ'] : 0,
        ...(typeof params['waterLevel'] === 'number' ? { waterLevel: params['waterLevel'] } : {}),
        ...(typeof params['erosionIterations'] === 'number' ? { erosionIterations: params['erosionIterations'] } : {}),
      });
      state.terrain.heights = {};
    },
  },
  {
    type: 'terrain.generateFromDescription',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const { params: gp } = terrainFromDescription(str(params, 'description'));
      const rect = { x0: gp.originX ?? 0, z0: gp.originZ ?? 0, x1: (gp.originX ?? 0) + (gp.width - 1) * gp.cellSize, z1: (gp.originZ ?? 0) + (gp.depth - 1) * gp.cellSize };
      return { read: [], write: [{ kind: 'terrainRegion', rect }] };
    },
    validate: (params) => { str(params, 'description'); },
    apply: (params, state) => {
      const { params: gp } = terrainFromDescription(str(params, 'description'));
      state.terrain.grid = generateTerrain(gp);
      state.terrain.heights = {};
    },
  },
  {
    type: 'terrain.brush',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius');
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid to sculpt (generate terrain first)');
      const mode = str(params, 'mode');
      if (!['raise', 'lower', 'smooth', 'flatten', 'cut'].includes(mode)) throw new AetherError(ERR.VALIDATION, `unknown brush mode ${mode}`);
      num(params, 'cx'); num(params, 'cz'); num(params, 'radius'); num(params, 'strength');
    },
    apply: (params, state) => {
      applyBrush(state.terrain.grid!, {
        mode: str(params, 'mode') as BrushMode,
        cx: num(params, 'cx'), cz: num(params, 'cz'),
        radius: num(params, 'radius'), strength: num(params, 'strength'),
        ...(typeof params['targetHeight'] === 'number' ? { targetHeight: params['targetHeight'] } : {}),
      });
    },
  },
  {
    type: 'terrain.paint',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius');
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid to paint');
      const layer = num(params, 'layer');
      if (layer < 0 || layer > 3) throw new AetherError(ERR.VALIDATION, 'splat layer out of range (0..3)');
    },
    apply: (params, state) => {
      paintSplat(state.terrain.grid!, num(params, 'layer'), num(params, 'cx'), num(params, 'cz'), num(params, 'radius'), num(params, 'strength'));
    },
  },
  {
    type: 'terrain.setWaterLevel',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (_params, state) => ({
      read: [],
      write: [{ kind: 'terrainRegion', rect: state.terrain.grid ? gridWorldRect(state.terrain.grid) : { x0: 0, z0: 0, x1: 0, z1: 0 } }],
    }),
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
    },
    apply: (params, state) => {
      const level = params['level'];
      if (typeof level === 'number') state.terrain.grid!.waterLevel = level;
      else delete state.terrain.grid!.waterLevel;
    },
  },
  {
    type: 'terrain.import',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const width = num(params, 'width'), depth = num(params, 'depth'), cellSize = num(params, 'cellSize');
      const ox = typeof params['originX'] === 'number' ? params['originX'] : 0;
      const oz = typeof params['originZ'] === 'number' ? params['originZ'] : 0;
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: ox, z0: oz, x1: ox + (width - 1) * cellSize, z1: oz + (depth - 1) * cellSize } }] };
    },
    validate: (params) => {
      const width = num(params, 'width'), depth = num(params, 'depth');
      if (width < 2 || depth < 2 || width > 1025 || depth > 1025) throw new AetherError(ERR.VALIDATION, 'terrain dimensions out of range (2..1025)');
      const heights = params['heights'];
      if (!Array.isArray(heights) || heights.length !== width * depth) {
        throw new AetherError(ERR.VALIDATION, `heights must be an array of ${width * depth} numbers`);
      }
      if (!heights.every((h) => typeof h === 'number' && Number.isFinite(h))) {
        throw new AetherError(ERR.VALIDATION, 'heights must be finite numbers');
      }
    },
    apply: (params, state) => {
      state.terrain.grid = gridFromArray(
        num(params, 'width'), num(params, 'depth'), num(params, 'cellSize'),
        typeof params['originX'] === 'number' ? params['originX'] : 0,
        typeof params['originZ'] === 'number' ? params['originZ'] : 0,
        params['heights'] as number[],
      );
      state.terrain.heights = {};
    },
  },
  {
    type: 'terrain.carveChannel',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 1.6;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'channel needs at least 2 points');
    },
    apply: (params, state) => {
      carveChannel(state.terrain.grid!, pathPoints(params), num(params, 'width'), num(params, 'depth'));
    },
  },
  {
    type: 'terrain.flattenPath',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 1.8;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'path needs at least 2 points');
    },
    apply: (params, state) => {
      flattenPath(state.terrain.grid!, pathPoints(params), num(params, 'width'), typeof params['blend'] === 'number' ? params['blend'] : 1);
    },
  },
  {
    type: 'terrain.flattenBasin',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius');
      return { read: [], write: [{ kind: 'terrainRegion', rect: { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r } }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid');
    },
    apply: (params, state) => {
      flattenBasin(state.terrain.grid!, num(params, 'cx'), num(params, 'cz'), num(params, 'radius'), num(params, 'targetHeight'), typeof params['blend'] === 'number' ? params['blend'] : 1);
    },
  },
  // ---- M3 World Builder -------------------------------------------------
  {
    type: 'world.buildRoad',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 2 + 4;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      const rect = { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'road needs at least 2 points');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const pts = pathPoints(params);
      const width = num(params, 'width');
      flattenPath(grid, pts, width, Math.max(1, width * 0.6));
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'Road');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: pts[0]!.x, y: sampleHeight(grid, pts[0]!.x, pts[0]!.z), z: pts[0]!.z } });
      e.components['Road'] = ctx.registry.create('Road', { points: pts, width, surface: typeof params['surface'] === 'string' ? params['surface'] : 'dirt' });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.buildRiver',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const pts = pathPoints(params);
      const w = num(params, 'width') * 2 + 6;
      const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
      const rect = { x0: Math.min(...xs) - w, z0: Math.min(...zs) - w, x1: Math.max(...xs) + w, z1: Math.max(...zs) + w };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      if (pathPoints(params).length < 2) throw new AetherError(ERR.VALIDATION, 'river needs at least 2 points');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const pts = pathPoints(params);
      const width = num(params, 'width');
      const depth = typeof params['depth'] === 'number' ? params['depth'] : 2.2;
      carveChannel(grid, pts, width, depth);
      const waterLevel = riverWaterLevel(grid, pts, width);
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'River');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: pts[0]!.x, y: waterLevel, z: pts[0]!.z } });
      e.components['River'] = ctx.registry.create('River', { points: pts, width, waterLevel });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.buildLake',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius') + 4;
      const rect = { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const cx = num(params, 'cx'), cz = num(params, 'cz'), radius = num(params, 'radius');
      const depth = typeof params['depth'] === 'number' ? params['depth'] : 2.5;
      const floor = sampleHeight(grid, cx, cz) - depth;
      flattenBasin(grid, cx, cz, radius, floor, 1);
      let rimMin = Infinity;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        rimMin = Math.min(rimMin, sampleHeight(grid, cx + Math.cos(a) * radius, cz + Math.sin(a) * radius));
      }
      const waterLevel = Math.min(floor + depth * 0.55, rimMin - 0.35);
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'Lake');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: cx, y: waterLevel, z: cz } });
      e.components['WaterBody'] = ctx.registry.create('WaterBody', { radius, waterLevel });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.buildBridge',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const from = pointParam(params, 'from'), to = pointParam(params, 'to');
      const rect = { x0: Math.min(from.x, to.x) - 6, z0: Math.min(from.z, to.z) - 6, x1: Math.max(from.x, to.x) + 6, z1: Math.max(from.z, to.z) + 6 };
      return { read: [{ kind: 'terrainRegion', rect }], write: [{ kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const from = pointParam(params, 'from'), to = pointParam(params, 'to');
      const width = num(params, 'width');
      const deckHeight = bridgeDeckHeight(grid, from, to);
      // Approach ramps: deck-level pads at both ends, then grade-limited
      // paths outward so the deck actually connects to terrain.
      const len = Math.hypot(to.x - from.x, to.z - from.z) || 1;
      const dx = (to.x - from.x) / len, dz = (to.z - from.z) / len;
      const rot = Math.atan2(dx, dz);
      flattenPath(grid, [{ x: from.x - dx * 14, z: from.z - dz * 14 }, from], width + 1, 2);
      flattenPath(grid, [to, { x: to.x + dx * 14, z: to.z + dz * 14 }], width + 1, 2);
      // Pads sit mostly OUTSIDE the span so they don't raise mid-span terrain.
      flattenRect(grid, from.x - dx * 2, from.z - dz * 2, width / 2 + 0.5, 2.5, rot, deckHeight - 0.05, 5);
      flattenRect(grid, to.x + dx * 2, to.z + dz * 2, width / 2 + 0.5, 2.5, rot, deckHeight - 0.05, 5);
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : 'Bridge');
      e.components['Transform'] = ctx.registry.create('Transform', { position: { x: from.x, y: deckHeight, z: from.z } });
      e.components['Bridge'] = ctx.registry.create('Bridge', { from, to, width, deckHeight, pierSpacing: typeof params['pierSpacing'] === 'number' ? params['pierSpacing'] : 8 });
      state.entities[e.id] = e;
    },
  },
  {
    type: 'world.placeBuilding',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const x = num(params, 'x'), z = num(params, 'z');
      const r = Math.hypot(num(params, 'width'), num(params, 'depth')) / 2 + 4;
      const rect = { x0: x - r, z0: z - r, x1: x + r, z1: z + r };
      return { read: [{ kind: 'terrainRegion', rect }, { kind: 'spatial', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      applyBuilding(state, ctx, str(params, 'entityId'), {
        x: num(params, 'x'), z: num(params, 'z'),
        rotationY: typeof params['rotationY'] === 'number' ? params['rotationY'] : 0,
        width: num(params, 'width'), depth: num(params, 'depth'), height: num(params, 'height'),
        roofStyle: typeof params['roofStyle'] === 'string' ? params['roofStyle'] : 'gable',
        wallColor: typeof params['wallColor'] === 'string' ? params['wallColor'] : '#cbb59a',
        roofColor: typeof params['roofColor'] === 'string' ? params['roofColor'] : '#7a4a35',
      }, typeof params['name'] === 'string' ? params['name'] : 'Building');
    },
  },
  {
    type: 'world.generateTown',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const cx = num(params, 'cx'), cz = num(params, 'cz'), r = num(params, 'radius') + 6;
      const rect = { x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r };
      return { read: [{ kind: 'terrainRegion', rect }, { kind: 'spatial', rect }], write: [{ kind: 'terrainRegion', rect }, { kind: 'collection', name: 'scene.entities' }, { kind: 'spatial', rect }] };
    },
    validate: (params, state) => {
      if (!state.terrain.grid) throw new AetherError(ERR.VALIDATION, 'no terrain grid (generate terrain first)');
      const prefix = str(params, 'prefix');
      if (Object.keys(state.entities).some((id) => id.startsWith(prefix))) {
        throw new AetherError(ERR.VALIDATION, `town prefix ${prefix} already in use`);
      }
    },
    apply: (params, state, ctx) => {
      const grid = state.terrain.grid!;
      const prefix = str(params, 'prefix');
      const plan = planTown(grid, num(params, 'cx'), num(params, 'cz'), num(params, 'radius'), num(params, 'seed'), typeof params['buildingCount'] === 'number' ? params['buildingCount'] : 8);
      flattenPath(grid, plan.roadPoints, 4.5, 2.5);
      const road = emptyEntity(`${prefix}-road`, 'Town Road');
      road.components['Transform'] = ctx.registry.create('Transform', { position: { x: plan.roadPoints[0]!.x, y: sampleHeight(grid, plan.roadPoints[0]!.x, plan.roadPoints[0]!.z), z: plan.roadPoints[0]!.z } });
      road.components['Road'] = ctx.registry.create('Road', { points: plan.roadPoints, width: 4.5, surface: 'stone' });
      state.entities[road.id] = road;
      plan.buildings.forEach((b, i) => applyBuilding(state, ctx, `${prefix}-b${i}`, b, `House ${i + 1}`));
    },
  },
  {
    type: 'entity.placeOnTerrain',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      const x = num(params, 'x'), z = num(params, 'z');
      return {
        read: [{ kind: 'existence', entityId: id }, { kind: 'terrainRegion', rect: cell(x, z) }],
        write: [
          { kind: 'field', entityId: id, componentType: 'Transform', field: 'position' },
          { kind: 'spatial', rect: cell(x, z) },
        ],
      };
    },
    validate: (params, state) => { mustEntity(state, str(params, 'entityId')); },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const x = num(params, 'x'), z = num(params, 'z');
      const y = terrainHeight(state, x, z);
      const t = e.components['Transform'] ?? ctx.registry.create('Transform');
      t['position'] = { x, y, z };
      e.components['Transform'] = t;
    },
    // Revalidation: position is re-derived from current terrain, so a stale
    // terrain read can be safely rebased by recomputation (CP-T14 safe case).
    revalidate: (params) => ({ ...params }),
  },
  {
    type: 'asset.place',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [{ kind: 'field', entityId: id, componentType: 'MeshRenderer', field: 'mesh' }],
      };
    },
    validate: (params, state) => { mustEntity(state, str(params, 'entityId')); str(params, 'assetId'); },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const mr = e.components['MeshRenderer'] ?? ctx.registry.create('MeshRenderer');
      mr['mesh'] = { assetId: str(params, 'assetId'), contentHash: typeof params['contentHash'] === 'string' ? params['contentHash'] : '' };
      e.components['MeshRenderer'] = mr;
    },
    assetRefs: (params) => [{ assetId: str(params, 'assetId'), contentHash: typeof params['contentHash'] === 'string' ? params['contentHash'] : undefined }],
  },
  {
    type: 'ai.generatePlace',
    capability: 'scene.edit',
    determinism: 'RESULT_RECORDED',
    footprint: (params) => {
      const id = str(params, 'entityId');
      return {
        read: [{ kind: 'existence', entityId: id }],
        write: [
          { kind: 'field', entityId: id, componentType: 'MeshRenderer', field: 'mesh' },
          { kind: 'field', entityId: id, componentType: 'Transform', field: 'position' },
        ],
      };
    },
    validate: (params, state) => {
      mustEntity(state, str(params, 'entityId'));
      const result = params['result'] as { assetId?: unknown } | undefined;
      if (!result || typeof result.assetId !== 'string') throw new AetherError(ERR.VALIDATION, 'result.assetId required (recorded AI output)');
    },
    apply: (params, state, ctx) => {
      // Applies the RECORDED result verbatim; recovery never re-runs generation.
      const e = mustEntity(state, str(params, 'entityId'));
      const result = params['result'] as { assetId: string; contentHash?: string; position?: { x: number; y: number; z: number } };
      const mr = e.components['MeshRenderer'] ?? ctx.registry.create('MeshRenderer');
      mr['mesh'] = { assetId: result.assetId, contentHash: result.contentHash ?? '' };
      e.components['MeshRenderer'] = mr;
      if (result.position) {
        const t = e.components['Transform'] ?? ctx.registry.create('Transform');
        t['position'] = { ...result.position };
        e.components['Transform'] = t;
      }
    },
    assetRefs: (params) => {
      const result = params['result'] as { assetId: string; contentHash?: string };
      return [{ assetId: result.assetId, contentHash: result.contentHash }];
    },
  },
  {
    type: 'prefab.define',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => {
      const prefabId = str(params, 'prefabId');
      if (prefabsOf(state)[prefabId]) throw new AetherError(ERR.VALIDATION, `prefab ${prefabId} already exists`, { prefabId });
      mustEntity(state, str(params, 'sourceEntityId'));
    },
    apply: (params, state) => {
      const prefabId = str(params, 'prefabId');
      const sourceId = str(params, 'sourceEntityId');
      const prefabs = prefabsOf(state);
      prefabs[prefabId] = {
        name: typeof params['name'] === 'string' ? params['name'] : mustEntity(state, sourceId).name,
        version: 1,
        rootLocalId: sourceId,
        template: snapshotTemplate(state, sourceId),
      };
      state.settings['prefabs'] = prefabs;
    },
  },
  {
    type: 'prefab.instantiate',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const def = prefabsOf(state)[typeof params['prefabId'] === 'string' ? params['prefabId'] : ''];
      const extra: Scope[] = [];
      const instanceId = typeof params['instanceId'] === 'string' ? params['instanceId'] : '';
      if (def && instanceId) for (const n of def.template) extra.push({ kind: 'existence', entityId: memberIdOf(instanceId, def.rootLocalId, n.localId) });
      return prefabFootprint(params, state, extra);
    },
    validate: (params, state) => {
      const def = mustPrefab(state, str(params, 'prefabId'));
      const instanceId = str(params, 'instanceId');
      for (const n of def.template) mustAbsent(state, memberIdOf(instanceId, def.rootLocalId, n.localId));
      const parentId = params['parentId'];
      if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') throw new AetherError(ERR.VALIDATION, 'parentId must be string|null');
      if (typeof parentId === 'string') mustEntity(state, parentId);
    },
    apply: (params, state, ctx) => {
      const def = mustPrefab(state, str(params, 'prefabId'));
      const instanceId = str(params, 'instanceId');
      const overrides: PrefabOverrides = {};
      const pos = params['position'] as { x: number; y: number; z: number } | undefined;
      if (pos && typeof pos.x === 'number' && typeof pos.y === 'number' && typeof pos.z === 'number') {
        overrides[def.rootLocalId] = { Transform: { position: { x: pos.x, y: pos.y, z: pos.z } } };
      }
      const members: Record<string, string> = {};
      for (const node of def.template) {
        const mid = memberIdOf(instanceId, def.rootLocalId, node.localId);
        members[node.localId] = mid;
        const e = emptyEntity(mid, node.localId === def.rootLocalId && typeof params['name'] === 'string' ? params['name'] : node.name,
          node.parentLocalId === null
            ? (typeof params['parentId'] === 'string' ? params['parentId'] : null)
            : memberIdOf(instanceId, def.rootLocalId, node.parentLocalId));
        e.tags = [...node.tags];
        if (node.visible !== undefined) e.visible = node.visible;
        if (node.layer !== undefined) e.layer = node.layer;
        e.components = buildMemberComponents(node, overrides, ctx);
        e.components['PrefabMember'] = ctx.registry.create('PrefabMember', { instanceId, localId: node.localId });
        state.entities[mid] = e;
      }
      const root = state.entities[instanceId]!;
      root.components['PrefabInstance'] = ctx.registry.create('PrefabInstance', {
        prefabId: str(params, 'prefabId'), version: def.version, members, overrides,
      });
    },
  },
  {
    type: 'prefab.setOverride',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const extra: Scope[] = [];
      try {
        const { members } = mustInstance(state, str(params, 'instanceId'));
        const mid = members[str(params, 'localId')];
        if (mid) extra.push({ kind: 'field', entityId: mid, componentType: str(params, 'componentType'), field: str(params, 'field') });
      } catch { /* validate reports */ }
      return prefabFootprint(params, state, extra);
    },
    validate: (params, state, ctx) => {
      const { members } = mustInstance(state, str(params, 'instanceId'));
      const localId = str(params, 'localId');
      const mid = members[localId];
      if (!mid || !state.entities[mid]) throw new AetherError(ERR.VALIDATION, `prefab member ${localId} not found`, { localId });
      mustUnlocked(state, mid);
      const errors = ctx.registry.validate(str(params, 'componentType'), { [str(params, 'field')]: params['value'] });
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const { root, members, overrides } = mustInstance(state, str(params, 'instanceId'));
      const localId = str(params, 'localId');
      const type = str(params, 'componentType');
      const field = str(params, 'field');
      const member = mustEntity(state, members[localId]!);
      const comp = member.components[type] ?? ctx.registry.create(type);
      comp[field] = structuredClone(params['value']);
      member.components[type] = comp;
      overrides[localId] = overrides[localId] ?? {};
      overrides[localId]![type] = overrides[localId]![type] ?? {};
      overrides[localId]![type]![field] = structuredClone(params['value']);
      root.components['PrefabInstance']!['overrides'] = overrides;
    },
  },
  {
    type: 'prefab.revertOverride',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => {
      const { members } = mustInstance(state, str(params, 'instanceId'));
      const mid = members[str(params, 'localId')];
      if (!mid || !state.entities[mid]) throw new AetherError(ERR.VALIDATION, 'prefab member not found');
      mustUnlocked(state, mid);
    },
    apply: (params, state, ctx) => {
      const { root, def, members, overrides } = mustInstance(state, str(params, 'instanceId'));
      const localId = str(params, 'localId');
      const type = typeof params['componentType'] === 'string' ? params['componentType'] : undefined;
      const field = typeof params['field'] === 'string' ? params['field'] : undefined;
      if (type && field) {
        if (overrides[localId]?.[type]) {
          delete overrides[localId]![type]![field];
          if (Object.keys(overrides[localId]![type]!).length === 0) delete overrides[localId]![type];
          if (Object.keys(overrides[localId]!).length === 0) delete overrides[localId];
        }
      } else if (type) {
        if (overrides[localId]) { delete overrides[localId]![type]; if (Object.keys(overrides[localId]!).length === 0) delete overrides[localId]; }
      } else {
        delete overrides[localId];
      }
      const node = def.template.find((n) => n.localId === localId)!;
      const member = mustEntity(state, members[localId]!);
      const rebuilt = buildMemberComponents(node, overrides, ctx);
      rebuilt['PrefabMember'] = member.components['PrefabMember']!;
      if (localId === def.rootLocalId) rebuilt['PrefabInstance'] = root.components['PrefabInstance']!;
      member.components = rebuilt;
      root.components['PrefabInstance']!['overrides'] = overrides;
    },
  },
  {
    type: 'prefab.update',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => {
      const pf = mustPrefab(state, str(params, 'prefabId'));
      const expected = params['expectedVersion'];
      if (expected !== undefined && expected !== pf.version) {
        throw new AetherError(ERR.VALIDATION, `prefab version conflict: expected ${String(expected)}, current ${pf.version}`, { reason: 'VERSION_CONFLICT', currentVersion: pf.version });
      }
      mustEntity(state, str(params, 'sourceEntityId'));
      // Atomic propagation refuses to touch locked members.
      for (const e of Object.values(state.entities)) {
        const pi = e.components['PrefabInstance'];
        if (pi && pi['prefabId'] === str(params, 'prefabId')) {
          const members = (pi['members'] ?? {}) as Record<string, string>;
          for (const mid of Object.values(members)) {
            if (state.entities[mid]?.locked === true) throw new AetherError(ERR.VALIDATION, `prefab member ${mid} is locked; update refused`, { entityId: mid });
          }
        }
      }
    },
    apply: (params, state, ctx) => {
      const prefabId = str(params, 'prefabId');
      const sourceId = str(params, 'sourceEntityId');
      const prefabs = prefabsOf(state);
      const old = prefabs[prefabId]!;
      const template = snapshotTemplate(state, sourceId);
      const def: PrefabDef = { name: old.name, version: old.version + 1, rootLocalId: sourceId, template };
      prefabs[prefabId] = def;
      state.settings['prefabs'] = prefabs;
      const newLocalIds = new Set(template.map((n) => n.localId));
      for (const root of Object.values(state.entities)) {
        const pi = root.components['PrefabInstance'];
        if (!pi || pi['prefabId'] !== prefabId) continue;
        const instanceId = root.id;
        const oldMembers = (pi['members'] ?? {}) as Record<string, string>;
        const overrides = (pi['overrides'] ?? {}) as PrefabOverrides;
        for (const localId of Object.keys(overrides)) if (!newLocalIds.has(localId)) delete overrides[localId];
        // Remove members dropped from the template.
        for (const [localId, mid] of Object.entries(oldMembers)) {
          if (!newLocalIds.has(localId) && mid !== instanceId) delete state.entities[mid];
        }
        const members: Record<string, string> = {};
        for (const node of template) {
          const mid = memberIdOf(instanceId, def.rootLocalId, node.localId);
          members[node.localId] = mid;
          const existing = state.entities[mid];
          const parentId = node.parentLocalId === null
            ? (existing ? existing.parentId : null)
            : memberIdOf(instanceId, def.rootLocalId, node.parentLocalId);
          const e = existing ?? emptyEntity(mid, node.name, parentId);
          e.parentId = parentId;
          e.tags = [...node.tags];
          if (node.visible !== undefined) e.visible = node.visible; else delete e.visible;
          if (node.layer !== undefined) e.layer = node.layer; else delete e.layer;
          const rebuilt = buildMemberComponents(node, overrides, ctx);
          rebuilt['PrefabMember'] = ctx.registry.create('PrefabMember', { instanceId, localId: node.localId });
          e.components = rebuilt;
          state.entities[mid] = e;
        }
        root.components['PrefabInstance'] = ctx.registry.create('PrefabInstance', {
          prefabId, version: def.version, members, overrides,
        });
      }
    },
  },
  {
    type: 'prefab.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => prefabFootprint(params, state),
    validate: (params, state) => { mustPrefab(state, str(params, 'prefabId')); },
    apply: (params, state) => {
      const prefabId = str(params, 'prefabId');
      const prefabs = prefabsOf(state);
      delete prefabs[prefabId];
      state.settings['prefabs'] = prefabs;
      // Instances detach: entities stay, prefab linkage removed.
      for (const e of Object.values(state.entities)) {
        const pi = e.components['PrefabInstance'];
        if (pi && pi['prefabId'] === prefabId) delete e.components['PrefabInstance'];
        const pm = e.components['PrefabMember'];
        if (pm) {
          const root = state.entities[pm['instanceId'] as string];
          if (!root || !root.components['PrefabInstance']) delete e.components['PrefabMember'];
        }
      }
    },
  },
  {
    type: 'preset.save',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'presets' }] }),
    validate: (params, state) => {
      const presetId = str(params, 'presetId');
      const presets = (state.settings['presets'] ?? {}) as Record<string, unknown>;
      if (presets[presetId]) throw new AetherError(ERR.VALIDATION, `preset ${presetId} already exists`, { presetId });
    },
    apply: (params, state, ctx) => {
      const presetId = str(params, 'presetId');
      const settings: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(state.settings)) {
        if (k === 'presets' || k === 'prefabs' || k === 'mods') continue;
        settings[k] = structuredClone(v);
      }
      const transforms: Record<string, unknown> = {};
      for (const e of Object.values(state.entities)) {
        if (e.components['Transform']) transforms[e.id] = structuredClone(e.components['Transform']);
      }
      const presets = { ...((state.settings['presets'] ?? {}) as Record<string, unknown>) };
      presets[presetId] = {
        name: typeof params['name'] === 'string' ? params['name'] : presetId,
        settings, transforms,
      };
      state.settings['presets'] = presets;
      void ctx;
    },
  },
  {
    type: 'preset.apply',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const write: Scope[] = [{ kind: 'sceneSetting', key: 'presets' }];
      const preset = ((state.settings['presets'] ?? {}) as Record<string, { settings?: Record<string, unknown>; transforms?: Record<string, unknown> }>)[typeof params['presetId'] === 'string' ? params['presetId'] : ''];
      if (preset) {
        for (const k of Object.keys(preset.settings ?? {})) write.push({ kind: 'sceneSetting', key: k });
        for (const id of Object.keys(preset.transforms ?? {})) write.push({ kind: 'component', entityId: id, componentType: 'Transform' });
      }
      return { read: [{ kind: 'sceneSetting', key: 'presets' }], write };
    },
    validate: (params, state) => {
      const presetId = str(params, 'presetId');
      const preset = ((state.settings['presets'] ?? {}) as Record<string, { transforms?: Record<string, unknown> }>)[presetId];
      if (!preset) throw new AetherError(ERR.VALIDATION, `preset ${presetId} not found`, { presetId });
      for (const id of Object.keys(preset.transforms ?? {})) {
        if (state.entities[id]?.locked === true) throw new AetherError(ERR.VALIDATION, `entity ${id} is locked; preset apply refused`, { entityId: id });
      }
    },
    apply: (params, state, ctx) => {
      const preset = ((state.settings['presets'] ?? {}) as Record<string, { settings: Record<string, unknown>; transforms: Record<string, Record<string, unknown>> }>)[str(params, 'presetId')]!;
      for (const [k, v] of Object.entries(preset.settings ?? {})) state.settings[k] = structuredClone(v);
      for (const [id, transform] of Object.entries(preset.transforms ?? {})) {
        const e = state.entities[id];
        if (!e) continue;
        e.components['Transform'] = ctx.registry.create('Transform', structuredClone(transform));
      }
    },
  },
  {
    type: 'preset.delete',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'presets' }] }),
    validate: (params, state) => {
      const presetId = str(params, 'presetId');
      if (!((state.settings['presets'] ?? {}) as Record<string, unknown>)[presetId]) throw new AetherError(ERR.VALIDATION, `preset ${presetId} not found`, { presetId });
    },
    apply: (params, state) => {
      const presets = { ...((state.settings['presets'] ?? {}) as Record<string, unknown>) };
      delete presets[str(params, 'presetId')];
      state.settings['presets'] = presets;
    },
  },
  {
    type: 'scene.importConfig',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => {
      const config = (params['config'] ?? {}) as { settings?: Record<string, unknown>; entities?: { id?: unknown }[] };
      const write: Scope[] = [{ kind: 'collection', name: 'scene.entities' }];
      for (const k of Object.keys(config.settings ?? {})) write.push({ kind: 'sceneSetting', key: k });
      for (const e of config.entities ?? []) if (typeof e.id === 'string') write.push({ kind: 'existence', entityId: e.id });
      return { read: [], write };
    },
    validate: (params, state, ctx) => {
      const config = params['config'] as { settings?: unknown; entities?: unknown; version?: unknown; format?: unknown } | undefined;
      if (!config || typeof config !== 'object') throw new AetherError(ERR.VALIDATION, 'config object required');
      if (config.format !== undefined && config.format !== 'aether-scene-config') {
        throw new AetherError(ERR.VALIDATION, `unsupported config format: ${String(config.format)}`);
      }
      if (config.version !== undefined) {
        if (typeof config.version !== 'number' || !Number.isInteger(config.version) || config.version < 0) {
          throw new AetherError(ERR.VALIDATION, 'config.version must be a non-negative integer');
        }
        if (config.version > 1) throw new AetherError(ERR.VALIDATION, `config version ${config.version} newer than supported 1 (migration unavailable)`);
      }
      // Hostile-input guards: bounded depth + prototype-pollution keys.
      const scan = (v: unknown, depth: number): void => {
        if (depth > 40) throw new AetherError(ERR.VALIDATION, 'config nesting too deep (>40)');
        if (Array.isArray(v)) { for (const x of v) scan(x, depth + 1); return; }
        if (v && typeof v === 'object') {
          for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
              throw new AetherError(ERR.VALIDATION, `forbidden key in config: ${k}`);
            }
            scan(x, depth + 1);
          }
        }
      };
      scan(config, 0);
      if (config.settings !== undefined && (typeof config.settings !== 'object' || config.settings === null || Array.isArray(config.settings))) {
        throw new AetherError(ERR.VALIDATION, 'config.settings must be an object');
      }
      if (config.entities !== undefined) {
        if (!Array.isArray(config.entities)) throw new AetherError(ERR.VALIDATION, 'config.entities must be an array');
        const ids = new Set<string>();
        for (const raw of config.entities as Record<string, unknown>[]) {
          if (!raw || typeof raw !== 'object') throw new AetherError(ERR.VALIDATION, 'entity entries must be objects');
          const id = raw['id'];
          if (typeof id !== 'string' || id.length === 0) throw new AetherError(ERR.VALIDATION, 'entity.id must be a non-empty string');
          if (id.includes(':')) throw new AetherError(ERR.VALIDATION, `entity.id must not contain ":": ${id}`);
          if (ids.has(id)) throw new AetherError(ERR.VALIDATION, `duplicate entity id in import: ${id}`);
          ids.add(id);
          if (state.entities[id]?.locked === true) throw new AetherError(ERR.VALIDATION, `entity ${id} is locked; import refused`, { entityId: id });
          const comps = raw['components'];
          if (comps !== undefined) {
            if (typeof comps !== 'object' || comps === null || Array.isArray(comps)) throw new AetherError(ERR.VALIDATION, `entity ${id} components must be an object`);
            for (const [type, data] of Object.entries(comps as Record<string, Record<string, unknown>>)) {
              const errors = ctx.registry.validate(type, data ?? {});
              if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
            }
          }
        }
        // Parent references must resolve (in state or in the import itself), no cycles.
        for (const raw of config.entities as Record<string, unknown>[]) {
          const parentId = raw['parentId'];
          if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') throw new AetherError(ERR.VALIDATION, 'parentId must be string|null');
          if (typeof parentId === 'string' && !state.entities[parentId] && !ids.has(parentId)) {
            throw new AetherError(ERR.VALIDATION, `parent ${parentId} not found for entity ${String(raw['id'])}`);
          }
        }
      }
    },
    apply: (params, state, ctx) => {
      const config = params['config'] as { settings?: Record<string, unknown>; entities?: Record<string, unknown>[] };
      for (const [k, v] of Object.entries(config.settings ?? {})) state.settings[k] = structuredClone(v);
      for (const raw of config.entities ?? []) {
        const id = raw['id'] as string;
        const existing = state.entities[id];
        const e: EntityData = existing ?? emptyEntity(id, typeof raw['name'] === 'string' ? raw['name'] : id);
        // Merge: known fields replaced when present; unknown keys preserved
        // from both sides (imported unknown keys win, existing kept otherwise).
        for (const [k, v] of Object.entries(raw)) {
          if (k === 'components') continue;
          (e as Record<string, unknown>)[k] = structuredClone(v);
        }
        if (typeof raw['name'] !== 'string') e.name = existing?.name ?? id;
        if (!Array.isArray(e.tags)) e.tags = [];
        if (raw['components'] && typeof raw['components'] === 'object') {
          const comps: Record<string, Record<string, unknown>> = {};
          for (const [type, data] of Object.entries(raw['components'] as Record<string, Record<string, unknown>>)) {
            comps[type] = ctx.registry.create(type, data ?? {});
          }
          e.components = comps;
        }
        if (!e.components['Transform']) e.components['Transform'] = ctx.registry.create('Transform');
        state.entities[id] = e;
      }
      // Cycle check on the merged hierarchy.
      for (const e of Object.values(state.entities)) {
        let cur: string | null = e.parentId;
        const seen = new Set<string>([e.id]);
        while (cur) {
          if (seen.has(cur)) throw new AetherError(ERR.VALIDATION, `parent cycle at ${e.id}`);
          seen.add(cur);
          cur = state.entities[cur]?.parentId ?? null;
        }
      }
    },
  },
  {
    type: 'mod.install',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state, ctx) => {
      const m = params['manifest'] as Record<string, unknown> | undefined;
      if (!m || typeof m !== 'object') throw new AetherError(ERR.VALIDATION, 'manifest object required');
      const id = m['id'];
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-_]*$/.test(id)) throw new AetherError(ERR.VALIDATION, 'manifest.id must be a slug (a-z0-9-_)');
      if (typeof m['name'] !== 'string' || m['name'].length === 0) throw new AetherError(ERR.VALIDATION, 'manifest.name required');
      if (typeof m['version'] !== 'string' || !/^\d+\.\d+\.\d+$/.test(m['version'])) throw new AetherError(ERR.VALIDATION, 'manifest.version must be x.y.z');
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (mods[id]) throw new AetherError(ERR.VALIDATION, `mod ${id} already installed (uninstall first)`, { modId: id });
      if (m['settings'] !== undefined && (typeof m['settings'] !== 'object' || m['settings'] === null || Array.isArray(m['settings']))) {
        throw new AetherError(ERR.VALIDATION, 'manifest.settings must be an object');
      }
      if (m['templates'] !== undefined) {
        if (!Array.isArray(m['templates'])) throw new AetherError(ERR.VALIDATION, 'manifest.templates must be an array');
        for (const tpl of m['templates'] as Record<string, unknown>[]) {
          if (!tpl || typeof tpl['name'] !== 'string') throw new AetherError(ERR.VALIDATION, 'template.name required');
          const comps = (tpl['components'] ?? {}) as Record<string, Record<string, unknown>>;
          for (const [type, data] of Object.entries(comps)) {
            const errors = ctx.registry.validate(type, data ?? {});
            if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
          }
        }
      }
    },
    apply: (params, state) => {
      const m = params['manifest'] as Record<string, unknown>;
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, unknown>) };
      mods[m['id'] as string] = {
        id: m['id'], name: m['name'], version: m['version'],
        ...(typeof m['description'] === 'string' ? { description: m['description'] } : {}),
        settings: structuredClone((m['settings'] ?? {}) as Record<string, unknown>),
        templates: structuredClone((m['templates'] ?? []) as unknown[]),
        enabled: true,
      };
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.setEnabled',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (!mods[str(params, 'modId')]) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
      if (typeof params['enabled'] !== 'boolean') throw new AetherError(ERR.VALIDATION, 'enabled must be boolean');
    },
    apply: (params, state) => {
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, Record<string, unknown>>) };
      mods[str(params, 'modId')] = { ...mods[str(params, 'modId')], enabled: params['enabled'] };
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.setSetting',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (!mods[str(params, 'modId')]) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
      str(params, 'key');
    },
    apply: (params, state) => {
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, Record<string, unknown>>) };
      const mod = { ...mods[str(params, 'modId')]! };
      const settings = { ...((mod['settings'] ?? {}) as Record<string, unknown>) };
      settings[str(params, 'key')] = structuredClone(params['value']);
      mod['settings'] = settings;
      mods[str(params, 'modId')] = mod;
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.uninstall',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({ read: [], write: [{ kind: 'sceneSetting', key: 'mods' }] }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, unknown>;
      if (!mods[str(params, 'modId')]) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
    },
    apply: (params, state) => {
      const mods = { ...((state.settings['mods'] ?? {}) as Record<string, unknown>) };
      delete mods[str(params, 'modId')];
      state.settings['mods'] = mods;
    },
  },
  {
    type: 'mod.instantiateTemplate',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'sceneSetting', key: 'mods' }],
      write: [{ kind: 'existence', entityId: str(params, 'entityId') }, { kind: 'collection', name: 'scene.entities' }],
    }),
    validate: (params, state) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, { enabled?: boolean; templates?: { name: string }[] }>;
      const mod = mods[str(params, 'modId')];
      if (!mod) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} not installed`);
      if (mod.enabled !== true) throw new AetherError(ERR.VALIDATION, `mod ${str(params, 'modId')} is disabled`);
      if (!(mod.templates ?? []).some((t) => t.name === str(params, 'templateName'))) {
        throw new AetherError(ERR.VALIDATION, `template ${str(params, 'templateName')} not found in mod`);
      }
      mustAbsent(state, str(params, 'entityId'));
    },
    apply: (params, state, ctx) => {
      const mods = (state.settings['mods'] ?? {}) as Record<string, { templates?: { name: string; components?: Record<string, Record<string, unknown>> }[] }>;
      const tpl = mods[str(params, 'modId')]!.templates!.find((t) => t.name === str(params, 'templateName'))!;
      const e = emptyEntity(str(params, 'entityId'), typeof params['name'] === 'string' ? params['name'] : tpl.name);
      for (const [type, data] of Object.entries(tpl.components ?? {})) {
        e.components[type] = ctx.registry.create(type, data ?? {});
      }
      if (!e.components['Transform']) e.components['Transform'] = ctx.registry.create('Transform');
      const pos = params['position'] as { x: number; y: number; z: number } | undefined;
      if (pos && typeof pos.x === 'number') e.components['Transform']!['position'] = { x: pos.x, y: pos.y ?? 0, z: pos.z ?? 0 };
      state.entities[e.id] = e;
    },
  },
  // ---- G3 skeletal animation (2.3.0) -------------------------------------
  // Authoritative animation state changes. Playback clocks stay
  // presentation-local; what M0 owns is the definition + commanded
  // state/parameters/playback flags, all WAL-committed and undoable.
  {
    type: 'animation.setStateMachine',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Animator' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const sm = params['stateMachine'];
      if (sm !== null) {
        const errors = validateStateMachine(sm);
        if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const sm = params['stateMachine'];
      if (sm === null) {
        e.components['Animator'] = { ...existing, stateMachine: null, currentState: '' };
      } else {
        const def = normalizeStateMachine(structuredClone(sm) as AnimStateMachineDef);
        e.components['Animator'] = {
          ...existing,
          stateMachine: def,
          currentState: def.initialState,
          parameters: defaultAnimParameters(def),
        };
      }
    },
  },
  {
    type: 'animation.setState',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'field', entityId: str(params, 'entityId'), componentType: 'Animator', field: 'currentState' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const anim = e.components['Animator'];
      if (!anim) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Animator component`);
      const target = str(params, 'state');
      const sm = anim['stateMachine'] as AnimStateMachineDef | null;
      if (sm) {
        if (!sm.states.some((s) => s.name === target)) {
          throw new AetherError(ERR.VALIDATION, `state '${target}' is not defined in the entity's state machine`);
        }
      } else if (typeof anim['clip'] !== 'string' || anim['clip'] === '') {
        throw new AetherError(ERR.VALIDATION, 'entity Animator has neither a state machine nor a direct clip');
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const sm = existing['stateMachine'] as AnimStateMachineDef | null;
      e.components['Animator'] = sm
        ? { ...existing, currentState: str(params, 'state') }
        : { ...existing, clip: str(params, 'state') };
    },
  },
  {
    type: 'animation.setParameter',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'field', entityId: str(params, 'entityId'), componentType: 'Animator', field: 'parameters' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const anim = e.components['Animator'];
      if (!anim) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Animator component`);
      const name = str(params, 'name');
      const value = params['value'];
      if (typeof value !== 'number' && typeof value !== 'boolean') {
        throw new AetherError(ERR.VALIDATION, 'param value must be a number or boolean');
      }
      if (typeof value === 'number' && !Number.isFinite(value)) throw new AetherError(ERR.VALIDATION, 'param value must be finite');
      const sm = anim['stateMachine'] as AnimStateMachineDef | null;
      if (sm) {
        const pdef = sm.parameters.find((p) => p.name === name);
        if (!pdef) throw new AetherError(ERR.VALIDATION, `parameter '${name}' is not defined in the entity's state machine`);
        if (pdef.type === 'float' && typeof value !== 'number') throw new AetherError(ERR.VALIDATION, `parameter '${name}' is float; value must be a number`);
        if (pdef.type !== 'float' && typeof value !== 'boolean') throw new AetherError(ERR.VALIDATION, `parameter '${name}' is ${pdef.type}; value must be a boolean`);
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const parameters = { ...((existing['parameters'] ?? {}) as Record<string, unknown>) };
      parameters[str(params, 'name')] = params['value'];
      e.components['Animator'] = { ...existing, parameters };
    },
  },
  {
    type: 'animation.setPlayback',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Animator' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      if (!e.components['Animator']) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Animator component`);
      const merged = { ...e.components['Animator'] };
      if (params['playing'] !== undefined) merged['playing'] = params['playing'];
      if (params['speed'] !== undefined) merged['speed'] = params['speed'];
      if (params['rootMotion'] !== undefined) merged['rootMotion'] = params['rootMotion'];
      if (params['clip'] !== undefined) merged['clip'] = params['clip'];
      const errors = validateAnimatorComponent(merged);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Animator'] ?? ctx.registry.create('Animator');
      const next = { ...existing };
      if (params['playing'] !== undefined) next['playing'] = params['playing'];
      if (params['speed'] !== undefined) next['speed'] = params['speed'];
      if (params['rootMotion'] !== undefined) next['rootMotion'] = params['rootMotion'];
      if (params['clip'] !== undefined) next['clip'] = params['clip'];
      e.components['Animator'] = next;
    },
  },
  // ---- G2 2D pipeline (2.3.0) --------------------------------------------
  // Authoritative 2D authoring: tilemap replacement, atomic tile
  // painting, sprite and 2D camera setup. Deep validation names the
  // concrete defect (layer, coordinates, tile id); a paint batch is
  // all-or-nothing so a bad edit can never half-apply.
  {
    type: 'twod.setTilemap',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Tilemap' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      mustEntity(state, str(params, 'entityId'));
      const errors: string[] = [];
      errors.push(...validateTileset(params['tileset']));
      if (errors.length === 0) {
        errors.push(...validateTilemapData(
          { width: params['width'], height: params['height'], tileSize: params['tileSize'], layers: params['layers'] },
          params['tileset'] as TilesetDef,
        ));
      }
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const existing = e.components['Tilemap'] ?? ctx.registry.create('Tilemap');
      e.components['Tilemap'] = {
        ...existing,
        tileset: structuredClone(params['tileset']),
        width: params['width'],
        height: params['height'],
        tileSize: params['tileSize'],
        layers: structuredClone(params['layers']),
        ...(params['texture'] !== undefined ? { texture: structuredClone(params['texture']) } : {}),
      };
    },
    assetRefs: (params) => {
      const tex = params['texture'] as { assetId?: unknown; contentHash?: string } | undefined;
      return tex && typeof tex.assetId === 'string' && tex.assetId !== ''
        ? [{ assetId: tex.assetId, contentHash: tex.contentHash }]
        : [];
    },
  },
  {
    type: 'twod.paintTiles',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'field', entityId: str(params, 'entityId'), componentType: 'Tilemap', field: 'layers' }],
    }),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const tm = e.components['Tilemap'];
      if (!tm) throw new AetherError(ERR.VALIDATION, `entity ${str(params, 'entityId')} has no Tilemap component`);
      const tileset = tm['tileset'] as TilesetDef | null;
      if (!tileset) throw new AetherError(ERR.VALIDATION, 'tilemap has no tileset; set one with twod.setTilemap first');
      const tilemap: TilemapData = {
        width: tm['width'] as number, height: tm['height'] as number,
        tileSize: tm['tileSize'] as number, layers: tm['layers'] as TilemapData['layers'],
      };
      const errors = validatePaintEdits(params['edits'], tilemap, tileset);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const tm = e.components['Tilemap']!;
      const layers = structuredClone(tm['layers']) as TilemapData['layers'];
      const byName = new Map(layers.map((l) => [l.name, l]));
      const width = tm['width'] as number;
      for (const edit of params['edits'] as PaintEdit[]) {
        byName.get(edit.layer)!.tiles[edit.y * width + edit.x] = edit.tile;
      }
      e.components['Tilemap'] = { ...tm, layers };
    },
  },
  {
    type: 'twod.setSprite',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'SpriteRenderer' }],
    }),
    validate: (params, state, ctx) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const merged = { ...(e.components['SpriteRenderer'] ?? ctx.registry.create('SpriteRenderer')) };
      for (const f of ['texture', 'sheet', 'animation', 'frame', 'flipX', 'flipY', 'layer', 'orderInLayer', 'ySort', 'pivotX', 'pivotY', 'playing', 'speed', 'color']) {
        if (params[f] !== undefined) merged[f] = params[f];
      }
      const errors = validateSpriteRenderer(merged);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const next = { ...(e.components['SpriteRenderer'] ?? ctx.registry.create('SpriteRenderer')) };
      for (const f of ['texture', 'sheet', 'animation', 'frame', 'flipX', 'flipY', 'layer', 'orderInLayer', 'ySort', 'pivotX', 'pivotY', 'playing', 'speed', 'color']) {
        if (params[f] !== undefined) next[f] = structuredClone(params[f]);
      }
      e.components['SpriteRenderer'] = next;
    },
    assetRefs: (params) => {
      const tex = params['texture'] as { assetId?: unknown; contentHash?: string } | undefined;
      return tex && typeof tex.assetId === 'string' && tex.assetId !== ''
        ? [{ assetId: tex.assetId, contentHash: tex.contentHash }]
        : [];
    },
  },
  {
    type: 'twod.setCamera',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => ({
      read: [{ kind: 'existence', entityId: str(params, 'entityId') }],
      write: [{ kind: 'component', entityId: str(params, 'entityId'), componentType: 'Camera2D' }],
    }),
    validate: (params, state, ctx) => {
      mustUnlocked(state, str(params, 'entityId'));
      const e = mustEntity(state, str(params, 'entityId'));
      const merged = { ...(e.components['Camera2D'] ?? ctx.registry.create('Camera2D')) };
      for (const f of ['zoom', 'viewHeight', 'followEntityId', 'smoothing', 'bounds', 'offsetX', 'offsetY']) {
        if (params[f] !== undefined) merged[f] = params[f];
      }
      const errors = validateCamera2D(merged);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      const follow = merged['followEntityId'];
      if (typeof follow === 'string' && follow !== '' && follow !== '__player' && !state.entities[follow]) {
        throw new AetherError(ERR.VALIDATION, `followEntityId '${follow}' does not exist in the scene`);
      }
    },
    apply: (params, state, ctx) => {
      const e = mustEntity(state, str(params, 'entityId'));
      const next = { ...(e.components['Camera2D'] ?? ctx.registry.create('Camera2D')) };
      for (const f of ['zoom', 'viewHeight', 'followEntityId', 'smoothing', 'bounds', 'offsetX', 'offsetY']) {
        if (params[f] !== undefined) next[f] = structuredClone(params[f]);
      }
      e.components['Camera2D'] = next;
    },
  },
  // ---- G1 RPG framework (2.3.0) -------------------------------------------
  // Authoritative RPG state changes. Definitions and the item
  // registry live in settings.rpg; progression lives in RpgActor /
  // RpgBattle components. Every economy operation is one command:
  // preconditions validate before the WAL append, settlement is
  // atomic inside apply, and terminal guards (quest turnedIn,
  // battle settled, instance terminal records) make retries and
  // crash recovery converge to exactly one settlement.
  {
    type: 'rpg.setDatabase',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({
      read: [{ kind: 'sceneSetting', key: 'rpg' }, { kind: 'collection', name: 'scene.entities' }],
      write: [{ kind: 'sceneSetting', key: 'rpg' }],
    }),
    validate: (params, state) => {
      const errors = validateRpgDatabase(params['database']);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      const db = params['database'] as RpgDatabase;
      // A new database must not orphan live state.
      const world = state.settings['rpg'] as RpgWorldState | undefined;
      if (world?.database) {
        const orphans: string[] = [];
        for (const inst of Object.values(world.instances)) {
          if (inst.status === 'active' && !itemDef(db, inst.defId)) orphans.push(`instance ${inst.instanceId} (${inst.defId})`);
        }
        for (const e of Object.values(state.entities)) {
          const a = e.components['RpgActor'] as unknown as RpgActorData | undefined;
          if (a?.classId && !classDef(db, a.classId)) orphans.push(`actor ${e.id} class ${a.classId}`);
          for (const sid of a?.learnedSkills ?? []) if (!db.skills.some((s) => s.id === sid)) orphans.push(`actor ${e.id} skill ${sid}`);
          for (const qid of Object.keys(a?.quests ?? {})) if (!questDef(db, qid)) orphans.push(`actor ${e.id} quest ${qid}`);
          const en = e.components['RpgEnemy'];
          if (en && typeof en['enemyDefId'] === 'string' && en['enemyDefId'] !== '' && !db.enemies.some((x) => x.id === en['enemyDefId'])) {
            orphans.push(`enemy entity ${e.id} def ${en['enemyDefId'] as string}`);
          }
        }
        if (orphans.length > 0) {
          throw new AetherError(ERR.VALIDATION,
            `new database would orphan live RPG state: ${orphans.slice(0, 8).join('; ')}${orphans.length > 8 ? ` (+${orphans.length - 8} more)` : ''}`,
            { errors: orphans });
        }
      }
      // Initial instances materialize only on the null -> set transition;
      // their actor locations must reference existing entities then.
      if (!world?.database) {
        for (const ii of db.initialInstances ?? []) {
          const loc = ii.location;
          if ((loc.kind === 'inventory' || loc.kind === 'equipment' || loc.kind === 'storage') && !state.entities[loc.actorId]) {
            throw new AetherError(ERR.VALIDATION, `initialInstances actor '${loc.actorId}' does not exist in the scene`);
          }
        }
      }
      if (params['defeatGoldLossPct'] !== undefined) {
        const v = params['defeatGoldLossPct'];
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100) {
          throw new AetherError(ERR.VALIDATION, 'defeatGoldLossPct must be an integer in [0, 100]');
        }
      }
    },
    apply: (params, state) => {
      const db = structuredClone(params['database']) as RpgDatabase;
      const prev = state.settings['rpg'] as RpgWorldState | undefined;
      const world: RpgWorldState = prev && typeof prev === 'object'
        ? structuredClone(prev)
        : emptyRpgWorld();
      const firstSet = !world.database;
      world.enabled = params['enabled'] !== false;
      world.database = db;
      if (params['defeatGoldLossPct'] !== undefined) world.defeatGoldLossPct = params['defeatGoldLossPct'] as number;
      // Shop stock: preserve surviving counts, initialize new entries.
      const nextStock: Record<string, Record<string, number | null>> = {};
      for (const shop of db.shops) {
        nextStock[shop.id] = {};
        for (const entry of shop.stock) {
          const kept = world.shopStock[shop.id]?.[entry.itemId];
          nextStock[shop.id]![entry.itemId] = kept !== undefined ? kept : entry.stock;
        }
      }
      world.shopStock = nextStock;
      if (firstSet) {
        for (const ii of db.initialInstances ?? []) {
          createInstance(world, ii.defId, ii.count, structuredClone(ii.location), 'seed');
        }
      }
      appendLedger(world, { op: 'set-database', detail: firstSet ? 'initial' : 'update' });
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.setActor',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state, ctx) => {
      mustUnlocked(state, str(params, 'entityId'));
      mustEntity(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      const draft = structuredClone(state);
      applySetActor(params, draft, ctx);
      const actor = mustRpgActor(draft, str(params, 'entityId'));
      const errors = validateRpgActor(db, draft.settings['rpg'] as RpgWorldState, str(params, 'entityId'), actor as unknown as Record<string, unknown>);
      void world;
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
    },
    apply: (params, state, ctx) => { applySetActor(params, state, ctx); },
  },
  {
    type: 'rpg.gainXp',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(gainXp(db, structuredClone(world), str(params, 'entityId'), actor, numParam(params, 'amount')));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(gainXp(db, world, str(params, 'entityId'), actor, numParam(params, 'amount')));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.giveGold',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(adjustGold(structuredClone(world), str(params, 'entityId'), actor, numParam(params, 'amount'), 'validate'));
    },
    apply: (params, state) => {
      const { world } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(adjustGold(world, str(params, 'entityId'), actor, numParam(params, 'amount'),
        typeof params['detail'] === 'string' ? params['detail'] : 'grant'));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.addItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = mustRpgActor(state, str(params, 'entityId'));
      throwRpg(addToInventory(db, structuredClone(world), actor, str(params, 'entityId'), str(params, 'itemId'), numParam(params, 'count'), 'author'));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = mustRpgActor(state, str(params, 'entityId'));
      throwRpg(addToInventory(db, world, actor, str(params, 'entityId'), str(params, 'itemId'), numParam(params, 'count'),
        typeof params['origin'] === 'string' ? params['origin'] : 'author'));
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.removeItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      throwRpg(removeOwned(structuredClone(world), str(params, 'entityId'), str(params, 'itemId'), numParam(params, 'count'), 'author-remove', params['includeStorage'] === true));
    },
    apply: (params, state) => {
      const { world } = mustRpg(state);
      throwRpg(removeOwned(world, str(params, 'entityId'), str(params, 'itemId'), numParam(params, 'count'), 'author-remove', params['includeStorage'] === true));
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.useItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const targetId = typeof params['targetEntityId'] === 'string' ? params['targetEntityId'] : str(params, 'entityId');
      const target = structuredClone(mustRpgActor(state, targetId));
      throwRpg(useConsumable(db, structuredClone(world), str(params, 'entityId'), str(params, 'instanceId'), targetId, target));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const targetId = typeof params['targetEntityId'] === 'string' ? params['targetEntityId'] : str(params, 'entityId');
      const target = structuredClone(mustRpgActor(state, targetId));
      throwRpg(useConsumable(db, world, str(params, 'entityId'), str(params, 'instanceId'), targetId, target));
      writeActor(state, targetId, target);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.equip',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(equipInstance(db, structuredClone(world), actor, str(params, 'entityId'), str(params, 'instanceId')));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(equipInstance(db, world, actor, str(params, 'entityId'), str(params, 'instanceId')));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.unequip',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const slot = str(params, 'slot');
      if (!['weapon', 'armor', 'accessory'].includes(slot)) throw new AetherError(ERR.VALIDATION, `slot must be weapon|armor|accessory, got '${slot}'`);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(unequipSlot(db, structuredClone(world), actor, str(params, 'entityId'), slot as EquipSlot));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(unequipSlot(db, world, actor, str(params, 'entityId'), str(params, 'slot') as EquipSlot));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.splitItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const inst = world.instances[str(params, 'instanceId')];
      if (!inst || inst.location.kind !== 'inventory' || inst.location.actorId !== str(params, 'entityId')) {
        throw new AetherError(ERR.VALIDATION, `${RPG_ERR.INSTANCE_WRONG_LOCATION}: instance '${str(params, 'instanceId')}' is not in ${str(params, 'entityId')}'s inventory`, { rpgCode: RPG_ERR.INSTANCE_WRONG_LOCATION });
      }
      if (inventoryInstances(world, str(params, 'entityId')).length + 1 > mustRpgActor(state, str(params, 'entityId')).capacity) {
        throw new AetherError(ERR.VALIDATION, `${RPG_ERR.INVENTORY_FULL}: split needs a free slot`, { rpgCode: RPG_ERR.INVENTORY_FULL });
      }
      throwRpg(splitInstance(structuredClone(world), str(params, 'instanceId'), numParam(params, 'count')));
    },
    apply: (params, state) => {
      const { world } = mustRpg(state);
      throwRpg(splitInstance(world, str(params, 'instanceId'), numParam(params, 'count')));
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.dropItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      throwRpg(dropInstance(structuredClone(world), str(params, 'entityId'), str(params, 'instanceId'), numParam(params, 'count'),
        state.sceneId, numParam(params, 'x'), numParam(params, 'y'), str(params, 'dropId')));
    },
    apply: (params, state) => {
      const { world } = mustRpg(state);
      throwRpg(dropInstance(world, str(params, 'entityId'), str(params, 'instanceId'), numParam(params, 'count'),
        state.sceneId, numParam(params, 'x'), numParam(params, 'y'), str(params, 'dropId')));
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.pickupItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = mustRpgActor(state, str(params, 'entityId'));
      throwRpg(pickupInstance(db, structuredClone(world), actor, str(params, 'entityId'), str(params, 'instanceId')));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = mustRpgActor(state, str(params, 'entityId'));
      throwRpg(pickupInstance(db, world, actor, str(params, 'entityId'), str(params, 'instanceId')));
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.storeItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      throwRpg(storeInstance(structuredClone(world), mustRpgActor(state, str(params, 'entityId')), str(params, 'entityId'), str(params, 'instanceId')));
    },
    apply: (params, state) => {
      const { world } = mustRpg(state);
      throwRpg(storeInstance(world, mustRpgActor(state, str(params, 'entityId')), str(params, 'entityId'), str(params, 'instanceId')));
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.retrieveItem',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      throwRpg(retrieveInstance(structuredClone(world), mustRpgActor(state, str(params, 'entityId')), str(params, 'entityId'), str(params, 'instanceId')));
    },
    apply: (params, state) => {
      const { world } = mustRpg(state);
      throwRpg(retrieveInstance(world, mustRpgActor(state, str(params, 'entityId')), str(params, 'entityId'), str(params, 'instanceId')));
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.buy',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(buyItem(db, structuredClone(world), actor, str(params, 'entityId'), str(params, 'shopId'), str(params, 'itemId'), numParam(params, 'count')));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(buyItem(db, world, actor, str(params, 'entityId'), str(params, 'shopId'), str(params, 'itemId'), numParam(params, 'count')));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.sell',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(sellItem(db, structuredClone(world), actor, str(params, 'entityId'), str(params, 'shopId'), str(params, 'instanceId'), numParam(params, 'count')));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(sellItem(db, world, actor, str(params, 'entityId'), str(params, 'shopId'), str(params, 'instanceId'), numParam(params, 'count')));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.learnSkill',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(learnSkill(db, actor, str(params, 'skillId')));
    },
    apply: (params, state) => {
      const { db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(learnSkill(db, actor, str(params, 'skillId')));
      writeActor(state, str(params, 'entityId'), actor);
    },
  },
  {
    type: 'rpg.questAccept',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(acceptQuest(db, structuredClone(world), str(params, 'entityId'), actor, str(params, 'questId')));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(acceptQuest(db, world, str(params, 'entityId'), actor, str(params, 'questId')));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.questProgress',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      const kind = str(params, 'kind');
      if (kind === 'collect') {
        throw new AetherError(ERR.VALIDATION, 'collect progress is derived from owned items; it cannot be set directly (pick up or receive the item instead)');
      }
      if (!['kill', 'talk', 'reach'].includes(kind)) throw new AetherError(ERR.VALIDATION, `kind must be kill|talk|reach, got '${kind}'`);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      const amount = params['amount'] === undefined ? 1 : numParam(params, 'amount');
      if (params['questId'] !== undefined) {
        const qid = str(params, 'questId');
        if (!questDef(db, qid)) throw new AetherError(ERR.VALIDATION, `${RPG_ERR.QUEST_UNKNOWN}: unknown quest '${qid}'`, { rpgCode: RPG_ERR.QUEST_UNKNOWN });
        const qs = actor.quests[qid];
        if (!qs || qs.status !== 'active') {
          throw new AetherError(ERR.VALIDATION, `${RPG_ERR.QUEST_NOT_ACTIVE}: quest '${qid}' is not active`, { rpgCode: RPG_ERR.QUEST_NOT_ACTIVE });
        }
      }
      throwRpg(questProgressEvent(db, structuredClone(world), str(params, 'entityId'), actor, kind as 'kill' | 'talk' | 'reach', str(params, 'targetId'), amount));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      const amount = params['amount'] === undefined ? 1 : numParam(params, 'amount');
      throwRpg(questProgressEvent(db, world, str(params, 'entityId'), actor, str(params, 'kind') as 'kill' | 'talk' | 'reach', str(params, 'targetId'), amount));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.questTurnIn',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(turnInQuest(db, structuredClone(world), str(params, 'entityId'), actor, str(params, 'questId')));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      throwRpg(turnInQuest(db, world, str(params, 'entityId'), actor, str(params, 'questId')));
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.setFlag',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      mustRpg(state);
      mustRpgActor(state, str(params, 'entityId'));
      str(params, 'flag');
      if (typeof params['value'] !== 'boolean') throw new AetherError(ERR.VALIDATION, 'value must be a boolean');
    },
    apply: (params, state) => {
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      actor.flags[str(params, 'flag')] = params['value'] as boolean;
      writeActor(state, str(params, 'entityId'), actor);
    },
  },
  {
    type: 'rpg.rest',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      assertNotInBattle(state, str(params, 'entityId'));
      const actor = mustRpgActor(state, str(params, 'entityId'));
      const cost = numParam(params, 'cost');
      if (!Number.isInteger(cost) || cost < 0) throw new AetherError(ERR.VALIDATION, 'cost must be a non-negative integer');
      if (actor.gold < cost) {
        throw new AetherError(ERR.VALIDATION, `${RPG_ERR.INSUFFICIENT_GOLD}: rest costs ${cost} gold, have ${actor.gold}`, { rpgCode: RPG_ERR.INSUFFICIENT_GOLD });
      }
      void world; void db;
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const actor = structuredClone(mustRpgActor(state, str(params, 'entityId')));
      const cost = numParam(params, 'cost');
      actor.gold -= cost;
      const stats = deriveStats(db, world, str(params, 'entityId'), actor);
      actor.hp = stats.maxHp;
      actor.mp = stats.maxMp;
      actor.statusEffects = [];
      appendLedger(world, { op: 'rest', actorId: str(params, 'entityId'), goldDelta: -cost });
      writeActor(state, str(params, 'entityId'), actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.battleStart',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params, ['RpgActor', 'RpgBattle']),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      const leaderId = str(params, 'entityId');
      const existing = state.entities[leaderId]?.components['RpgBattle'] as unknown as RpgBattleData | undefined;
      if (existing?.active) {
        throw new AetherError(ERR.VALIDATION, `${RPG_ERR.BATTLE_ALREADY_ACTIVE}: battle '${existing.encounterId}' is already active`, { rpgCode: RPG_ERR.BATTLE_ALREADY_ACTIVE });
      }
      const partyIds = Array.isArray(params['partyEntityIds']) ? (params['partyEntityIds'] as string[]) : [leaderId];
      const party = partyIds.map((id) => ({ entityId: id, actor: structuredClone(mustRpgActor(state, id)) }));
      const enemyDefIds = params['enemyDefIds'];
      if (!Array.isArray(enemyDefIds) || enemyDefIds.length === 0 || !enemyDefIds.every((x) => typeof x === 'string')) {
        throw new AetherError(ERR.VALIDATION, 'enemyDefIds must be a non-empty string array');
      }
      for (const eid of enemyDefIds as string[]) {
        if (!db.enemies.some((e) => e.id === eid)) {
          throw new AetherError(ERR.VALIDATION, `${RPG_ERR.UNKNOWN_DEF}: unknown enemy '${eid}'`, { rpgCode: RPG_ERR.UNKNOWN_DEF });
        }
      }
      const seed = params['seed'] === undefined ? defaultBattleSeed(state, leaderId, str(params, 'encounterId')) : numParam(params, 'seed');
      throwRpg(createBattle(db, world, party, enemyDefIds as string[], seed, str(params, 'encounterId'),
        Array.isArray(params['enemyEntityIds']) ? (params['enemyEntityIds'] as string[]) : [],
        params['fleeAllowed'] !== false));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const leaderId = str(params, 'entityId');
      const partyIds = Array.isArray(params['partyEntityIds']) ? (params['partyEntityIds'] as string[]) : [leaderId];
      const party = partyIds.map((id) => ({ entityId: id, actor: structuredClone(mustRpgActor(state, id)) }));
      const seed = params['seed'] === undefined ? defaultBattleSeed(state, leaderId, str(params, 'encounterId')) : numParam(params, 'seed');
      const { battle } = throwRpg(createBattle(db, world, party, params['enemyDefIds'] as string[], seed, str(params, 'encounterId'),
        Array.isArray(params['enemyEntityIds']) ? (params['enemyEntityIds'] as string[]) : [],
        params['fleeAllowed'] !== false));
      writeBattle(state, leaderId, battle);
      const leader = structuredClone(mustRpgActor(state, leaderId));
      leader.battleSeq++;
      writeActor(state, leaderId, leader);
      appendLedger(world, { op: 'battle-start', actorId: leaderId, detail: `${str(params, 'encounterId')} seed:${seed}` });
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.battleAction',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params, ['RpgActor', 'RpgBattle']),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      const leaderId = str(params, 'entityId');
      const battle = state.entities[leaderId]?.components['RpgBattle'] as unknown as RpgBattleData | undefined;
      if (!battle?.active) throw new AetherError(ERR.VALIDATION, `${RPG_ERR.BATTLE_NOT_ACTIVE}: no active battle on '${leaderId}'`, { rpgCode: RPG_ERR.BATTLE_NOT_ACTIVE });
      const action = params['action'] as BattleAction;
      if (!action || typeof action !== 'object') throw new AetherError(ERR.VALIDATION, 'action must be an object');
      const actors: Record<string, RpgActorData> = {};
      for (const c of battle.combatants) {
        if (c.side === 'party' && c.entityId) actors[c.entityId] = structuredClone(mustRpgActor(state, c.entityId));
      }
      throwRpg(applyBattleAction(db, structuredClone(world), actors, structuredClone(battle), structuredClone(action)));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const leaderId = str(params, 'entityId');
      const battle = structuredClone(state.entities[leaderId]!.components['RpgBattle'] as unknown as RpgBattleData);
      const actors: Record<string, RpgActorData> = {};
      for (const c of battle.combatants) {
        if (c.side === 'party' && c.entityId) actors[c.entityId] = structuredClone(mustRpgActor(state, c.entityId));
      }
      throwRpg(applyBattleAction(db, world, actors, battle, structuredClone(params['action']) as BattleAction));
      writeBattle(state, leaderId, battle);
      for (const [id, actor] of Object.entries(actors)) writeActor(state, id, actor);
      writeWorld(state, world);
    },
  },
  {
    type: 'rpg.battleSettle',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params) => rpgFootprint(params, ['RpgActor', 'RpgBattle']),
    validate: (params, state) => {
      mustUnlocked(state, str(params, 'entityId'));
      const { world, db } = mustRpg(state);
      const leaderId = str(params, 'entityId');
      const battle = state.entities[leaderId]?.components['RpgBattle'] as unknown as RpgBattleData | undefined;
      if (!battle) throw new AetherError(ERR.VALIDATION, `${RPG_ERR.BATTLE_NOT_ACTIVE}: no battle on '${leaderId}'`, { rpgCode: RPG_ERR.BATTLE_NOT_ACTIVE });
      const actors: Record<string, RpgActorData> = {};
      for (const c of battle.combatants) {
        if (c.side === 'party' && c.entityId) actors[c.entityId] = structuredClone(mustRpgActor(state, c.entityId));
      }
      const pos = battleGroundPos(params, state, leaderId);
      throwRpg(settleBattle(db, structuredClone(world), actors, structuredClone(battle), leaderId, state.sceneId, pos.x, pos.y));
    },
    apply: (params, state) => {
      const { world, db } = mustRpg(state);
      const leaderId = str(params, 'entityId');
      const battle = structuredClone(state.entities[leaderId]!.components['RpgBattle'] as unknown as RpgBattleData);
      const actors: Record<string, RpgActorData> = {};
      for (const c of battle.combatants) {
        if (c.side === 'party' && c.entityId) actors[c.entityId] = structuredClone(mustRpgActor(state, c.entityId));
      }
      const pos = battleGroundPos(params, state, leaderId);
      throwRpg(settleBattle(db, world, actors, battle, leaderId, state.sceneId, pos.x, pos.y));
      writeBattle(state, leaderId, battle);
      for (const [id, actor] of Object.entries(actors)) writeActor(state, id, actor);
      writeWorld(state, world);
    },
  },
  {
    // M18: restore a full scene state from a version snapshot. This is the
    // ONLY authority path for rollback/migration application: the payload is
    // validated (and format-migrated) before apply, the whole replacement is
    // one WAL-committed, undoable command, and `expectedCurrentHash` gives
    // optimistic concurrency so a stale restore can never silently overwrite
    // newer edits. Capability scene.admin: owner-held by default; plugins
    // (scene.edit only via the M27 gate) can never restore.
    type: 'scene.restoreVersion',
    capability: 'scene.admin',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => {
      const write: Scope[] = [{ kind: 'collection', name: 'scene.entities' }];
      const scene = (params['scene'] ?? {}) as { entities?: Record<string, unknown>; settings?: Record<string, unknown> };
      const ids = new Set([...Object.keys(state.entities), ...Object.keys(scene.entities ?? {})]);
      for (const id of ids) write.push({ kind: 'existence', entityId: id });
      const keys = new Set([...Object.keys(state.settings), ...Object.keys(scene.settings ?? {})]);
      for (const k of keys) write.push({ kind: 'sceneSetting', key: k });
      write.push({ kind: 'terrainRegion', rect: { x0: -1_000_000, z0: -1_000_000, x1: 1_000_000, z1: 1_000_000 } });
      return { read: [{ kind: 'collection', name: 'scene.entities' }], write };
    },
    validate: (params, state) => {
      const scene = params['scene'];
      if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
        throw new AetherError(ERR.VALIDATION, 'param scene must be a scene object');
      }
      // Full structural validation + format migration; throws on newer or
      // malformed formats (never guesses).
      const restored = validateSceneData(structuredClone(scene));
      if (restored.sceneId !== state.sceneId) {
        throw new AetherError(ERR.VALIDATION, `restore payload sceneId ${restored.sceneId} does not match current scene ${state.sceneId}`);
      }
      const expected = params['expectedCurrentHash'];
      if (expected !== undefined) {
        if (typeof expected !== 'string') throw new AetherError(ERR.VALIDATION, 'expectedCurrentHash must be a string');
        const actual = stateHash(state);
        if (actual !== expected) {
          throw new AetherError(ERR.CONFLICT, 'scene changed since the restore was prepared (expectedCurrentHash mismatch); refusing to overwrite newer edits', { expected, actual });
        }
      }
      if (params['sourceVersion'] !== undefined && typeof params['sourceVersion'] !== 'number') {
        throw new AetherError(ERR.VALIDATION, 'sourceVersion must be a number');
      }
    },
    assetRefs: (params) => {
      const refs: AssetRef[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) { v.forEach(walk); return; }
        if (v && typeof v === 'object') {
          const o = v as Record<string, unknown>;
          if (typeof o['assetId'] === 'string' && o['assetId'] !== '') {
            refs.push({ assetId: o['assetId'], contentHash: typeof o['contentHash'] === 'string' ? o['contentHash'] : undefined });
          }
          Object.values(o).forEach(walk);
        }
      };
      walk((params['scene'] as { entities?: unknown } | undefined)?.entities);
      return refs;
    },
    apply: (params, state) => {
      const restored = validateSceneData(structuredClone(params['scene']));
      const target = state as unknown as Record<string, unknown>;
      const src = restored as unknown as Record<string, unknown>;
      for (const k of Object.keys(target)) delete target[k];
      for (const [k, v] of Object.entries(src)) target[k] = structuredClone(v);
    },
  },
  // ---- G4 Card/board framework (2.3.0) --------------------------------------
  // Authoritative match state in settings.cards. Every match
  // operation is one command: preconditions validate before the
  // WAL append, effect settlement is atomic inside apply (clone-
  // settle with a step budget), and in-state guards (instance no
  // longer in hand, attacker exhausted, shuffleSeq) make retries
  // and crash recovery converge to exactly one settlement.
  // Competitive maturity is NOT VERIFIED until G13 (bridge #29).
  {
    type: 'cards.setDatabase',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => cardsFootprint(),
    validate: (params, state) => {
      const errors = validateCardsDatabase(params['database']);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      const world = state.settings['cards'] as CardsWorldState | undefined;
      if (world?.match?.active) {
        throw new AetherError(ERR.VALIDATION,
          `${CARDS_ERR.MATCH_ACTIVE}: cannot replace the cards database during an active match`,
          { cardsCode: CARDS_ERR.MATCH_ACTIVE });
      }
      const db = params['database'] as CardsDatabase;
      for (const e of Object.values(state.entities)) {
        const s = e.components['CardsSeat'];
        if (s && typeof s['deckId'] === 'string' && s['deckId'] !== '' && !db.decks.some((d) => d.id === s['deckId'])) {
          throw new AetherError(ERR.VALIDATION, `CardsSeat on '${e.id}' references deck '${s['deckId'] as string}' missing from the new database`);
        }
      }
    },
    apply: (params, state) => {
      const prev = state.settings['cards'] as CardsWorldState | undefined;
      const world: CardsWorldState = prev && typeof prev === 'object' ? structuredClone(prev) : emptyCardsWorld();
      world.enabled = params['enabled'] !== false;
      world.database = structuredClone(params['database']) as CardsDatabase;
      world.match = null;
      writeCardsWorld(state, world);
    },
  },
  {
    type: 'cards.startMatch',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    canonicalize: (params, state) => {
      if (typeof params['seed'] === 'number') return params;
      const world = state.settings['cards'] as CardsWorldState | undefined;
      return { ...params, seed: defaultMatchSeed(state, (world?.matchSeq ?? 0) + 1) };
    },
    footprint: () => cardsFootprint(),
    validate: (params, state) => {
      const { world, db } = mustCards(state);
      const seed = params['seed'];
      if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
        throw new AetherError(ERR.VALIDATION, 'seed must be a uint32 integer');
      }
      throwCards(startMatch(db, structuredClone(world), cardsSeats(state), seed));
    },
    apply: (params, state) => {
      const { world, db } = mustCards(state);
      throwCards(startMatch(db, world, cardsSeats(state), params['seed'] as number));
      writeCardsWorld(state, world);
    },
  },
  {
    type: 'cards.mulligan',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => cardsFootprint(),
    validate: (params, state) => {
      const { db, match } = mustMatch(state);
      const ids = params['instanceIds'];
      if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) {
        throw new AetherError(ERR.VALIDATION, 'instanceIds must be an array of strings');
      }
      throwCards(mulligan(db, structuredClone(match), str(params, 'playerId'), ids as string[]));
    },
    apply: (params, state) => {
      const { world, db, match } = mustMatch(state);
      throwCards(mulligan(db, match, str(params, 'playerId'), params['instanceIds'] as string[]));
      writeCardsWorld(state, world);
    },
  },
  {
    type: 'cards.playCard',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => cardsFootprint(),
    validate: (params, state) => {
      const { db, match } = mustMatch(state);
      throwCards(playCard(db, structuredClone(match), str(params, 'playerId'), str(params, 'instanceId'), playTargetParam(params)));
    },
    apply: (params, state) => {
      const { world, db, match } = mustMatch(state);
      throwCards(playCard(db, match, str(params, 'playerId'), str(params, 'instanceId'), playTargetParam(params)));
      writeCardsWorld(state, world);
    },
  },
  {
    type: 'cards.attack',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => cardsFootprint(),
    validate: (params, state) => {
      const { db, match } = mustMatch(state);
      const target = playTargetParam(params);
      if (!target) throw new AetherError(ERR.VALIDATION, `${CARDS_ERR.TARGET_REQUIRED}: attack requires targetInstanceId or targetHeroId`, { cardsCode: CARDS_ERR.TARGET_REQUIRED });
      throwCards(attack(db, structuredClone(match), str(params, 'playerId'), str(params, 'attackerInstanceId'), target));
    },
    apply: (params, state) => {
      const { world, db, match } = mustMatch(state);
      throwCards(attack(db, match, str(params, 'playerId'), str(params, 'attackerInstanceId'), playTargetParam(params)!));
      writeCardsWorld(state, world);
    },
  },
  {
    type: 'cards.endTurn',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => cardsFootprint(),
    validate: (params, state) => {
      const { db, match } = mustMatch(state);
      throwCards(endTurn(db, structuredClone(match), str(params, 'playerId')));
    },
    apply: (params, state) => {
      const { world, db, match } = mustMatch(state);
      throwCards(endTurn(db, match, str(params, 'playerId')));
      writeCardsWorld(state, world);
    },
  },
  {
    type: 'cards.concede',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => cardsFootprint(),
    validate: (params, state) => {
      const { db, match } = mustMatch(state);
      throwCards(concede(db, structuredClone(match), str(params, 'playerId')));
    },
    apply: (params, state) => {
      const { world, db, match } = mustMatch(state);
      throwCards(concede(db, match, str(params, 'playerId')));
      writeCardsWorld(state, world);
    },
  },
  // ---- G5 Racing framework (2.3.0) ------------------------------------------
  // Authoritative race state in settings.racing. The runtime
  // session reports physics events as step-addressed commands
  // (checkpointPass/pause/resume/settle carry atStep); the core
  // advances its clock to atStep inside each command, so the WAL
  // alone determines lap timing. Checkpoint order is enforced by
  // the core: out-of-order triggers reject with the state hash
  // untouched.
  {
    type: 'racing.setDatabase',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => racingFootprint(),
    validate: (params, state) => {
      const errors = validateRacingDatabase(params['database']);
      if (errors.length > 0) throw new AetherError(ERR.VALIDATION, errors.join('; '), { errors });
      const world = racingWorldOfScene(state);
      if (world?.race && world.race.phase !== 'finished') {
        throw new AetherError(ERR.VALIDATION,
          `${RACING_ERR.RACE_ACTIVE}: cannot replace the racing database during an active race`,
          { racingCode: RACING_ERR.RACE_ACTIVE });
      }
      const db = params['database'] as RacingDatabase;
      for (const e of Object.values(state.entities)) {
        const s = e.components['RacingEntry'];
        if (s && typeof s['vehicleId'] === 'string' && s['vehicleId'] !== '' && !db.vehicles.some((v) => v.id === s['vehicleId'])) {
          throw new AetherError(ERR.VALIDATION, `RacingEntry on '${e.id}' references vehicle '${s['vehicleId'] as string}' missing from the new database`);
        }
      }
    },
    apply: (params, state) => {
      const prev = racingWorldOfScene(state);
      const world: RacingWorldState = prev ? structuredClone(prev) : emptyRacingWorld();
      world.enabled = params['enabled'] !== false;
      world.database = structuredClone(params['database']) as RacingDatabase;
      world.race = null;
      writeRacingWorld(state, world);
    },
  },
  {
    type: 'racing.startRace',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => racingFootprint(),
    validate: (params, state) => {
      const { world, db } = mustRacing(state);
      const laps = params['laps'];
      if (laps !== undefined && typeof laps !== 'number') {
        throw new AetherError(ERR.VALIDATION, 'param laps must be a number');
      }
      throwRacing(createRace(db, world.raceSeq + 1, str(params, 'trackId'), racingEntries(state), laps as number | undefined));
    },
    apply: (params, state) => {
      const { world, db } = mustRacing(state);
      const race = throwRacing(createRace(db, world.raceSeq + 1, str(params, 'trackId'), racingEntries(state), params['laps'] as number | undefined));
      world.race = race;
      world.raceSeq = race.raceSeq;
      writeRacingWorld(state, world);
    },
  },
  {
    type: 'racing.checkpointPass',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => racingFootprint(),
    validate: (params, state) => {
      const { race } = mustRace(state);
      throwRacing(recordCheckpointPassAt(structuredClone(race), str(params, 'racerId'), str(params, 'checkpointId'), atStepParam(params)));
    },
    apply: (params, state) => {
      const { world, race } = mustRace(state);
      throwRacing(recordCheckpointPassAt(race, str(params, 'racerId'), str(params, 'checkpointId'), atStepParam(params)));
      writeRacingWorld(state, world);
    },
  },
  {
    type: 'racing.pause',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => racingFootprint(),
    validate: (params, state) => {
      const { race } = mustRace(state);
      throwRacing(pauseRaceAt(structuredClone(race), atStepParam(params)));
    },
    apply: (params, state) => {
      const { world, race } = mustRace(state);
      throwRacing(pauseRaceAt(race, atStepParam(params)));
      writeRacingWorld(state, world);
    },
  },
  {
    type: 'racing.resume',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => racingFootprint(),
    validate: (params, state) => {
      const { race } = mustRace(state);
      throwRacing(resumeRaceAt(structuredClone(race), atStepParam(params)));
    },
    apply: (params, state) => {
      const { world, race } = mustRace(state);
      throwRacing(resumeRaceAt(race, atStepParam(params)));
      writeRacingWorld(state, world);
    },
  },
  {
    type: 'racing.respawn',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => racingFootprint(),
    validate: (params, state) => {
      const { race } = mustRace(state);
      throwRacing(recordRespawn(structuredClone(race), str(params, 'racerId')));
    },
    apply: (params, state) => {
      const { world, race } = mustRace(state);
      throwRacing(recordRespawn(race, str(params, 'racerId')));
      writeRacingWorld(state, world);
    },
  },
  {
    type: 'racing.settle',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => racingFootprint(),
    validate: (params, state) => {
      const { race } = mustRace(state);
      throwRacing(settleRaceAt(structuredClone(race), atStepParam(params)));
    },
    apply: (params, state) => {
      const { world, race } = mustRace(state);
      throwRacing(settleRaceAt(race, atStepParam(params)));
      writeRacingWorld(state, world);
    },
  },
  // ---- G8 RTS / tower-defense framework (2.3.0) ------------------------------
  // Authoritative match state in the RtsMatch anchor component.
  // Player/economy commands (build/sell/upgrade/startWave/pause/
  // resume) and session lifecycle settlements (enemyKilled/
  // enemyLeaked/waveCleared) all carry an absolute step and run
  // the pure core op of the same name, so WAL replay of the
  // command stream reproduces the match exactly. Gold moves only
  // through core settlements (settlementId exactly-once).
  // Terminal transitions are automatic in the core (leak ->
  // lost, last wave clear -> won); rts.settleMatch is therefore
  // an idempotent confirmation, not a cause. Per-step session
  // writes (spawn/progress/damage/cooldown) travel as one
  // rts.sessionStep batch per fixed step so simulation never
  // bypasses the pipeline.
  {
    type: 'rts.setDatabase',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const issues = validateRtsDatabase(params['database']);
      if (issues.length > 0) {
        throw new AetherError(ERR.VALIDATION,
          `${issues[0]!.code}: invalid rts database: ${issues.map((i) => i.message).join('; ')}`,
          { rtsCode: issues[0]!.code, errors: issues });
      }
      const entityId = rtsAnchorEntityId(params, state);
      const comp = state.entities[entityId]?.components['RtsMatch'] as { match?: RtsMatchState | null } | undefined;
      const phase = comp?.match?.phase;
      if (phase === 'wave' || phase === 'paused') {
        throw new AetherError(ERR.VALIDATION,
          `${RTS_ERR.MATCH_ACTIVE}: cannot replace the rts database while a match is ${phase}`,
          { rtsCode: RTS_ERR.MATCH_ACTIVE });
      }
    },
    apply: (params, state, ctx) => {
      const entityId = rtsAnchorEntityId(params, state);
      const db = structuredClone(params['database']) as RtsDatabase;
      const match = throwRts(createRtsMatch(db)).state;
      let entity = state.entities[entityId];
      if (!entity) {
        entity = emptyEntity(entityId, 'RTS Match');
        entity.components['Transform'] = ctx.registry.create('Transform');
        state.entities[entityId] = entity;
      }
      entity.components['RtsMatch'] = ctx.registry.create('RtsMatch', {
        database: db, match, enabled: params['enabled'] !== false,
      });
    },
  },
  {
    type: 'rts.buildTower',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(buildTower(match, database, {
        defId: rtsStrParam(params, 'defId'),
        cell: rtsIntParam(params, 'cell'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(buildTower(match, database, {
        defId: rtsStrParam(params, 'defId'),
        cell: rtsIntParam(params, 'cell'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.sellTower',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(sellTower(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(sellTower(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.upgradeTower',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(upgradeTower(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(upgradeTower(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.startWave',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(startWave(match, database, { step: rtsStepParam(params) }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(startWave(match, database, { step: rtsStepParam(params) }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.enemyKilled',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(settleKill(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(settleKill(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.enemyLeaked',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(settleLeak(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(settleLeak(match, database, {
        instanceId: rtsStrParam(params, 'instanceId'),
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.waveCleared',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(clearWave(match, database, {
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(clearWave(match, database, {
        settlementId: rtsStrParam(params, 'settlementId'),
        step: rtsStepParam(params),
      }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.pause',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(pauseMatch(match, database, { step: rtsStepParam(params) }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(pauseMatch(match, database, { step: rtsStepParam(params) }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.resume',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(resumeMatch(match, database, { step: rtsStepParam(params) }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(resumeMatch(match, database, { step: rtsStepParam(params) }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    type: 'rts.settleMatch',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(settleMatch(match, database, { step: rtsStepParam(params) }));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(settleMatch(match, database, { step: rtsStepParam(params) }));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  {
    // Session-internal per-step batch (spawns/progresses/damages/
    // cooldowns + clock). Still scene.edit gated and WAL-logged:
    // simulation writes never bypass the pipeline. Lifecycle
    // settlements stay separate commands (above).
    type: 'rts.sessionStep',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => rtsFootprint(params, state),
    validate: (params, state) => {
      const { database, match } = mustRtsAnchor(params, state);
      throwRts(applyRtsSessionStep(match, database, rtsSessionStepArgs(params)));
    },
    apply: (params, state) => {
      const { entityId, database, match } = mustRtsAnchor(params, state);
      const r = throwRts(applyRtsSessionStep(match, database, rtsSessionStepArgs(params)));
      writeRtsMatch(state, entityId, database, r.state);
    },
  },
  // ---- G6 Voxel streaming framework (2.3.0) ------------------------------
  // Authoritative voxel state in the VoxelWorld anchor
  // component (world database + edited chunk records + session
  // exactly-once ledger). Every command runs the pure core op
  // of the same name, so WAL replay of the command stream
  // reproduces the world exactly and a rejected command leaves
  // the world byte-identical. voxel.setWorld replaces world
  // parameters (seed/generator/palette) and is therefore
  // scene.admin-grade, mirroring scene.restoreVersion; the
  // editing commands are scene.edit. Per-step player
  // mine/place intents travel as one voxel.sessionStep batch
  // per fixed step (per-item validation + rejection records +
  // editId exactly-once in the core), so play never bypasses
  // the pipeline.
  {
    type: 'voxel.setWorld',
    capability: 'scene.admin',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => voxelFootprint(params, state),
    validate: (params, state) => {
      voxelSetWorldNext(params, state);
    },
    apply: (params, state, ctx) => {
      const entityId = voxelAnchorEntityId(params, state);
      const next = voxelSetWorldNext(params, state);
      let entity = state.entities[entityId];
      if (!entity) {
        entity = emptyEntity(entityId, 'Voxel World');
        entity.components['Transform'] = ctx.registry.create('Transform');
        state.entities[entityId] = entity;
      }
      entity.components['VoxelWorld'] = ctx.registry.create('VoxelWorld', {
        world: next, enabled: params['enabled'] !== false,
      });
    },
  },
  {
    type: 'voxel.setBlock',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => voxelFootprint(params, state),
    validate: (params, state) => {
      const { world } = mustVoxelAnchor(params, state);
      throwVoxel(setBlockInWorld(world,
        voxelIntParam(params, 'x'), voxelIntParam(params, 'y'),
        voxelIntParam(params, 'z'), voxelIntParam(params, 'block')));
    },
    apply: (params, state) => {
      const { entityId, world } = mustVoxelAnchor(params, state);
      const r = throwVoxel(setBlockInWorld(world,
        voxelIntParam(params, 'x'), voxelIntParam(params, 'y'),
        voxelIntParam(params, 'z'), voxelIntParam(params, 'block')));
      writeVoxelWorld(state, entityId, r.world);
    },
  },
  {
    type: 'voxel.setBlocks',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => voxelFootprint(params, state),
    validate: (params, state) => {
      const { world } = mustVoxelAnchor(params, state);
      throwVoxel(applyBlockEdits(world, voxelBlockEditsParam(params)));
    },
    apply: (params, state) => {
      const { entityId, world } = mustVoxelAnchor(params, state);
      const r = throwVoxel(applyBlockEdits(world, voxelBlockEditsParam(params)));
      writeVoxelWorld(state, entityId, r.world);
    },
  },
  {
    type: 'voxel.clearChunkEdits',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => voxelFootprint(params, state),
    validate: (params, state) => {
      const { world } = mustVoxelAnchor(params, state);
      throwVoxel(clearChunkEdits(world,
        voxelIntParam(params, 'cx'), voxelIntParam(params, 'cy'), voxelIntParam(params, 'cz')));
    },
    apply: (params, state) => {
      const { entityId, world } = mustVoxelAnchor(params, state);
      const r = throwVoxel(clearChunkEdits(world,
        voxelIntParam(params, 'cx'), voxelIntParam(params, 'cy'), voxelIntParam(params, 'cz')));
      writeVoxelWorld(state, entityId, r.world);
    },
  },
  {
    // Session-internal per-step batch (player mine/place
    // intents). Still scene.edit gated and WAL-logged: play
    // writes never bypass the pipeline. Item-level rejections
    // are recorded by the core and do not reject the command;
    // batch-level failures (stale step, malformed args) do.
    type: 'voxel.sessionStep',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: (params, state) => voxelFootprint(params, state),
    validate: (params, state) => {
      const { world } = mustVoxelAnchor(params, state);
      throwVoxel(applyVoxelSessionStep(world, {
        step: voxelStepParam(params), edits: voxelSessionEditsParam(params),
      }));
    },
    apply: (params, state) => {
      const { entityId, world } = mustVoxelAnchor(params, state);
      const r = throwVoxel(applyVoxelSessionStep(world, {
        step: voxelStepParam(params), edits: voxelSessionEditsParam(params),
      }));
      writeVoxelWorld(state, entityId, r.world);
    },
  },
  // ---- G10 Rhythm framework (2.3.0) ------------------------------------------
  // Authoritative rhythm state in settings.rhythm. Judgement is
  // a pure function of chart timeline + input log (integer us);
  // sessionStep batches carry logical timestamps, never audio
  // clock readings. Settlement is exactly-once and recomputed
  // on scene load. Competitive maturity is NOT VERIFIED (no
  // G13 rhythm integration sample yet).
  {
    type: 'rhythm.setDatabase',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => rhythmFootprint(),
    validate: (params, state) => {
      const world = structuredClone(state.settings['rhythm'] as RhythmWorldState | undefined) ?? emptyRhythmWorld();
      throwRhythm(setRhythmDatabase(world, params['database'] as RhythmDatabase, params['enabled'] !== false));
    },
    apply: (params, state) => {
      const world = (state.settings['rhythm'] as RhythmWorldState | undefined) ?? emptyRhythmWorld();
      throwRhythm(setRhythmDatabase(world, params['database'] as RhythmDatabase, params['enabled'] !== false));
      writeRhythmWorld(state, world);
    },
  },
  {
    type: 'rhythm.upsertChart',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => rhythmFootprint(),
    validate: (params, state) => {
      throwRhythm(upsertRhythmChart(structuredClone(rhythmWorldOf(state)), params['chart'] as RhythmChart));
    },
    apply: (params, state) => {
      const world = rhythmWorldOf(state);
      throwRhythm(upsertRhythmChart(world, params['chart'] as RhythmChart));
      writeRhythmWorld(state, world);
    },
  },
  {
    type: 'rhythm.deleteChart',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => rhythmFootprint(),
    validate: (params, state) => {
      throwRhythm(deleteRhythmChart(structuredClone(rhythmWorldOf(state)), str(params, 'chartId')));
    },
    apply: (params, state) => {
      const world = rhythmWorldOf(state);
      throwRhythm(deleteRhythmChart(world, str(params, 'chartId')));
      writeRhythmWorld(state, world);
    },
  },
  {
    type: 'rhythm.startPlay',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => rhythmFootprint(),
    validate: (params, state) => {
      const cal = params['calibrationUs'];
      throwRhythm(startRhythmPlay(structuredClone(rhythmWorldOf(state)), str(params, 'chartId'), typeof cal === 'number' ? cal : 0));
    },
    apply: (params, state) => {
      const world = rhythmWorldOf(state);
      const cal = params['calibrationUs'];
      throwRhythm(startRhythmPlay(world, str(params, 'chartId'), typeof cal === 'number' ? cal : 0));
      writeRhythmWorld(state, world);
    },
  },
  {
    // Session-internal per-step batch (player key inputs with
    // logical timestamps). Still scene.edit gated and
    // WAL-logged: play writes never bypass the pipeline.
    type: 'rhythm.sessionStep',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => rhythmFootprint(),
    validate: (params, state) => {
      const step = params['step'];
      const horizonUs = params['horizonUs'];
      if (typeof step !== 'number' || typeof horizonUs !== 'number') {
        throw new AetherError(ERR.VALIDATION, 'step and horizonUs must be numbers');
      }
      throwRhythm(applyRhythmSessionStep(structuredClone(rhythmWorldOf(state)), {
        step, horizonUs, inputs: rhythmInputsParam(params),
      }));
    },
    apply: (params, state) => {
      const world = rhythmWorldOf(state);
      throwRhythm(applyRhythmSessionStep(world, {
        step: params['step'] as number, horizonUs: params['horizonUs'] as number,
        inputs: rhythmInputsParam(params),
      }));
      writeRhythmWorld(state, world);
    },
  },
  {
    type: 'rhythm.abandonPlay',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => rhythmFootprint(),
    validate: (_params, state) => {
      throwRhythm(abandonRhythmPlay(structuredClone(rhythmWorldOf(state))));
    },
    apply: (_params, state) => {
      const world = rhythmWorldOf(state);
      throwRhythm(abandonRhythmPlay(world));
      writeRhythmWorld(state, world);
    },
  },
];

export class CommandRegistry {
  private defs = new Map<string, CommandDef>();
  constructor(defs: CommandDef[] = BUILTIN_COMMANDS) {
    for (const d of defs) this.defs.set(d.type, d);
  }
  get(type: string): CommandDef | undefined { return this.defs.get(type); }
  register(def: CommandDef): void { this.defs.set(def.type, def); }
  types(): string[] { return [...this.defs.keys()]; }
}
