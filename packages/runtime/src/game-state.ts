// Game state (M6): inventory, quests, flags — runtime-only state, stored
// separately from editor scene state (M0 command history never sees it).
// Save format is versioned JSON; storage goes through an adapter so the
// player shell can use localStorage while tests use memory.
import type { RpgSaveSlice } from '@aether/rpg';
import type { CardsSaveSlice } from '@aether/cards';
import type { RacingSaveSlice } from '@aether/racing';
import type { VoxelSaveSlice } from '@aether/voxel';
import type { RhythmSaveSlice } from '@aether/rhythm';

export interface QuestDef {
  questId: string;
  title: string;
  /** M35: localization key for the title (display layers resolve it;
   *  `title` remains the fallback literal). */
  titleKey?: string;
  objectiveKind: 'collect' | 'reach' | 'talk';
  targetId: string;
  count: number;
  rewardItemId: string;
}

export type QuestStatus = 'active' | 'complete';

export interface QuestState {
  def: QuestDef;
  status: QuestStatus;
  progress: number;
}

/** M14: script instance state persisted with the save (backward-compatible optional field). */
export interface ScriptSaveState {
  instances: Record<string, {
    vars: Record<string, unknown>;
    seenEvents: string[];
    halted: boolean;
    /** M14-T42: durable seen events + durable effect keys (never evicted). */
    durableSeenEvents?: string[];
    durableEffectKeys?: string[];
    rngStates?: Record<string, number>;
  }>;
  /** Script-driven entity overrides reapplied on load (transform/visibility). */
  transforms: Record<string, { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number }; scale?: { x: number; y: number; z: number }; visible?: boolean }>;
  /** M14-ACTION-03: persistent component-field overrides (key entity|component|field), reapplied on load. */
  persistentFields?: Record<string, unknown>;
  eventSeq: number;
  stepCount: number;
}

export interface SaveData {
  version: 1;
  sceneId: string;
  player: { position: { x: number; y: number; z: number }; yaw: number; pitch: number; cameraMode: 'first' | 'third' };
  inventory: Record<string, number>;
  quests: { questId: string; status: QuestStatus; progress: number }[];
  flags: Record<string, boolean>;
  consumedInteractables: string[];
  firedTriggers: string[];
  playTimeSec: number;
  savedAt: string;
  /** M14 visual-script state; absent in pre-M14 saves. */
  scriptState?: ScriptSaveState;
  /** FID-02 (judge finding, 2026-12-05): current HUD objective text
   * (set by ui.setObjective). Absent in older saves — those load with
   * the scene's initial objective and no error. */
  objective?: string;
  /** M35: player accessibility/language settings persisted with the save. */
  settings?: { locale?: string; hudScale?: number; subtitles?: boolean; reducedMotion?: boolean };
  /** G1: RPG save slice (actor/registry/battle integrity-hashed state).
   *  Present exactly when the saved scene is an RPG scene. Deep
   *  validation (hash + definition refs) runs in loadSave via
   *  decodeRpgSaveSlice; parseSave checks structure only. */
  rpg?: RpgSaveSlice;
  /** G4: card-match state (zones, hidden hands/decks, RNG,
   *  settlement records), integrity-hashed; deep-validated by
   *  decodeCardsSaveSlice; parseSave checks structure only. */
  cards?: CardsSaveSlice;
  /** G5: race state (authoritative race world + vehicle states +
   *  full input log), integrity-hashed; deep-validated by
   *  decodeRacingSaveSlice; parseSave checks structure only. */
  racing?: RacingSaveSlice;
  /** G6: voxel world + session + objective state, integrity-
   *  hashed; deep-validated by decodeVoxelSaveSlice; parseSave
   *  checks structure only. */
  voxel?: VoxelSaveSlice;
  /** G10: rhythm world + session + input log, integrity-
   *  hashed; deep-validated by decodeRhythmSaveSlice;
   *  parseSave checks structure only. */
  rhythm?: RhythmSaveSlice;
}

