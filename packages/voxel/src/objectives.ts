// G6 voxel objectives (2.3.0 U3): the sample-game goal system
// (mine N of a block, place N blocks, reach a beacon). The
// tracker is a pure reader: it counts committed session events
// (blockMined / blockPlaced, which only exist after the M0
// voxel.sessionStep batch committed) plus the observer
// position, and never writes authoritative voxel state.
//
// Exactly-once settlement: every counted edit is receipted by
// its session editId in state.countedEdits, so re-feeding the
// same events (double drain, save/restore replay) can never
// double-count. An objective completes at most once
// (completedStep latches), and the all-objectives settlement
// fires at most once (settled/settledStep latch; applyEvents
// reports settledNow only on the transition). Progress is
// recomputable from the countedEdits ledger, so a forged save
// slice whose progress numbers disagree with its ledger is
// rejected by validateVoxelObjectiveState even with recomputed
// hashes (see save.ts).
import {
  blockDefOf, isValidWorldCoord,
  type VoxelWorldDatabase,
} from '@aether/engine-core';

export type VoxelObjectiveKind = 'mine' | 'place' | 'reach';

export interface VoxelObjectiveDef {
  id: string;
  kind: VoxelObjectiveKind;
  /** HUD label (display only). */
  label: string;
  /** mine: block id that must be mined. place: block id that
   *  must be placed (absent = any non-air block counts). */
  block?: number;
  /** mine/place: required count (>= 1). */
  count?: number;
  /** reach: beacon block cell (integer world coords). The
   *  beacon point is the cell center (x+0.5, y+0.5, z+0.5). */
  x?: number;
  y?: number;
  z?: number;
  /** reach: observer distance to the beacon point that
   *  completes the objective (> 0). */
  radius?: number;
}

export const VOXEL_OBJECTIVE_ERR = {
  NOT_ARRAY: 'VOX_OBJ_NOT_ARRAY',
  INVALID: 'VOX_OBJ_INVALID',
  DUPLICATE_ID: 'VOX_OBJ_DUPLICATE_ID',
  UNKNOWN_BLOCK: 'VOX_OBJ_UNKNOWN_BLOCK',
  STATE_INVALID: 'VOX_OBJ_STATE_INVALID',
  STATE_FORGED: 'VOX_OBJ_STATE_FORGED',
} as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

/** Beacon point (cell center) of a reach objective. */
export function voxelBeaconPoint(def: VoxelObjectiveDef): { x: number; y: number; z: number } {
  return { x: (def.x ?? 0) + 0.5, y: (def.y ?? 0) + 0.5, z: (def.z ?? 0) + 0.5 };
}

/** Required progress of an objective (reach completes at 1). */
export function voxelObjectiveTarget(def: VoxelObjectiveDef): number {
  return def.kind === 'reach' ? 1 : (def.count ?? 0);
}

/**
 * Validate objective definitions against a world database.
 * Returns named problems (empty = valid): shape, unique ids,
 * mine/place blocks present in the palette and non-air,
 * counts >= 1, reach cells inside the supported coordinate
 * range with a positive radius.
 */
