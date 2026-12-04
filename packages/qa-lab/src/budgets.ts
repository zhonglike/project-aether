// M32 QA Lab — performance regression budgets.
//
// Each suite carries an execution budget. A run that exceeds its
// budget is classified by environment state first (M26 contamination
// control): CONTAMINATED/INVALID environments produce contamination
// findings, never performance regressions. Only a VALID-environment
// overrun is a performance regression. Budget changes require a
// recorded basis with before/after data — never a bare raise.
//
// Environment classification: when an ExternalLoadResult is supplied
// (matrix methodology qa-matrix-v2-external-load) it decides the
// environment class — it separates the suite tree's own CPU from
// external load. The perf-lab LoadWindow is retained as secondary
// data; its availability gate is calibrated for in-process benchmark
// loops and must not gate child-process suites (v1 defect: runner
// availability ~0.00 classified every suite CONTAMINATED).
import { classifyRun, type LoadWindow } from '@aether/perf-lab';
import type { ExternalLoadResult } from './external-load.js';
import type { FailureKind } from './failure-record.js';

export interface SuiteBudget {
  suite: string;
  budgetMs: number;
  /** Why this number: measured baseline + headroom rationale. */
  basis: string;
}

export interface BudgetChange {
  suite: string;
  beforeMs: number;
  afterMs: number;
  basis: string;
  /** Measured data supporting the change (e.g. VALID run durations). */
  data: number[];
  changedAt: string;
}

export function validateBudgetChange(change: BudgetChange): string[] {
  const problems: string[] = [];
  if (!(change.beforeMs > 0) || !(change.afterMs > 0)) problems.push('budgets must be positive');
  if (!change.basis.trim()) problems.push('basis is required');
  if (change.data.length < 3) problems.push('at least 3 measured data points are required');
  if (change.afterMs > change.beforeMs && change.data.length > 0) {
    const maxData = Math.max(...change.data);
    if (maxData <= change.beforeMs) {
      problems.push('raising a budget requires data showing the old budget is exceeded by legitimate work');
    }
  }
  return problems;
}

export interface RunOutcome {
  suite: string;
  completed: boolean;
  timedOut: boolean;
  exitCode: number | null;
  durationMs: number;
  load: LoadWindow | null;
  /** v2 external-load classification; when present it decides the
   * environment class (load stays secondary evidence). */
  externalLoad?: ExternalLoadResult | null;
}

export type RunVerdict = 'pass' | FailureKind;

export interface RunEvaluation {
  suite: string;
  verdict: RunVerdict;
  reasons: string[];
  environmentClass: 'VALID' | 'CONTAMINATED' | 'INVALID';
}

export function evaluateRun(outcome: RunOutcome, budget: SuiteBudget | undefined): RunEvaluation {
  const cls = outcome.externalLoad
    ? { classification: outcome.externalLoad.classification, reasons: outcome.externalLoad.reasons }
    : classifyRun({
      completed: outcome.completed,
      timedOut: outcome.timedOut,
      ...(outcome.completed ? {} : { error: 'run did not complete' }),
      load: outcome.load,
    });
  // Infra: the harness itself failed (timeout/spawn) — not a code verdict.
  if (outcome.timedOut || outcome.exitCode === null) {
    return {
      suite: outcome.suite, verdict: 'infra', environmentClass: cls.classification,
      reasons: ['run timed out or produced no exit code (harness-level failure)', ...cls.reasons],
    };
  }
  if (cls.classification !== 'VALID') {
    // A failing assertion under contamination is still reported, but as
    // contamination-suspect: it must be rerun in a VALID environment
    // before it counts as a correctness verdict. INVALID (sampling
    // failed) is reported distinctly but with the same rerun rule.
    const envNote = cls.classification === 'INVALID'
      ? 'environment sampling failed (INVALID); timing evidence is not usable and no correctness verdict is possible'
      : null;
    if (outcome.exitCode !== 0) {
      return {
        suite: outcome.suite, verdict: 'contamination', environmentClass: cls.classification,
        reasons: ['suite failed under a non-VALID environment; rerun required before a correctness verdict', ...(envNote ? [envNote] : []), ...cls.reasons],
      };
    }
    return {
      suite: outcome.suite, verdict: 'contamination', environmentClass: cls.classification,
      reasons: ['suite passed but environment was not VALID; timing evidence is not usable', ...(envNote ? [envNote] : []), ...cls.reasons],
    };
  }
  if (outcome.exitCode !== 0) {
    return {
      suite: outcome.suite, verdict: 'correctness', environmentClass: 'VALID',
      reasons: [`exit code ${outcome.exitCode} in a VALID environment`],
    };
  }
  if (budget && outcome.durationMs > budget.budgetMs) {
    return {
      suite: outcome.suite, verdict: 'performance', environmentClass: 'VALID',
      reasons: [`duration ${Math.round(outcome.durationMs)}ms exceeds budget ${budget.budgetMs}ms (basis: ${budget.basis})`],
    };
  }
  return { suite: outcome.suite, verdict: 'pass', environmentClass: 'VALID', reasons: ['exit 0 within budget in a VALID environment'] };
}

/** Baseline budgets measured on the 1.5-core VM (M32, VALID runs). */
export const DEFAULT_BUDGETS: SuiteBudget[] = [
  { suite: '@aether/engine-core', budgetMs: 240000, basis: 'M32 baseline: full engine-core suite ~60-90s VALID on 1.5-core VM; budget = 3x headroom for growth' },
  { suite: '@aether/runtime', budgetMs: 300000, basis: 'M32 baseline: runtime suites ~40-80s VALID; physics-heavy, 3-4x headroom' },
  { suite: '@aether/scripting', budgetMs: 120000, basis: 'M32 baseline: ~10s VALID; large headroom for graph suites' },
  { suite: '@aether/qa-lab', budgetMs: 60000, basis: 'unit-level infra tests only; heavy evidence runs are scripts, not suites' },
];
