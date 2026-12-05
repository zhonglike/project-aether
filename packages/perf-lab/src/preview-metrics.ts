// M26 Perf Lab — TD-020/021/007 measurements.
// TD-020: preview frame wire size, full vs incremental (real host-core).
// TD-021: terrain patch (incremental) vs state-preserving full reload.
// TD-007: terrain scale curve (memory, chunk build, heightfield build,
// runtime load) across grid sizes.
import { GameRuntime, FIXED_DT } from '@aether/runtime';
import { PreviewHostCore, type PreviewHostMessage } from '@aether/preview';
import { buildAllChunks } from '@aether/terrain';
import { PhysicsWorld } from '@aether/physics';
import { generateTerrain, getVertex, setVertex, type SceneData, type TerrainGrid } from '@aether/engine-core';
import { buildScaleScene, buildTerrainScene } from './scenes.js';
import { scriptedInput, PerfTimeoutError } from './frame-collector.js';
import { summarize, type SampleStats } from './stats.js';
import { LoadMonitor, type LoadWindow } from './load-monitor.js';
import { T11_PROTOCOL } from './assertion-hardening.js';

export interface PreviewFrameMetrics {
  entityCount: number;
  framesMeasured: number;
  /** JSON wire bytes of the first (full) frame. */
  fullFrameBytes: number;
  /** Wire bytes of steady-state delta frames. */
  deltaFrameBytes: SampleStats;
  /** Hypothetical full-frame bytes every frame (pre-TD-020 behavior). */
  legacyFullBytesPerFrame: number;
  /** Mean bytes saved per frame vs legacy full frames. */
  meanSavingPct: number;
  /** Host buildFrame+serialize CPU per frame (ms). */
  frameBuildMs: SampleStats;
}

export async function measurePreviewFrames(scene: SceneData, frames = 120, deadlineMs = 120_000): Promise<PreviewFrameMetrics> {
  const deadline = Date.now() + deadlineMs;
  const sent: PreviewHostMessage[] = [];
  const host = new PreviewHostCore({
    send: (m) => sent.push(m),
    onCrashRequest: () => { throw new Error('unexpected crash request'); },
  });
  await host.handle({ kind: 'init', protocol: 2, scene: structuredClone(scene) });
  const ready = sent.find((m) => m.kind === 'ready');
  if (!ready || ready.kind !== 'ready') throw new Error('preview host did not become ready');
  const fullFrameBytes = JSON.stringify(ready.frame).length;
  const deltaBytes: number[] = [];
  const buildMs: number[] = [];
  for (let i = 0; i < frames; i++) {
    if (Date.now() > deadline) throw new PerfTimeoutError('preview frame measurement exceeded deadline');
    const before = sent.length;
    const s = performance.now();
    await host.handle({ kind: 'step', dt: FIXED_DT, input: { held: ['moveForward'], pressed: [], lookYaw: 0.005, lookPitch: 0 } });
    buildMs.push(performance.now() - s);
    const frameMsg = sent.slice(before).find((m) => m.kind === 'frame');
    if (frameMsg && frameMsg.kind === 'frame') {
      deltaBytes.push(JSON.stringify(frameMsg.frame).length);
    }
  }
  const deltaStats = summarize(deltaBytes);
  return {
    entityCount: Object.keys(scene.entities).length,
    framesMeasured: deltaBytes.length,
    fullFrameBytes,
    deltaFrameBytes: deltaStats,
    legacyFullBytesPerFrame: fullFrameBytes,
    meanSavingPct: fullFrameBytes > 0 ? (1 - deltaStats.mean / fullFrameBytes) * 100 : 0,
    frameBuildMs: summarize(buildMs, { frameTimeMs: true }),
  };
}