export function validateVoxelObjectives(defs: unknown, db: VoxelWorldDatabase): string[] {
  if (!Array.isArray(defs)) {
    return [`${VOXEL_OBJECTIVE_ERR.NOT_ARRAY}: objectives must be an array`];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of defs.entries()) {
    const label = `objectives[${i}]`;
    if (!isRecord(raw)) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: ${label} must be an object`);
      continue;
    }
    const def = raw as unknown as VoxelObjectiveDef;
    if (typeof def.id !== 'string' || def.id.length === 0) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: ${label} id must be a non-empty string`);
      continue;
    }
    if (seen.has(def.id)) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.DUPLICATE_ID}: duplicate objective id '${def.id}'`);
    }
    seen.add(def.id);
    if (typeof def.label !== 'string' || def.label.length === 0) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: objective '${def.id}' label must be a non-empty string`);
    }
    if (def.kind === 'mine' || def.kind === 'place') {
      if (!isInt(def.count) || def.count < 1) {
        problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: objective '${def.id}' count must be an integer >= 1, got ${def.count}`);
      }
      if (def.kind === 'mine' && def.block === undefined) {
        problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: mine objective '${def.id}' must name a block`);
      }
      if (def.block !== undefined) {
        if (!isInt(def.block) || def.block === 0 || !blockDefOf(db, def.block)) {
          problems.push(`${VOXEL_OBJECTIVE_ERR.UNKNOWN_BLOCK}: objective '${def.id}' block ${def.block} is not a non-air palette block`);
        }
      }
    } else if (def.kind === 'reach') {
      if (!isValidWorldCoord(def.x, def.y, def.z)) {
        problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: reach objective '${def.id}' beacon cell (${def.x}, ${def.y}, ${def.z}) outside the supported range`);
      }
      if (typeof def.radius !== 'number' || !Number.isFinite(def.radius) || def.radius <= 0) {
        problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: reach objective '${def.id}' radius must be a finite number > 0, got ${def.radius}`);
      }
    } else {
      problems.push(`${VOXEL_OBJECTIVE_ERR.INVALID}: objective '${def.id}' kind must be mine/place/reach, got ${String(def.kind)}`);
    }
  }
  return problems;
}

// ---- State ---------------------------------------------------------------------------

export interface VoxelObjectiveProgress {
  progress: number;
  /** Session step at which the objective completed; null while open. */
  completedStep: number | null;
}

export interface VoxelCountedEdit {
  kind: 'mine' | 'place';
  /** Mined block id (mine) or placed block id (place). */
  block: number;
  step: number;
}

export interface VoxelObjectiveState {
  version: 1;
  progress: Record<string, VoxelObjectiveProgress>;
  /** editId -> counted edit (exactly-once counting ledger). */
  countedEdits: Record<string, VoxelCountedEdit>;
  /** True once every objective completed (settlement fired). */
  settled: boolean;
  settledStep: number | null;
}

export function freshVoxelObjectiveState(defs: readonly VoxelObjectiveDef[]): VoxelObjectiveState {
  const progress: Record<string, VoxelObjectiveProgress> = {};
  for (const def of defs) progress[def.id] = { progress: 0, completedStep: null };
  return { version: 1, progress, countedEdits: {}, settled: false, settledStep: null };
}

/** Progress an objective should hold, recomputed from the ledger. */
function recomputedProgress(
  def: VoxelObjectiveDef, countedEdits: Record<string, VoxelCountedEdit>,
): number {
  if (def.kind === 'reach') return 0; // reach progress is observer-derived, latched in state
  let n = 0;
  for (const edit of Object.values(countedEdits)) {
    if (def.kind === 'mine' && edit.kind === 'mine' && edit.block === def.block) n++;
    if (def.kind === 'place' && edit.kind === 'place' && (def.block === undefined || edit.block === def.block)) n++;
  }
  return Math.min(n, voxelObjectiveTarget(def));
}

/**
 * Deep-validate an objective state against its definitions
 * (save-load gate): shape, progress recomputed from the
 * countedEdits ledger, completion latches coherent with
 * progress, settlement coherent with completion, every step
 * inside 0..maxStep. Returns named problems (empty = valid).
 */
