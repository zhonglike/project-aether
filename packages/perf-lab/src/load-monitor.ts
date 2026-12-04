// M26-ACTION-01 — Benchmark load contamination control.
//
// A benchmark number is only evidence if the machine was not busy doing
// something else while it was measured. This module samples system load
// during a benchmark run and classifies the run:
//
//   VALID        — completed, samples complete, load within thresholds.
//   CONTAMINATED — completed but load exceeded a threshold. The run is
//                  RETAINED and reported, never silently dropped, and
//                  never mixed into pass claims.
//   INVALID      — did not complete (error/timeout), samples
//                  incomplete, or load telemetry unavailable (formal
//                  claims are impossible without it).
//
// Sampling is synchronous at frame-loop sample points (the frame
// collector calls sampleNow() every 30 frames): a setInterval timer
// cannot fire while the synchronous frame loop blocks the event loop
// (calibration 2026-12-04: interval-only sampling produced exactly one
// sample per run). Samples are phase-tagged ('measured' vs 'other').
//
// Primary contamination signal: measured-window CPU availability =
// own-process CPU time / wall time across the measured-frame windows.
// The frame loop is a busy loop, so an uncontended process holds
// availability near its idle band; quota throttling / external
// competition starves it measurably. Calibration (2026-12-04, this VM
// class: 4 vCPU visible, ~1.5-core quota; warm stats, scale-medium,
// 2400 frames — full table in docs/M26_PERF_LAB.md):
//   idle:        availability 0.83–0.88, worst span 0.77–0.88,
//                warm p95 0.19–0.29 ms (mutually reproducible)
//   1 CPU burner: availability 0.43–0.46, p99 degrades 4–7x
//                (breaks the reproducibility gate) -> must flag
//   2 burners:   availability 0.29–0.31, p95 ~1.6x idle
//   4 burners:   availability 0.13–0.15, p95 ~13x idle
// Mean external CPU share: idle 0.20–0.31, 1 burner 0.47–0.55.
// The 1-minute load average is recorded but NOT gated: it is a lagging
// EMA (idle run right after burners stopped still read 1.67/core with
// clean p95), and under cgroup quota throttled tasks leave the
// runnable queue. Peak external share is recorded but not gated:
// single short samples during async 'other' phases spike to 0.85 even
// when idle. Browser-safe: node:os is loaded dynamically; without it
// the window reports telemetry 'unavailable' and classification is
// INVALID.
import { canonicalStringify, sha256Hex } from '@aether/engine-core';

export type LoadPhase = 'measured' | 'other';

export interface LoadSample {
  /** ms since window start. */
  tMs: number;
  phase: LoadPhase;
  /** Fraction of total CPU capacity busy (all cores, all processes). */
  systemBusyRatio: number;
  /** Fraction of total CPU capacity used by this process. */
  ownCpuRatio: number;
  /** systemBusy - own, clamped >= 0: capacity consumed by others. */
  externalCpuRatio: number;
  loadAvg1m: number;
  loadAvgPerCore: number;
  freeMemoryMiB: number;
  processRssMiB: number;
}

export interface LoadWindowSummary {
  meanSystemBusyRatio: number;
  meanOwnCpuRatio: number;
  meanExternalCpuRatio: number;
  maxExternalCpuRatio: number;
  meanLoadAvgPerCore: number;
  maxLoadAvgPerCore: number;
  minFreeMemoryMiB: number;
  /** Own CPU / wall across measured-phase spans (1 = never starved). */
  measuredAvailability: number | null;
  /** Worst single measured span availability (per scene run). */
  minMeasuredAvailability: number | null;
  measuredSpans: number;
}

export interface LoadWindow {
  telemetry: 'available' | 'unavailable';
  startedAt: string;
  endedAt: string;
  durationMs: number;
  sampleIntervalMs: number;
  cpuCount: number;
  samples: LoadSample[];
  summary: LoadWindowSummary | null;
  /** 'external-load-present' when other work measurably shared the CPU. */
  parallelTaskState: 'none-detected' | 'external-load-present' | 'unknown';
}

export interface LoadThresholds {
  /** Overall measured-window CPU availability floor (primary gate). */
  minMeasuredAvailability: number;
  /** Worst single measured-span availability floor. */
  minSpanAvailability: number;
  /** Mean external CPU share (fraction of total capacity) ceiling. */
  maxMeanExternalCpuRatio: number;
  /** Free-memory floor during the window (MiB). */
  minFreeMemoryMiB: number;
  /** Host-pause frame-fraction ceiling (percent of measured frames,
   * worst scene). Pauses threaten gated percentiles by count: at
   * 4800 frames p99 rests on 48 tail samples; 0.5% = 24 pause frames
   * is half that support. (Ms-share is scale-distorted: 2 pauses in
   * a 0.03ms scene are 25% of summed ms yet move no percentile.) */
  maxPauseFramePct: number;
}

