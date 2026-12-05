// M26 Perf Lab — structured performance report + bottleneck analysis.
// The report hash covers everything except timestamps, so two runs of
// the same configuration produce comparable artifacts; compareReports
// applies the M26 reproducibility tolerance (counts exact, timing
// percentiles within 25%).
import { canonicalStringify, sha256Hex } from '@aether/engine-core';
import type { EnvironmentFingerprint } from './environment.js';
import type { FormalMethodology, LoadWindow, RunClassification } from './load-monitor.js';
import type { RenderEstimate } from './render-estimate.js';
import { compareStats, round3, roundedStats, type PauseStats, type SampleStats } from './stats.js';
import type { PreviewFrameMetrics, TerrainPatchMetrics, TerrainScalePoint } from './preview-metrics.js';
import type { WorldgenProfile } from './worldgen-profiler.js';

export interface SceneRunSummary {
  sceneId: string;
  sceneName: string;
  sceneHash: string;
  entityCount: number;
  terrainCells: number | null;
  loadMs: number;
  coldFrame: SampleStats;
  warmFrame: SampleStats;
  /** Warm-run host-pause statistics (canon v2; optional for old reports). */
  pause?: PauseStats;
  memoryDeltaMiB: number;
  playerTravelMeters: number;
  renderEstimate: RenderEstimate;
}

export interface ScalingPoint {
  tier: string;
  entities: number;
  terrainCells: number;
  loadMs: number;
  frame: SampleStats;
  memoryDeltaMiB: number;
  drawCallsEstimate: number;
  trianglesEstimate: number;
}

export interface PresetComparison {
  preset: string;
  drawCallsEstimate: number;
  trianglesEstimate: number;
  shadowMapBytes: number;
  framebufferBytes: number;
  textureMemoryBytes: number;
  /** Measured browser frame stats when available (E2E/panel runs). */
  measuredFrameMs?: SampleStats;
  measuredDrawCalls?: number;
  measuredTriangles?: number;
}

export interface BottleneckFinding {
  id: string;
  title: string;
  /** How the bottleneck was located (method, not just conclusion). */
  method: string;
  evidence: string;
  disposition: string;
}

export interface PerfReport {
  reportVersion: 1;
  createdAt: string;
  environment: EnvironmentFingerprint;
  config: {
    warmupFrames: number;
    measuredFrames: number;
    scaleTiers: string[];
    presetsCompared: string[];
  };
  configHash: string;
  scenes: SceneRunSummary[];
  scaling: ScalingPoint[];
  presets: PresetComparison[];
  worldgen: {
    blueprintId: string;
    entityCount: number;
    commandCount: number;
    totalMs: number;
    stagesMs: Record<string, number>;
    stageShares: { stage: string; ms: number; sharePct: number }[];
    qualityIssues: number;
  } | null;
  previewFrames: PreviewFrameMetrics | null;
  terrainPatch: TerrainPatchMetrics | null;
  terrainScale: TerrainScalePoint[];
  bottlenecks: BottleneckFinding[];
  /** M26-ACTION-01 load contamination control. Present on every
   * runBenchmark-produced report; optional in the type so pre-ACTION-01
   * reports (and hand-built fixtures) remain readable. A report
   * without classification must not be cited as formal evidence. */
  methodology?: FormalMethodology;
  methodologyHash?: string;
  load?: LoadWindow;
  classification?: RunClassification;
  /** sha256 of canonical report content excluding createdAt/reportHash. */
  reportHash: string;
}

export function computeReportHash(report: Omit<PerfReport, 'reportHash' | 'createdAt'>): string {
  return sha256Hex(canonicalStringify(report));
}

export function finalizeReport(partial: Omit<PerfReport, 'reportHash' | 'createdAt' | 'configHash'>): PerfReport {
  const configHash = sha256Hex(canonicalStringify(partial.config));
  const withConfig = { ...partial, configHash };
  return {
    ...withConfig,
    createdAt: new Date().toISOString(),
    reportHash: computeReportHash(withConfig),
  };
}

export interface ReportComparison {
  ok: boolean;
  failures: string[];
  notes: string[];
}

