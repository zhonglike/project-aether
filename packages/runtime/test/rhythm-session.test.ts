// G10 rhythm session tests (U3): M0-backed play through the
// session clock, snapshot/restore continuation, replay
// equality, bot clear, and forged-snapshot refusal.
import { describe, expect, it } from 'vitest';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  rhythmPlayHash, type SceneData,
} from '@aether/engine-core';
import { rhythmSampleDatabase, botInputs } from '@aether/rhythm';
import { RhythmSession, runRhythmBot, RHYTHM_STEP_US } from '../src/rhythm-session.js';

async function rhythmScene(): Promise<SceneData> {
  const scene = emptyScene('rhy-session', 'Rhy Session');
  const ex = new CommandExecutor({
    initialScene: structuredClone(scene), registry: builtinRegistry(),
    persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit'] },
  });
  const r = await ex.submit({
    commandId: 'seed-1', actor: 'owner', baseRevision: ex.currentRevision,
    type: 'rhythm.setDatabase', params: { database: rhythmSampleDatabase() },
  });
  expect(r.status).toBe('committed');
  return ex.getState();
}

describe('RhythmSession (U3)', () => {
  it('bot clears ember-beat through M0 session steps', async () => {
    const session = new RhythmSession(await rhythmScene());
    const chart = session.database.charts[0]!;
    const result = await runRhythmBot(session, chart.id, botInputs(chart, { seed: 7, jitterUs: 20000 }));
    expect(result.cleared).toBe(true);
    expect(result.grade).toBe('S');
    expect(session.rejections).toEqual([]);
    expect(session.play()?.settlement?.judgementHash).toBe(result.judgementHash);
  }, 60000);

  it('snapshot/restore continues with identical future judgements', async () => {
    const scene = await rhythmScene();
    const chart = rhythmSampleDatabase().charts[1]!;
    const inputs = botInputs(chart, { seed: 11, jitterUs: 30000 });
    const a = new RhythmSession(scene);
    await a.startPlay(chart.id, 0);
    for (const inp of inputs) a.scheduleInput(inp);
    await a.advanceTo(6000000);
    const snap = a.snapshot();
    const b = new RhythmSession(scene);
    expect(b.restore(snap)).toBeNull();
    // Restore carries the scheduled-but-not-yet-due inputs in
    // the snapshot (pending), so b continues without re-feeding;
    // re-feeding would duplicate already-submitted inputs.
    const endUs = 40000000;
    await a.advanceTo(endUs);
    await b.advanceTo(endUs);
    expect(rhythmPlayHash(b.play()!)).toBe(rhythmPlayHash(a.play()!));
    expect(b.play()?.settlement?.settlementId).toBe(a.play()?.settlement?.settlementId);
    expect(b.rejections).toEqual([]);
  }, 60000);

  it('restore over a read-cached session serves the restored play, not the cache', async () => {
    // TD-051: world() reads are cached by executor revision; a
    // restore swaps in a fresh executor at revision 0, which must
    // not collide with a cache entry taken before any commit.
    const scene = await rhythmScene();
    const a = new RhythmSession(scene);
    await a.startPlay('ember-beat', 0);
    await a.advanceTo(2000000);
    const snap = a.snapshot();
    const b = new RhythmSession(scene);
    expect(b.play()).toBeNull(); // populate the read cache at revision 0
    expect(b.restore(snap)).toBeNull();
    expect(b.play()).not.toBeNull();
    expect(rhythmPlayHash(b.play()!)).toBe(rhythmPlayHash(a.play()!));
  }, 60000);

  it('replay reproduces the live play hash', async () => {
    const scene = await rhythmScene();
    const chart = rhythmSampleDatabase().charts[0]!;
    const inputs = botInputs(chart, { seed: 4, jitterUs: 80000 });
    const live = new RhythmSession(scene);
    const result = await runRhythmBot(live, chart.id, inputs, -30000);
    expect(result.cleared).toBe(true);
    const replayHash = await RhythmSession.replay(scene, chart.id, -30000, inputs);
    expect(replayHash).toBe(rhythmPlayHash(live.play()!));
  }, 60000);

  it('forged snapshot refused, live session untouched', async () => {
    const session = new RhythmSession(await rhythmScene());
    await session.startPlay('ember-beat', 0);
    await session.advanceTo(1000000);
    const snap = session.snapshot();
    const forged = structuredClone(snap);
    forged.world.play!.score = 123456;
    const before = rhythmPlayHash(session.play()!);
    const err = session.restore(forged);
    expect(err).toContain('RHY_SNAPSHOT_TAMPERED');
    expect(rhythmPlayHash(session.play()!)).toBe(before);
  });

  it('manual input path stamps logical time', async () => {
    const session = new RhythmSession(await rhythmScene());
    await session.startPlay('ember-beat', 0);
    await session.advanceTo(1000000);
    session.input(0, 'down');
    await session.tick();
    const play = session.play()!;
    expect(play.inputs.length).toBe(1);
    expect(play.inputs[0]!.tUs).toBe(1000000);
    expect(session.currentTimeUs).toBe(1000000 + RHYTHM_STEP_US);
  });

  it('constructor refuses scenes without a rhythm database', () => {
    expect(() => new RhythmSession(emptyScene('plain', 'Plain'))).toThrow(/RHY_NOT_INITIALIZED/);
  });
});

describe('GameRuntime rhythm manual input stamping (U5)', () => {
  it('wall-anchor stamping lands a strike inside the window at coarse frame steps', async () => {
    const { GameRuntime, EMPTY_INPUT } = await import('../src/index.js');
    const runtime = new GameRuntime();
    await runtime.load(await rhythmScene());
    const err = await runtime.rhythmStart('ember-beat', 0);
    expect(err).toBeNull();
    // Position the session 60ms before the first note, then
    // strike through the manual input path. Frame-quantized
    // stamping would err by up to a frame; the wall anchor
    // stamps on the song timeline (never before the session
    // clock), so the strike lands inside the window.
    const chart = runtime.rhythm!.database.charts[0]!;
    const firstNote = chart.notes[0]!;
    const { beatToUs } = await import('@aether/engine-core');
    const noteTUs = beatToUs(chart, firstNote.beatMilli);
    await runtime.rhythm!.advanceTo(noteTUs - 60000);
    runtime.rhythmInput(firstNote.lane, 'down');
    runtime.rhythmInput(firstNote.lane, 'up');
    await runtime.rhythm!.advanceTo(noteTUs + 200000);
    // Wall-anchored catch-up: after 300ms of wall time a
    // single small-frame step advances the song by ~300ms,
    // not by one frameDt (the song must not slow-motion
    // behind slow M0 submits).
    const beforeUs = runtime.rhythm!.currentTimeUs;
    await new Promise((r) => setTimeout(r, 300));
    runtime.step(0.016, EMPTY_INPUT);
    await runtime.rhythmPump();
    // 100ms floor: 6x the 16ms frameDt proves catch-up; the
    // exact figure is tick-quantized (5ms ticks) and VM-load
    // dependent (185ms observed), so no tighter bound is
    // asserted.
    expect(runtime.rhythm!.currentTimeUs - beforeUs).toBeGreaterThanOrEqual(100000);
    const play = runtime.rhythm!.play()!;
    expect(play.inputs.length).toBe(2);
    const j = play.judgements.find((x) => x.noteId === firstNote.id);
    expect(j).toBeDefined();
    expect(j!.grade).not.toBe('miss');
    expect(Math.abs(j!.deltaUs ?? 999999)).toBeLessThanOrEqual(150000);
    runtime.dispose();
  }, 60000);
});
