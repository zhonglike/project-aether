// M26-ACTION-02 — Performance assertion hardening (review #22).
//
// GPT ruling: distinguish functional invariants (must hold even under
// load contamination) from performance budgets (judged only in VALID
// environments; contaminated results are retained and reported but
// excluded from baselines). Forbidden: infinite retries, outlier
// removal, tolerance widening, goal lowering.
//
// M26-T11 original assertions, classified (see T11_ASSERTION_CLASSIFICATION):
// the four semantic assertions are functional invariants — they state
// what the terrain patch DOES (applies incrementally, no full reload,
// game state preserved, player re-grounded), and no amount of machine
// load makes a correct implementation violate them. The fifth
// assertion (patchMs < legacyReloadMs) is a performance budget: it
// states the TD-021 benefit (incremental patch is faster than the
// legacy reload path). Its original form compared single min-of-five
// samples; under contamination it flipped (75.7ms vs 68.4ms,
// 2026-12-04) while every functional invariant held — that flip is a
// measurement-environment artifact, not a correctness failure, and
// the load-flake classification stands. The budget goal is UNCHANGED
// (patch faster than legacy reload); the measurement is hardened:
// fixed warmup, fixed interleaved sampling windows, percentile
// comparison (P50 vs P50) judged only when the run classifies VALID
// under the ACTION-01 load methodology (classifyRun). Contaminated
// runs produce a retained record, never a pass claim and never a
// silent skip.
import { classifyRun, type LoadWindow, type RunClass } from './load-monitor.js';
import type { SampleStats } from './stats.js';

export type AssertionClass = 'functional-invariant' | 'performance-budget';

export interface ClassifiedAssertion {
  id: string;
  assertion: string;
  classification: AssertionClass;
  rationale: string;
}

/** Every assertion of the original M26-T11, classified. The test
 * asserts this table covers all five original assertions so a future
 * edit cannot silently drop one. */
export const T11_ASSERTION_CLASSIFICATION: ClassifiedAssertion[] = [
  {
    id: 'T11-A1',
    assertion: 'terrainPatched === true',
    classification: 'functional-invariant',
    rationale: 'States the patch path taken (incremental terrain patch applied). Load cannot change which code path a correct implementation takes.',
  },
  {
    id: 'T11-A2',
    assertion: 'fullReload === false',
    classification: 'functional-invariant',
    rationale: 'States no full reload occurred — the semantic core of TD-021. A load-induced timing change cannot turn a patch into a reload.',
  },
  {
    id: 'T11-A3',
    assertion: 'statePreserved === true (playTime advanced, phase running)',
    classification: 'functional-invariant',
    rationale: 'Game-state preservation across the patch is correctness, independent of machine speed.',
  },
  {
    id: 'T11-A4',
    assertion: '|playerYAfter - expectedGroundY| < 0.8',
    classification: 'functional-invariant',
    rationale: 'Player re-grounding on raised terrain is physics correctness. The 0.8m band is a physics settling tolerance (character controller rest offset), not a timing tolerance; load does not change the settled height.',
  },
  {
    id: 'T11-A5',
    assertion: 'patchMs < legacyReloadMs',
    classification: 'performance-budget',
    rationale: 'States the TD-021 performance benefit (incremental patch faster than legacy save+load+restore). Wall-clock comparison: under CPU starvation either side inflates additively and the comparison can flip (observed 75.7<68.4ms flip with all invariants green). Judged only in VALID environments with hardened sampling; goal unchanged.',
  },
];

/** Fixed sampling protocol for the hardened T11 budget measurement.
 * Warmup iterations run the full path and are reported but excluded
 * from statistics; measured iterations interleave patch/legacy so
 * slow drift affects both paths. No sample is ever discarded after
 * measurement (no outlier removal). */
export const T11_PROTOCOL = {
  warmupIterationsPerPath: 2,
  measuredIterationsPerPath: 9,
  interleaved: true,
} as const;

export type BudgetVerdict = 'pass' | 'fail' | 'recorded-contaminated' | 'invalid';

export interface TerrainPatchBudgetEvaluation {
  classification: RunClass;
  verdict: BudgetVerdict;
  reasons: string[];
  patchP50Ms: number;
  legacyP50Ms: number;
  patchStats: SampleStats;
  legacyStats: SampleStats;
  expectedSamples: number;
  actualSamples: number;
}