export interface TerrainPatchMetrics {
  gridCells: number;
  /** Incremental terrain patch wall time (ms, min of measured samples; back-compat field). */
  patchMs: number;
  terrainPatched: boolean;
  fullReload: boolean;
  /** Legacy path: save + full load + restore (ms, min of measured samples). */
  legacyReloadMs: number;
  speedup: number;
  /** Raw measured timing samples (ACTION-02 protocol: fixed warmup +
   * fixed interleaved measured windows; no sample discarded). */
  patchSamplesMs: number[];
  legacySamplesMs: number[];
  /** Warmup samples: full path executed, reported, excluded from stats. */
  warmupPatchSamplesMs: number[];
  warmupLegacySamplesMs: number[];
  /** Percentile statistics over measured samples (ACTION-02). */
  patchStats: SampleStats;
  legacyStats: SampleStats;
  /** P50-based speedup (legacy P50 / patch P50). */
  speedupP50: number;
  /** Load window over the whole measurement (ACTION-01 methodology). */
  load: LoadWindow | null;
  /** Player height before/after raising terrain under them by +2m. */
  playerYBefore: number;
  playerYAfter: number;
  expectedGroundY: number;
  statePreserved: boolean;
}

/** Raise a plateau under the player and patch it in; compare against the
 * legacy checkpoint->load->restore path on a second runtime. Uses a
 * gentle plains terrain with a flattened center so the player stands
 * still (steep mountains would slide the character controller). */
