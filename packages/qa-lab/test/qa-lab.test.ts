// M32 QA Lab self-tests: fingerprint determinism + environment-change
// detection, evidence classification + upgrade guard, failure-record
// completeness + append-only rerun determinism, budget evaluation
// four-way classification + budget-change discipline.
import { describe, it, expect } from 'vitest';
import {
  fingerprintFromFacts, diffFingerprints, collectEnvironmentFingerprint,
  classifyQaEvidence, isEvidenceUpgrade, assertEvidenceClass,
  makeFailureRecord, validateFailureRecord, MemoryFailureStore, parseFailureJsonl,
  evaluateRun, validateBudgetChange,
  type EnvironmentFacts,
} from '../src/index.js';
import type { LoadWindow } from '@aether/perf-lab';

const FACTS: EnvironmentFacts = {
  node: 'v24.22.1', platform: 'linux', arch: 'x64', cpuCount: 4,
  cpuModel: 'test-cpu', totalMemoryMiB: 6144, renderer: '', repoHead: 'abc123', extra: { pnpm: '12.25.1' },
};

function validLoad(): LoadWindow {
  return {
    telemetry: 'available',
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    durationMs: 1000,
    sampleIntervalMs: 250,
    cpuCount: 4,
    samples: [],
    parallelTaskState: 'none-detected',
    summary: {
      meanSystemBusyRatio: 0.3, meanOwnCpuRatio: 0.25,
      meanExternalCpuRatio: 0.05, maxExternalCpuRatio: 0.1,
      meanLoadAvgPerCore: 0.2, maxLoadAvgPerCore: 0.3,
      minFreeMemoryMiB: 3000,
      measuredAvailability: 0.95, minMeasuredAvailability: 0.9, measuredSpans: 1,
    },
  };
}

