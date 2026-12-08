// G6 voxel autoBot + dual-sample tests (U3): both samples
// clear through the real VoxelSession (objectives settled,
// zero failures), determinism (double run: identical steps +
// worldHash), honest failure on an unfindable target, sample
// validation, and the zero-shared-id contract between the
// datasets.
import { describe, expect, it } from 'vitest';
import { validateSceneData } from '@aether/engine-core';
import { VoxelSession, buildVoxelAtlas, isVoxelScene } from '@aether/runtime';
import { validateVoxelObjectives } from '../src/objectives.js';
import { runVoxelObjectiveBot, VOXEL_BOT_ERR } from '../src/bot.js';
import {
  EMBER_OBJECTIVES, EMBER_VOXEL_DB, FROST_OBJECTIVES, FROST_VOXEL_DB,
  buildEmberIslesScene, buildFrostHollowScene,
} from '../../../tools/build-g6-sample.mts';

describe('voxel dual samples (U3)', () => {
  it('both scenes validate, carry valid objectives and the recorded atlas hash', async () => {
    for (const [build, db, defs] of [
      [buildEmberIslesScene, EMBER_VOXEL_DB, EMBER_OBJECTIVES],
      [buildFrostHollowScene, FROST_VOXEL_DB, FROST_OBJECTIVES],
    ] as const) {
      const scene = await build();
      validateSceneData(structuredClone(scene));
      expect(isVoxelScene(scene)).toBe(true);
      expect(validateVoxelObjectives(defs, db)).toEqual([]);
      const sample = scene.settings['voxelSample'] as {
        objectives: unknown; atlasHash: string;
        beacon: { entityId: string }; authoredBlocks: Array<{ x: number; y: number; z: number; block: number }>;
      };
      expect(sample.objectives).toEqual(defs);
      expect(sample.atlasHash).toBe(buildVoxelAtlas(db).hash);
      expect(scene.entities[sample.beacon.entityId]).toBeDefined();
      expect(scene.settings['autoBot']).toBe('voxel');
      // Authored ore outcrops are in the authoritative world.
      const session = new VoxelSession(scene);
      for (const cell of sample.authoredBlocks) {
        expect(session.blockAt(cell.x, cell.y, cell.z)).toBe(cell.block);
      }
    }
  });

  it('zero shared ids between the datasets (blocks, entities, objectives)', async () => {
    const ember = await buildEmberIslesScene();
    const frost = await buildFrostHollowScene();
    const emberBlockIds = new Set(EMBER_VOXEL_DB.blocks.filter((b) => b.id !== 0).map((b) => b.id));
    const frostBlockIds = new Set(FROST_VOXEL_DB.blocks.filter((b) => b.id !== 0).map((b) => b.id));
    expect([...emberBlockIds].filter((id) => frostBlockIds.has(id))).toEqual([]);
    const emberBlockNames = new Set(EMBER_VOXEL_DB.blocks.filter((b) => b.id !== 0).map((b) => b.name));
    const frostBlockNames = new Set(FROST_VOXEL_DB.blocks.filter((b) => b.id !== 0).map((b) => b.name));
    expect([...emberBlockNames].filter((n) => frostBlockNames.has(n))).toEqual([]);
    const emberEntities = new Set(Object.keys(ember.entities));
    const frostEntities = new Set(Object.keys(frost.entities));
    expect([...emberEntities].filter((id) => frostEntities.has(id))).toEqual([]);
    const emberObjectives = new Set(EMBER_OBJECTIVES.map((d) => d.id));
    const frostObjectives = new Set(FROST_OBJECTIVES.map((d) => d.id));
    expect([...emberObjectives].filter((id) => frostObjectives.has(id))).toEqual([]);
    // Different generator parameters prove the framework is data-driven.
    expect(FROST_VOXEL_DB.seed).not.toBe(EMBER_VOXEL_DB.seed);
    expect(FROST_VOXEL_DB.amplitude).toBeGreaterThan(EMBER_VOXEL_DB.amplitude);
    expect(FROST_VOXEL_DB.seaLevel).toBeLessThan(EMBER_VOXEL_DB.seaLevel);
  });

  it('Ember Isles clears: mine 3 crystals, place 5, reach beacon', async () => {
    const scene = await buildEmberIslesScene();
    const session = new VoxelSession(scene);
    const result = await runVoxelObjectiveBot(session, EMBER_OBJECTIVES);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.mined).toBe(3);
    expect(result.placed).toBe(5);
    expect(result.objectives.settled).toBe(true);
    for (const def of EMBER_OBJECTIVES) {
      expect(result.objectives.progress[def.id]!.completedStep).not.toBeNull();
    }
    expect(result.worldHash).toBe(session.worldHashNow());
  }, 60_000);

  it('Frost Hollow clears: mine 3 quartz, pine bridge, reach beacon', async () => {
    const scene = await buildFrostHollowScene();
    const session = new VoxelSession(scene);
    const result = await runVoxelObjectiveBot(session, FROST_OBJECTIVES);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.mined).toBe(3);
    expect(result.placed).toBe(3);
    expect(result.objectives.settled).toBe(true);
    // The bridge blocks are pine (104), counted by the ledger.
    const placedBlocks = Object.values(result.objectives.countedEdits)
      .filter((e) => e.kind === 'place').map((e) => e.block);
    expect(placedBlocks).toEqual([104, 104, 104]);
  }, 60_000);

  it('is deterministic: double run yields identical steps and worldHash', async () => {
    const runs = [];
    for (let i = 0; i < 2; i++) {
      const scene = await buildEmberIslesScene();
      const session = new VoxelSession(scene);
      runs.push(await runVoxelObjectiveBot(session, EMBER_OBJECTIVES));
    }
    expect(runs[1]!.steps).toBe(runs[0]!.steps);
    expect(runs[1]!.worldHash).toBe(runs[0]!.worldHash);
    expect(runs[1]!.objectives).toEqual(runs[0]!.objectives);
  }, 60_000);

  it('fails honestly when a mine target cannot be found', async () => {
    const scene = await buildEmberIslesScene();
    const session = new VoxelSession(scene);
    // Glass (6) is in the palette but never generated or authored.
    const result = await runVoxelObjectiveBot(session, [
      { id: 'mine-glass', kind: 'mine', block: 6, count: 1, label: 'Mine glass' },
    ], { searchRadius: 8 });
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.code).toBe(VOXEL_BOT_ERR.TARGET_NOT_FOUND);
    expect(result.failures[0]!.objectiveId).toBe('mine-glass');
  }, 60_000);
});
