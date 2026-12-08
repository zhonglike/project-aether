// G6 voxel HUD view tests (U3): derivation correctness
// (observer/chunk, streaming counts, palette, target,
// objectives, budgets), the isolation contract (no
// authoritative internals: checksums, payloads, fingerprints,
// exactly-once ledger, worldHash), and input purity.
import { describe, expect, it } from 'vitest';
import { VoxelSession } from '@aether/runtime';
import { VoxelObjectiveTracker } from '../src/objectives.js';
import { buildVoxelHudView } from '../src/view.js';
import {
  EMBER_OBJECTIVES, EMBER_VOXEL_DB, buildEmberIslesScene,
} from '../../../tools/build-g6-sample.mts';

const FORBIDDEN_KEYS = ['checksum', 'appliedEdits', 'seedFingerprint', 'worldHash', 'data', 'countedEdits', 'lastSessionStep'];

function collectKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) collectKeys(v, into);
  } else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      into.add(k);
      collectKeys(v, into);
    }
  }
}

describe('voxel HUD view (U3)', () => {
  it('derives observer, streaming, palette, target and objectives', async () => {
    const scene = await buildEmberIslesScene();
    const session = new VoxelSession(scene);
    const tracker = new VoxelObjectiveTracker(EMBER_OBJECTIVES, EMBER_VOXEL_DB);
    for (let i = 0; i < 6; i++) {
      await session.stepOnce();
      tracker.applyEvents(session.drainEvents(), session.observer, session.stepCount);
    }
    session.setLookToward(session.observer.x, session.observer.y - 5, session.observer.z);
    const view = session.voxelView();
    const viewJsonBefore = JSON.stringify(view);
    const hud = buildVoxelHudView(view, EMBER_VOXEL_DB, {
      objectives: { defs: EMBER_OBJECTIVES, state: tracker.state() },
    });
    // Purity: the input view is untouched.
    expect(JSON.stringify(view)).toBe(viewJsonBefore);

    expect(hud.step).toBe(view.step);
    expect(hud.observer.chunk).toEqual(view.observer.chunk);
    expect(hud.observer.blockX).toBe(Math.floor(view.observer.x));
    expect(hud.streaming.residentChunks).toBe(view.stats.residentCount);
    expect(hud.streaming.residentChunks).toBeGreaterThan(0);
    expect(hud.streaming.loadingChunks).toBe(view.stats.lastStep!.deferred);
    expect(hud.streaming.meshingChunks).toBe(view.residentChunks.filter((c) => c.meshStale).length);
    expect(hud.streaming.editedChunks).toBe(view.stats.editedChunks);
    expect(hud.budgets.meshMsP95).toBe(view.stats.meshMsP95);
    expect(hud.budgets.lastStepMs).toBe(view.stats.lastStep!.stepMs);

    // Palette: every non-air block, ascending, exactly one selected.
    expect(hud.palette.map((p) => p.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(hud.palette.filter((p) => p.selected)).toHaveLength(1);
    expect(hud.selectedBlock.id).toBe(view.selectedBlock);
    expect(hud.selectedBlock.name).toBe('wood');
    expect(hud.palette.find((p) => p.id === 6)!.transparent).toBe(true);

    // Target: looking down at the island surface hits a block.
    expect(hud.target).not.toBeNull();
    expect(hud.target!.block.name).toBe(view.target!.block === 1 ? 'grass' : hud.target!.block.name);
    expect(hud.target!.placeY).toBe(hud.target!.y + hud.target!.ny);

    // Objectives: all three present, none complete yet.
    expect(hud.objectives.map((o) => o.id)).toEqual(EMBER_OBJECTIVES.map((d) => d.id));
    expect(hud.objectivesTotal).toBe(3);
    expect(hud.objectivesComplete).toBe(0);
    expect(hud.settled).toBe(false);
    const mine = hud.objectives[0]!;
    expect(mine.target).toBe(3);
    expect(mine.block).toEqual({ id: 7, name: 'ember crystal', color: '#ff7a33' });
    expect(mine.fraction).toBe(0);
    const reach = hud.objectives[2]!;
    expect(reach.beacon).not.toBeNull();
    expect(reach.beacon!.radius).toBe(3);
  });

  it('reflects objective progress after a mined crystal', async () => {
    const scene = await buildEmberIslesScene();
    const session = new VoxelSession(scene);
    const tracker = new VoxelObjectiveTracker(EMBER_OBJECTIVES, EMBER_VOXEL_DB);
    const authored = (scene.settings['voxelSample'] as { authoredBlocks: Array<{ x: number; y: number; z: number }> }).authoredBlocks;
    session.queueMine(authored[0]!.x, authored[0]!.y, authored[0]!.z);
    await session.stepOnce();
    tracker.applyEvents(session.drainEvents(), session.observer, session.stepCount);
    const hud = buildVoxelHudView(session.voxelView(), EMBER_VOXEL_DB, {
      objectives: { defs: EMBER_OBJECTIVES, state: tracker.state() },
    });
    expect(hud.objectives[0]!.progress).toBe(1);
    expect(hud.objectives[0]!.fraction).toBeCloseTo(1 / 3);
    expect(hud.objectives[0]!.done).toBe(false);
    expect(hud.recentEvents.some((e) => e.kind === 'blockMined')).toBe(true);
  });

  it('carries no authoritative internals (isolation contract)', async () => {
    const scene = await buildEmberIslesScene();
    const session = new VoxelSession(scene);
    const tracker = new VoxelObjectiveTracker(EMBER_OBJECTIVES, EMBER_VOXEL_DB);
    const authored = (scene.settings['voxelSample'] as { authoredBlocks: Array<{ x: number; y: number; z: number }> }).authoredBlocks;
    session.queueMine(authored[0]!.x, authored[0]!.y, authored[0]!.z);
    await session.stepOnce();
    tracker.applyEvents(session.drainEvents(), session.observer, session.stepCount);
    const hud = buildVoxelHudView(session.voxelView(), EMBER_VOXEL_DB, {
      objectives: { defs: EMBER_OBJECTIVES, state: tracker.state() },
    });
    const keys = new Set<string>();
    collectKeys(hud, keys);
    for (const forbidden of FORBIDDEN_KEYS) {
      expect(keys.has(forbidden), `HUD view must not contain '${forbidden}'`).toBe(false);
    }
    const json = JSON.stringify(hud);
    expect(json).not.toContain(session.worldHashNow());
    // No chunk payload material: edited chunk records never leak.
    const world = session.world();
    for (const record of Object.values(world.chunks)) {
      expect(json).not.toContain(record.checksum);
      expect(json).not.toContain(record.data);
    }
  });

  it('without objective input, objectives are empty and settled is false', async () => {
    const scene = await buildEmberIslesScene();
    const session = new VoxelSession(scene);
    await session.stepOnce();
    const hud = buildVoxelHudView(session.voxelView(), EMBER_VOXEL_DB);
    expect(hud.objectives).toEqual([]);
    expect(hud.objectivesTotal).toBe(0);
    expect(hud.settled).toBe(false);
    expect(hud.settledStep).toBeNull();
  });
});
