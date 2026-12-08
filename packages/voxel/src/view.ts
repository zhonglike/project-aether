// G6 voxel HUD view model (2.3.0 U3): derived from the runtime
// session's voxelView (observer, streaming stats, target) plus
// the world database (block palette) and, when supplied, the
// objective definitions + tracker state. The player HUD
// renders exclusively from this structure; it never reads core
// internals directly.
//
// Isolation contract (tested): the HUD view carries no
// authoritative internals — no chunk checksums or payloads, no
// seed fingerprints, no session exactly-once ledger
// (appliedEdits), no worldHash. It is a read-only derivation:
// inputs are never mutated and every returned object is fresh.
import {
  blockDefOf,
  type ChunkCoord, type VoxelWorldDatabase,
} from '@aether/engine-core';
import {
  voxelObjectiveTarget,
  type VoxelObjectiveDef, type VoxelObjectiveState,
} from './objectives.js';

/**
 * Structural mirror of the runtime session's VoxelView (the
 * fields the HUD derivation reads). The runtime's VoxelView is
 * assignable to this shape; declaring it locally keeps
 * @aether/voxel free of a runtime dependency (mirrors the
 * rts/cards layering).
 */
export interface VoxelViewLike {
  step: number;
  observer: { x: number; y: number; z: number; chunk: ChunkCoord; yaw: number; pitch: number };
  target: {
    x: number; y: number; z: number; block: number;
    nx: number; ny: number; nz: number; distance: number;
  } | null;
  selectedBlock: number;
  residentChunks: Array<{
    key: string; cx: number; cy: number; cz: number;
    hasMesh: boolean; meshStale: boolean; faces: number; vertices: number;
  }>;
  stats: {
    residentCount: number;
    meshedCount: number;
    totalFaces: number;
    totalVertices: number;
    editedChunks: number;
    decodedCached: number;
    meshMsMean: number;
    meshMsP95: number;
    meshMsMax: number;
    lastStep: {
      step: number; stepMs: number; loadMs: number; meshMs: number;
      loaded: number; unloaded: number; deferred: number; meshed: number;
      resident: number; appliedEdits: number; rejectedEdits: number;
    } | null;
  };
  rejections: Array<{ step: number; command: string; editId?: string; code: string; message: string }>;
  events: Array<{ step: number; kind: string; message?: string }>;
}

export interface VoxelHudBlockRef {
  id: number;
  name: string;
  color: string;
}

export interface VoxelHudPaletteEntry extends VoxelHudBlockRef {
  solid: boolean;
  transparent: boolean;
  selected: boolean;
}

export interface VoxelHudObjective {
  id: string;
  kind: 'mine' | 'place' | 'reach';
  label: string;
  progress: number;
  target: number;
  /** progress / target clamped to 0..1 (progress-bar fraction). */
  fraction: number;
  done: boolean;
  completedStep: number | null;
  /** Block the objective is about (mine/place with a block), else null. */
  block: VoxelHudBlockRef | null;
  /** Beacon cell + radius (reach only), else null. */
  beacon: { x: number; y: number; z: number; radius: number } | null;
}

export interface VoxelHudView {
  step: number;
  observer: {
    x: number; y: number; z: number;
    /** Block cell containing the observer. */
    blockX: number; blockY: number; blockZ: number;
    chunk: ChunkCoord;
    yaw: number; pitch: number;
  };
  selectedBlock: VoxelHudBlockRef;
  /** Raycast target enriched with the block's display data. */
  target: {
    x: number; y: number; z: number;
    block: VoxelHudBlockRef;
    nx: number; ny: number; nz: number;
    distance: number;
    /** Cell a place action would fill (target + face normal). */
    placeX: number; placeY: number; placeZ: number;
  } | null;
  /** Placeable palette (non-air blocks, ascending id). */
  palette: VoxelHudPaletteEntry[];
  streaming: {
    residentChunks: number;
    /** Desired chunks deferred by budget on the last step. */
    loadingChunks: number;
    /** Resident chunks whose mesh is stale (remesh pending). */
    meshingChunks: number;
    meshedChunks: number;
    editedChunks: number;
    decodedCached: number;
    totalFaces: number;
    totalVertices: number;
  };
  budgets: {
    meshMsMean: number;
    meshMsP95: number;
    meshMsMax: number;
    lastStepMs: number | null;
    lastLoadMs: number | null;
    lastMeshMs: number | null;
    lastLoaded: number | null;
    lastUnloaded: number | null;
    lastAppliedEdits: number | null;
    lastRejectedEdits: number | null;
  };
  objectives: VoxelHudObjective[];
  objectivesComplete: number;
  objectivesTotal: number;
  /** True once every objective completed (settlement fired). */
  settled: boolean;
  settledStep: number | null;
  /** Most recent rejections (display cap 5, oldest first). */
  recentRejections: Array<{ step: number; code: string; message: string }>;
  /** Most recent session events (display cap 8, oldest first). */
  recentEvents: Array<{ step: number; kind: string; message: string }>;
}

