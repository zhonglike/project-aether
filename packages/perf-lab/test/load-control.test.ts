import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOAD_THRESHOLDS, FORMAL_METHODOLOGY, LoadMonitor,
  aggregateFormalRuns, captureEnvironment, classifyRun, compareReports,
  finalizeReport, median, methodologyHash, runFormalBenchmark, summarize,
  type BenchmarkRunRecord, type LoadWindow, type PerfReport,
} from '../src/index.js';

// M26-ACTION-01 evidence categories: pure classification/aggregation
// logic on synthetic windows (deterministic); REAL load sampling and
// REAL independent-process formal runs on reduced benchmark configs.

function fakeLoad(over: Partial<NonNullable<LoadWindow['summary']>> = {}, telemetry: LoadWindow['telemetry'] = 'available'): LoadWindow {
  return {
    telemetry,
    startedAt: '2026-12-04T00:00:00.000Z', endedAt: '2026-12-04T00:01:00.000Z',
    durationMs: 60_000, sampleIntervalMs: 250, cpuCount: 4,
    samples: [],
    summary: telemetry === 'available' ? {
      meanSystemBusyRatio: 0.4, meanOwnCpuRatio: 0.2, meanExternalCpuRatio: 0.2,
      maxExternalCpuRatio: 0.5, meanLoadAvgPerCore: 0.3, maxLoadAvgPerCore: 0.4,
      minFreeMemoryMiB: 2048, measuredAvailability: 0.9, minMeasuredAvailability: 0.85,
      measuredSpans: 6, ...over,
    } : null,
    parallelTaskState: telemetry === 'available' ? 'none-detected' : 'unknown',
  };
}

describe('ACTION-01-T01 classification branches', () => {
  it('clean completed run is VALID', () => {
    const c = classifyRun({ completed: true, expectedSamples: 2400, actualSamples: 2400, load: fakeLoad() });
    expect(c.classification).toBe('VALID');
  });
  it('starved measured window is CONTAMINATED with reason', () => {
    const c = classifyRun({ completed: true, load: fakeLoad({ measuredAvailability: 0.4, minMeasuredAvailability: 0.38 }) });
    expect(c.classification).toBe('CONTAMINATED');
    expect(c.reasons.some((r) => r.includes('availability'))).toBe(true);
  });
  it('worst-span starvation alone contaminates', () => {
    const c = classifyRun({ completed: true, load: fakeLoad({ measuredAvailability: 0.85, minMeasuredAvailability: 0.5 }) });
    expect(c.classification).toBe('CONTAMINATED');
    expect(c.reasons.some((r) => r.includes('worst measured-span'))).toBe(true);
  });
  it('heavy external share contaminates', () => {
    const c = classifyRun({ completed: true, load: fakeLoad({ meanExternalCpuRatio: 0.55 }) });
    expect(c.classification).toBe('CONTAMINATED');
    expect(c.reasons.some((r) => r.includes('external CPU'))).toBe(true);
  });
  it('low free memory contaminates', () => {
    const c = classifyRun({ completed: true, load: fakeLoad({ minFreeMemoryMiB: 64 }) });
    expect(c.classification).toBe('CONTAMINATED');
    expect(c.reasons.some((r) => r.includes('free memory'))).toBe(true);
  });
  it('error, timeout, incomplete samples, missing telemetry are INVALID', () => {
    expect(classifyRun({ completed: false, error: 'boom', load: fakeLoad() }).classification).toBe('INVALID');
    expect(classifyRun({ completed: false, timedOut: true, load: fakeLoad() }).classification).toBe('INVALID');
    expect(classifyRun({ completed: true, expectedSamples: 2400, actualSamples: 1200, load: fakeLoad() }).classification).toBe('INVALID');
    expect(classifyRun({ completed: true, load: fakeLoad({}, 'unavailable') }).classification).toBe('INVALID');
    expect(classifyRun({ completed: true, load: null }).classification).toBe('INVALID');
    expect(classifyRun({ completed: true, load: fakeLoad({ measuredAvailability: null, minMeasuredAvailability: null, measuredSpans: 0 }) }).classification).toBe('INVALID');
  });
  it('thresholds are overridable and methodology hash is stable', () => {
    const strict = { ...DEFAULT_LOAD_THRESHOLDS, minMeasuredAvailability: 0.95 };
    expect(classifyRun({ completed: true, load: fakeLoad(), thresholds: strict }).classification).toBe('CONTAMINATED');
    expect(methodologyHash()).toBe(methodologyHash(FORMAL_METHODOLOGY));
    expect(methodologyHash({ ...FORMAL_METHODOLOGY, measuredFrames: 1200 })).not.toBe(methodologyHash());
  });
});