describe('M32 QA fingerprint', () => {
  it('M32-T120: same facts -> same hash; volatile readings do not affect hash', () => {
    const a = fingerprintFromFacts(FACTS, { rssMiB: 100, heapUsedMiB: 50, loadAvg1m: 0.5 });
    const b = fingerprintFromFacts(structuredClone(FACTS), { rssMiB: 999, heapUsedMiB: 1, loadAvg1m: 3 });
    expect(a.hash).toBe(b.hash);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('M32-T121: environment-change detection names changed fields', () => {
    const a = fingerprintFromFacts(FACTS);
    const b = fingerprintFromFacts({ ...FACTS, node: 'v25.0.0', extra: { pnpm: '13.0.0' } });
    const diff = diffFingerprints(a, b);
    expect(diff.changed).toBe(true);
    expect(diff.fields).toContain('node');
    expect(diff.fields).toContain('extra.pnpm');
    expect(diffFingerprints(a, a).changed).toBe(false);
  });

  it('M32-T122: live collection produces a valid fingerprint', async () => {
    const fp = await collectEnvironmentFingerprint({ repoHead: 'test' });
    expect(fp.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(fp.facts.node).toMatch(/^v\d+/);
    expect(fp.facts.cpuCount).toBeGreaterThan(0);
  });
});

describe('M32 QA evidence classification', () => {
  it('M32-T125: four classes classified correctly; upgrades forbidden', () => {
    expect(classifyQaEvidence({ execution: 'real' })).toBe('REAL-RUNTIME');
    expect(classifyQaEvidence({ execution: 'simulated' })).toBe('SIMULATED');
    expect(classifyQaEvidence({ execution: 'real', renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))' })).toBe('SOFTWARE-RENDERING');
    expect(classifyQaEvidence({ execution: 'real', renderer: 'NVIDIA GeForce RTX 4070', realHardware: true })).toBe('REAL-HARDWARE');
    // SwiftShader string wins over a realHardware claim.
    expect(classifyQaEvidence({ execution: 'real', renderer: 'SwiftShader', realHardware: true })).toBe('SOFTWARE-RENDERING');
    expect(isEvidenceUpgrade('SOFTWARE-RENDERING', 'REAL-HARDWARE')).toBe(true);
    expect(isEvidenceUpgrade('SIMULATED', 'REAL-RUNTIME')).toBe(true);
    expect(isEvidenceUpgrade('REAL-RUNTIME', 'REAL-RUNTIME')).toBe(false);
    expect(() => assertEvidenceClass('SOFTWARE-RENDERING', 'REAL-HARDWARE')).toThrow(/upgrade forbidden/);
  });
});

describe('M32 QA failure records', () => {
  it('M32-T130: records are complete, hash-verifiable, append-only across reruns', () => {
    const env = fingerprintFromFacts(FACTS);
    const store = new MemoryFailureStore();
    const r1 = makeFailureRecord({
      suite: '@aether/engine-core', testName: 'M32-T11', kind: 'correctness',
      command: 'pnpm --filter @aether/engine-core test', exitCode: 1, durationMs: 1234,
      environment: env, evidenceClass: 'REAL-RUNTIME', outputTail: 'boom',
    });
    expect(validateFailureRecord(r1)).toEqual([]);
    store.append(r1);
    const hashAfterFirst = store.storeHash();
    // Rerun: a second record for the same failure appends; the first is untouched.
    const r2 = makeFailureRecord({
      suite: '@aether/engine-core', testName: 'M32-T11', kind: 'correctness',
      command: 'pnpm --filter @aether/engine-core test', exitCode: 1, durationMs: 1300,
      environment: env, evidenceClass: 'REAL-RUNTIME', outputTail: 'boom again',
    });
    store.append(r2);
    expect(store.all()).toHaveLength(2);
    expect(store.all()[0]).toEqual(r1);
    expect(store.storeHash()).not.toBe(hashAfterFirst);
    // JSONL round-trip preserves records exactly.
    const parsed = parseFailureJsonl(store.toJsonl());
    expect(parsed).toEqual(store.all());
    // Tamper detection.
    const tampered = { ...r1, exitCode: 0 };
    expect(validateFailureRecord(tampered)).toContain('recordHash mismatch (record was altered)');
    // Incomplete records are rejected by the store.
    const incomplete = makeFailureRecord({
      suite: '', testName: 'x', kind: 'infra', command: '', exitCode: null, durationMs: 1,
      environment: env, evidenceClass: 'REAL-RUNTIME',
    });
    expect(() => store.append(incomplete)).toThrow(/incomplete failure record/);
  });
});

describe('M32 QA budgets', () => {
  it('M32-T135: four-way verdicts — pass / correctness / performance / contamination / infra', () => {
    const budget = { suite: 's', budgetMs: 1000, basis: 'test basis' };
    const base = { suite: 's', completed: true, timedOut: false, exitCode: 0, durationMs: 500, load: validLoad() };
    expect(evaluateRun(base, budget).verdict).toBe('pass');
    expect(evaluateRun({ ...base, exitCode: 1 }, budget).verdict).toBe('correctness');
    expect(evaluateRun({ ...base, durationMs: 2000 }, budget).verdict).toBe('performance');
    expect(evaluateRun({ ...base, timedOut: true, exitCode: null, completed: false }, budget).verdict).toBe('infra');
    // Contaminated environment: failure is contamination-suspect, not correctness.
    const contaminatedLoad = validLoad();
    contaminatedLoad.summary!.measuredAvailability = 0.3;
    const v = evaluateRun({ ...base, exitCode: 1, load: contaminatedLoad }, budget);
    expect(v.verdict).toBe('contamination');
    expect(v.environmentClass).toBe('CONTAMINATED');
    // Over-budget under contamination is not a performance regression.
    expect(evaluateRun({ ...base, durationMs: 9999, load: contaminatedLoad }, budget).verdict).toBe('contamination');
  });

  it('M32-T136: budget changes require basis + data; bare raises rejected', () => {
    expect(validateBudgetChange({ suite: 's', beforeMs: 1000, afterMs: 2000, basis: '', data: [1500, 1600, 1700], changedAt: 'now' })).toContain('basis is required');
    expect(validateBudgetChange({ suite: 's', beforeMs: 1000, afterMs: 2000, basis: 'x', data: [1500], changedAt: 'now' })).toContain('at least 3 measured data points are required');
    expect(validateBudgetChange({ suite: 's', beforeMs: 1000, afterMs: 2000, basis: 'x', data: [800, 900, 950], changedAt: 'now' })).toContain('raising a budget requires data showing the old budget is exceeded by legitimate work');
    expect(validateBudgetChange({ suite: 's', beforeMs: 1000, afterMs: 2000, basis: 'suite grew', data: [1500, 1600, 1700], changedAt: 'now' })).toEqual([]);
    expect(validateBudgetChange({ suite: 's', beforeMs: 2000, afterMs: 1000, basis: 'tighten', data: [800, 900, 950], changedAt: 'now' })).toEqual([]);
  });
});