/** Reproducibility check between two reports of the same configuration. */
export function compareReports(a: PerfReport, b: PerfReport): ReportComparison {
  const failures: string[] = [];
  const notes: string[] = [];
  // M26-ACTION-01: a CONTAMINATED/INVALID run can never support a
  // reproducibility claim, however close its numbers look.
  for (const [label, r] of [['first', a], ['second', b]] as const) {
    if (r.classification && r.classification.classification !== 'VALID') {
      failures.push(`${label} report classification is ${r.classification.classification} (${r.classification.reasons.join('; ')}) — not formal evidence`);
    }
  }
  if (a.methodologyHash && b.methodologyHash && a.methodologyHash !== b.methodologyHash) {
    failures.push(`methodology hash differs (${a.methodologyHash.slice(0, 8)} vs ${b.methodologyHash.slice(0, 8)})`);
  }
  if (a.configHash !== b.configHash) failures.push(`config hash differs (${a.configHash.slice(0, 8)} vs ${b.configHash.slice(0, 8)})`);
  if (a.environment.fingerprintHash !== b.environment.fingerprintHash) {
    notes.push('environment fingerprint differs — timing comparison is cross-environment');
  }
  const byId = new Map(b.scenes.map((s) => [s.sceneId, s]));
  for (const sa of a.scenes) {
    const sb = byId.get(sa.sceneId);
    if (!sb) { failures.push(`scene ${sa.sceneId} missing in second report`); continue; }
    if (sa.sceneHash !== sb.sceneHash) failures.push(`scene ${sa.sceneId} hash differs`);
    if (sa.entityCount !== sb.entityCount) failures.push(`scene ${sa.sceneId} entity count differs`);
    if (sa.renderEstimate.drawCalls !== sb.renderEstimate.drawCalls) failures.push(`scene ${sa.sceneId} draw-call estimate differs`);
    if (sa.renderEstimate.triangles !== sb.renderEstimate.triangles) failures.push(`scene ${sa.sceneId} triangle estimate differs`);
    const cmp = compareStats(sa.warmFrame, sb.warmFrame, {
      pauseSharePctA: sa.pause?.pauseSharePct ?? 0,
      pauseSharePctB: sb.pause?.pauseSharePct ?? 0,
    });
    for (const f of cmp.failures) failures.push(`scene ${sa.sceneId} warm frame ${f}`);
    if ((sa.pause?.pauseSharePct ?? 0) >= 1 || (sb.pause?.pauseSharePct ?? 0) >= 1) {
      notes.push(`scene ${sa.sceneId}: p99 pause-dominated (pause share ${sa.pause?.pauseSharePct ?? 0}% / ${sb.pause?.pauseSharePct ?? 0}% of measured wall) — p99 recorded with spread, tail claim rests on p95 + pause budget (canon v2)`);
    }
  }
  if (a.worldgen && b.worldgen) {
    if (a.worldgen.entityCount !== b.worldgen.entityCount) failures.push('worldgen entity count differs');
    const orderA = a.worldgen.stageShares.map((s) => s.stage).join(',');
    const orderB = b.worldgen.stageShares.map((s) => s.stage).join(',');
    if (orderA !== orderB) notes.push(`worldgen stage share order differs (${orderA} vs ${orderB})`);
  }
  return { ok: failures.length === 0, failures, notes };
}

