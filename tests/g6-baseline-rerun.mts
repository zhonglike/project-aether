// G6 U6 baseline rerun: re-measures VOX-14 streaming tiers with the
// EXACT methodology of tests/e2e-g6-voxel.mts (measureTier copied
// verbatim: same budgets, same drift, same M26 classifyRun
// thresholds, same functional invariants asserted per attempt) and
// APPENDS the new attempts to docs/evidence/g6/perf-baseline.json.
// U4 attempts are never removed or altered; the tier summary is
// recomputed as first VALID attempt across all attempts, else the
// last attempt (labelled). Purpose: TD-007 closure evidence needs
// at least one VALID timed sample (U4: all 9 attempts CONTAMINATED
// under VM oversubscription).
//
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/g6-baseline-rerun.mts [--tiers=2,4,6] [--attempts=3]
import * as fs from 'node:fs';
import * as os from 'node:os';
import {
  CHUNK_VOLUME, chunkKey, parseChunkKey, worldToChunk, chunkLocal, localIndex,
  getChunkBlocks,
} from '../packages/engine-core/src/index.js';
import { VoxelSession, meshChunkBlocks, meshHash } from '../packages/runtime/src/index.js';
import { LoadMonitor, classifyRun } from '../packages/perf-lab/src/index.js';
import { buildEmberIslesScene, EMBER_VOXEL_DB } from '../tools/build-g6-sample.mts';

