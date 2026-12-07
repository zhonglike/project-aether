// G5 racing U3 integration tests: @aether/racing AI drivers wired
// into GameRuntime complete both sample games under
// settings.autoBot='racing' (Harbor Loop 3 laps, Dune Sprint
// reuse dataset 2 laps), and the racing save slice round-trips
// through GameRuntime save/load with raceHash preserved and the
// race continuable to a legal settlement. Corrupt slices are
// refused on the synchronous error path with live state untouched.
import { describe, expect, it } from 'vitest';
import { validateRaceState } from '@aether/engine-core';
import { GameRuntime, MemorySaveStorage, type InputFrame } from '../src/index.js';
import { buildHarborScene, buildDuneScene, HARBOR_DB, DUNE_DB } from '../../../tools/build-g5-sample.mts';

const EMPTY: InputFrame = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };

async function driveRuntime(runtime: GameRuntime, maxSteps: number): Promise<number> {
  let steps = 0;
  while (!runtime.racing!.isSettled && steps < maxSteps) {
    runtime.step(1 / 60, EMPTY);
    await runtime.racingPump();
    steps++;
  }
  return steps;
}

describe('G5 racing U3 (AI + samples + save slice)', () => {
  it('Harbor Loop: autoBot AI field completes 3 laps with legal settlement', async () => {
    const runtime = new GameRuntime();
    await runtime.load(await buildHarborScene());
    expect(runtime.racingState()).not.toBeNull();
    const view0 = runtime.racingView()!;
    expect(view0.totalRacers).toBe(4);
    expect(view0.lapsRequired).toBe(3);
    expect(view0.standings).toHaveLength(4);

    const steps = await driveRuntime(runtime, 16000);
    expect(runtime.racing!.isSettled).toBe(true);
    const race = runtime.racingState()!.race!;
    expect(race.phase).toBe('finished');
    expect(race.results).toHaveLength(4);
    expect(race.results!.map((r) => r.position)).toEqual([1, 2, 3, 4]);
    for (const r of race.racers) {
      expect(r.finished).toBe(true);
      expect(r.lapTimesSteps).toHaveLength(3);
      expect(r.lapTimesSteps.every((t) => t > 0)).toBe(true);
    }
    expect(validateRaceState(race, HARBOR_DB)).toEqual([]);
    expect(runtime.racing!.rejections).toEqual([]);
    const view = runtime.racingView()!;
    expect(view.results).toHaveLength(4);
    expect(view.position).toBeGreaterThanOrEqual(1);
    expect(view.position).toBeLessThanOrEqual(4);
    console.log(`Harbor Loop settled in ${steps} runtime steps; winner ${race.results![0]!.racerId} totalSteps=${race.results![0]!.totalSteps} laps=${race.results![0]!.lapTimesSteps.join('/')}`);
  }, 180_000);

  it('Dune Sprint (reuse dataset): autoBot AI field completes 2 laps', async () => {
    const runtime = new GameRuntime();
    await runtime.load(await buildDuneScene());
    expect(runtime.racingView()!.totalRacers).toBe(3);
    expect(runtime.racingView()!.lapsRequired).toBe(2);
    const steps = await driveRuntime(runtime, 16000);
    expect(runtime.racing!.isSettled).toBe(true);
    const race = runtime.racingState()!.race!;
    expect(race.results).toHaveLength(3);
    for (const r of race.racers) {
      expect(r.finished).toBe(true);
      expect(r.lapTimesSteps).toHaveLength(2);
    }
    expect(validateRaceState(race, DUNE_DB)).toEqual([]);
    expect(runtime.racing!.rejections).toEqual([]);
    console.log(`Dune Sprint settled in ${steps} runtime steps; winner ${race.results![0]!.racerId} totalSteps=${race.results![0]!.totalSteps} laps=${race.results![0]!.lapTimesSteps.join('/')}`);
  }, 180_000);

  it('save slice: save -> load preserves raceHash and the race continues to settlement', async () => {
    const scene = await buildHarborScene();
    const runtime = new GameRuntime();
    await runtime.load(scene);
    // Drive into lap 2 territory, then save mid-race.
    let steps = 0;
    while (steps < 4000 && !(runtime.racingState()!.race!.racers.some((r) => r.lap >= 2))) {
      runtime.step(1 / 60, EMPTY);
      await runtime.racingPump();
      steps++;
    }
    expect(runtime.racingState()!.race!.racers.some((r) => r.lap >= 2)).toBe(true);
    const storage = new MemorySaveStorage();
    const saved = runtime.save(storage);
    expect(saved.racing).toBeDefined();
    expect(saved.racing!.inputsLog.length).toBeGreaterThan(0);
    const hashAtSave = runtime.racing!.raceHashNow();
    const mirrorAtSave = runtime.racing!.mirrorStep;

    const runtime2 = new GameRuntime();
    await runtime2.load(structuredClone(scene));
    runtime2.loadSave(storage);
    await runtime2.racingPump();
    expect(runtime2.racing!.raceHashNow()).toBe(hashAtSave);
    expect(runtime2.racing!.mirrorStep).toBe(mirrorAtSave);
    expect(runtime2.racing!.inputsLog.length).toBe(saved.racing!.inputsLog.length);

    const contSteps = await driveRuntime(runtime2, 16000);
    expect(runtime2.racing!.isSettled).toBe(true);
    const race = runtime2.racingState()!.race!;
    expect(validateRaceState(race, HARBOR_DB)).toEqual([]);
    for (const r of race.racers) expect(r.finished).toBe(true);
    console.log(`Save/load: hash preserved at mirrorStep ${mirrorAtSave}; continued ${contSteps} steps to settlement`);
  }, 240_000);

  it('corrupt racing slice is refused synchronously with live state untouched', async () => {
    const scene = await buildHarborScene();
    const runtime = new GameRuntime();
    await runtime.load(scene);
    for (let i = 0; i < 300; i++) {
      runtime.step(1 / 60, EMPTY);
      await runtime.racingPump();
    }
    const storage = new MemorySaveStorage();
    runtime.save(storage);
    const hashBefore = runtime.racing!.raceHashNow();
    const json = storage.read('slot1')!;
    const data = JSON.parse(json) as { racing: { snapshot: { mirrorStep: number } } };
    data.racing.snapshot.mirrorStep += 1; // tamper: integrity hash now stale
    storage.write('slot1', JSON.stringify(data));
    expect(() => runtime.loadSave(storage)).toThrow(/racing save load refused: RACING_SAVE_INTEGRITY_MISMATCH/);
    expect(runtime.racing!.raceHashNow()).toBe(hashBefore);
    // Live race still drives after the refused load.
    for (let i = 0; i < 120; i++) {
      runtime.step(1 / 60, EMPTY);
      await runtime.racingPump();
    }
    expect(runtime.racing!.mirrorStep).toBeGreaterThan(0);
  }, 120_000);
});
