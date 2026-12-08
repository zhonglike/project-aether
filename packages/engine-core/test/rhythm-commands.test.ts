// G10 rhythm M0 command tests (U2): registration + capability
// gates, setDatabase/upsert/delete lifecycle with active-play
// guards, startPlay/sessionStep/abandonPlay through the
// pipeline with named zero-change rejections, undo/redo + WAL
// replay, and forged scene-load rejection. Style mirrors
// voxel-commands.test.ts.
import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, CommandRegistry, MemoryPersistence, builtinRegistry, emptyScene,
  validateSceneData, serializeScene, stateHash,
  rhythmWorldOfScene, validateRhythmWorld, rhythmPlayHash, RHY_ERR,
  type SceneData, type CommandEnvelope, type RhythmDatabase, type RhythmChart,
} from '../src/index.js';

const CHART: RhythmChart = {
  id: 'cmd-chart', title: 'Cmd Chart', lanes: 4,
  timing: [{ beatMilli: 0, bpmMilli: 120000 }], stops: [],
  notes: [
    { id: 'n1', lane: 0, beatMilli: 1000, kind: 'tap' },
    { id: 'n2', lane: 1, beatMilli: 2000, kind: 'tap' },
    { id: 'n3', lane: 2, beatMilli: 3000, kind: 'hold', endBeatMilli: 5000 },
    { id: 'n4', lane: 3, beatMilli: 6000, kind: 'tap' },
  ],
  lengthBeatMilli: 8000, difficulty: 'normal', musicKind: 'procedural-synth', musicSeed: 7,
};
const DB: RhythmDatabase = {
  charts: [CHART],
  rules: {
    perfectUs: 50000, greatUs: 100000, goodUs: 150000,
    scores: { perfect: 300, great: 200, good: 100 },
    health: { start: 100, max: 100, missPenalty: 8, perfectGain: 2, greatGain: 1, goodGain: 0 },
  },
};

function makeExecutor(
  scene: SceneData,
  grants: Record<string, string[]> = { owner: ['scene.edit', 'scene.admin'], player: ['scene.edit'], viewer: [] },
): CommandExecutor {
  return new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(),
    persistence: new MemoryPersistence(scene), initialGrants: grants,
  });
}

let cmdSeq = 0;
async function submit(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'owner') {
  const env: CommandEnvelope = {
    commandId: `rhy-test-${++cmdSeq}`, actor,
    baseRevision: ex.currentRevision, type, params,
  };
  return ex.submit(env);
}

function worldOf(ex: CommandExecutor) {
  const w = rhythmWorldOfScene(ex.getState());
  if (!w) throw new Error('no rhythm world in executor state');
  return w;
}

async function seededExecutor(): Promise<CommandExecutor> {
  const ex = makeExecutor(emptyScene('rhy-cmd', 'Rhy Cmd'));
  expect((await submit(ex, 'rhythm.setDatabase', { database: DB })).status).toBe('committed');
  return ex;
}