export function validateVoxelObjectiveState(
  state: unknown, defs: readonly VoxelObjectiveDef[], maxStep: number,
): string[] {
  if (!isRecord(state)) return [`${VOXEL_OBJECTIVE_ERR.STATE_INVALID}: objective state must be an object`];
  const s = state as unknown as VoxelObjectiveState;
  const problems: string[] = [];
  if (s.version !== 1) {
    problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_INVALID}: objective state version ${String(s.version)} unsupported (expected 1)`);
  }
  if (!isRecord(s.progress)) {
    problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_INVALID}: objective state progress must be an object`);
    return problems;
  }
  if (!isRecord(s.countedEdits)) {
    problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_INVALID}: objective state countedEdits must be an object`);
    return problems;
  }
  for (const [editId, edit] of Object.entries(s.countedEdits)) {
    if (editId.length === 0 || !isRecord(edit)
      || (edit.kind !== 'mine' && edit.kind !== 'place')
      || !isInt(edit.block) || edit.block === 0
      || !isInt(edit.step) || edit.step < 0 || edit.step > maxStep) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_INVALID}: countedEdits['${editId}'] malformed or step outside 0..${maxStep}`);
    }
  }
  const defIds = new Set(defs.map((d) => d.id));
  for (const id of Object.keys(s.progress)) {
    if (!defIds.has(id)) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: progress carries unknown objective '${id}'`);
    }
  }
  let allComplete = defs.length > 0;
  let maxCompletedStep = -1;
  for (const def of defs) {
    const entry = s.progress[def.id];
    if (!isRecord(entry) || !isInt(entry.progress) || entry.progress < 0
      || !(entry.completedStep === null || (isInt(entry.completedStep) && entry.completedStep >= 0 && entry.completedStep <= maxStep))) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_INVALID}: progress['${def.id}'] malformed or step outside 0..${maxStep}`);
      allComplete = false;
      continue;
    }
    const target = voxelObjectiveTarget(def);
    if (entry.progress > target) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: progress['${def.id}'] ${entry.progress} exceeds target ${target}`);
    }
    if (def.kind !== 'reach') {
      const expected = recomputedProgress(def, s.countedEdits);
      if (entry.progress !== expected) {
        problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: progress['${def.id}'] ${entry.progress} != ledger-recomputed ${expected}`);
      }
    } else if (entry.progress > 1) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: reach progress['${def.id}'] must be 0 or 1`);
    }
    const complete = entry.progress >= target;
    if (complete && entry.completedStep === null) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: objective '${def.id}' is complete but carries no completedStep`);
    }
    if (!complete && entry.completedStep !== null) {
      problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: objective '${def.id}' carries completedStep ${entry.completedStep} before completion`);
    }
    if (complete && entry.completedStep !== null) {
      maxCompletedStep = Math.max(maxCompletedStep, entry.completedStep);
    }
    if (!complete) allComplete = false;
  }
  if (typeof s.settled !== 'boolean'
    || !(s.settledStep === null || (isInt(s.settledStep) && s.settledStep >= 0 && s.settledStep <= maxStep))) {
    problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_INVALID}: settled/settledStep malformed or step outside 0..${maxStep}`);
  } else if (defs.length === 0) {
    if (s.settled) problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: settled with no objectives defined`);
  } else if (s.settled !== allComplete) {
    problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: settled=${s.settled} but allComplete=${allComplete}`);
  } else if (s.settled && s.settledStep !== maxCompletedStep) {
    problems.push(`${VOXEL_OBJECTIVE_ERR.STATE_FORGED}: settledStep ${s.settledStep} != last completion step ${maxCompletedStep}`);
  }
  return problems;
}

// ---- Tracker ---------------------------------------------------------------------------

/** Structural session-event shape the tracker reads. */
export interface VoxelObjectiveEventLike {
  step: number;
  kind: string;
  editId?: string;
  block?: number;
  x?: number;
  y?: number;
  z?: number;
}

export interface VoxelObjectiveApplyResult {
  /** Objective ids that completed in this call (def order). */
  newlyCompleted: string[];
  /** True only on the call where the settlement fired. */
  settledNow: boolean;
}

export class VoxelObjectiveTracker {
  readonly defs: VoxelObjectiveDef[];
  private stateData: VoxelObjectiveState;

  constructor(defs: readonly VoxelObjectiveDef[], db: VoxelWorldDatabase) {
    const problems = validateVoxelObjectives(defs, db);
    if (problems.length > 0) throw new Error(problems.join('; '));
    this.defs = structuredClone(defs) as VoxelObjectiveDef[];
    this.stateData = freshVoxelObjectiveState(this.defs);
  }

  /** Current state (fresh clone; safe to retain/serialize). */
  state(): VoxelObjectiveState {
    return structuredClone(this.stateData);
  }

