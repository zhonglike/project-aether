// G6 voxel autoBot (2.3.0 U3): a deterministic, objective-
// driven player. It completes the scene's objectives in
// definition order through the session's normal input path
// (bot velocity + queued mine/place intents, committed by the
// M0 voxel.sessionStep batch):
//
// - mine: find the nearest cell holding the objective block
//   (deterministic ring scan from the observer column, highest
//   cell first), fly to a stand point beside it, face it and
//   mine. Repeat until the objective completes.
// - place: lay blocks in a deterministic row above the terrain
//   surface east of the anchor column (skipping occupied
//   cells), placing the objective block (or a preferred solid
//   block for any-block objectives).
// - reach: fly to the beacon point until the tracker latches.
//
// The bot is a *player*: it only reads derived block data and
// committed session events, proposes intents, and records
// every rejection by name. Progress is judged by a
// VoxelObjectiveTracker fed from the session event log, the
// same exactly-once counting the runtime uses. No RNG, no
// wall clock: identical scene + identical objectives =>
// identical steps and worldHash (the world seed fixes the
// terrain the scans read).
import {
  blockDefOf, voxelTerrainHeightAt,
  type VoxelWorldDatabase,
} from '@aether/engine-core';
import {
  validateVoxelObjectives, voxelBeaconPoint, VoxelObjectiveTracker,
  type VoxelObjectiveDef, type VoxelObjectiveEventLike, type VoxelObjectiveState,
} from './objectives.js';

const FIXED_DT = 1 / 60;

export interface VoxelBotSessionLike {
  readonly database: VoxelWorldDatabase;
  readonly stepCount: number;
  readonly selectedBlock: number;
  readonly observer: { x: number; y: number; z: number };
  readonly eyePosition: { x: number; y: number; z: number };
  readonly events: ReadonlyArray<VoxelObjectiveEventLike>;
  readonly rejections: ReadonlyArray<{ editId?: string; code: string; message: string }>;
  blockAt(x: number, y: number, z: number): number;
  setLookToward(x: number, y: number, z: number): void;
  setBotVelocity(v: { x: number; y: number; z: number } | null): void;
  queueMine(x: number, y: number, z: number): string;
  queuePlace(x: number, y: number, z: number, block: number): string;
  stepOnce(): Promise<unknown>;
  worldHashNow(): string;
}

export interface VoxelObjectiveBotOptions {
  /** Hard cap on stepOnce calls (default 20000). */
  maxSteps?: number;
  /** Observer speed in blocks/second (default 12). */
  speed?: number;
  /** Eye-to-cell reach required before acting (default 4.5). */
  reach?: number;
  /** Ring-scan radius (columns) for mine targets (default 40). */
  searchRadius?: number;
  /** Block placed for any-block place objectives (default: preferred solid). */
  placeBlock?: number;
  /** Called after every bot stepOnce (host event pumping). */
  onStep?: () => void;
}

export interface VoxelBotFailure {
  objectiveId: string;
  code: string;
  message: string;
  step: number;
}

export interface VoxelObjectiveBotResult {
  ok: boolean;
  steps: number;
  mined: number;
  placed: number;
  objectives: VoxelObjectiveState;
  worldHash: string;
  failures: VoxelBotFailure[];
}

export const VOXEL_BOT_ERR = {
  TARGET_NOT_FOUND: 'VOX_BOT_TARGET_NOT_FOUND',
  STEP_LIMIT: 'VOX_BOT_STEP_LIMIT',
  EDIT_REJECTED: 'VOX_BOT_EDIT_REJECTED',
  NO_PLACE_BLOCK: 'VOX_BOT_NO_PLACE_BLOCK',
  INVALID_OBJECTIVES: 'VOX_BOT_INVALID_OBJECTIVES',
} as const;

/**
 * Nearest cell holding `blockId`, scanning Chebyshev rings of
 * columns outward from the observer column (ring ascending,
 * then dz, then dx) and each column from surface+2 down to
 * surface-40. Deterministic; null when absent within radius.
 */