export function evaluateTerrainPatchBudget(input: {
  patchStats: SampleStats;
  legacyStats: SampleStats;
  load: LoadWindow | null;
  completed: boolean;
  error?: string;
}): TerrainPatchBudgetEvaluation {
  const expectedSamples = T11_PROTOCOL.measuredIterationsPerPath * 2;
  const actualSamples = input.patchStats.count + input.legacyStats.count;
  const cls = classifyRun({
    completed: input.completed,
    ...(input.error !== undefined ? { error: input.error } : {}),
    expectedSamples,
    actualSamples,
    load: input.load,
  });
  const base = {
    classification: cls.classification,
    reasons: [...cls.reasons],
    patchP50Ms: input.patchStats.p50,
    legacyP50Ms: input.legacyStats.p50,
    patchStats: input.patchStats,
    legacyStats: input.legacyStats,
    expectedSamples,
    actualSamples,
  };
  if (cls.classification === 'INVALID') {
    return { ...base, verdict: 'invalid' };
  }
  if (cls.classification === 'CONTAMINATED') {
    return {
      ...base,
      verdict: 'recorded-contaminated',
      reasons: [
        ...cls.reasons,
        `performance budget not judged under contamination: patch P50 ${input.patchStats.p50.toFixed(2)}ms vs legacy P50 ${input.legacyStats.p50.toFixed(2)}ms retained as record, excluded from baselines`,
      ],
    };
  }
  const pass = input.patchStats.p50 < input.legacyStats.p50;
  return {
    ...base,
    verdict: pass ? 'pass' : 'fail',
    reasons: [
      ...cls.reasons,
      pass
        ? `patch P50 ${input.patchStats.p50.toFixed(2)}ms < legacy P50 ${input.legacyStats.p50.toFixed(2)}ms (VALID environment)`
        : `patch P50 ${input.patchStats.p50.toFixed(2)}ms >= legacy P50 ${input.legacyStats.p50.toFixed(2)}ms (VALID environment): TD-021 performance benefit not demonstrated`,
    ],
  };
}

export interface T11RunRecord {
  recordedAt: string;
  test: 'M26-T11';
  protocol: typeof T11_PROTOCOL;
  classification: RunClass;
  verdict: BudgetVerdict;
  reasons: string[];
  patchStats: SampleStats;
  legacyStats: SampleStats;
  patchSamplesMs: number[];
  legacySamplesMs: number[];
  warmupPatchSamplesMs: number[];
  warmupLegacySamplesMs: number[];
  invariants: {
    terrainPatched: boolean;
    fullReload: boolean;
    statePreserved: boolean;
    playerYDelta: number;
  };
  loadSummary: LoadWindow['summary'];
}

export function makeT11RunRecord(input: {
  evaluation: TerrainPatchBudgetEvaluation;
  patchSamplesMs: number[];
  legacySamplesMs: number[];
  warmupPatchSamplesMs: number[];
  warmupLegacySamplesMs: number[];
  invariants: T11RunRecord['invariants'];
  load: LoadWindow | null;
  recordedAt?: string;
}): T11RunRecord {
  return {
    recordedAt: input.recordedAt ?? new Date().toISOString(),
    test: 'M26-T11',
    protocol: T11_PROTOCOL,
    classification: input.evaluation.classification,
    verdict: input.evaluation.verdict,
    reasons: input.evaluation.reasons,
    patchStats: input.evaluation.patchStats,
    legacyStats: input.evaluation.legacyStats,
    patchSamplesMs: input.patchSamplesMs,
    legacySamplesMs: input.legacySamplesMs,
    warmupPatchSamplesMs: input.warmupPatchSamplesMs,
    warmupLegacySamplesMs: input.warmupLegacySamplesMs,
    invariants: input.invariants,
    loadSummary: input.load?.summary ?? null,
  };
}

/** Append a run record to a JSONL evidence file. Records are never
 * deleted or rewritten; contaminated runs stay in the file marked
 * excluded-from-baseline by their verdict. Node-only (dynamic import
 * keeps the module browser-safe); returns false when fs is absent. */
export async function appendT11RunRecord(filePath: string, record: T11RunRecord): Promise<boolean> {
  try {
    const spec = 'node:fs';
    const fs = (await import(/* @vite-ignore */ spec)) as typeof import('node:fs');
    const pathSpec = 'node:path';
    const path = (await import(/* @vite-ignore */ pathSpec)) as typeof import('node:path');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}