/** Calibrated thresholds — basis in docs/M26_PERF_LAB.md (measured
 * noise table, 2026-12-04). Floors sit between the idle band
 * (availability 0.83–0.88, worst span ≥0.77, mean external ≤0.31)
 * and the 1-burner band (availability ≤0.46, mean external ≥0.47)
 * whose p99 already breaks the reproducibility gate — contaminated
 * runs are flagged before their numbers can pass as clean evidence. */
export const DEFAULT_LOAD_THRESHOLDS: LoadThresholds = {
  minMeasuredAvailability: 0.7,
  minSpanAvailability: 0.6,
  maxMeanExternalCpuRatio: 0.4,
  minFreeMemoryMiB: 256,
  maxPauseFramePct: 0.5,
};

export interface FormalMethodology {
  processWarmup: { warmupFrames: number; measuredFrames: number };
  warmupFrames: number;
  measuredFrames: number;
  requiredValidRuns: number;
  maxAttempts: number;
  loadSampleIntervalMs: number;
  thresholds: LoadThresholds;
  tolerance: { relative: number; p50FloorMs: number; absFloorMs: number };
}

/** Fixed formal-benchmark methodology (M26-ACTION-01). Changing any
 * field changes methodologyHash; reports carry the hash so runs under
 * different methodologies are never compared as equals. */
export const FORMAL_METHODOLOGY: FormalMethodology = {
  // Process warmup on a mid-scale scene: settles JIT + Rapier WASM
  // tier-up paths used at scale before measured scenes (v2).
  processWarmup: { warmupFrames: 120, measuredFrames: 1200 },
  warmupFrames: 120,
  // v2: 9600 (was 2400) — tail percentiles rest on ~96 samples above
  // p99 instead of ~24, halving quantile standard error; justified by
  // the v1 formal-run p99 cliff evidence (docs/M26_PERF_LAB.md).
  measuredFrames: 9600,
  requiredValidRuns: 3,
  // Bounded attempts: contamination is intermittent environmental
  // throttling; the gate (3 VALID, pairwise within tolerance) is
  // unchanged, every attempt is retained (v2: 5 -> 8 after a
  // 2-VALID/3-CONTAMINATED attempt series under heavy ambient load).
  maxAttempts: 8,
  loadSampleIntervalMs: 250,
  thresholds: DEFAULT_LOAD_THRESHOLDS,
  tolerance: { relative: 0.25, p50FloorMs: 0.1, absFloorMs: 0.5 },
};

export function methodologyHash(m: FormalMethodology = FORMAL_METHODOLOGY): string {
  return sha256Hex(canonicalStringify(m));
}

export type RunClass = 'VALID' | 'CONTAMINATED' | 'INVALID';

export interface RunClassification {
  classification: RunClass;
  reasons: string[];
}

export interface ClassifyRunInput {
  completed: boolean;
  error?: string;
  timedOut?: boolean;
  /** Total measured frames expected across scenes (completeness gate). */
  expectedSamples?: number;
  actualSamples?: number;
  /** Worst scene host-pause frame fraction (percent of frames). */
  measuredPauseFramePct?: number | undefined;
  load: LoadWindow | null;
  thresholds?: LoadThresholds | undefined;
}