export function findNearestVoxelBlock(
  session: VoxelBotSessionLike, blockId: number, maxRadius: number,
): { x: number; y: number; z: number } | null {
  const db = session.database;
  const obs = session.observer;
  const ox = Math.floor(obs.x), oz = Math.floor(obs.z);
  for (let ring = 0; ring <= maxRadius; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const x = ox + dx, z = oz + dz;
        const h = voxelTerrainHeightAt(db, x, z);
        for (let y = h + 2; y >= h - 40; y--) {
          if (session.blockAt(x, y, z) === blockId) return { x, y, z };
        }
      }
    }
  }
  return null;
}

function isReplaceable(db: VoxelWorldDatabase, blockId: number): boolean {
  if (blockId === 0) return true;
  const def = blockDefOf(db, blockId);
  return !!def && !def.solid && def.transparent === true;
}

/** Preferred block for any-block place objectives. */
export function preferredPlaceBlock(db: VoxelWorldDatabase): number | null {
  const sorted = [...db.blocks].sort((a, b) => a.id - b.id);
  const named = sorted.find((b) => b.id !== 0 && b.solid && /(wood|plank|pine|stone|basalt)/.test(b.name.toLowerCase()));
  if (named) return named.id;
  return sorted.find((b) => b.id !== 0 && b.solid)?.id ?? null;
}

class BotFailure extends Error {
  constructor(readonly failure: VoxelBotFailure) { super(failure.message); }
}

/**
 * Play a voxel scene to objective completion. Returns ok=true
 * only when the tracker settled (every objective complete);
 * any rejection, missing target or step exhaustion returns
 * ok=false with the failure recorded by name.
 */
