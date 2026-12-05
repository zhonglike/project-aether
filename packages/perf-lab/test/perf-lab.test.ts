import { describe, expect, it } from 'vitest';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene, stateHash,
} from '@aether/engine-core';
import { AssetRegistry } from '@aether/engine-core/node';
import { LibraryStore } from '@aether/asset-library';
import { blueprintHash, demoBlueprint, generateWorld } from '@aether/world-builder';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  PerfTimeoutError, QUALITY_PRESETS, buildScaleScene, buildTerrainScene,
  captureEnvironment, classifyEvidence, compareReports, compareStats,
  estimateRender, finalizeReport, measurePreviewFrames, measureTerrainPatch,
  measureTerrainScale, percentile, profileWorldgen, resolveQuality,
  runBenchmark, runFrames, sanitizeQuality, summarize,
  T11_ASSERTION_CLASSIFICATION, T11_PROTOCOL, appendT11RunRecord,
  evaluateTerrainPatchBudget, makeT11RunRecord,
} from '../src/index.js';

// Evidence categories: REAL runtime/physics/generation execution on real
// scenes (automated-load); synthetic sample arrays for pure statistics.

describe('M26-T01 percentiles', () => {
  it('nearest-rank percentiles on known samples', () => {
    const s = summarize([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], { frameTimeMs: true });
    expect(s.count).toBe(10);
    expect(s.min).toBe(10);
    expect(s.max).toBe(100);
    expect(s.mean).toBe(55);
    expect(s.p50).toBe(50);
    expect(s.p95).toBe(100);
    expect(s.p99).toBe(100);
    expect(s.fpsFromP95).toBe(10);
    expect(percentile([5], 99)).toBe(5);
    expect(summarize([]).count).toBe(0);
  });
});