async function makeReport(p95: number, classification: 'VALID' | 'CONTAMINATED' | 'INVALID' = 'VALID'): Promise<PerfReport> {
  const env = await captureEnvironment();
  const stats = summarize(Array.from({ length: 100 }, () => p95), { frameTimeMs: true });
  return finalizeReport({
    reportVersion: 1,
    environment: env,
    config: { warmupFrames: 120, measuredFrames: 2400, scaleTiers: ['scale-small'], presetsCompared: ['medium'] },
    scenes: [{
      sceneId: 'scale-small', sceneName: 'Scale Small', sceneHash: 'abc', entityCount: 50,
      terrainCells: 65, loadMs: 100, coldFrame: stats, warmFrame: stats,
      memoryDeltaMiB: 1, playerTravelMeters: 5,
      renderEstimate: { kind: 'estimate', drawCalls: 10, shadowDrawCalls: 0, triangles: 100, terrainTriangles: 10, shadowMapBytes: 0, framebufferBytes: 0, textureMemoryBytes: 0 } as never,
    }],
    scaling: [], presets: [], worldgen: null, previewFrames: null, terrainPatch: null, terrainScale: [], bottlenecks: [],
    methodology: FORMAL_METHODOLOGY, methodologyHash: methodologyHash(),
    load: fakeLoad(),
    classification: { classification, reasons: ['test'] },
  });
}

function record(runId: string, report: PerfReport | null, classification: BenchmarkRunRecord['classification']): BenchmarkRunRecord {
  return {
    runId, attempt: 1, pid: 1000, startedAt: '2026-12-04T00:00:00.000Z', endedAt: '2026-12-04T00:01:00.000Z',
    classification, load: fakeLoad(), report,
  };
}

describe('ACTION-01-T02 aggregation (contaminated never passes)', () => {
  it('3 VALID within tolerance pass; medians computed over VALID only', async () => {
    const records = [
      record('r1', await makeReport(1.0), { classification: 'VALID', reasons: [] }),
      record('r2', await makeReport(1.1), { classification: 'VALID', reasons: [] }),
      record('r3', await makeReport(0.9), { classification: 'VALID', reasons: [] }),
      record('r4', await makeReport(50), { classification: 'CONTAMINATED', reasons: ['starved'] }),
    ];
    const agg = aggregateFormalRuns(records, 3);
    expect(agg.validCount).toBe(3);
    expect(agg.contaminatedCount).toBe(1);
    expect(agg.formalPass).toBe(true);
    expect(agg.scenes[0]!.warmP95Median).toBe(1.0);
    expect(agg.scenes[0]!.warmP95Max).toBe(1.1); // contaminated 50 excluded
    expect(agg.pairwise).toHaveLength(3);
    expect(median([3, 1, 2])).toBe(2);
  });
  it('fewer than 3 VALID fails even with perfect numbers', async () => {
    const records = [
      record('r1', await makeReport(1.0), { classification: 'VALID', reasons: [] }),
      record('r2', await makeReport(1.0), { classification: 'VALID', reasons: [] }),
      record('r3', await makeReport(1.0, 'CONTAMINATED'), { classification: 'CONTAMINATED', reasons: ['starved'] }),
      record('r4', null, { classification: 'INVALID', reasons: ['timeout'] }),
    ];
    const agg = aggregateFormalRuns(records, 3);
    expect(agg.formalPass).toBe(false);
    expect(agg.failures.some((f) => f.includes('only 2 VALID'))).toBe(true);
  });
  it('compareReports refuses CONTAMINATED reports as formal evidence', async () => {
    const good = await makeReport(1.0);
    const dirty = await makeReport(1.0, 'CONTAMINATED');
    const cmp = compareReports(good, dirty);
    expect(cmp.ok).toBe(false);
    expect(cmp.failures.some((f) => f.includes('CONTAMINATED'))).toBe(true);
  });
});