export interface SaveStorage {
  read(slot: string): string | null;
  write(slot: string, data: string): void;
  remove(slot: string): void;
}

export class MemorySaveStorage implements SaveStorage {
  private map = new Map<string, string>();
  read(slot: string): string | null { return this.map.get(slot) ?? null; }
  write(slot: string, data: string): void { this.map.set(slot, data); }
  remove(slot: string): void { this.map.delete(slot); }
}

export class GameState {
  inventory = new Map<string, number>();
  quests = new Map<string, QuestState>();
  flags = new Map<string, boolean>();
  consumedInteractables = new Set<string>();
  firedTriggers = new Set<string>();
  playTimeSec = 0;

  addItem(itemId: string, count = 1): number {
    const n = (this.inventory.get(itemId) ?? 0) + count;
    this.inventory.set(itemId, n);
    return n;
  }

  itemCount(itemId: string): number { return this.inventory.get(itemId) ?? 0; }

  registerQuest(def: QuestDef): void {
    if (!this.quests.has(def.questId)) {
      this.quests.set(def.questId, { def, status: 'active', progress: 0 });
    }
  }

  /** Recompute collect progress from inventory; returns newly completed quests. */
  refreshQuests(): QuestState[] {
    const completed: QuestState[] = [];
    for (const q of this.quests.values()) {
      if (q.status === 'complete') continue;
      if (q.def.objectiveKind === 'collect') {
        q.progress = Math.min(q.def.count, this.itemCount(q.def.targetId));
      }
      if (q.progress >= q.def.count) {
        q.status = 'complete';
        if (q.def.rewardItemId) this.addItem(q.def.rewardItemId);
        completed.push(q);
      }
    }
    return completed;
  }

  /** Mark a reach/talk objective progress +1 (or complete when count met). */
  advanceObjective(kind: 'reach' | 'talk', targetId: string): QuestState[] {
    for (const q of this.quests.values()) {
      if (q.status === 'complete') continue;
      if (q.def.objectiveKind === kind && q.def.targetId === targetId) {
        q.progress = Math.min(q.def.count, q.progress + 1);
      }
    }
    return this.refreshQuests();
  }

  forceCompleteQuest(questId: string): QuestState[] {
    const q = this.quests.get(questId);
    if (q && q.status !== 'complete') q.progress = q.def.count;
    return this.refreshQuests();
  }

  activeQuests(): QuestState[] {
    return [...this.quests.values()].filter((q) => q.status === 'active');
  }

  serialize(sceneId: string, player: SaveData['player']): SaveData {
    return {
      version: 1,
      sceneId,
      player: structuredClone(player),
      inventory: Object.fromEntries(this.inventory),
      quests: [...this.quests.values()].map((q) => ({ questId: q.def.questId, status: q.status, progress: q.progress })),
      flags: Object.fromEntries(this.flags),
      consumedInteractables: [...this.consumedInteractables],
      firedTriggers: [...this.firedTriggers],
      playTimeSec: this.playTimeSec,
      savedAt: new Date().toISOString(),
    };
  }

  /** Restore into this state; quest defs must be re-registered by the scene first. */
  restore(save: SaveData): void {
    if (save.version !== 1) throw new Error(`unsupported save version ${String(save.version)}`);
    this.inventory = new Map(Object.entries(save.inventory));
    this.flags = new Map(Object.entries(save.flags));
    this.consumedInteractables = new Set(save.consumedInteractables);
    this.firedTriggers = new Set(save.firedTriggers);
    this.playTimeSec = save.playTimeSec;
    for (const qs of save.quests) {
      const q = this.quests.get(qs.questId);
      if (q) { q.status = qs.status; q.progress = qs.progress; }
    }
  }
}

