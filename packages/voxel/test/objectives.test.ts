// G6 voxel objective tests (U3): definition validation,
// exactly-once counting (editId ledger dedup), completion
// latching, settlement firing exactly once, and forged-state
// refusal on restore.
import { describe, expect, it } from 'vitest';
import type { VoxelWorldDatabase } from '@aether/engine-core';
import {
  VoxelObjectiveTracker, validateVoxelObjectives, validateVoxelObjectiveState,
  VOXEL_OBJECTIVE_ERR,
  type VoxelObjectiveDef, type VoxelObjectiveEventLike,
} from '../src/objectives.js';

const DB: VoxelWorldDatabase = {
  seed: 7, generatorVersion: 1, baseHeight: 10, amplitude: 0, seaLevel: 5, biomeScale: 8,
  blocks: [
    { id: 0, name: 'air', solid: false, transparent: true, color: '#000000' },
    { id: 1, name: 'grass', solid: true, color: '#5fae3f' },
    { id: 3, name: 'stone', solid: true, color: '#7d7d7d' },
    { id: 7, name: 'ore', solid: true, color: '#c9a227' },
    { id: 8, name: 'wood', solid: true, color: '#7a4a21' },
  ],
};

const DEFS: VoxelObjectiveDef[] = [
  { id: 'mine-ore', kind: 'mine', block: 7, count: 2, label: 'Mine 2 ore' },
  { id: 'place-any', kind: 'place', count: 2, label: 'Place 2 blocks' },
  { id: 'place-wood', kind: 'place', block: 8, count: 1, label: 'Place 1 wood' },
  { id: 'reach-beacon', kind: 'reach', x: 10, y: 11, z: 10, radius: 2, label: 'Reach beacon' },
];

const FAR = { x: 0.5, y: 11, z: 0.5 };
const NEAR = { x: 10.5, y: 11.5, z: 10.5 };

function mined(editId: string, block: number, step: number): VoxelObjectiveEventLike {
  return { step, kind: 'blockMined', editId, block, x: 1, y: 5, z: 1 };
}
function placed(editId: string, block: number, step: number): VoxelObjectiveEventLike {
  return { step, kind: 'blockPlaced', editId, block, x: 2, y: 11, z: 2 };
}

describe('voxel objective definitions (U3)', () => {
  it('accepts the synthetic definitions', () => {
    expect(validateVoxelObjectives(DEFS, DB)).toEqual([]);
  });

  it('refuses malformed definitions by name', () => {
    const cases: Array<[unknown, string]> = [
      ['nope', VOXEL_OBJECTIVE_ERR.NOT_ARRAY],
      [[{ id: 'a', kind: 'mine', block: 7, count: 1, label: 'x' }, { id: 'a', kind: 'mine', block: 7, count: 1, label: 'y' }], VOXEL_OBJECTIVE_ERR.DUPLICATE_ID],
      [[{ id: 'a', kind: 'mine', block: 99, count: 1, label: 'x' }], VOXEL_OBJECTIVE_ERR.UNKNOWN_BLOCK],
      [[{ id: 'a', kind: 'mine', block: 0, count: 1, label: 'x' }], VOXEL_OBJECTIVE_ERR.UNKNOWN_BLOCK],
      [[{ id: 'a', kind: 'mine', count: 1, label: 'x' }], VOXEL_OBJECTIVE_ERR.INVALID],
      [[{ id: 'a', kind: 'place', count: 0, label: 'x' }], VOXEL_OBJECTIVE_ERR.INVALID],
      [[{ id: 'a', kind: 'reach', x: 1, y: 2, z: 3, radius: 0, label: 'x' }], VOXEL_OBJECTIVE_ERR.INVALID],
      [[{ id: 'a', kind: 'reach', x: 1.5, y: 2, z: 3, radius: 2, label: 'x' }], VOXEL_OBJECTIVE_ERR.INVALID],
      [[{ id: 'a', kind: 'dance', label: 'x' }], VOXEL_OBJECTIVE_ERR.INVALID],
    ];
    for (const [defs, code] of cases) {
      const problems = validateVoxelObjectives(defs, DB);
      expect(problems.length, JSON.stringify(defs)).toBeGreaterThan(0);
      expect(problems[0]).toContain(code);
    }
    expect(() => new VoxelObjectiveTracker([{ id: 'a', kind: 'mine', block: 99, count: 1, label: 'x' }], DB))
      .toThrow(VOXEL_OBJECTIVE_ERR.UNKNOWN_BLOCK);
  });
});