describe('ACTION-01-T06 pause statistics + conditional p99 gate (canon v2)', () => {
  it('pauseStats detects host-pause frames above max(10xp50, 5ms)', async () => {
    const { pauseStats } = await import('../src/index.js');
    const samples = [...Array.from({ length: 990 }, () => 0.4), ...Array.from({ length: 10 }, () => 50)];
    const p = pauseStats(samples);
    expect(p.thresholdMs).toBe(5);
    expect(p.pauseFrames).toBe(10);
    expect(p.pauseMs).toBe(500);
    expect(p.pauseSharePct).toBeGreaterThan(50);
    const clean = pauseStats(Array.from({ length: 100 }, () => 0.4));
    expect(clean.pauseFrames).toBe(0);
    expect(clean.pauseSharePct).toBe(0);
  });
  it('p99 gated when pauses negligible; recorded-not-gated when pause-dominated', async () => {
    const { compareStats: cmp } = await import('../src/index.js');
    const a = summarize([...Array.from({ length: 980 }, () => 0.4), ...Array.from({ length: 20 }, () => 3)]);
    const b = summarize([...Array.from({ length: 980 }, () => 0.4), ...Array.from({ length: 20 }, () => 1.2)]);
    // p99 differs (3 vs 1.2): gated with no pause data -> fail
    expect(cmp(a, b).ok).toBe(false);
    // pause-dominated in both -> p99 recorded, p50/p95 still gated -> pass
    expect(cmp(a, b, { pauseSharePctA: 2, pauseSharePctB: 3 }).ok).toBe(true);
    // p95 shift still fails even when pause-dominated
    const c = summarize([...Array.from({ length: 900 }, () => 0.4), ...Array.from({ length: 100 }, () => 4)]);
    expect(cmp(a, c, { pauseSharePctA: 2, pauseSharePctB: 3 }).ok).toBe(false);
  });
  it('p99 floor 1.0ms: clean-run noise passes, 1.6x tail regression fails', async () => {
    const { compareStats: cmp } = await import('../src/index.js');
    const mk = (tail: number) => summarize([...Array.from({ length: 980 }, () => 0.85), ...Array.from({ length: 20 }, () => tail)]);
    // p99 1.55 vs 2.33 (observed clean-run spread): diff 0.78 < 1.0 floor
    expect(cmp(mk(1.55), mk(2.33)).ok).toBe(true);
    // p99 1.7 vs 3.4 (2x tail regression): diff 1.7 > floor, dev 50% -> fail
    expect(cmp(mk(1.7), mk(3.4)).ok).toBe(false);
  });
  it('pause frame fraction above budget contaminates; few pauses in a fast scene do not', () => {
    const c = classifyRun({ completed: true, load: fakeLoad(), measuredPauseFramePct: 0.65 });
    expect(c.classification).toBe('CONTAMINATED');
    expect(c.reasons.some((r) => r.includes('pause budget'))).toBe(true);
    // 2 pause frames in 4800 (0.04%) cannot move any gated percentile.
    expect(classifyRun({ completed: true, load: fakeLoad(), measuredPauseFramePct: 0.04 }).classification).toBe('VALID');
  });
});

