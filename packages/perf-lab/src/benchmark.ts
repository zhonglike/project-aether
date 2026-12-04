// M26 Perf Lab — benchmark orchestration: reference scenes, scaling
// curve, preset comparison, worldgen profile, TD-020/021/007 metrics.
// Produces one PerfReport. All long operations carry deadlines.
import { stateHash, type SceneData } from '@aether/engine-core';
import { createFromTemplate } from '@aether/runtime';
import { captureEnvironment, memorySnapshot, type RendererFingerprint } from './environment.js';
import { runColdWarm, PerfTimeoutError } from './frame-collector.js';
import {
  FORMAL_METHODOLOGY, LoadMonitor, classifyRun, methodologyHash,
  type LoadThresholds, type LoadWindow, type RunClassification,
} from './load-monitor.js';
import { QUALITY_PRESETS, type QualityPresetId } from './presets.js';
import { estimateRender } from './render-estimate.js';
import {
  analyzeBottlenecks, finalizeReport,
  type PerfReport, type PresetComparison, type ScalingPoint, type SceneRunSummary,
} from './report.js';
import { SCALE_TIERS, buildScaleScene } from './scenes.js';
import { roundedStats } from './stats.js';
import { measurePreviewFrames, measureTerrainPatch, measureTerrainScale } from './preview-metrics.js';
import { profileWorldgen } from './worldgen-profiler.js';

export interface BenchmarkOptions {
  warmupFrames?: number;
  measuredFrames?: number;
  /** Include the M5 demo-world generation profile (slow, ~seconds). */
  includeWorldgen?: boolean;
  /** Also measure the legacy dry-run cost for TD-032 attribution. */
  measureLegacyDryRun?: boolean;
  includePreviewMetrics?: boolean;
  includeTerrainMetrics?: boolean;
  scaleTierIds?: string[];
  renderer?: Partial<RendererFingerprint>;
  deadlineMs?: number;
  onProgress?: (stage: string) => void;
  /** M26-ACTION-01: load thresholds override (default: calibrated). */
  loadThresholds?: LoadThresholds | undefined;
  /** M26-ACTION-01: inject a monitor (tests); default creates one. */
  loadMonitor?: LoadMonitor;
}

/** Failure info attached to errors thrown by runBenchmark so callers
 * (formal runner) can retain the failed run's load record. */
export interface BenchmarkFailureInfo {
  loadWindow: LoadWindow;
  classification: RunClassification;
}

export async function runBenchmark(opts: BenchmarkOptions = {}): Promise<PerfReport> {
  const monitor = opts.loadMonitor ?? new LoadMonitor();
  await monitor.start();
  let partial: Awaited<ReturnType<typeof runBenchmarkBody>>;
  try {
    partial = await runBenchmarkBody(opts, monitor);
  } catch (e) {
    const loadWindow = monitor.stop();
    const err = e instanceof Error ? e : new Error(String(e));
    const classification = classifyRun({
      completed: false,
      error: err.message,
      timedOut: err instanceof PerfTimeoutError,
      load: loadWindow,
      thresholds: opts.loadThresholds,
    });
    Object.assign(err, { loadWindow, classification } satisfies BenchmarkFailureInfo);
    throw err;
  }
  const loadWindow = monitor.stop();
  const measuredFrames = opts.measuredFrames ?? FORMAL_METHODOLOGY.measuredFrames;
  const actualSamples = partial.scenes.reduce((a, s) => a + s.warmFrame.count, 0);
  const classification = classifyRun({
    completed: true,
    expectedSamples: measuredFrames * partial.scenes.length,
    actualSamples,
    measuredPauseFramePct: partial.scenes.reduce((a, s) => Math.max(a, s.pause?.pauseFramePct ?? 0), 0),
    load: loadWindow,
    thresholds: opts.loadThresholds,
  });
  return finalizeReport({
    ...partial,
    methodology: FORMAL_METHODOLOGY,
    methodologyHash: methodologyHash(),
    load: loadWindow,
    classification,
  });
}