export async function runVoxelObjectiveBot(
  session: VoxelBotSessionLike,
  defs: readonly VoxelObjectiveDef[],
  opts: VoxelObjectiveBotOptions = {},
): Promise<VoxelObjectiveBotResult> {
  const db = session.database;
  const maxSteps = opts.maxSteps ?? 20_000;
  const speedStep = (opts.speed ?? 12) * FIXED_DT;
  const reach = opts.reach ?? 4.5;
  const searchRadius = opts.searchRadius ?? 40;
  const failures: VoxelBotFailure[] = [];
  let steps = 0;
  let mined = 0;
  let placed = 0;

  const problems = validateVoxelObjectives(defs, db);
  if (problems.length > 0) {
    failures.push({
      objectiveId: defs[0]?.id ?? '',
      code: VOXEL_BOT_ERR.INVALID_OBJECTIVES,
      message: problems.join('; '),
      step: session.stepCount,
    });
    return {
      ok: false, steps, mined, placed,
      objectives: { version: 1, progress: {}, countedEdits: {}, settled: false, settledStep: null },
      worldHash: session.worldHashNow(), failures,
    };
  }
  const tracker = new VoxelObjectiveTracker(defs, db);
  let eventCursor = 0;
  const feedTracker = (): void => {
    const fresh = session.events.slice(eventCursor);
    eventCursor = session.events.length;
    tracker.applyEvents(fresh, session.observer, session.stepCount);
  };
  feedTracker();

  const fail = (objectiveId: string, code: string, message: string): never => {
    throw new BotFailure({ objectiveId, code, message, step: session.stepCount });
  };

  const stepOnce = async (objectiveId: string): Promise<void> => {
    if (steps >= maxSteps) {
      fail(objectiveId, VOXEL_BOT_ERR.STEP_LIMIT, `bot exceeded ${maxSteps} steps on objective '${objectiveId}'`);
    }
    await session.stepOnce();
    steps++;
    feedTracker();
    opts.onStep?.();
    // Yield to the macrotask queue every few steps: the
    // step loop otherwise runs as a microtask cascade that
    // starves rendering/input for seconds at a time in the
    // browser (stepOnce carries meshing slices). Yielding
    // changes wall-clock pacing only — the step/intent
    // sequence, and therefore every hash, is identical.
    if (steps % 5 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  /** Fly the observer to `point` (within tolerance). */
  const navigate = async (
    objectiveId: string, point: { x: number; y: number; z: number }, tolerance: number,
  ): Promise<void> => {
    for (;;) {
      const obs = session.observer;
      const dx = point.x - obs.x, dy = point.y - obs.y, dz = point.z - obs.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= tolerance) return;
      const k = Math.min(1, speedStep / dist);
      session.setBotVelocity({ x: dx * k, y: dy * k, z: dz * k });
      session.setLookToward(point.x, point.y, point.z);
      await stepOnce(objectiveId);
    }
  };

  /** Fly beside a cell, face it, and submit one mine/place intent. */
  const actAtCell = async (
    objectiveId: string, cell: { x: number; y: number; z: number },
    action: 'mine' | 'place', block?: number,
  ): Promise<void> => {
    const center = { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 };
    const stand = { x: center.x, y: cell.y + 2, z: center.z - 2 };
    await navigate(objectiveId, stand, Math.max(speedStep, 0.25));
    session.setLookToward(center.x, center.y, center.z);
    const eye = session.eyePosition;
    const eyeDist = Math.hypot(center.x - eye.x, center.y - eye.y, center.z - eye.z);
    if (eyeDist > reach) {
      // Close the remaining gap along the eye->center line.
      const back = {
        x: center.x - ((center.x - eye.x) / eyeDist) * (reach * 0.8),
        y: center.y - ((center.y - eye.y) / eyeDist) * (reach * 0.8),
        z: center.z - ((center.z - eye.z) / eyeDist) * (reach * 0.8),
      };
      const obs = session.observer;
      await navigate(objectiveId, {
        x: obs.x + (back.x - eye.x), y: obs.y + (back.y - eye.y), z: obs.z + (back.z - eye.z),
      }, Math.max(speedStep, 0.25));
      session.setLookToward(center.x, center.y, center.z);
    }
    const editId = action === 'mine'
      ? session.queueMine(cell.x, cell.y, cell.z)
      : session.queuePlace(cell.x, cell.y, cell.z, block ?? session.selectedBlock);
    await stepOnce(objectiveId);
    const rej = session.rejections.find((r) => r.editId === editId);
    if (rej) {
      fail(objectiveId, VOXEL_BOT_ERR.EDIT_REJECTED,
        `bot ${action} at (${cell.x}, ${cell.y}, ${cell.z}) rejected: ${rej.code}: ${rej.message}`);
    }
    if (action === 'mine') mined++; else placed++;
  };

  try {
    for (const def of defs) {
      if (tracker.isComplete(def.id)) continue;
      if (def.kind === 'mine') {
        while (!tracker.isComplete(def.id)) {
          const cell = findNearestVoxelBlock(session, def.block!, searchRadius);
          if (!cell) {
            fail(def.id, VOXEL_BOT_ERR.TARGET_NOT_FOUND,
              `no block ${def.block} within ${searchRadius} columns of the observer for objective '${def.id}'`);
          }
          await actAtCell(def.id, cell!, 'mine');
        }
      } else if (def.kind === 'place') {
        const block = def.block ?? opts.placeBlock ?? preferredPlaceBlock(db);
        if (block === null || block === undefined) {
          fail(def.id, VOXEL_BOT_ERR.NO_PLACE_BLOCK, `no solid placeable block in the palette for objective '${def.id}'`);
        }
        const obs = session.observer;
        const anchorX = Math.floor(obs.x), anchorZ = Math.floor(obs.z) + 2;
        let column = 0;
        while (!tracker.isComplete(def.id)) {
          if (column > 512) {
            fail(def.id, VOXEL_BOT_ERR.TARGET_NOT_FOUND, `no replaceable placement cell in row for objective '${def.id}'`);
          }
          const x = anchorX + column;
          column++;
          const y = voxelTerrainHeightAt(db, x, anchorZ) + 1;
          if (!isReplaceable(db, session.blockAt(x, y, anchorZ))) continue;
          await actAtCell(def.id, { x, y, z: anchorZ }, 'place', block!);
        }
      } else {
        const point = voxelBeaconPoint(def);
        await navigate(def.id, point, Math.max(0.25, (def.radius ?? 1) * 0.5));
        feedTracker();
        if (!tracker.isComplete(def.id)) {
          fail(def.id, VOXEL_BOT_ERR.TARGET_NOT_FOUND,
            `observer reached the beacon point but objective '${def.id}' did not latch`);
        }
      }
    }
  } catch (err) {
    if (err instanceof BotFailure) {
      failures.push(err.failure);
    } else {
      throw err;
    }
  }

  feedTracker();
  return {
    ok: tracker.settled && failures.length === 0,
    steps, mined, placed,
    objectives: tracker.state(),
    worldHash: session.worldHashNow(),
    failures,
  };
}