/** Bottleneck analysis from measured data (method + evidence + disposition). */
export function analyzeBottlenecks(input: {
  worldgen: WorldgenProfile | null;
  worldgenLegacyDryRunMs?: number;
  scaling: ScalingPoint[];
  previewFrames: PreviewFrameMetrics | null;
  terrainPatch: TerrainPatchMetrics | null;
  terrainScale: TerrainScalePoint[];
}): BottleneckFinding[] {
  const findings: BottleneckFinding[] = [];
  if (input.worldgen) {
    const top = input.worldgen.stageShares[0];
    const commit = input.worldgen.stageShares.find((s) => s.stage === 'commit');
    findings.push({
      id: 'BN-WORLDGEN',
      title: 'World generation stage attribution (TD-032)',
      method: 'Stage timing inside generateWorld (parse-validate+terrain-mirror / asset-sourcing / placement / commit / finalize) + planner + M13 diagnose, on the demo blueprint; legacy dry-run measured separately for comparison.',
      evidence: `total ${round3(input.worldgen.totalMs)}ms; top stage ${top?.stage} ${round3(top?.ms ?? 0)}ms (${round3(top?.sharePct ?? 0)}%); commit ${round3(commit?.ms ?? 0)}ms${input.worldgenLegacyDryRunMs !== undefined ? `; legacy scratch dry-run alone ${round3(input.worldgenLegacyDryRunMs)}ms (duplicated the full 267-command execution)` : ''}. Browser-load inflation (~26s observed in M5 E2E) is CPU contention with SwiftShader rendering + /changes sync on the 1.5-core VM, not generation code.`,
      disposition: 'Two optimizations applied: (1) scratch dry-run removed as default (M0 transaction atomicity already guarantees zero pollution; dry-run also skipped asset-ref validation); (2) procedural-texture noise sampling optimized bit-exactly (precomputed octave lattices + inlined corner fetch; GLB hashes unchanged) after profiling showed per-pixel string-key cache lookups dominating generator time — house generation 1370ms -> 253ms. Generation report carries per-stage timings permanently. Remaining cost: M36 generation+quality gate per distinct asset variant and M0 commit (WAL + footprint checks).',
    });
  }
  if (input.scaling.length >= 2) {
    const first = input.scaling[0]!;
    const last = input.scaling[input.scaling.length - 1]!;
    const entityRatio = last.entities / Math.max(1, first.entities);
    const frameRatio = last.frame.p95 / Math.max(0.001, first.frame.p95);
    findings.push({
      id: 'BN-SCALING',
      title: 'Frame-time scaling vs entity count',
      method: 'Deterministic scale scenes (same seed family) at increasing entity counts; warm-frame p95 compared across tiers.',
      evidence: `${first.entities} -> ${last.entities} entities (${round3(entityRatio)}x): warm p95 ${round3(first.frame.p95)}ms -> ${round3(last.frame.p95)}ms (${round3(frameRatio)}x); load ${round3(first.loadMs)}ms -> ${round3(last.loadMs)}ms.`,
      disposition: frameRatio <= entityRatio
        ? 'Sub-linear to linear growth in this range; no super-linear blowup detected. Physics broadphase + fixed-step dominate at large counts.'
        : 'Super-linear growth detected — investigate per-entity work (NPC nav rebuilds, interactable scans) before M32.',
    });
  }
  if (input.previewFrames) {
    findings.push({
      id: 'BN-PREVIEW-FRAME',
      title: 'Preview frame wire size (TD-020)',
      method: 'Real PreviewHostCore stepping a scale scene; wire bytes = JSON length of host frames, full vs incremental.',
      evidence: `${input.previewFrames.entityCount} entities: full frame ${input.previewFrames.fullFrameBytes}B; delta mean ${round3(input.previewFrames.deltaFrameBytes.mean)}B (p95 ${round3(input.previewFrames.deltaFrameBytes.p95)}B); mean saving ${round3(input.previewFrames.meanSavingPct)}%.`,
      disposition: 'Incremental frames implemented (exact-diff, full frame on init/patch/hot-reload). TD-020 closed subject to ≥500-entity validation in this report.',
    });
  }
  if (input.terrainPatch) {
    findings.push({
      id: 'BN-TERRAIN-PATCH',
      title: 'Terrain edit during preview (TD-021)',
      method: 'Raise a +2m plateau under the player; measure incremental patch (heightfield replace) vs legacy save+load+restore; verify player re-grounds and state survives.',
      evidence: `patch P50 ${round3(input.terrainPatch.patchStats.p50)}ms (P95 ${round3(input.terrainPatch.patchStats.p95)}, max ${round3(input.terrainPatch.patchStats.max)}, n=${input.terrainPatch.patchStats.count}) vs legacy reload P50 ${round3(input.terrainPatch.legacyStats.p50)}ms (P95 ${round3(input.terrainPatch.legacyStats.p95)}, max ${round3(input.terrainPatch.legacyStats.max)}, n=${input.terrainPatch.legacyStats.count}) (${round3(input.terrainPatch.speedupP50)}x P50); player Y ${round3(input.terrainPatch.playerYBefore)} -> ${round3(input.terrainPatch.playerYAfter)} (expected ~${round3(input.terrainPatch.expectedGroundY)}); state preserved: ${input.terrainPatch.statePreserved}.`,
      disposition: 'Incremental terrain patch implemented for same-topology grids; topology changes (resize/add/remove) still take the state-preserving reload path (honest boundary).',
    });
  }
  if (input.terrainScale.length >= 2) {
    const first = input.terrainScale[0]!;
    const last = input.terrainScale[input.terrainScale.length - 1]!;
    findings.push({
      id: 'BN-TERRAIN-SCALE',
      title: 'Terrain scale limits (TD-007)',
      method: 'Grid sizes 65..513: grid bytes, chunk geometry build, Rapier heightfield build, runtime load, warm frame p95.',
      evidence: `${first.cells}^2 -> ${last.cells}^2 vertices: grid ${round3(first.gridBytes / 1048576)}MiB -> ${round3(last.gridBytes / 1048576)}MiB; chunk build ${round3(first.chunkBuildMs)}ms -> ${round3(last.chunkBuildMs)}ms; heightfield build ${round3(first.heightfieldBuildMs)}ms -> ${round3(last.heightfieldBuildMs)}ms; runtime load ${round3(first.runtimeLoadMs)}ms -> ${round3(last.runtimeLoadMs)}ms.`,
      disposition: 'Full-grid residency remains the design (no streaming). Measured boundary recorded; streaming stays future work with data to size it. TD-007 retained OPEN with baseline.',
    });
  }
  return findings;
}

