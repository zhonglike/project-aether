// M26 Perf Lab — world-generation stage profiler (TD-032).
// Runs the real M5 pipeline (planner -> generateWorld -> M13 quality)
// on a fresh executor + real M16 library and attributes wall time to
// stages: planning / parse-validate+terrain-mirror / asset-sourcing /
// placement / commit / finalize / quality-diagnose. Node-only (uses a
// temp directory for the asset library); throws PerfTimeoutError past
// the deadline instead of hanging.
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, emptyScene,
} from '@aether/engine-core';
import { AssetRegistry } from '@aether/engine-core/node';
import { LibraryStore } from '@aether/asset-library';
import {
  demoBlueprint, generateWorld, planFromRequirement, runWorldQuality,
  type WorldBlueprint, type WorldGenerationReport,
} from '@aether/world-builder';
import { PerfTimeoutError } from './frame-collector.js';

export interface WorldgenProfile {
  blueprintId: string;
  blueprintHash: string;
  entityCount: number;
  commandCount: number;
  sceneHash: string;
  /** Stage name -> wall ms. Includes 'planning' and 'quality-diagnose'. */
  stagesMs: Record<string, number>;
  totalMs: number;
  /** Stages sorted by share (bottleneck attribution input). */
  stageShares: { stage: string; ms: number; sharePct: number }[];
  qualityIssues: number;
  generationReport: WorldGenerationReport;
}

export interface WorldgenProfileOptions {
  blueprint?: WorldBlueprint;
  /** Also time planFromRequirement on this text (planning stage). */
  requirementText?: string;
  dryRun?: boolean;
  deadlineMs?: number;
}

export async function profileWorldgen(opts: WorldgenProfileOptions = {}): Promise<WorldgenProfile> {
  const deadline = Date.now() + (opts.deadlineMs ?? 300_000);
  const check = (where: string) => {
    if (Date.now() > deadline) throw new PerfTimeoutError(`worldgen profile exceeded deadline at ${where}`);
  };
  const stagesMs: Record<string, number> = {};
  const total0 = performance.now();

  let blueprint = opts.blueprint ?? demoBlueprint();
  if (opts.requirementText) {
    const s = performance.now();
    const plan = planFromRequirement(opts.requirementText, {});
    stagesMs['planning'] = performance.now() - s;
    blueprint = plan.blueprint;
  }
  check('planning');

  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-perf-worldgen-'));
  try {
    const registry = new AssetRegistry(path.join(dir, 'scene'));
    const library = new LibraryStore(path.join(dir, 'scene'), registry);
    const scene = emptyScene('perf-worldgen', 'Perf Worldgen');
    const executor = new CommandExecutor({
      initialScene: scene,
      registry: builtinRegistry(),
      commands: new CommandRegistry(BUILTIN_COMMANDS),
      persistence: new MemoryPersistence(scene),
      assets: registry,
    });
    executor.permissions.grant('owner', 'scene.edit');
    executor.permissions.grant('owner', 'scene.admin');

    const report = await generateWorld(
      { executor, library, readAssetBytes: (id) => registry.read(id), actor: 'owner', dryRun: opts.dryRun ?? false },
      structuredClone(blueprint),
    );
    Object.assign(stagesMs, report.timings);
    check('generate');

    const qs = performance.now();
    const quality = runWorldQuality(executor);
    stagesMs['quality-diagnose'] = performance.now() - qs;
    check('quality');

    const totalMs = performance.now() - total0;
    const stageShares = Object.entries(stagesMs)
      .map(([stage, ms]) => ({ stage, ms, sharePct: totalMs > 0 ? (ms / totalMs) * 100 : 0 }))
      .sort((a, b) => b.ms - a.ms);
    return {
      blueprintId: report.blueprintId,
      blueprintHash: report.blueprintHash,
      entityCount: report.entityCount,
      commandCount: report.commandCount,
      sceneHash: report.sceneHash,
      stagesMs,
      totalMs,
      stageShares,
      qualityIssues: quality.issueCount,
      generationReport: report,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
