// M5 quality loop: generated worlds are diagnosed with M13 and repaired
// only through the authorized M0 batch-fix transaction. Thresholds come
// from the diagnostics config and are recorded in every report — a world
// never goes green by quietly loosening them.
import {
  canonicalJson, diagnoseScene, planBatchFix, sha256Hex,
  type CommandExecutor, type DiagnosticsConfig, type DiagnosticReport,
} from '@aether/engine-core';

export interface WorldQualityReport {
  revision: number;
  sceneHash: string;
  issueCount: number;
  byType: Record<string, number>;
  bySeverity: Record<string, number>;
  fixableCount: number;
  /** Diagnostics config (thresholds) this report was produced with. */
  config: DiagnosticsConfig;
  diagnosticsHash: string;
  /** Hash over the canonical summary incl. thresholds. */
  reportHash: string;
  diagnostics: DiagnosticReport;
}

export interface WorldRepairResult {
  authorized: boolean;
  before: WorldQualityReport;
  after: WorldQualityReport;
  fixedCount: number;
  rejected: { issueId: string; code: string; reason: string }[];
  revision: number;
  sceneHash: string;
}

export function runWorldQuality(executor: CommandExecutor, config?: DiagnosticsConfig): WorldQualityReport {
  const state = executor.getState();
  const diagnostics = diagnoseScene(state, executor.currentRevision, config);
  const byType: Record<string, number> = {};
  const bySeverity: Record<string, number> = {};
  let fixableCount = 0;
  for (const issue of diagnostics.issues) {
    byType[issue.type] = (byType[issue.type] ?? 0) + 1;
    bySeverity[issue.severity] = (bySeverity[issue.severity] ?? 0) + 1;
    if (issue.fix.autoFixable) fixableCount++;
  }
  const summary = {
    revision: executor.currentRevision,
    sceneHash: diagnostics.sceneHash,
    issueCount: diagnostics.issues.length,
    byType, bySeverity, fixableCount,
    config: diagnostics.config,
    diagnosticsHash: diagnostics.resultHash,
  };
  return {
    ...summary,
    reportHash: sha256Hex(canonicalJson(summary)),
    diagnostics,
  };
}

/**
 * Repair fixable issues in ONE authorized M0 transaction, then re-diagnose.
 * Without authorization this is a no-op proof: zero commands, scene hash
 * unchanged. Stale diagnoses are rejected by planBatchFix, never applied.
 */
export async function repairWorld(
  executor: CommandExecutor,
  report: WorldQualityReport,
  opts: { authorized: boolean; actor: string; issueIds?: string[] },
): Promise<WorldRepairResult> {
  const hashBefore = executor.getStateHash();
  if (!opts.authorized) {
    return {
      authorized: false,
      before: report,
      after: runWorldQuality(executor, report.config),
      fixedCount: 0,
      rejected: [],
      revision: executor.currentRevision,
      sceneHash: hashBefore,
    };
  }
  const state = executor.getState();
  const selected = opts.issueIds ?? report.diagnostics.issues.filter((i) => i.fix.autoFixable).map((i) => i.issueId);
  const plan = planBatchFix(report.diagnostics, selected, state, executor.currentRevision);
  if (!plan.ok || plan.commands.length === 0) {
    return {
      authorized: true,
      before: report,
      after: runWorldQuality(executor, report.config),
      fixedCount: 0,
      rejected: plan.rejected,
      revision: executor.currentRevision,
      sceneHash: executor.getStateHash(),
    };
  }
  const txId = `world-repair-${report.reportHash.slice(0, 12)}-${executor.currentRevision}`;
  const result = await executor.submitTransaction({
    transactionId: txId,
    actor: opts.actor,
    baseRevision: executor.currentRevision,
    commands: plan.commands.map((c, i) => ({ commandId: `${txId}-${i}`, type: c.type, params: c.params })),
  });
  if (result.status !== 'committed') {
    throw new Error(`world repair transaction rejected: ${result.code} ${result.message}`);
  }
  return {
    authorized: true,
    before: report,
    after: runWorldQuality(executor, report.config),
    fixedCount: plan.accepted.length,
    rejected: plan.rejected,
    revision: result.revision,
    sceneHash: executor.getStateHash(),
  };
}