describe('ACTION-01-T03 real load sampling', () => {
  it('synchronous sample points produce samples and availability', async () => {
    const mon = new LoadMonitor(50);
    await mon.start();
    mon.beginMeasuredSpan();
    const t0 = Date.now();
    let x = 0;
    while (Date.now() - t0 < 400) { x += Math.sqrt(x + 1); if (x % 1000 < 1) mon.sampleNow('measured'); }
    mon.endMeasuredSpan();
    const w = mon.stop();
    expect(w.telemetry).toBe('available');
    expect(w.samples.length).toBeGreaterThan(3);
    expect(w.summary!.measuredSpans).toBe(1);
    expect(w.summary!.measuredAvailability).not.toBeNull();
    expect(w.summary!.measuredAvailability!).toBeGreaterThan(0);
    expect(w.summary!.measuredAvailability!).toBeLessThanOrEqual(1);
    expect(w.samples.some((s) => s.phase === 'measured')).toBe(true);
  }, 30_000);
});

describe('ACTION-01-T04 formal runner (injected runner)', () => {
  it('stops at 3 VALID; retains contaminated attempts', async () => {
    let n = 0;
    const result = await runFormalBenchmark({
      requiredValidRuns: 3, maxAttempts: 5,
      runner: async (attempt) => {
        n++;
        if (attempt === 2) return record(`formal-run-${attempt}`, await makeReport(9, 'CONTAMINATED'), { classification: 'CONTAMINATED', reasons: ['starved'] });
        return record(`formal-run-${attempt}`, await makeReport(1.0), { classification: 'VALID', reasons: [] });
      },
    });
    expect(n).toBe(4); // attempt 2 contaminated, valid reached at attempt 4
    expect(result.records).toHaveLength(4);
    expect(result.aggregate.formalPass).toBe(true);
    expect(result.aggregate.contaminatedCount).toBe(1);
  });
});

const REDUCED = {
  warmupFrames: 20, measuredFrames: 120,
  scaleTierIds: ['scale-small'],
  includeWorldgen: false, includePreviewMetrics: false, includeTerrainMetrics: false,
  deadlineMs: 240_000,
};

describe('ACTION-01-T05 real independent-process formal runs', () => {
  it('spawns distinct child processes; every attempt retained with load+classification', async () => {
    const result = await runFormalBenchmark({ benchmark: REDUCED, requiredValidRuns: 3, maxAttempts: 3, runTimeoutMs: 300_000 });
    expect(result.records.length).toBeGreaterThanOrEqual(1);
    const pids = result.records.map((r) => r.pid);
    for (const r of result.records) {
      expect(r.pid).not.toBeNull();
      expect(r.pid).not.toBe(process.pid);
      expect(r.load?.telemetry).toBe('available');
      expect(r.load!.samples.length).toBeGreaterThan(0);
      expect(['VALID', 'CONTAMINATED', 'INVALID']).toContain(r.classification.classification);
      if (r.report) {
        expect(r.report.classification).toBeDefined();
        expect(r.report.methodologyHash).toBe(result.methodologyHash);
      }
    }
    expect(new Set(pids).size).toBe(pids.length); // independent processes
    // Aggregate bookkeeping is consistent with the retained records.
    const valid = result.records.filter((r) => r.classification.classification === 'VALID').length;
    expect(result.aggregate.validCount).toBe(valid);
    expect(result.aggregate.formalPass).toBe(valid >= 3 && result.aggregate.pairwise.every((p) => p.ok));
  }, 600_000);

  it('impossible thresholds: all runs CONTAMINATED, retained, formalPass false', async () => {
    const result = await runFormalBenchmark({
      benchmark: REDUCED, requiredValidRuns: 3, maxAttempts: 3, runTimeoutMs: 300_000,
      thresholds: { ...DEFAULT_LOAD_THRESHOLDS, minMeasuredAvailability: 1.01 },
    });
    expect(result.records).toHaveLength(3);
    for (const r of result.records) {
      expect(r.classification.classification).toBe('CONTAMINATED');
      expect(r.report).not.toBeNull(); // numbers retained for diagnosis
    }
    expect(result.aggregate.formalPass).toBe(false);
    expect(result.aggregate.scenes).toHaveLength(0); // nothing aggregated from contaminated runs
  }, 600_000);
});