export async function measureTerrainPatch(cells = 129): Promise<TerrainPatchMetrics> {
  const scene = buildTerrainScene(cells);
  // Flatten a 21x21-vertex plateau at the center height for stable footing.
  const grid0 = scene.terrain.grid!;
  const cx0 = Math.floor(grid0.width / 2);
  const cz0 = Math.floor(grid0.depth / 2);
  const baseH = getVertex(grid0, cx0, cz0);
  for (let z = cz0 - 10; z <= cz0 + 10; z++) {
    for (let x = cx0 - 10; x <= cx0 + 10; x++) setVertex(grid0, x, z, baseH);
  }
  scene.entities['perf-player-start']!.components['Transform'] = {
    position: { x: 0, y: baseH + 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
  };
  const rt = new GameRuntime();
  await rt.load(structuredClone(scene));
  const idle = { held: new Set<never>(), pressed: new Set<never>(), lookYaw: 0, lookPitch: 0 } as unknown as Parameters<GameRuntime['step']>[1];
  for (let i = 0; i < 30; i++) rt.step(FIXED_DT, idle);
  const yBefore = rt.player!.position.y;
  const playBefore = rt.state.playTimeSec;

  // Raise terrain +2m in a plateau around the player start (same topology).
  const patched = structuredClone(scene);
  const grid = patched.terrain.grid!;
  const cx = Math.floor(grid.width / 2);
  const cz = Math.floor(grid.depth / 2);
  for (let z = cz - 4; z <= cz + 4; z++) {
    for (let x = cx - 4; x <= cx + 4; x++) {
      setVertex(grid, x, z, getVertex(grid, x, z) + 2);
    }
  }
  // ACTION-02 hardened protocol (review #22): fixed warmup iterations
  // per path (full path executed, samples reported, excluded from
  // statistics), then fixed measured iterations INTERLEAVED
  // patch/legacy so slow machine drift affects both paths. No
  // measured sample is discarded. The whole window runs under the
  // ACTION-01 LoadMonitor; measured spans wrap the synchronous
  // patchScene calls (availability is meaningful there) and every
  // iteration boundary samples external load. Functional assertions
  // use the dedicated first run below (not a timing sample).
  const monitor = new LoadMonitor();
  await monitor.start();
  const patchSamplesMs: number[] = [];
  const legacySamplesMs: number[] = [];
  const warmupPatchSamplesMs: number[] = [];
  const warmupLegacySamplesMs: number[] = [];

  const runPatchOnce = async (): Promise<number> => {
    const rtN = new GameRuntime();
    await rtN.load(structuredClone(scene));
    for (let j = 0; j < 30; j++) rtN.step(FIXED_DT, idle);
    monitor.beginMeasuredSpan();
    const s = performance.now();
    rtN.patchScene(structuredClone(patched), [], []);
    const ms = performance.now() - s;
    monitor.endMeasuredSpan();
    rtN.stop();
    return ms;
  };
  const runLegacyOnce = async (): Promise<number> => {
    const rtN = new GameRuntime();
    const s = performance.now();
    await rtN.load(structuredClone(patched));
    const ms = performance.now() - s;
    monitor.sampleNow('other');
    rtN.stop();
    return ms;
  };

  // Functional run: invariants measured here, timing not sampled.
  monitor.beginMeasuredSpan();
  const result = rt.patchScene(patched, [], []);
  monitor.endMeasuredSpan();
  for (let i = 0; i < 90; i++) rt.step(FIXED_DT, idle);
  const yAfter = rt.player!.position.y;
  const statePreserved = rt.state.playTimeSec > playBefore && rt.phase === 'running';
  rt.stop();

  for (let i = 0; i < T11_PROTOCOL.warmupIterationsPerPath; i++) {
    warmupPatchSamplesMs.push(await runPatchOnce());
    warmupLegacySamplesMs.push(await runLegacyOnce());
  }
  for (let i = 0; i < T11_PROTOCOL.measuredIterationsPerPath; i++) {
    patchSamplesMs.push(await runPatchOnce());
    legacySamplesMs.push(await runLegacyOnce());
  }
  const load = monitor.stop();

  const patchStats = summarize(patchSamplesMs);
  const legacyStats = summarize(legacySamplesMs);
  const patchMs = patchStats.min;
  const legacyReloadMs = legacyStats.min;

  return {
    gridCells: cells,
    patchMs,
    terrainPatched: result.terrainPatched,
    fullReload: result.fullReload,
    legacyReloadMs,
    speedup: patchMs > 0 ? legacyReloadMs / patchMs : 0,
    patchSamplesMs,
    legacySamplesMs,
    warmupPatchSamplesMs,
    warmupLegacySamplesMs,
    patchStats,
    legacyStats,
    speedupP50: patchStats.p50 > 0 ? legacyStats.p50 / patchStats.p50 : 0,
    load,
    playerYBefore: yBefore,
    playerYAfter: yAfter,
    expectedGroundY: yBefore + 2,
    statePreserved,
  };
}

export interface TerrainScalePoint {
  cells: number;
  vertices: number;
  /** Height data bytes held by the grid (Float32 tiles + splat). */
  gridBytes: number;
  chunkCount: number;
  chunkTriangles: number;
  chunkBuildMs: number;
  heightfieldBuildMs: number;
  runtimeLoadMs: number;
  frameStats: SampleStats;
}

export async function measureTerrainScale(cellsList = [65, 129, 257, 513], deadlineMs = 300_000): Promise<TerrainScalePoint[]> {
  const deadline = Date.now() + deadlineMs;
  const out: TerrainScalePoint[] = [];
  for (const cells of cellsList) {
    if (Date.now() > deadline) throw new PerfTimeoutError('terrain scale measurement exceeded deadline');
    const scene = buildTerrainScene(cells);
    const grid = scene.terrain.grid!;
    let gridBytes = 0;
    for (const tile of Object.values(grid.tiles)) gridBytes += tile.length * 4;
    for (const tile of Object.values(grid.splatTiles ?? {})) gridBytes += tile.length * 4;

    const c0 = performance.now();
    const chunks = buildAllChunks(grid, { x: 0, z: 0 });
    const chunkBuildMs = performance.now() - c0;
    const chunkTriangles = chunks.reduce((a, c) => a + c.indices.length / 3, 0);

    const world = new PhysicsWorld();
    await world.init();
    const h0 = performance.now();
    world.addHeightfield(grid);
    const heightfieldBuildMs = performance.now() - h0;

    const rt = new GameRuntime();
    const l0 = performance.now();
    await rt.load(structuredClone(scene));
    const runtimeLoadMs = performance.now() - l0;
    const samples: number[] = [];
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, scriptedInput(i));
    for (let i = 0; i < 120; i++) {
      const s = performance.now();
      rt.step(FIXED_DT, scriptedInput(i));
      samples.push(performance.now() - s);
    }
    rt.stop();
    out.push({
      cells,
      vertices: cells * cells,
      gridBytes,
      chunkCount: chunks.length,
      chunkTriangles,
      chunkBuildMs,
      heightfieldBuildMs,
      runtimeLoadMs,
      frameStats: summarize(samples, { frameTimeMs: true }),
    });
  }
  return out;
}

export { buildScaleScene };
export type { TerrainGrid };
export { generateTerrain };