function sceneSummary(scene: SceneData, cold: Awaited<ReturnType<typeof runColdWarm>>['cold'], warm: Awaited<ReturnType<typeof runColdWarm>>['warm']): SceneRunSummary {
  return {
    sceneId: scene.sceneId,
    sceneName: scene.name,
    sceneHash: stateHash(scene),
    entityCount: Object.keys(scene.entities).length,
    terrainCells: scene.terrain?.grid ? scene.terrain.grid.width : null,
    loadMs: warm.loadMs,
    coldFrame: roundedStats(cold.frameStats),
    warmFrame: roundedStats(warm.frameStats),
    pause: warm.pause,
    memoryDeltaMiB: Math.round((warm.memory.atEnd.rssMiB - warm.memory.beforeLoad.rssMiB) * 100) / 100,
    playerTravelMeters: Math.round(warm.playerTravelMeters * 100) / 100,
    renderEstimate: estimateRender(scene, QUALITY_PRESETS.medium),
  };
}

async function runBenchmarkBody(opts: BenchmarkOptions, monitor: LoadMonitor) {
  const deadline = Date.now() + (opts.deadlineMs ?? 900_000);
  const check = (where: string) => {
    if (Date.now() > deadline) throw new PerfTimeoutError(`benchmark exceeded deadline at ${where}`);
  };
  const progress = (stage: string) => { monitor.sampleNow('other'); (opts.onProgress ?? (() => {}))(stage); };
  const warmupFrames = opts.warmupFrames ?? FORMAL_METHODOLOGY.warmupFrames;
  const measuredFrames = opts.measuredFrames ?? FORMAL_METHODOLOGY.measuredFrames;
  const frameOpts = { warmupFrames, measuredFrames, deadlineMs: 180_000, loadMonitor: monitor };

  const environment = await captureEnvironment(opts.renderer);
  const scenes: SceneRunSummary[] = [];
  const scaling: ScalingPoint[] = [];

  // Process warm-up (discarded): settles JIT/WASM so measured scenes
  // are not polluted by first-touch compilation in a cold process.
  progress('process-warmup');
  await runColdWarm(buildScaleScene(SCALE_TIERS[1]!.spec), { ...FORMAL_METHODOLOGY.processWarmup, deadlineMs: 120_000, loadMonitor: monitor });
  check('process warmup');

  // Reference scenes: two runtime templates (real M6 scenes). Scene and
  // entity ids are pinned deterministically so report comparison
  // matches scenes (and hashes) across runs; template creation
  // otherwise mints random uuids. Template entities carry no id
  // cross-references, so renaming by unique name is safe.
  for (const templateId of ['rpg', 'fps'] as const) {
    progress(`scene:${templateId}`);
    const scene = createFromTemplate(templateId, `Perf ${templateId}`);
    scene.sceneId = `perf-template-${templateId}`;
    const remapped: typeof scene.entities = {};
    for (const e of Object.values(scene.entities).sort((x, y) => x.name.localeCompare(y.name))) {
      const id = `tpl-${templateId}-${e.name}`;
      remapped[id] = { ...e, id };
    }
    scene.entities = remapped;
    const { cold, warm } = await runColdWarm(scene, frameOpts);
    scenes.push(sceneSummary(scene, cold, warm));
    check(`scene ${templateId}`);
  }

  // Scaling curve.
  const tiers = SCALE_TIERS.filter((t) => !opts.scaleTierIds || opts.scaleTierIds.includes(t.id));
  let largeScene: SceneData | null = null;
  for (const tier of tiers) {
    progress(`scale:${tier.id}`);
    const scene = buildScaleScene(tier.spec);
    if (tier.id === 'scale-large') largeScene = scene;
    const memBefore = memorySnapshot();
    const { cold, warm } = await runColdWarm(scene, frameOpts);
    scenes.push(sceneSummary(scene, cold, warm));
    const est = estimateRender(scene, QUALITY_PRESETS.medium);
    scaling.push({
      tier: tier.id,
      entities: tier.spec.entities,
      terrainCells: tier.spec.terrainCells,
      loadMs: warm.loadMs,
      frame: roundedStats(warm.frameStats),
      memoryDeltaMiB: Math.round((memorySnapshot().rssMiB - memBefore.rssMiB) * 100) / 100,
      drawCallsEstimate: est.drawCalls,
      trianglesEstimate: est.triangles,
    });
    check(`scale ${tier.id}`);
  }

  // Preset comparison on the medium scale scene (static estimates;
  // browser-measured values are attached by E2E/panel runs).
  progress('presets');
  const presetScene = buildScaleScene(SCALE_TIERS[1]!.spec);
  const presets: PresetComparison[] = (Object.keys(QUALITY_PRESETS) as Exclude<QualityPresetId, 'custom'>[]).map((id) => {
    const est = estimateRender(presetScene, QUALITY_PRESETS[id]);
    return {
      preset: id,
      drawCallsEstimate: est.drawCalls,
      trianglesEstimate: est.triangles,
      shadowMapBytes: est.shadowMapBytes,
      framebufferBytes: est.framebufferBytes,
      textureMemoryBytes: est.textureMemoryBytes,
    };
  });

  // World generation profile (TD-032).
  let worldgen: PerfReport['worldgen'] = null;
  let worldgenProfile = null as Awaited<ReturnType<typeof profileWorldgen>> | null;
  let legacyDryRunMs: number | undefined;
  if (opts.includeWorldgen !== false) {
    progress('worldgen');
    worldgenProfile = await profileWorldgen({ requirementText: 'a village by a river with a bridge, forest to the east and rocky hills to the north' });
    worldgen = {
      blueprintId: worldgenProfile.blueprintId,
      entityCount: worldgenProfile.entityCount,
      commandCount: worldgenProfile.commandCount,
      totalMs: worldgenProfile.totalMs,
      stagesMs: worldgenProfile.stagesMs,
      stageShares: worldgenProfile.stageShares,
      qualityIssues: worldgenProfile.qualityIssues,
    };
    check('worldgen');
    if (opts.measureLegacyDryRun) {
      progress('worldgen-legacy-dryrun');
      const legacy = await profileWorldgen({ dryRun: true });
      legacyDryRunMs = legacy.stagesMs['dry-run'];
      check('worldgen legacy');
    }
  }

  // TD-020 preview frames on the large scale scene (≥500 entities).
  let previewFrames: PerfReport['previewFrames'] = null;
  if (opts.includePreviewMetrics !== false) {
    progress('preview-frames');
    previewFrames = await measurePreviewFrames(largeScene ?? buildScaleScene(SCALE_TIERS[2]!.spec));
    check('preview frames');
  }

  // TD-021 terrain patch + TD-007 terrain scale.
  let terrainPatch: PerfReport['terrainPatch'] = null;
  let terrainScale: PerfReport['terrainScale'] = [];
  if (opts.includeTerrainMetrics !== false) {
    progress('terrain-patch');
    terrainPatch = await measureTerrainPatch(129);
    check('terrain patch');
    progress('terrain-scale');
    terrainScale = await measureTerrainScale([65, 129, 257, 513]);
    check('terrain scale');
  }

  const bottlenecks = analyzeBottlenecks({
    worldgen: worldgenProfile,
    ...(legacyDryRunMs !== undefined ? { worldgenLegacyDryRunMs: legacyDryRunMs } : {}),
    scaling,
    previewFrames,
    terrainPatch,
    terrainScale,
  });

  return {
    reportVersion: 1 as const,
    environment,
    config: {
      warmupFrames,
      measuredFrames,
      scaleTiers: tiers.map((t) => t.id),
      presetsCompared: presets.map((p) => p.preset),
    },
    scenes,
    scaling,
    presets,
    worldgen,
    previewFrames,
    terrainPatch,
    terrainScale,
    bottlenecks,
  };
}