export interface VoxelHudOptions {
  objectives?: {
    defs: readonly VoxelObjectiveDef[];
    state: VoxelObjectiveState;
  };
}

function blockRef(db: VoxelWorldDatabase, id: number): VoxelHudBlockRef {
  const def = blockDefOf(db, id);
  return def
    ? { id: def.id, name: def.name, color: def.color }
    : { id, name: `block ${id}`, color: '#888888' };
}

/**
 * Build the HUD view model from the session voxelView +
 * database. Pure: inputs are never mutated. Without objective
 * input the objective list is empty and settled is false
 * (never guessed).
 */
export function buildVoxelHudView(
  view: VoxelViewLike, db: VoxelWorldDatabase, opts?: VoxelHudOptions,
): VoxelHudView {
  const palette: VoxelHudPaletteEntry[] = [...db.blocks]
    .filter((b) => b.id !== 0)
    .sort((a, b) => a.id - b.id)
    .map((b) => ({
      id: b.id, name: b.name, color: b.color,
      solid: b.solid, transparent: b.transparent === true,
      selected: b.id === view.selectedBlock,
    }));

  const objectives: VoxelHudObjective[] = [];
  let objectivesComplete = 0;
  if (opts?.objectives) {
    for (const def of opts.objectives.defs) {
      const entry = opts.objectives.state.progress[def.id] ?? { progress: 0, completedStep: null };
      const target = voxelObjectiveTarget(def);
      const done = entry.completedStep !== null;
      if (done) objectivesComplete++;
      objectives.push({
        id: def.id, kind: def.kind, label: def.label,
        progress: entry.progress, target,
        fraction: target > 0 ? Math.min(1, Math.max(0, entry.progress / target)) : 0,
        done, completedStep: entry.completedStep,
        block: def.block !== undefined ? blockRef(db, def.block) : null,
        beacon: def.kind === 'reach'
          ? { x: def.x ?? 0, y: def.y ?? 0, z: def.z ?? 0, radius: def.radius ?? 0 }
          : null,
      });
    }
  }

  const last = view.stats.lastStep;
  return {
    step: view.step,
    observer: {
      x: view.observer.x, y: view.observer.y, z: view.observer.z,
      blockX: Math.floor(view.observer.x),
      blockY: Math.floor(view.observer.y),
      blockZ: Math.floor(view.observer.z),
      chunk: { ...view.observer.chunk },
      yaw: view.observer.yaw, pitch: view.observer.pitch,
    },
    selectedBlock: blockRef(db, view.selectedBlock),
    target: view.target
      ? {
        x: view.target.x, y: view.target.y, z: view.target.z,
        block: blockRef(db, view.target.block),
        nx: view.target.nx, ny: view.target.ny, nz: view.target.nz,
        distance: view.target.distance,
        placeX: view.target.x + view.target.nx,
        placeY: view.target.y + view.target.ny,
        placeZ: view.target.z + view.target.nz,
      }
      : null,
    palette,
    streaming: {
      residentChunks: view.stats.residentCount,
      loadingChunks: last?.deferred ?? 0,
      meshingChunks: view.residentChunks.filter((c) => c.meshStale).length,
      meshedChunks: view.stats.meshedCount,
      editedChunks: view.stats.editedChunks,
      decodedCached: view.stats.decodedCached,
      totalFaces: view.stats.totalFaces,
      totalVertices: view.stats.totalVertices,
    },
    budgets: {
      meshMsMean: view.stats.meshMsMean,
      meshMsP95: view.stats.meshMsP95,
      meshMsMax: view.stats.meshMsMax,
      lastStepMs: last?.stepMs ?? null,
      lastLoadMs: last?.loadMs ?? null,
      lastMeshMs: last?.meshMs ?? null,
      lastLoaded: last?.loaded ?? null,
      lastUnloaded: last?.unloaded ?? null,
      lastAppliedEdits: last?.appliedEdits ?? null,
      lastRejectedEdits: last?.rejectedEdits ?? null,
    },
    objectives,
    objectivesComplete,
    objectivesTotal: objectives.length,
    settled: opts?.objectives ? opts.objectives.state.settled : false,
    settledStep: opts?.objectives ? opts.objectives.state.settledStep : null,
    recentRejections: view.rejections.slice(-5)
      .map((r) => ({ step: r.step, code: r.code, message: r.message })),
    recentEvents: view.events.slice(-8)
      .map((e) => ({ step: e.step, kind: e.kind, message: e.message ?? e.kind })),
  };
}