describe('rhythm.* M0 commands (U2)', () => {
  it('registers every rhythm.* command type with scene.edit capability', () => {
    const registry = new CommandRegistry();
    for (const t of ['rhythm.setDatabase', 'rhythm.upsertChart', 'rhythm.deleteChart', 'rhythm.startPlay', 'rhythm.sessionStep', 'rhythm.abandonPlay']) {
      expect(registry.types()).toContain(t);
      expect(registry.get(t)?.capability).toBe('scene.edit');
    }
  });

  it('permission gate: viewer without scene.edit is refused', async () => {
    const ex = makeExecutor(emptyScene('rhy-perm', 'Rhy Perm'));
    const r = await submit(ex, 'rhythm.setDatabase', { database: DB }, 'viewer');
    expect(r.status).toBe('rejected');
    expect(rhythmWorldOfScene(ex.getState())).toBeNull();
  });

  it('full play through the pipeline settles exactly once', async () => {
    const ex = await seededExecutor();
    expect((await submit(ex, 'rhythm.startPlay', { chartId: 'cmd-chart', calibrationUs: 0 })).status).toBe('committed');
    const inputs = [
      { tUs: 500000, lane: 0, kind: 'down' }, { tUs: 1000000, lane: 1, kind: 'down' },
      { tUs: 1500000, lane: 2, kind: 'down' }, { tUs: 3000000, lane: 3, kind: 'down' },
    ];
    expect((await submit(ex, 'rhythm.sessionStep', { step: 1, horizonUs: 4150000, inputs })).status).toBe('committed');
    const world = worldOf(ex);
    expect(world.play?.status).toBe('cleared');
    expect(world.play?.settlement?.grade).toBe('S');
    expect(world.settlements.length).toBe(1);
    const again = await submit(ex, 'rhythm.sessionStep', { step: 2, horizonUs: 4200000, inputs: [] });
    expect(again.status).toBe('rejected');
    expect(worldOf(ex).settlements.length).toBe(1);
  });

  it('named zero-change rejections leave the state hash untouched', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rhythm.startPlay', { chartId: 'cmd-chart' });
    const before = stateHash(ex.getState());
    const stale = await submit(ex, 'rhythm.sessionStep', { step: 0, horizonUs: 100, inputs: [] });
    expect(stale.status).toBe('rejected');
    expect(JSON.stringify(stale)).toContain(RHY_ERR.STALE_STEP);
    const badChart = await submit(ex, 'rhythm.startPlay', { chartId: 'nope' });
    expect(badChart.status).toBe('rejected');
    expect(stateHash(ex.getState())).toBe(before);
  });

  it('active-play guards: database replace and chart edit refused', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rhythm.startPlay', { chartId: 'cmd-chart' });
    expect((await submit(ex, 'rhythm.setDatabase', { database: DB })).status).toBe('rejected');
    expect((await submit(ex, 'rhythm.upsertChart', { chart: { ...CHART, title: 'X' } })).status).toBe('rejected');
    expect((await submit(ex, 'rhythm.deleteChart', { chartId: 'cmd-chart' })).status).toBe('rejected');
    expect((await submit(ex, 'rhythm.abandonPlay', {})).status).toBe('committed');
    expect((await submit(ex, 'rhythm.upsertChart', { chart: { ...CHART, title: 'X' } })).status).toBe('committed');
    expect(worldOf(ex).database?.charts[0]?.title).toBe('X');
  });

  it('undo/redo restores play state verbatim', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rhythm.startPlay', { chartId: 'cmd-chart' });
    await submit(ex, 'rhythm.sessionStep', { step: 1, horizonUs: 1000000, inputs: [{ tUs: 500000, lane: 0, kind: 'down' }] });
    const hashAfterStep = rhythmPlayHash(worldOf(ex).play!);
    expect((await ex.undo('owner')).status).toBe('committed');
    expect(worldOf(ex).play?.inputs.length).toBe(0);
    expect((await ex.redo('owner')).status).toBe('committed');
    expect(rhythmPlayHash(worldOf(ex).play!)).toBe(hashAfterStep);
  });

  it('forged rhythm state is refused on scene load', async () => {
    const ex = await seededExecutor();
    await submit(ex, 'rhythm.startPlay', { chartId: 'cmd-chart' });
    await submit(ex, 'rhythm.sessionStep', { step: 1, horizonUs: 4150000, inputs: [{ tUs: 500000, lane: 0, kind: 'down' }] });
    const scene = serializeScene(ex.getState());
    const forged = JSON.parse(scene) as Record<string, unknown>;
    const settings = forged['settings'] as Record<string, unknown>;
    const world = settings['rhythm'] as Record<string, unknown>;
    (world['play'] as Record<string, unknown>)['score'] = 424242;
    expect(() => validateSceneData(forged)).toThrow(/RHY_STATE_FORGED/);
    // Clean scene validates.
    expect(validateRhythmWorld(worldOf(ex))).toEqual([]);
    expect(() => validateSceneData(JSON.parse(scene))).not.toThrow();
  });
});
