// Game state (M6): inventory, quests, flags — runtime-only state, stored
// separately from editor scene state (M0 command history never sees it).
// Save format is versioned JSON; storage goes through an adapter so the
// player shell can use localStorage while tests use memory.

export interface QuestDef {
  questId: string;
  title: string;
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
  const data = JSON.parse(json) as SaveData;
  if (data.version !== 1 || typeof data.sceneId !== 'string' || !data.player) {
    throw new Error('invalid save data');
  }
  return data;
}