export function renderReportSummary(report: PerfReport): string {
  const lines: string[] = [];
  lines.push(`# Perf Report ${report.reportHash.slice(0, 12)}`);
  lines.push(`- created: ${report.createdAt}`);
  lines.push(`- evidence: ${report.environment.evidenceClass} (GPU: ${report.environment.gpuStatus})`);
  lines.push(`- env: ${report.environment.platform}/${report.environment.arch} node ${report.environment.nodeVersion} cpu ${report.environment.cpuModel} x${report.environment.cpuCount} mem ${report.environment.totalMemoryMiB}MiB`);
  lines.push(`- renderer: ${report.environment.renderer.backend} ${report.environment.renderer.api}${report.environment.renderer.rendererString ? ` (${report.environment.renderer.rendererString})` : ''}`);
  if (report.classification) {
    lines.push(`- run classification: ${report.classification.classification} (${report.classification.reasons.join('; ')})`);
  } else {
    lines.push('- run classification: none recorded (pre-ACTION-01 report — not formal evidence)');
  }
  if (report.load?.summary) {
    const s = report.load.summary;
    lines.push(`- load: availability ${s.measuredAvailability ?? 'n/a'} (worst span ${s.minMeasuredAvailability ?? 'n/a'}), external CPU mean ${(s.meanExternalCpuRatio * 100).toFixed(1)}%, loadavg/core mean ${s.meanLoadAvgPerCore}, min free mem ${Math.round(s.minFreeMemoryMiB)}MiB, parallel tasks: ${report.load.parallelTaskState}`);
  }
  if (report.methodologyHash) lines.push(`- methodology: ${report.methodologyHash.slice(0, 12)}`);
  lines.push('');
  lines.push('## Scenes (warm frame CPU ms)');
  for (const s of report.scenes) {
    lines.push(`- ${s.sceneName}: load ${round3(s.loadMs)}ms, p50 ${round3(s.warmFrame.p50)} p95 ${round3(s.warmFrame.p95)} p99 ${round3(s.warmFrame.p99)} max ${round3(s.warmFrame.max)} (fps@p95 ${round3(s.warmFrame.fpsFromP95 ?? 0)}), draws~${s.renderEstimate.drawCalls} tris~${s.renderEstimate.triangles}${s.pause ? `, host pauses ${s.pause.pauseFrames} frames/${round3(s.pause.pauseMs)}ms (${round3(s.pause.pauseSharePct)}% of measured wall)` : ''}`);
  }
  lines.push('');
  lines.push('## Scaling');
  for (const p of report.scaling) {
    lines.push(`- ${p.tier}: ${p.entities} entities, terrain ${p.terrainCells}^2, load ${round3(p.loadMs)}ms, p95 ${round3(p.frame.p95)}ms, memΔ ${round3(p.memoryDeltaMiB)}MiB`);
  }
  if (report.worldgen) {
    lines.push('');
    lines.push('## World generation stages');
    for (const s of report.worldgen.stageShares) lines.push(`- ${s.stage}: ${round3(s.ms)}ms (${round3(s.sharePct)}%)`);
  }
  lines.push('');
  lines.push('## Bottlenecks');
  for (const b of report.bottlenecks) lines.push(`- [${b.id}] ${b.title}: ${b.evidence}`);
  return lines.join('\n');
}

export { roundedStats };