export function parseSave(json: string): SaveData {
  let data: SaveData;
  try {
    data = JSON.parse(json) as SaveData;
  } catch {
    throw new Error('invalid save data: not valid JSON');
  }
  const bad = (why: string): Error => new Error(`invalid save data: ${why}`);
  if (typeof data !== 'object' || data === null) throw bad('not an object');
  if (data.version !== 1) throw bad(`unsupported version ${String(data.version)}`);
  if (typeof data.sceneId !== 'string' || data.sceneId.length === 0) throw bad('sceneId missing');
  const p = data.player;
  if (!p || typeof p !== 'object') throw bad('player missing');
  const pos = p.position;
  if (!pos || ![pos.x, pos.y, pos.z].every((n) => typeof n === 'number' && Number.isFinite(n))) throw bad('player.position invalid');
  if (![p.yaw, p.pitch].every((n) => typeof n === 'number' && Number.isFinite(n))) throw bad('player yaw/pitch invalid');
  if (p.cameraMode !== 'first' && p.cameraMode !== 'third') throw bad('player.cameraMode invalid');
  const isNumRecord = (v: unknown): v is Record<string, number> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
    && Object.values(v).every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
  if (!isNumRecord(data.inventory)) throw bad('inventory invalid');
  if (!Array.isArray(data.quests)) throw bad('quests invalid');
  for (const q of data.quests) {
    if (!q || typeof q.questId !== 'string' || (q.status !== 'active' && q.status !== 'complete')
      || typeof q.progress !== 'number' || !Number.isFinite(q.progress) || q.progress < 0) {
      throw bad('quest entry invalid');
    }
  }
  if (typeof data.flags !== 'object' || data.flags === null || Array.isArray(data.flags)
    || !Object.values(data.flags).every((v) => typeof v === 'boolean')) throw bad('flags invalid');
  const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
  if (!isStrArray(data.consumedInteractables)) throw bad('consumedInteractables invalid');
  if (!isStrArray(data.firedTriggers)) throw bad('firedTriggers invalid');
  if (typeof data.playTimeSec !== 'number' || !Number.isFinite(data.playTimeSec) || data.playTimeSec < 0) throw bad('playTimeSec invalid');
  if (typeof data.savedAt !== 'string') throw bad('savedAt invalid');
  if (data.objective !== undefined && (typeof data.objective !== 'string' || data.objective.length > 2000)) throw bad('objective invalid');
  if (data.scriptState !== undefined) {
    const ss = data.scriptState;
    if (typeof ss !== 'object' || ss === null || Array.isArray(ss)) throw bad('scriptState invalid');
    if (typeof ss.instances !== 'object' || ss.instances === null || Array.isArray(ss.instances)) throw bad('scriptState.instances invalid');
    for (const inst of Object.values(ss.instances)) {
      if (!inst || typeof inst !== 'object' || typeof inst.vars !== 'object' || inst.vars === null
        || !isStrArray(inst.seenEvents) || typeof inst.halted !== 'boolean') throw bad('scriptState instance invalid');
      if (inst.durableSeenEvents !== undefined && !isStrArray(inst.durableSeenEvents)) throw bad('scriptState durableSeenEvents invalid');
      if (inst.durableEffectKeys !== undefined && !isStrArray(inst.durableEffectKeys)) throw bad('scriptState durableEffectKeys invalid');
      if (inst.rngStates !== undefined && (typeof inst.rngStates !== 'object' || inst.rngStates === null || Array.isArray(inst.rngStates)
        || !Object.values(inst.rngStates).every((n) => typeof n === 'number' && Number.isFinite(n)))) throw bad('scriptState rngStates invalid');
    }
    if (ss.persistentFields !== undefined && (typeof ss.persistentFields !== 'object' || ss.persistentFields === null || Array.isArray(ss.persistentFields))) throw bad('scriptState persistentFields invalid');
    if (typeof ss.transforms !== 'object' || ss.transforms === null || Array.isArray(ss.transforms)) throw bad('scriptState.transforms invalid');
    if (!Number.isInteger(ss.eventSeq) || ss.eventSeq < 0 || !Number.isInteger(ss.stepCount) || ss.stepCount < 0) throw bad('scriptState counters invalid');
  }
  if (data.rpg !== undefined) {
    const r = data.rpg as unknown as Record<string, unknown>;
    if (typeof r !== 'object' || r === null || Array.isArray(r)) throw bad('rpg slice invalid');
    if (r['format'] !== 1) throw bad('rpg slice format unsupported');
    if (typeof r['leaderEntityId'] !== 'string' || (r['leaderEntityId'] as string).length === 0) throw bad('rpg slice leaderEntityId invalid');
    if (typeof r['integrity'] !== 'string' || (r['integrity'] as string).length === 0) throw bad('rpg slice integrity missing');
    if (typeof r['actor'] !== 'object' || r['actor'] === null) throw bad('rpg slice actor invalid');
    if (typeof r['instances'] !== 'object' || r['instances'] === null || Array.isArray(r['instances'])) throw bad('rpg slice instances invalid');
    if (typeof r['shopStock'] !== 'object' || r['shopStock'] === null || Array.isArray(r['shopStock'])) throw bad('rpg slice shopStock invalid');
    if (typeof r['defeatedByScene'] !== 'object' || r['defeatedByScene'] === null || Array.isArray(r['defeatedByScene'])) throw bad('rpg slice defeatedByScene invalid');
    if (r['battle'] !== null && (typeof r['battle'] !== 'object' || r['battle'] === null)) throw bad('rpg slice battle invalid');
    if (![r['nextInstanceSeq'], r['ledgerSeq'], r['ledgerPruned']].every((n) => Number.isInteger(n) && (n as number) >= 0)) throw bad('rpg slice counters invalid');
  }
  if (data.cards !== undefined) {
    const c = data.cards as unknown as Record<string, unknown>;
    if (typeof c !== 'object' || c === null || Array.isArray(c)) throw bad('cards slice invalid');
    if (c['format'] !== 1) throw bad('cards slice format unsupported');
    if (typeof c['integrity'] !== 'string' || (c['integrity'] as string).length === 0) throw bad('cards slice integrity missing');
    if (!Number.isInteger(c['matchSeq']) || (c['matchSeq'] as number) < 0) throw bad('cards slice matchSeq invalid');
    if (c['match'] !== null && (typeof c['match'] !== 'object' || c['match'] === null || Array.isArray(c['match']))) throw bad('cards slice match invalid');
  }
  if (data.racing !== undefined) {
    const r = data.racing as unknown as Record<string, unknown>;
    if (typeof r !== 'object' || r === null || Array.isArray(r)) throw bad('racing slice invalid');
    if (r['format'] !== 1) throw bad('racing slice format unsupported');
    if (typeof r['integrity'] !== 'string' || (r['integrity'] as string).length === 0) throw bad('racing slice integrity missing');
    if (typeof r['snapshot'] !== 'object' || r['snapshot'] === null || Array.isArray(r['snapshot'])) throw bad('racing slice snapshot invalid');
    if (!Array.isArray(r['inputsLog'])) throw bad('racing slice inputsLog invalid');
  }
  if (data.voxel !== undefined) {
    const v = data.voxel as unknown as Record<string, unknown>;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad('voxel slice invalid');
    if (v['format'] !== 1) throw bad('voxel slice format unsupported');
    if (typeof v['integrity'] !== 'string' || (v['integrity'] as string).length === 0) throw bad('voxel slice integrity missing');
    if (typeof v['snapshot'] !== 'object' || v['snapshot'] === null || Array.isArray(v['snapshot'])) throw bad('voxel slice snapshot invalid');
  }
  if (data.rhythm !== undefined) {
    const v = data.rhythm as unknown as Record<string, unknown>;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad('rhythm slice invalid');
    if (v['format'] !== 1) throw bad('rhythm slice format unsupported');
    if (typeof v['integrity'] !== 'string' || (v['integrity'] as string).length === 0) throw bad('rhythm slice integrity missing');
    if (typeof v['snapshot'] !== 'object' || v['snapshot'] === null || Array.isArray(v['snapshot'])) throw bad('rhythm slice snapshot invalid');
  }
  return data;
}