let failures = 0;
function assert(cond: boolean, label: string): void {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ FAIL: ${label}`); }
}

const tiersArg = process.argv.find((a) => a.startsWith('--tiers='))?.slice('--tiers='.length);
const attemptsArg = process.argv.find((a) => a.startsWith('--attempts='))?.slice('--attempts='.length);
const profileArg = process.argv.find((a) => a.startsWith('--profile='))?.slice('--profile='.length);
const TIERS = tiersArg ? tiersArg.split(',').map(Number) : [2, 4, 6];
const MAX_ATTEMPTS = attemptsArg ? Number(attemptsArg) : 3;
// Budget profiles. 'full-cost' (default) is the U4 VOX-14 profile
// verbatim (meshBudgetMsPerStep 60000: steady steps pay full mesh
// cost; boundary steps spike by design). 'sliced' uses production
// session budgets (the VoxelSession defaults: mesh slice
// 8ms/step, 16 loads/step) so steady
// step times represent budget-sliced gameplay frames — the frame
// baseline G6_PLAN §6/§10 asks for. Classification thresholds
// (classifyRun DEFAULT_LOAD_THRESHOLDS) are identical for both;
// every attempt records its profile and budgets. Full-cost
// attempts are retained regardless of outcome.
const PROFILE = profileArg === 'sliced' ? 'sliced' : 'full-cost';
const PROFILE_BUDGETS = PROFILE === 'sliced'
  ? { hysteresis: 1, maxResidentChunks: 4096, loadPerStep: 16, meshBudgetMsPerStep: 8 }
  : { hysteresis: 1, maxResidentChunks: 4096, loadPerStep: 256, meshBudgetMsPerStep: 60_000 };
const COLD_STEP_CAP = PROFILE === 'sliced' ? 5000 : 60;

const emberScene = await buildEmberIslesScene();

async function settleUntil(session: VoxelSession, pred: () => boolean, maxSteps: number): Promise<number> {
  let steps = 0;
  while (steps < maxSteps) {
    if (pred()) return steps;
    await session.stepOnce();
    steps++;
  }
  return steps;
}

const percentile = (xs: number[], p: number): number => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
};
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const dist = (xs: number[]): Record<string, number> => ({
  n: xs.length,
  mean: Number(mean(xs).toFixed(3)),
  p50: Number(percentile(xs, 0.5).toFixed(3)),
  p95: Number(percentile(xs, 0.95).toFixed(3)),
  max: Number(Math.max(...xs).toFixed(3)),
});
const meshBytes = (session: VoxelSession): number => {
  let bytes = 0;
  for (const key of session.residentKeys) {
    const mesh = session.meshOf(key);
    if (mesh) {
      bytes += (mesh.positions.length + mesh.normals.length + mesh.uvs.length + mesh.indices.length) * 8;
      bytes += mesh.quads.length * 48;
    }
  }
  return bytes;
};

const TIER_BUDGETS = PROFILE_BUDGETS;

// Verbatim copy of measureTier from tests/e2e-g6-voxel.mts VOX-14.
const measureTier = async (radius: number, attempt: number): Promise<Record<string, unknown>> => {
  const monitor = new LoadMonitor();
  await monitor.start();
  monitor.beginMeasuredSpan();
  const heapBefore = process.memoryUsage().heapUsed;
  const session = new VoxelSession(emberScene, { loadRadius: radius, ...TIER_BUDGETS });
  const desired = (2 * radius + 1) ** 3;
  const coldT0 = performance.now();
  let coldSteps = 0;
  let coldLoadMs = 0;
  let coldMeshMs = 0;
  while (coldSteps < COLD_STEP_CAP) {
    const report = await session.stepOnce();
    coldSteps++;
    coldLoadMs += report.loadMs;
    coldMeshMs += report.meshMs;
    if (coldSteps % 5 === 0) monitor.sampleNow('measured');
    const view = session.voxelView();
    if (view.stats.residentCount === desired && view.stats.meshedCount === desired) break;
    await new Promise<void>((r) => setImmediate(r));
  }
  const coldWallMs = performance.now() - coldT0;
  const coldView = session.voxelView();
  assert(coldView.stats.residentCount === desired,
    `VOX-14 r=${radius} a${attempt}: cold load reaches full residency (${coldView.stats.residentCount}/${desired})`);
  assert(coldView.stats.meshedCount === desired, `VOX-14 r=${radius} a${attempt}: all resident chunks meshed after cold load`);

  const world = session.world();
  const keys = session.residentKeys;
  const decoded = new Map<string, Uint16Array>();
  let decodeCount = 0;
  const decode = (cx: number, cy: number, cz: number): Uint16Array => {
    const k = chunkKey(cx, cy, cz);
    let b = decoded.get(k);
    if (!b) {
      const r = getChunkBlocks(world, cx, cy, cz);
      b = r.ok ? r.value : new Uint16Array(CHUNK_VOLUME);
      decoded.set(k, b);
      decodeCount++;
    }
    return b;
  };
  for (const key of keys) {
    const c = parseChunkKey(key)!;
    decode(c.cx, c.cy, c.cz);
    decode(c.cx + 1, c.cy, c.cz); decode(c.cx - 1, c.cy, c.cz);
    decode(c.cx, c.cy + 1, c.cz); decode(c.cx, c.cy - 1, c.cz);
    decode(c.cx, c.cy, c.cz + 1); decode(c.cx, c.cy, c.cz - 1);
  }
  const sampler = (x: number, y: number, z: number): number => {
    const c = worldToChunk(x, y, z);
    const l = chunkLocal(x, y, z);
    return decode(c.cx, c.cy, c.cz)[localIndex(l.lx, l.ly, l.lz)]!;
  };
  const meshOne = (key: string): ReturnType<typeof meshChunkBlocks> => {
    const c = parseChunkKey(key)!;
    return meshChunkBlocks(decode(c.cx, c.cy, c.cz), c.cx, c.cy, c.cz, sampler, EMBER_VOXEL_DB, session.atlas);
  };
  for (const key of keys.slice(0, 8)) meshOne(key); // warmup
  const decodesBeforeTiming = decodeCount;
  const meshTimes: number[] = [];
  let sampledHashBad = 0;
  keys.forEach((key, i) => {
    const t0 = performance.now();
    const ref = meshOne(key);
    meshTimes.push(performance.now() - t0);
    if (i % Math.max(1, Math.floor(keys.length / 25)) === 0) {
      if (meshHash(session.meshOf(key)!) !== meshHash(ref)) sampledHashBad++;
    }
  });
  assert(decodeCount === decodesBeforeTiming,
    `VOX-14 r=${radius} a${attempt}: zero chunk decodes inside the timed mesh region (${decodesBeforeTiming} pre-decoded)`);
  assert(sampledHashBad === 0, `VOX-14 r=${radius} a${attempt}: sampled streamed meshes == reference at scale`);
  const meshDist = dist(meshTimes);
  assert((meshDist['mean'] as number) > 0, `VOX-14 r=${radius} a${attempt}: mesh mean ${(meshDist['mean'] as number).toFixed(3)}ms > 0`);

  const stepTimes: number[] = [];
  const loadTimes: number[] = [];
  const stepMeshTimes: number[] = [];
  const residentTrace: number[] = [];
  const STEADY_STEPS = 240;
  for (let i = 0; i < STEADY_STEPS; i++) {
    session.setBotVelocity({ x: 0.35, y: 0, z: 0.12 });
    const report = await session.stepOnce();
    stepTimes.push(report.stepMs);
    loadTimes.push(report.loadMs);
    stepMeshTimes.push(report.meshMs);
    residentTrace.push(report.resident);
    if (i % 10 === 0) monitor.sampleNow('measured');
    if (i % 20 === 19) await new Promise<void>((r) => setImmediate(r));
  }
  const stepDist = dist(stepTimes);
  assert((stepDist['p95'] as number) < 250, `VOX-14 r=${radius} a${attempt}: steady step p95 ${(stepDist['p95'] as number).toFixed(2)}ms < 250ms loose bound`);
  const minResident = Math.min(...residentTrace);
  const maxResident = Math.max(...residentTrace);
  assert(minResident >= desired, `VOX-14 r=${radius} a${attempt}: residency never drops below desired during drift (min ${minResident})`);
  assert(maxResident <= (2 * radius + 3) ** 3, `VOX-14 r=${radius} a${attempt}: residency bounded by hysteresis fringe (max ${maxResident})`);

  const view = session.voxelView();
  const derivedBytes = view.stats.decodedCached * CHUNK_VOLUME * 2 + meshBytes(session) + session.atlas.pixels.length;
  const heapAfter = process.memoryUsage().heapUsed;

  monitor.endMeasuredSpan();
  const load = monitor.stop();
  const p50 = percentile(stepTimes, 0.5);
  const pauseThreshold = Math.max(10 * p50, 5);
  const pausePct = (stepTimes.filter((t) => t > pauseThreshold).length / stepTimes.length) * 100;
  const totalSteps = coldSteps + STEADY_STEPS;
  const cls = classifyRun({
    completed: true, expectedSamples: totalSteps, actualSamples: totalSteps,
    measuredPauseFramePct: pausePct, load,
  });
  assert(cls.classification !== 'INVALID', `VOX-14 r=${radius} a${attempt}: run classification recorded (${cls.classification}: ${cls.reasons.join('; ')})`);
  console.log(`  VOX-14 r=${radius} a${attempt}: resident=${desired} cold=${coldWallMs.toFixed(0)}ms/${coldSteps} steps mesh mean=${(meshDist['mean'] as number).toFixed(3)} p95=${(meshDist['p95'] as number).toFixed(3)} max=${(meshDist['max'] as number).toFixed(3)} step avg=${(stepDist['mean'] as number).toFixed(2)} p95=${(stepDist['p95'] as number).toFixed(2)} mem=${(derivedBytes / 1048576).toFixed(2)}MiB class=${cls.classification}`);
  return {
    attempt,
    rerun: true,
    budgetProfile: PROFILE,
    coldStepCap: COLD_STEP_CAP,
    budgets: { loadRadius: radius, ...TIER_BUDGETS },
    coldLoad: {
      steps: coldSteps, wallMs: Number(coldWallMs.toFixed(1)),
      loadMsSum: Number(coldLoadMs.toFixed(1)), meshMsSum: Number(coldMeshMs.toFixed(1)),
      residentChunks: coldView.stats.residentCount, meshedChunks: coldView.stats.meshedCount,
      totalFaces: coldView.stats.totalFaces, totalVertices: coldView.stats.totalVertices,
    },
    meshGenerationMs: meshDist,
    meshTimingMethod: 'meshChunkBlocks over pre-decoded resident+face-neighbor blocks (decode excluded, counter-verified); 8-chunk warmup',
    steadyStep: {
      steps: STEADY_STEPS, stepMs: stepDist, loadMs: dist(loadTimes), meshMs: dist(stepMeshTimes),
      residentMin: minResident, residentMax: maxResident,
      pauseFramePct: Number(pausePct.toFixed(3)), pauseThresholdMs: Number(pauseThreshold.toFixed(3)),
    },
    memory: {
      derivedBytesEstimate: derivedBytes,
      derivedMiB: Number((derivedBytes / 1048576).toFixed(3)),
      decodedCachedChunks: view.stats.decodedCached,
      meshArrayBytes: meshBytes(session),
      atlasBytes: session.atlas.pixels.length,
      heapUsedDeltaBytes: heapAfter - heapBefore,
      formula: 'decodedCached*4096*2 (Uint16 blocks) + mesh arrays (positions+normals+uvs+indices)*8B + quads*48B + atlas RGBA bytes; JS object overhead excluded',
    },
    classification: cls.classification,
    classificationReasons: cls.reasons,
    load: load.summary ? {
      measuredAvailability: load.summary.measuredAvailability,
      minMeasuredAvailability: load.summary.minMeasuredAvailability,
      meanExternalCpuRatio: load.summary.meanExternalCpuRatio,
      meanLoadAvgPerCore: load.summary.meanLoadAvgPerCore,
      minFreeMemoryMiB: load.summary.minFreeMemoryMiB,
      parallelTaskState: load.parallelTaskState,
      cpuCount: load.cpuCount,
      samples: load.samples.length,
    } : null,
    worldHash: session.worldHashNow(),
  };
};

const baselinePath = 'docs/evidence/g6/perf-baseline.json';
const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as Record<string, unknown>;
const tiers = baseline['tiers'] as Record<string, Record<string, unknown>>;
// Preserve every rerun invocation's provenance: prior `rerun` blocks
// move into `rerunHistory` (append-only; attempts are never removed).
const rerunHistory: unknown[] = Array.isArray(baseline['rerunHistory']) ? baseline['rerunHistory'] as unknown[] : [];
if (baseline['rerun']) rerunHistory.push(baseline['rerun']);
const rerunInfo: Record<string, unknown> = {
  script: 'tests/g6-baseline-rerun.mts (U6; measureTier verbatim from tests/e2e-g6-voxel.mts VOX-14)',
  startedAt: new Date().toISOString(),
  loadAvgAtStart: os.loadavg(),
  tiersRequested: TIERS,
  maxAttemptsPerTier: MAX_ATTEMPTS,
  budgetProfile: PROFILE,
  coldStepCap: COLD_STEP_CAP,
  appendedAttempts: {} as Record<string, number[]>,
  dualRunRechecked: {} as Record<string, boolean>,
};

for (const radius of TIERS) {
  const tierKey = `radius${radius}`;
  const tier = tiers[tierKey]!;
  const attempts = tier['attempts'] as Array<Record<string, unknown>>;
  const nextAttempt = Math.max(...attempts.map((a) => a['attempt'] as number)) + 1;
  const appended: number[] = [];
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const rec = await measureTier(radius, nextAttempt + i);
    attempts.push(rec);
    appended.push(nextAttempt + i);
    // Persist after every attempt so an interruption loses nothing.
    const summary = attempts.find((r) => r['classification'] === 'VALID') ?? attempts[attempts.length - 1]!;
    tier['summaryAttempt'] = summary['attempt'];
    tier['coldLoad'] = summary['coldLoad'];
    tier['meshGenerationMs'] = summary['meshGenerationMs'];
    tier['steadyStep'] = summary['steadyStep'];
    tier['memory'] = summary['memory'];
    tier['classification'] = summary['classification'];
    tier['classificationReasons'] = summary['classificationReasons'];
    tier['load'] = summary['load'];
    tier['worldHash'] = summary['worldHash'];
    baseline['rerun'] = rerunInfo;
    baseline['rerunHistory'] = rerunHistory;
    fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2));
    console.log(`  persisted ${tierKey} attempt ${nextAttempt + i} (class=${rec['classification'] as string})`);
    if (rec['classification'] === 'VALID') break;
  }
  (rerunInfo['appendedAttempts'] as Record<string, number[]>)[tierKey] = appended;

  // Dual-run determinism recheck (functional, outside measured spans), same as VOX-14.
  const desired = (2 * radius + 1) ** 3;
  const twin = new VoxelSession(emberScene, { loadRadius: radius, ...TIER_BUDGETS });
  await settleUntil(twin, () => twin.voxelView().stats.meshedCount === desired, COLD_STEP_CAP);
  for (let i = 0; i < 60; i++) {
    twin.setBotVelocity({ x: 0.35, y: 0, z: 0.12 });
    await twin.stepOnce();
  }
  const probe = new VoxelSession(emberScene, { loadRadius: radius, ...TIER_BUDGETS });
  await settleUntil(probe, () => probe.voxelView().stats.meshedCount === desired, COLD_STEP_CAP);
  for (let i = 0; i < 60; i++) {
    probe.setBotVelocity({ x: 0.35, y: 0, z: 0.12 });
    await probe.stepOnce();
  }
  const keysEqual = JSON.stringify(twin.residentKeys) === JSON.stringify(probe.residentKeys);
  assert(keysEqual, `VOX-14 r=${radius}: dual-run resident key sets identical after identical drift (rerun)`);
  let twinHashBad = 0;
  const twinKeys = twin.residentKeys;
  for (let i = 0; i < twinKeys.length; i += Math.max(1, Math.floor(twinKeys.length / 20))) {
    const key = twinKeys[i]!;
    const a = twin.meshOf(key);
    const b = probe.meshOf(key);
    if ((a === null) !== (b === null) || (a && b && meshHash(a) !== meshHash(b))) twinHashBad++;
  }
  assert(twinHashBad === 0, `VOX-14 r=${radius}: dual-run sampled mesh hashes identical (rerun)`);
  assert(twin.worldHashNow() === probe.worldHashNow(), `VOX-14 r=${radius}: dual-run worldHash identical (rerun)`);
  (rerunInfo['dualRunRechecked'] as Record<string, boolean>)[tierKey] = keysEqual && twinHashBad === 0;
  baseline['rerun'] = rerunInfo;
    baseline['rerunHistory'] = rerunHistory;
  fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2));
}

rerunInfo['finishedAt'] = new Date().toISOString();
rerunInfo['loadAvgAtFinish'] = os.loadavg();
baseline['rerun'] = rerunInfo;
    baseline['rerunHistory'] = rerunHistory;
fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2));

const validTiers = TIERS.filter((r) => tiers[`radius${r}`]!['classification'] === 'VALID');
console.log(`\nRERUN DONE failures=${failures} validTiers=[${validTiers.join(',')}]`);
for (const r of TIERS) {
  const t = tiers[`radius${r}`]!;
  console.log(`  radius${r}: class=${t['classification'] as string} summaryAttempt=${t['summaryAttempt'] as number} attempts=${(t['attempts'] as unknown[]).length}`);
}
process.exit(failures === 0 ? 0 : 1);