export function classifyRun(input: ClassifyRunInput): RunClassification {
  const thresholds = input.thresholds ?? DEFAULT_LOAD_THRESHOLDS;
  const invalid: string[] = [];
  if (!input.completed) {
    invalid.push(input.timedOut ? `run timed out${input.error ? `: ${input.error}` : ''}` : `run did not complete${input.error ? `: ${input.error}` : ''}`);
  }
  if (input.expectedSamples !== undefined && input.actualSamples !== undefined && input.actualSamples < input.expectedSamples) {
    invalid.push(`incomplete samples: ${input.actualSamples} of ${input.expectedSamples} measured frames`);
  }
  if (!input.load || input.load.telemetry !== 'available' || !input.load.summary) {
    invalid.push('load telemetry unavailable: formal reproducibility claims require recorded CPU/memory/load state');
  } else if (input.load.summary.measuredAvailability === null) {
    invalid.push('no measured-window load samples: contamination during measured frames cannot be ruled out');
  }
  if (invalid.length > 0) return { classification: 'INVALID', reasons: invalid };

  const s = input.load!.summary!;
  const contaminated: string[] = [];
  if (s.measuredAvailability !== null && s.measuredAvailability < thresholds.minMeasuredAvailability) {
    contaminated.push(`measured-window CPU availability ${s.measuredAvailability.toFixed(2)} below ${thresholds.minMeasuredAvailability} floor (process starved during measured frames)`);
  }
  if (s.minMeasuredAvailability !== null && s.minMeasuredAvailability < thresholds.minSpanAvailability) {
    contaminated.push(`worst measured-span CPU availability ${s.minMeasuredAvailability.toFixed(2)} below ${thresholds.minSpanAvailability} floor`);
  }
  if (s.meanExternalCpuRatio > thresholds.maxMeanExternalCpuRatio) {
    contaminated.push(`mean external CPU share ${(s.meanExternalCpuRatio * 100).toFixed(1)}% exceeds ${(thresholds.maxMeanExternalCpuRatio * 100).toFixed(0)}% ceiling`);
  }
  if (s.minFreeMemoryMiB < thresholds.minFreeMemoryMiB) {
    contaminated.push(`free memory fell to ${Math.round(s.minFreeMemoryMiB)}MiB, below ${thresholds.minFreeMemoryMiB}MiB floor`);
  }
  if (input.measuredPauseFramePct !== undefined && input.measuredPauseFramePct > thresholds.maxPauseFramePct) {
    contaminated.push(`host pauses hit ${input.measuredPauseFramePct.toFixed(2)}% of measured frames (worst scene), above ${thresholds.maxPauseFramePct}% pause budget (environment throttled the run)`);
  }
  if (contaminated.length > 0) return { classification: 'CONTAMINATED', reasons: contaminated };
  return { classification: 'VALID', reasons: ['completed with complete samples; measured-window availability and external load within calibrated thresholds'] };
}

interface OsCpuTimes { user: number; nice: number; sys: number; idle: number; irq: number }
interface OsLike {
  cpus(): { times: OsCpuTimes }[];
  loadavg(): number[];
  freemem(): number;
}

async function loadOs(): Promise<OsLike | null> {
  try {
    const spec = 'node:os';
    return (await import(/* @vite-ignore */ spec)) as OsLike;
  } catch {
    return null;
  }
}