describe('M26-T02 tolerance comparison', () => {
  it('timing within 25% passes; count mismatch fails', () => {
    const a = summarize([10, 11, 12, 13]);
    const b = summarize([11, 12, 13, 14]);
    expect(compareStats(a, b).ok).toBe(true);
    const c = summarize([10, 11, 12]);
    const cmp = compareStats(a, c);
    expect(cmp.ok).toBe(false);
    expect(cmp.failures.some((f) => f.includes('count'))).toBe(true);
    const d = summarize([100, 110, 120, 130]);
    expect(compareStats(a, d).ok).toBe(false);
  });

  it('canon: sub-0.5ms tail noise passes via absolute floor; max is recorded, not gated', () => {
    // Identical p50, p99 differs by 0.3ms (scheduler noise scale).
    const a = summarize([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.4]);
    const b = summarize([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]);
    expect(compareStats(a, b).ok).toBe(true);
    // A single 50ms GC spike in max does not fail reproducibility
    // (300 samples: p99 sits below the spike, max records it).
    const base300 = summarize(Array.from({ length: 300 }, () => 0.1));
    const spike = summarize([...Array.from({ length: 299 }, () => 0.1), 50]);
    const cmp = compareStats(base300, spike);
    expect(cmp.deviations['max']).toBeGreaterThan(0.9);
    expect(cmp.ok).toBe(true);
    // But a real p50 shift still fails.
    const shifted = summarize([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(compareStats(b, shifted).ok).toBe(false);
  });
});

describe('M26-T03 quality presets', () => {
  it('five tiers resolve; custom sanitizes into safe ranges', () => {
    expect(resolveQuality(null).preset).toBe('medium');
    expect(resolveQuality({ preset: 'ultra' }).settings.shadowMapSize).toBe(4096);
    expect(resolveQuality({ preset: 'low' }).settings.shadows).toBe(false);
    const custom = sanitizeQuality({ pixelRatio: 99, shadowMapSize: 7777, anisotropy: -3, terrainLodDistanceScale: Number.NaN });
    expect(custom.pixelRatio).toBe(3);
    expect(custom.shadowMapSize).toBe(4096);
    expect(custom.anisotropy).toBe(1);
    expect(custom.terrainLodDistanceScale).toBe(1);
    // Presets are strictly ordered in cost drivers.
    expect(QUALITY_PRESETS.low.pixelRatio).toBeLessThan(QUALITY_PRESETS.ultra.pixelRatio);
    expect(QUALITY_PRESETS.low.shadowMapSize).toBeLessThan(QUALITY_PRESETS.ultra.shadowMapSize);
  });
});

describe('M26-T04 evidence classification', () => {
  it('SwiftShader is never GPU evidence; headless is automated-load', async () => {
    const sw = classifyEvidence({ backend: 'three-webgl2', api: 'WebGL2', rendererString: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))', softwareRenderer: true });
    expect(sw.evidenceClass).toBe('software-rendering');
    expect(sw.gpuStatus).toBe('NOT_VERIFIED');
    const none = classifyEvidence({ backend: 'none', api: 'none', softwareRenderer: false });
    expect(none.evidenceClass).toBe('automated-load');
    expect(none.gpuStatus).toBe('NOT_VERIFIED');
    const hw = classifyEvidence({ backend: 'three-webgl2', api: 'WebGL2', rendererString: 'NVIDIA GeForce RTX 4070', softwareRenderer: false });
    expect(hw.evidenceClass).toBe('real-hardware');
    expect(hw.gpuStatus).toBe('VERIFIED');
    const env = await captureEnvironment();
    expect(env.fingerprintHash).toHaveLength(64);
    expect(env.cpuCount).toBeGreaterThan(0);
  });
});

describe('M26-T05 scale scenes deterministic', () => {
  it('same spec -> same hash; entity counts match spec', () => {
    const a = buildScaleScene({ entities: 50, terrainCells: 65, seed: 7, npcs: 2 });
    const b = buildScaleScene({ entities: 50, terrainCells: 65, seed: 7, npcs: 2 });
    expect(stateHash(a)).toBe(stateHash(b));
    const props = Object.values(a.entities).filter((e) => e.tags.includes('prop')).length;
    expect(props).toBe(50);
    const c = buildScaleScene({ entities: 51, terrainCells: 65, seed: 7, npcs: 2 });
    expect(stateHash(c)).not.toBe(stateHash(a));
  });
});

describe('M26-T06 frame collector (real runtime)', () => {
  it('collects real frame samples; player actually moves', async () => {
    const scene = buildScaleScene({ entities: 50, terrainCells: 65, seed: 7, npcs: 2 });
    const r = await runFrames(scene, { warmupFrames: 30, measuredFrames: 120, deadlineMs: 60_000 });
    expect(r.frameCpuMs).toHaveLength(120);
    expect(r.loadMs).toBeGreaterThan(0);
    expect(r.frameStats.p95).toBeGreaterThan(0);
    expect(r.frameStats.max).toBeGreaterThanOrEqual(r.frameStats.p99);
    expect(r.playerTravelMeters).toBeGreaterThan(1);
    expect(r.npcCount).toBe(2);
  }, 90_000);

  it('deadline is enforced (no hang)', async () => {
    const scene = buildScaleScene({ entities: 50, terrainCells: 65, seed: 7 });
    await expect(runFrames(scene, { warmupFrames: 10, measuredFrames: 100_000, deadlineMs: 1 })).rejects.toBeInstanceOf(PerfTimeoutError);
  }, 60_000);
});

describe('M26-T07 render estimate', () => {
  it('draw calls scale with entities; shadows add shadow-pass calls', () => {
    const small = buildScaleScene({ entities: 50, terrainCells: 65, seed: 7 });
    const large = buildScaleScene({ entities: 400, terrainCells: 65, seed: 7 });
    const estSmall = estimateRender(small, QUALITY_PRESETS.medium);
    const estLarge = estimateRender(large, QUALITY_PRESETS.medium);
    expect(estLarge.drawCalls).toBeGreaterThan(estSmall.drawCalls);
    expect(estLarge.triangles).toBeGreaterThan(estSmall.triangles);
    expect(estSmall.terrainTriangles).toBeGreaterThan(0);
    const noShadow = estimateRender(small, QUALITY_PRESETS.low);
    expect(noShadow.shadowDrawCalls).toBe(0);
    expect(noShadow.drawCalls).toBeLessThan(estSmall.drawCalls);
    expect(estSmall.kind).toBe('estimate');
  });
});

describe('M26-T08 worldgen profile (TD-032)', () => {
  it('stage timings present, shares sum to ~100%, demo world clean', async () => {
    const p = await profileWorldgen({ deadlineMs: 180_000 });
    for (const stage of ['parse-validate+terrain-mirror', 'asset-sourcing', 'placement', 'commit', 'finalize', 'quality-diagnose']) {
      expect(p.stagesMs[stage], `stage ${stage}`).toBeGreaterThanOrEqual(0);
    }
    const shareSum = p.stageShares.reduce((a, s) => a + s.sharePct, 0);
    expect(shareSum).toBeGreaterThan(90);
    expect(shareSum).toBeLessThanOrEqual(100.5);
    expect(p.qualityIssues).toBe(0);
    expect(p.entityCount).toBeGreaterThan(100);
    expect(p.commandCount).toBeGreaterThan(200);
  }, 200_000);

  it('determinism preserved after dry-run removal: same scene hash as dry-run path (shared library)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-perf-det-'));
    try {
      const registry = new AssetRegistry(path.join(dir, 'scene'));
      const library = new LibraryStore(path.join(dir, 'scene'), registry);
      const makeExec = () => {
        const scene = emptyScene('perf-det', 'Perf Det');
        const ex = new CommandExecutor({
          initialScene: scene, registry: builtinRegistry(),
          commands: new CommandRegistry(BUILTIN_COMMANDS),
          persistence: new MemoryPersistence(scene), assets: registry,
        });
        ex.permissions.grant('owner', 'scene.edit');
        ex.permissions.grant('owner', 'scene.admin');
        return ex;
      };
      const deps = (executor: CommandExecutor, dryRun: boolean) => ({
        executor, library, readAssetBytes: (id: string) => registry.read(id), actor: 'owner', dryRun,
      });
      const fast = await generateWorld(deps(makeExec(), false), structuredClone(demoBlueprint()));
      const legacy = await generateWorld(deps(makeExec(), true), structuredClone(demoBlueprint()));
      expect(legacy.sceneHash).toBe(fast.sceneHash);
      expect(legacy.timings['dry-run']).toBeGreaterThan(0);
      expect(fast.timings['dry-run']).toBeUndefined();
      expect(fast.timings['commit']).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});

describe('M26-T09 generation rejection zero-pollution without dry-run', () => {
  it('mid-transaction rejection leaves scene hash unchanged', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-perf-zero-'));
    try {
      const registry = new AssetRegistry(path.join(dir, 'scene'));
      const library = new LibraryStore(path.join(dir, 'scene'), registry);
      const scene = emptyScene('perf-zero', 'Perf Zero');
      const executor = new CommandExecutor({
        initialScene: scene, registry: builtinRegistry(),
        commands: new CommandRegistry(BUILTIN_COMMANDS),
        persistence: new MemoryPersistence(scene), assets: registry,
      });
      executor.permissions.grant('owner', 'scene.edit');
      executor.permissions.grant('owner', 'scene.admin');
      const bp = demoBlueprint();
      const prefix = `wb-${blueprintHash(bp).slice(0, 8)}`;
      // Pre-create an entity the generation will try to create -> the
      // transaction must reject and leave the scene untouched.
      const pre = await executor.submit({
        commandId: 'pre-1', actor: 'owner', type: 'entity.create',
        params: { entityId: `${prefix}-poi-player-start`, name: 'Blocker', components: { Transform: { position: { x: 0, y: 0, z: 0 } } } },
      });
      expect(pre.status).toBe('committed');
      const hashBefore = executor.getStateHash();
      const revBefore = executor.currentRevision;
      await expect(generateWorld(
        { executor, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' },
        structuredClone(bp),
      )).rejects.toThrow();
      expect(executor.getStateHash()).toBe(hashBefore);
      expect(executor.currentRevision).toBe(revBefore);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('M26-T10 preview incremental frames (TD-020)', () => {
  it('delta frames are far smaller than full frames at 800 entities', async () => {
    const scene = buildScaleScene({ entities: 800, terrainCells: 129, seed: 7, npcs: 4 });
    const m = await measurePreviewFrames(scene, 60, 120_000);
    expect(m.framesMeasured).toBe(60);
    expect(m.fullFrameBytes).toBeGreaterThan(10_000);
    expect(m.deltaFrameBytes.mean).toBeLessThan(m.fullFrameBytes * 0.5);
    expect(m.meanSavingPct).toBeGreaterThan(50);
  }, 150_000);
});

describe('M26-T11 terrain incremental patch (TD-021)', () => {
  // ACTION-02 (review #22): assertions classified in
  // T11_ASSERTION_CLASSIFICATION. T11-A1..A4 are functional
  // invariants — enforced under any load. T11-A5 (patch faster than
  // legacy reload) is a performance budget — judged only in VALID
  // environments with the hardened protocol (fixed warmup, fixed
  // interleaved samples, P50 vs P50); contaminated runs are recorded
  // and excluded from baselines, never silently passed or dropped.
  it('classification table covers all five original assertions', () => {
    expect(T11_ASSERTION_CLASSIFICATION.map((a) => a.id)).toEqual(['T11-A1', 'T11-A2', 'T11-A3', 'T11-A4', 'T11-A5']);
    expect(T11_ASSERTION_CLASSIFICATION.filter((a) => a.classification === 'functional-invariant')).toHaveLength(4);
    expect(T11_ASSERTION_CLASSIFICATION.find((a) => a.id === 'T11-A5')?.classification).toBe('performance-budget');
    for (const a of T11_ASSERTION_CLASSIFICATION) expect(a.rationale.length).toBeGreaterThan(40);
  });

  it('invariants hold always; budget judged only in VALID env (hardened protocol)', async () => {
    const m = await measureTerrainPatch(129);
    // Functional invariants (T11-A1..A4): enforced under contamination too.
    expect(m.terrainPatched).toBe(true);
    expect(m.fullReload).toBe(false);
    expect(m.statePreserved).toBe(true);
    expect(Math.abs(m.playerYAfter - m.expectedGroundY)).toBeLessThan(0.8);
    // Measurement integrity invariants: fixed protocol, no sample dropped.
    expect(m.patchSamplesMs).toHaveLength(T11_PROTOCOL.measuredIterationsPerPath);
    expect(m.legacySamplesMs).toHaveLength(T11_PROTOCOL.measuredIterationsPerPath);
    expect(m.warmupPatchSamplesMs).toHaveLength(T11_PROTOCOL.warmupIterationsPerPath);
    expect(m.warmupLegacySamplesMs).toHaveLength(T11_PROTOCOL.warmupIterationsPerPath);
    for (const s of [...m.patchSamplesMs, ...m.legacySamplesMs]) {
      expect(Number.isFinite(s) && s > 0).toBe(true);
    }
    expect(m.patchStats.count).toBe(T11_PROTOCOL.measuredIterationsPerPath);
    expect(m.legacyStats.count).toBe(T11_PROTOCOL.measuredIterationsPerPath);

    const evaluation = evaluateTerrainPatchBudget({
      patchStats: m.patchStats, legacyStats: m.legacyStats, load: m.load, completed: true,
    });
    const record = makeT11RunRecord({
      evaluation,
      patchSamplesMs: m.patchSamplesMs, legacySamplesMs: m.legacySamplesMs,
      warmupPatchSamplesMs: m.warmupPatchSamplesMs, warmupLegacySamplesMs: m.warmupLegacySamplesMs,
      invariants: {
        terrainPatched: m.terrainPatched, fullReload: m.fullReload,
        statePreserved: m.statePreserved,
        playerYDelta: Math.abs(m.playerYAfter - m.expectedGroundY),
      },
      load: m.load,
    });
    // Per-run percentile reporting (ACTION-02 evidence requirement).
    console.info(
      `M26-T11 ${evaluation.classification}/${evaluation.verdict}: ` +
      `patch P50=${m.patchStats.p50.toFixed(2)} P95=${m.patchStats.p95.toFixed(2)} P99=${m.patchStats.p99.toFixed(2)} max=${m.patchStats.max.toFixed(2)} n=${m.patchStats.count}; ` +
      `legacy P50=${m.legacyStats.p50.toFixed(2)} P95=${m.legacyStats.p95.toFixed(2)} P99=${m.legacyStats.p99.toFixed(2)} max=${m.legacyStats.max.toFixed(2)} n=${m.legacyStats.count}`,
    );
    if (process.env.AETHER_T11_EVIDENCE === '1') {
      const evidencePath = path.resolve(process.cwd(), '../../docs/evidence/m26/t11-runs.jsonl');
      expect(await appendT11RunRecord(evidencePath, record)).toBe(true);
    }
    // INVALID means measurement integrity failed — that is a test failure.
    expect(evaluation.verdict).not.toBe('invalid');
    if (evaluation.classification === 'VALID') {
      // Performance budget (T11-A5): same goal as the original
      // assertion (patch faster than legacy reload), judged on P50s.
      expect(evaluation.verdict).toBe('pass');
      expect(m.patchStats.p50).toBeLessThan(m.legacyStats.p50);
    } else {
      // CONTAMINATED: budget not judged; the run must be recorded as
      // such (never a silent pass, never deleted).
      expect(evaluation.verdict).toBe('recorded-contaminated');
      expect(record.verdict).toBe('recorded-contaminated');
      expect(record.reasons.join(' ')).toContain('excluded from baselines');
    }
  }, 180_000);
});

describe('M26-T12 terrain scale curve (TD-007)', () => {
  it('grid bytes and build costs grow with grid size', async () => {
    const pts = await measureTerrainScale([65, 257], 180_000);
    expect(pts).toHaveLength(2);
    expect(pts[1]!.gridBytes).toBeGreaterThan(pts[0]!.gridBytes * 8);
    expect(pts[1]!.chunkTriangles).toBeGreaterThan(pts[0]!.chunkTriangles);
    expect(pts[1]!.runtimeLoadMs).toBeGreaterThan(0);
    expect(pts[0]!.frameStats.count).toBe(120);
  }, 200_000);
});

describe('M26-T13 report hash + reproducibility comparison', () => {
  it('hash stable for identical content; comparison catches count drift', async () => {
    const env = await captureEnvironment();
    const base = {
      reportVersion: 1 as const,
      environment: env,
      config: { warmupFrames: 10, measuredFrames: 20, scaleTiers: ['scale-small'], presetsCompared: ['medium'] },
      scenes: [], scaling: [], presets: [], worldgen: null,
      previewFrames: null, terrainPatch: null, terrainScale: [], bottlenecks: [],
    };
    const r1 = finalizeReport(structuredClone(base));
    const r2 = finalizeReport(structuredClone(base));
    expect(r1.reportHash).toBe(r2.reportHash);
    expect(r1.configHash).toBe(r2.configHash);
    expect(compareReports(r1, r2).ok).toBe(true);
    const r3 = finalizeReport({ ...structuredClone(base), config: { ...base.config, measuredFrames: 21 } });
    expect(compareReports(r1, r3).ok).toBe(false);
  });
});

describe('M26-T14 benchmark smoke (reduced)', () => {
  it('produces a complete report shape', async () => {
    const report = await runBenchmark({
      warmupFrames: 20, measuredFrames: 60,
      scaleTierIds: ['scale-small'],
      includeWorldgen: false, includePreviewMetrics: false, includeTerrainMetrics: false,
      deadlineMs: 240_000,
    });
    expect(report.reportVersion).toBe(1);
    expect(report.scenes.length).toBe(3); // rpg + fps + scale-small
    expect(report.scaling).toHaveLength(1);
    expect(report.presets).toHaveLength(4);
    expect(report.environment.evidenceClass).toBe('automated-load');
    expect(report.environment.gpuStatus).toBe('NOT_VERIFIED');
    expect(report.reportHash).toHaveLength(64);
    for (const s of report.scenes) {
      expect(s.warmFrame.count).toBe(60);
      expect(s.renderEstimate.drawCalls).toBeGreaterThan(0);
    }
  }, 260_000);
});

describe('M26-T15 terrain scene builder', () => {
  it('terrain scene carries grid + player start', () => {
    const s = buildTerrainScene(65);
    expect(s.terrain.grid?.width).toBe(65);
    expect(s.entities['perf-player-start']?.components['PlayerStart']).toBeDefined();
  });
});