describe('voxel objective tracker (U3)', () => {
  it('counts only matching blocks and latches completion', () => {
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    let r = tracker.applyEvents([mined('vox-1', 3, 1)], FAR, 1); // stone: no count
    expect(tracker.progressOf('mine-ore').progress).toBe(0);
    expect(r.newlyCompleted).toEqual([]);
    r = tracker.applyEvents([mined('vox-2', 7, 2)], FAR, 2);
    expect(tracker.progressOf('mine-ore').progress).toBe(1);
    expect(r.newlyCompleted).toEqual([]);
    r = tracker.applyEvents([mined('vox-3', 7, 3)], FAR, 3);
    expect(tracker.progressOf('mine-ore')).toEqual({ progress: 2, completedStep: 3 });
    expect(r.newlyCompleted).toEqual(['mine-ore']);
    // Further ore mines do not move the latched completion.
    r = tracker.applyEvents([mined('vox-4', 7, 4)], FAR, 4);
    expect(tracker.progressOf('mine-ore')).toEqual({ progress: 2, completedStep: 3 });
    expect(r.newlyCompleted).toEqual([]);
  });

  it('counts each editId exactly once across re-fed event batches', () => {
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    const batch = [mined('vox-1', 7, 1), placed('vox-2', 8, 1)];
    tracker.applyEvents(batch, FAR, 1);
    const before = tracker.state();
    const r = tracker.applyEvents(batch, FAR, 1); // double drain / replay
    expect(r.newlyCompleted).toEqual([]);
    expect(r.settledNow).toBe(false);
    expect(tracker.state()).toEqual(before);
    expect(tracker.progressOf('mine-ore').progress).toBe(1);
    expect(tracker.progressOf('place-any').progress).toBe(1);
    expect(tracker.progressOf('place-wood').progress).toBe(1);
  });

  it('place objectives: any-block counts all, block-specific counts only its block', () => {
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    tracker.applyEvents([placed('vox-1', 3, 1)], FAR, 1); // stone
    expect(tracker.progressOf('place-any').progress).toBe(1);
    expect(tracker.progressOf('place-wood').progress).toBe(0);
    const r = tracker.applyEvents([placed('vox-2', 8, 2)], FAR, 2); // wood
    expect(tracker.progressOf('place-any')).toEqual({ progress: 2, completedStep: 2 });
    expect(tracker.progressOf('place-wood')).toEqual({ progress: 1, completedStep: 2 });
    expect(r.newlyCompleted).toEqual(['place-any', 'place-wood']);
  });

  it('reach latches inside the radius and stays latched outside', () => {
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    let r = tracker.applyEvents([], FAR, 1);
    expect(tracker.progressOf('reach-beacon').progress).toBe(0);
    r = tracker.applyEvents([], { x: 12.5, y: 11.5, z: 10.5 }, 2); // distance 2.0 == radius
    expect(tracker.progressOf('reach-beacon')).toEqual({ progress: 1, completedStep: 2 });
    expect(r.newlyCompleted).toEqual(['reach-beacon']);
    r = tracker.applyEvents([], FAR, 3);
    expect(tracker.progressOf('reach-beacon')).toEqual({ progress: 1, completedStep: 2 });
    expect(r.newlyCompleted).toEqual([]);
  });

  it('settlement fires exactly once when the last objective completes', () => {
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    tracker.applyEvents([mined('vox-1', 7, 1), mined('vox-2', 7, 1), placed('vox-3', 8, 1), placed('vox-4', 3, 1)], FAR, 1);
    expect(tracker.settled).toBe(false);
    const r = tracker.applyEvents([], NEAR, 5);
    expect(r.settledNow).toBe(true);
    expect(tracker.settled).toBe(true);
    expect(tracker.settledStep).toBe(5);
    // Re-feeding everything settles nothing again.
    const r2 = tracker.applyEvents([mined('vox-1', 7, 1), mined('vox-5', 7, 6)], NEAR, 6);
    expect(r2.settledNow).toBe(false);
    expect(r2.newlyCompleted).toEqual([]);
    expect(tracker.settledStep).toBe(5);
    expect(validateVoxelObjectiveState(tracker.state(), DEFS, 6)).toEqual([]);
  });

  it('restore installs a valid state and refuses forged progress', () => {
    const tracker = new VoxelObjectiveTracker(DEFS, DB);
    tracker.applyEvents([mined('vox-1', 7, 1)], FAR, 1);
    const saved = tracker.state();

    const restored = new VoxelObjectiveTracker(DEFS, DB);
    expect(restored.restoreState(saved, 1)).toBeNull();
    expect(restored.progressOf('mine-ore').progress).toBe(1);
    // The ledger survives restore: the same edit never recounts.
    restored.applyEvents([mined('vox-1', 7, 1)], FAR, 2);
    expect(restored.progressOf('mine-ore').progress).toBe(1);

    const forged = structuredClone(saved);
    forged.progress['mine-ore'] = { progress: 2, completedStep: 1 };
    const refusal = restored.restoreState(forged, 1);
    expect(refusal).toContain(VOXEL_OBJECTIVE_ERR.STATE_FORGED);
    expect(restored.progressOf('mine-ore').progress).toBe(1); // untouched

    const forgedSettled = structuredClone(saved);
    forgedSettled.settled = true;
    forgedSettled.settledStep = 1;
    expect(restored.restoreState(forgedSettled, 1)).toContain(VOXEL_OBJECTIVE_ERR.STATE_FORGED);

    const futureStep = structuredClone(saved);
    futureStep.countedEdits['vox-9'] = { kind: 'mine', block: 7, step: 99 };
    expect(restored.restoreState(futureStep, 1)).toContain(VOXEL_OBJECTIVE_ERR.STATE_INVALID);
  });
});