  get settled(): boolean { return this.stateData.settled; }
  get settledStep(): number | null { return this.stateData.settledStep; }

  progressOf(id: string): VoxelObjectiveProgress {
    const entry = this.stateData.progress[id];
    return entry ? { ...entry } : { progress: 0, completedStep: null };
  }

  isComplete(id: string): boolean {
    const def = this.defs.find((d) => d.id === id);
    if (!def) return false;
    return this.progressOf(id).progress >= voxelObjectiveTarget(def);
  }

  get allComplete(): boolean {
    return this.defs.length > 0 && this.defs.every((d) => this.isComplete(d.id));
  }

  /**
   * Feed committed session events + the current observer.
   * Mine/place events count once per editId (ledger); reach
   * objectives latch when the observer is within radius.
   * `step` is the session step the observation belongs to
   * (completion/settlement steps). Idempotent: re-feeding the
   * same events changes nothing.
   */
  applyEvents(
    events: readonly VoxelObjectiveEventLike[],
    observer: { x: number; y: number; z: number },
    step: number,
  ): VoxelObjectiveApplyResult {
    const newlyCompleted: string[] = [];
    const complete = (def: VoxelObjectiveDef, atStep: number): void => {
      const entry = this.stateData.progress[def.id]!;
      if (entry.completedStep !== null) return;
      entry.completedStep = atStep;
      newlyCompleted.push(def.id);
    };

    for (const ev of events) {
      if (ev.kind !== 'blockMined' && ev.kind !== 'blockPlaced') continue;
      if (typeof ev.editId !== 'string' || ev.editId.length === 0) continue;
      if (this.stateData.countedEdits[ev.editId] !== undefined) continue;
      if (!isInt(ev.block) || ev.block === 0) continue;
      const kind = ev.kind === 'blockMined' ? 'mine' : 'place';
      this.stateData.countedEdits[ev.editId] = { kind, block: ev.block, step: ev.step };
      for (const def of this.defs) {
        if (def.kind !== kind) continue;
        if (def.kind === 'mine' && ev.block !== def.block) continue;
        if (def.kind === 'place' && def.block !== undefined && ev.block !== def.block) continue;
        const entry = this.stateData.progress[def.id]!;
        if (entry.progress < voxelObjectiveTarget(def)) entry.progress++;
        if (entry.progress >= voxelObjectiveTarget(def)) complete(def, ev.step);
      }
    }

    for (const def of this.defs) {
      if (def.kind !== 'reach') continue;
      const entry = this.stateData.progress[def.id]!;
      if (entry.completedStep !== null) continue;
      const point = voxelBeaconPoint(def);
      const dist = Math.hypot(observer.x - point.x, observer.y - point.y, observer.z - point.z);
      if (dist <= (def.radius ?? 0)) {
        entry.progress = 1;
        complete(def, step);
      }
    }

    let settledNow = false;
    if (!this.stateData.settled && this.allComplete) {
      this.stateData.settled = true;
      // Settlement step = the last completion step (events may
      // be fed late; the settlement belongs to the step the
      // final objective actually completed).
      this.stateData.settledStep = Math.max(
        ...this.defs.map((d) => this.stateData.progress[d.id]!.completedStep ?? step),
      );
      settledNow = true;
    }
    // Keep newlyCompleted in definition order for stable reports.
    newlyCompleted.sort((a, b) => this.defs.findIndex((d) => d.id === a) - this.defs.findIndex((d) => d.id === b));
    return { newlyCompleted, settledNow };
  }

  /** Validate a candidate state (save-load pre-check). */
  validateState(state: unknown, maxStep: number): string[] {
    return validateVoxelObjectiveState(state, this.defs, maxStep);
  }

  /**
   * Install a previously validated state (save load). Returns
   * a named refusal string, or null on success; on refusal the
   * live state is untouched.
   */
  restoreState(state: VoxelObjectiveState, maxStep: number): string | null {
    const problems = this.validateState(state, maxStep);
    if (problems.length > 0) return problems.join('; ');
    this.stateData = structuredClone(state);
    return null;
  }
}