function cpuTotals(os: OsLike): { busy: number; total: number; count: number } {
  let busy = 0;
  let total = 0;
  const cpus = os.cpus();
  for (const c of cpus) {
    const t = c.times;
    const sum = t.user + t.nice + t.sys + t.idle + t.irq;
    total += sum;
    busy += sum - t.idle;
  }
  return { busy, total, count: cpus.length };
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

interface SpanMark { wallMs: number; ownCpuUs: number }

/** Samples system load until stop() is called. Drive it synchronously
 * from the frame loop via sampleNow(phase); an interval timer also
 * samples during async phases (worldgen awaits etc.). */
export class LoadMonitor {
  private os: OsLike | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAtMs = 0;
  private startedAtIso = '';
  private prevCpu: { busy: number; total: number } | null = null;
  private prevOwn: { user: number; system: number } | null = null;
  private prevWallMs = 0;
  private samples: LoadSample[] = [];
  private cpuCount = 0;
  private phase: LoadPhase = 'other';
  private spanStart: SpanMark | null = null;
  private spanAvailabilities: number[] = [];
  private measuredOwnUs = 0;
  private measuredWallMs = 0;
  readonly intervalMs: number;

  constructor(intervalMs: number = FORMAL_METHODOLOGY.loadSampleIntervalMs) {
    this.intervalMs = intervalMs;
  }

  async start(): Promise<void> {
    this.os = await loadOs();
    this.startedAtMs = Date.now();
    this.startedAtIso = new Date(this.startedAtMs).toISOString();
    if (!this.os) return;
    const totals = cpuTotals(this.os);
    this.cpuCount = totals.count;
    this.prevCpu = { busy: totals.busy, total: totals.total };
    this.prevOwn = this.ownCpu();
    this.prevWallMs = performance.now();
    this.timer = setInterval(() => this.sampleNow(this.phase), this.intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private ownCpu(): { user: number; system: number } | null {
    const proc = (globalThis as { process?: { cpuUsage?: () => { user: number; system: number } } }).process;
    return proc?.cpuUsage?.() ?? null;
  }

  /** Mark the start/end of a measured-frame span. Availability is
   * computed per span from own-CPU vs wall deltas. */
  beginMeasuredSpan(): void {
    this.phase = 'measured';
    const own = this.ownCpu();
    this.spanStart = own ? { wallMs: performance.now(), ownCpuUs: own.user + own.system } : null;
    this.sampleNow('measured');
  }

  endMeasuredSpan(): void {
    this.sampleNow('measured');
    const own = this.ownCpu();
    if (this.spanStart && own) {
      const wallMs = performance.now() - this.spanStart.wallMs;
      const ownUs = own.user + own.system - this.spanStart.ownCpuUs;
      if (wallMs > 0) {
        this.spanAvailabilities.push(Math.min(1, Math.max(0, ownUs / (wallMs * 1000))));
        this.measuredOwnUs += ownUs;
        this.measuredWallMs += wallMs;
      }
    }
    this.spanStart = null;
    this.phase = 'other';
  }

  sampleNow(phase: LoadPhase = this.phase): void {
    if (!this.os || !this.prevCpu) return;
    const nowMs = performance.now();
    const wallDeltaMs = nowMs - this.prevWallMs;
    const totals = cpuTotals(this.os);
    const totalDelta = totals.total - this.prevCpu.total;
    const busyDelta = totals.busy - this.prevCpu.busy;
    const systemBusyRatio = totalDelta > 0 ? busyDelta / totalDelta : 0;
    const own = this.ownCpu();
    let ownCpuRatio = 0;
    if (own && this.prevOwn && wallDeltaMs > 0 && this.cpuCount > 0) {
      const ownDeltaUs = (own.user - this.prevOwn.user) + (own.system - this.prevOwn.system);
      ownCpuRatio = ownDeltaUs / (wallDeltaMs * 1000 * this.cpuCount);
    }
    this.prevOwn = own ?? this.prevOwn;
    this.prevCpu = { busy: totals.busy, total: totals.total };
    this.prevWallMs = nowMs;
    const load1 = this.os.loadavg()[0] ?? 0;
    const proc = (globalThis as { process?: { memoryUsage?: () => { rss: number } } }).process;
    this.samples.push({
      tMs: Math.round(Date.now() - this.startedAtMs),
      phase,
      systemBusyRatio: round4(Math.min(1, Math.max(0, systemBusyRatio))),
      ownCpuRatio: round4(Math.min(1, Math.max(0, ownCpuRatio))),
      externalCpuRatio: round4(Math.min(1, Math.max(0, systemBusyRatio - ownCpuRatio))),
      loadAvg1m: round4(load1),
      loadAvgPerCore: round4(this.cpuCount > 0 ? load1 / this.cpuCount : 0),
      freeMemoryMiB: Math.round((this.os.freemem() / 1048576) * 100) / 100,
      processRssMiB: proc?.memoryUsage ? Math.round((proc.memoryUsage().rss / 1048576) * 100) / 100 : 0,
    });
  }

  stop(): LoadWindow {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.spanStart) this.endMeasuredSpan();
    const endedAtMs = Date.now();
    if (!this.os) {
      return {
        telemetry: 'unavailable',
        startedAt: this.startedAtIso,
        endedAt: new Date(endedAtMs).toISOString(),
        durationMs: endedAtMs - this.startedAtMs,
        sampleIntervalMs: this.intervalMs,
        cpuCount: 0,
        samples: [],
        summary: null,
        parallelTaskState: 'unknown',
      };
    }
    this.sampleNow('other');
    const s = this.samples;
    const mean = (f: (x: LoadSample) => number) => (s.length ? s.reduce((a, x) => a + f(x), 0) / s.length : 0);
    const summary: LoadWindowSummary = {
      meanSystemBusyRatio: round4(mean((x) => x.systemBusyRatio)),
      meanOwnCpuRatio: round4(mean((x) => x.ownCpuRatio)),
      meanExternalCpuRatio: round4(mean((x) => x.externalCpuRatio)),
      maxExternalCpuRatio: round4(s.length ? Math.max(...s.map((x) => x.externalCpuRatio)) : 0),
      meanLoadAvgPerCore: round4(mean((x) => x.loadAvgPerCore)),
      maxLoadAvgPerCore: round4(s.length ? Math.max(...s.map((x) => x.loadAvgPerCore)) : 0),
      minFreeMemoryMiB: s.length ? Math.min(...s.map((x) => x.freeMemoryMiB)) : 0,
      measuredAvailability: this.measuredWallMs > 0 ? round4(Math.min(1, this.measuredOwnUs / (this.measuredWallMs * 1000))) : null,
      minMeasuredAvailability: this.spanAvailabilities.length ? round4(Math.min(...this.spanAvailabilities)) : null,
      measuredSpans: this.spanAvailabilities.length,
    };
    return {
      telemetry: 'available',
      startedAt: this.startedAtIso,
      endedAt: new Date(endedAtMs).toISOString(),
      durationMs: endedAtMs - this.startedAtMs,
      sampleIntervalMs: this.intervalMs,
      cpuCount: this.cpuCount,
      samples: s,
      summary,
      parallelTaskState: summary.meanExternalCpuRatio > 0.02 ? 'external-load-present' : 'none-detected',
    };
  }
}
