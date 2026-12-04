// M26 Perf Lab — real GameRuntime frame collection.
// Cold = fresh runtime: scene load (physics build, script compile) +
// first frames. Warm = steady-state stepping after warmup. Input is a
// deterministic script (walk/turn/jump cycle) so runs are comparable.
// Every wait is bounded: collection runs a fixed frame budget and throws
// PerfTimeoutError past a wall-clock deadline — never hangs.
import { FIXED_DT, GameRuntime, type InputFrame } from '@aether/runtime';
import type { SceneData } from '@aether/engine-core';
import { memorySnapshot } from './environment.js';
import type { LoadMonitor } from './load-monitor.js';
import { pauseStats, summarize, type PauseStats, type SampleStats } from './stats.js';

export class PerfTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PerfTimeoutError';
  }
}

export interface FrameRunResult {
  /** Scene load wall time (ms): physics build + script compile + spawn. */
  loadMs: number;
  /** Per-frame CPU time of rt.step(FIXED_DT) in ms (raw samples). */
  frameCpuMs: number[];
  frameStats: SampleStats;
  /** Host-pause statistics over the measured frames (canon v2). */
  pause: PauseStats;
  /** Memory before load / after warmup / at end (MiB). */
  memory: { beforeLoad: ReturnType<typeof memorySnapshot>; afterWarmup: ReturnType<typeof memorySnapshot>; atEnd: ReturnType<typeof memorySnapshot> };
  entityCount: number;
  npcCount: number;
  /** Player displacement over the run (proves the sim actually moved). */
  playerTravelMeters: number;
  scriptReports: number;
  events: number;
}

/** Deterministic input script: 2s forward, 0.5s turn, 1s sprint+jump... */
export function scriptedInput(frame: number): InputFrame {
  const t = frame % 240; // 4-second loop at 60Hz
  const held = new Set<string>();
  const pressed = new Set<string>();
  let lookYaw = 0;
  if (t < 120) held.add('moveForward');
  else if (t < 150) { held.add('moveForward'); lookYaw = 0.02; }
  else if (t < 210) { held.add('moveForward'); held.add('sprint'); }
  else held.add('moveLeft');
  if (t === 160) pressed.add('jump');
  if (t === 30) pressed.add('interact');
  return {
    held: held as InputFrame['held'],
    pressed: pressed as InputFrame['pressed'],
    lookYaw, lookPitch: 0,
  };
}

export interface FrameRunOptions {
  warmupFrames?: number;
  measuredFrames?: number;
  /** Wall-clock deadline for the whole run (ms). Default 120s. */
  deadlineMs?: number;
  inputFor?: (frame: number) => InputFrame;
  /** M26-ACTION-01: synchronous load sampling at frame-loop points
   * (an interval timer cannot fire while this loop blocks the event
   * loop). The measured loop is bracketed as a measured span. */
  loadMonitor?: LoadMonitor;
}

export async function runFrames(scene: SceneData, opts: FrameRunOptions = {}): Promise<FrameRunResult> {
  const warmup = opts.warmupFrames ?? 60;
  const measured = opts.measuredFrames ?? 300;
  const deadline = Date.now() + (opts.deadlineMs ?? 120_000);
  const inputFor = opts.inputFor ?? scriptedInput;
  const checkDeadline = (where: string) => {
    if (Date.now() > deadline) throw new PerfTimeoutError(`frame collection exceeded deadline at ${where}`);
  };

  const beforeLoad = memorySnapshot();
  const rt = new GameRuntime();
  const t0 = performance.now();
  await rt.load(structuredClone(scene));
  const loadMs = performance.now() - t0;
  checkDeadline('load');
  if (!rt.player) throw new Error('runtime has no player after load (scene lacks PlayerStart?)');
  const startPos = { ...rt.player.position };

  const mon = opts.loadMonitor;
  for (let i = 0; i < warmup; i++) {
    rt.step(FIXED_DT, inputFor(i));
    if (i % 30 === 0) { checkDeadline('warmup'); mon?.sampleNow('other'); }
  }
  const afterWarmup = memorySnapshot();
  const samples: number[] = [];
  mon?.beginMeasuredSpan();
  try {
    for (let i = 0; i < measured; i++) {
      const s = performance.now();
      rt.step(FIXED_DT, inputFor(warmup + i));
      samples.push(performance.now() - s);
      if (i % 30 === 0) { checkDeadline('measured'); mon?.sampleNow('measured'); }
    }
  } finally {
    mon?.endMeasuredSpan();
  }
  const atEnd = memorySnapshot();
  const endPos = rt.player.position;
  const travel = Math.hypot(endPos.x - startPos.x, endPos.z - startPos.z);
  const result: FrameRunResult = {
    loadMs,
    frameCpuMs: samples,
    frameStats: summarize(samples, { frameTimeMs: true }),
    pause: pauseStats(samples),
    memory: { beforeLoad, afterWarmup, atEnd },
    entityCount: Object.keys(scene.entities).length,
    npcCount: rt.npcs.size,
    playerTravelMeters: travel,
    scriptReports: rt.scriptReports.length,
    events: rt.events.length,
  };
  rt.stop();
  return result;
}

export interface ColdWarmResult {
  cold: FrameRunResult;
  warm: FrameRunResult;
}

/** Cold run = first runtime in this process (includes Rapier WASM init on
 * first ever load); warm run = second runtime, same scene. */
export async function runColdWarm(scene: SceneData, opts: FrameRunOptions = {}): Promise<ColdWarmResult> {
  const cold = await runFrames(scene, opts);
  const warm = await runFrames(scene, opts);
  return { cold, warm };
}
