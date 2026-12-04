// M26 Perf Lab — sample statistics (percentiles, tolerance comparison).
// Percentile method: nearest-rank on sorted samples (deterministic, no
// interpolation surprises). All functions are pure.

export interface SampleStats {
  count: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  /** Frames per second derived from mean frame time (frame-time series only). */
  fpsFromMean?: number;
  /** FPS at p95 frame time (the "1% low"-style sustained rate). */
  fpsFromP95?: number;
}

export function percentile(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  const rank = Math.ceil((q / 100) * sortedAsc.length);
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, rank - 1));
  return sortedAsc[idx]!;
}

/** Median (nearest-rank p50) of a sample set; 0 for empty. */
export function median(samples: number[]): number {
  if (samples.length === 0) return 0;
  return percentile([...samples].sort((a, b) => a - b), 50);
}

export function summarize(samples: number[], opts?: { frameTimeMs?: boolean }): SampleStats {
  const clean = samples.filter((s) => Number.isFinite(s));
  if (clean.length === 0) {
    return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0 };
  }
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mean = sum / sorted.length;
  const stats: SampleStats = {
    count: sorted.length,
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
    mean,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
  };
  if (opts?.frameTimeMs) {
    stats.fpsFromMean = mean > 0 ? 1000 / mean : 0;
    stats.fpsFromP95 = stats.p95 > 0 ? 1000 / stats.p95 : 0;
  }
  return stats;
}

export interface ToleranceResult {
  ok: boolean;
  /** Relative deviation |a-b| / max(|a|,|b|,epsilon) per compared field. */
  deviations: Record<string, number>;
  failures: string[];
}

/** Host-pause statistics for a frame-time series. A pause frame is
 * > max(10 x p50, 5ms): at product frame scales (p50 0.1–1ms) such
 * frames are host starvation (quota throttle / steal), not product
 * work — calibration 2026-12-04: ~50ms pauses at random frames, GC
 * scavenges <=3.2ms (--trace-gc), guest cgroup nr_throttled = 0
 * (quota enforced above guest visibility). Pause share = pause ms /
 * total measured ms. */
export interface PauseStats {
  thresholdMs: number;
  pauseFrames: number;
  pauseMs: number;
  pauseSharePct: number;
  /** Pause frames as percent of measured frames (budget metric:
   * pauses threaten gated percentiles by count, not by ms share —
   * 2 pauses in a 0.03ms-p50 scene are 25% of summed ms yet cannot
   * move p99 at n=4800; 31 pauses at scale can). */
  pauseFramePct: number;
}

export function pauseStats(samples: number[]): PauseStats {
  const clean = samples.filter((s) => Number.isFinite(s));
  if (clean.length === 0) return { thresholdMs: 5, pauseFrames: 0, pauseMs: 0, pauseSharePct: 0, pauseFramePct: 0 };
  const stats = summarize(clean);
  const thresholdMs = Math.max(10 * stats.p50, 5);
  let pauseFrames = 0;
  let pauseMs = 0;
  let total = 0;
  for (const s of clean) {
    total += s;
    if (s > thresholdMs) { pauseFrames++; pauseMs += s; }
  }
  return {
    thresholdMs: round3(thresholdMs),
    pauseFrames,
    pauseMs: round3(pauseMs),
    pauseSharePct: total > 0 ? round3((pauseMs / total) * 100) : 0,
    pauseFramePct: round3((pauseFrames / clean.length) * 100),
  };
}

/** Reproducibility tolerance (M26 canon v2, revised after the
 * ACTION-01 formal-run evidence — see docs/M26_PERF_LAB.md):
 * - p50: 25% relative deviation OR 0.1 ms absolute (frame work here is
 *   0.05–1 ms; at the 50 µs scale a relative-only gate measures
 *   scheduler jitter on the shared core, not the system under test).
 * - mean/p95: 25% relative OR 0.5 ms absolute, whichever is larger.
 * - p99: 25% relative OR 1.0 ms absolute, and only when host pauses
 *   are negligible in both runs (pause share < 1% of measured wall).
 *   The 1.0ms floor is calibrated from measured cross-run noise:
 *   five clean VALID formal runs at 2000 entities measured p99
 *   1.55/1.68/1.71/1.90/2.33ms (max pairwise diff 0.78ms, zero pause
 *   frames) while p50/p95/mean stayed within 15% — the 2–3ms tail
 *   continuum's density varies run to run (physics/NPC work mix +
 *   sub-pause micro-throttling), so a 0.5ms floor gates environment
 *   noise, not product behavior. The 1.0ms floor still fails a
 *   >=1.6x tail regression at this scale. At scale on a
 *   quota-throttled VM ~1% of frames can also be ~50ms host pauses,
 *   putting p99 on a cliff; when pause-dominated, p99 is reported
 *   with its cross-run spread and the tail claim rests on p95 + the
 *   pause budget (pause frame fraction > 0.5% classifies the run
 *   CONTAMINATED).
 * - max: reported but NOT gated. A single-sample worst case on a
 *   shared-core VM is dominated by GC/scheduler pauses (observed
 *   0.5 ms vs 52 ms for identical work); p99 is the gated tail metric
 *   where pause share permits.
 * - min: not gated (single-sample, timer-resolution bound).
 * - exact-count fields must match exactly.
 * Measurement hygiene (benchmark.ts): a discarded process warm-up run
 * settles JIT/WASM before measured scenes; formal measured windows
 * are 4800 frames (methodology v2) so percentiles rest on a stable
 * sample. */
export const TIMING_TOLERANCE = 0.25;
export const TIMING_ABS_FLOOR_MS = 0.5;
export const TIMING_P50_FLOOR_MS = 0.1;
/** p99 absolute floor (canon v2 calibration, see above). */
export const TIMING_P99_FLOOR_MS = 1.0;
/** Pause share (percent of measured wall) below which p99 is gated. */
export const P99_PAUSE_GATE_SHARE_PCT = 1;
const GATED_RELATIVE_FIELDS: (keyof SampleStats)[] = ['p50'];
const GATED_FLOOR_FIELDS: (keyof SampleStats)[] = ['mean', 'p95'];

export function compareStats(
  a: SampleStats,
  b: SampleStats,
  opts?: { tolerance?: number; exactFields?: (keyof SampleStats)[]; absFloorMs?: number; pauseSharePctA?: number; pauseSharePctB?: number },
): ToleranceResult {
  const tol = opts?.tolerance ?? TIMING_TOLERANCE;
  const floor = opts?.absFloorMs ?? TIMING_ABS_FLOOR_MS;
  const exact = new Set<string>(opts?.exactFields ?? ['count']);
  const deviations: Record<string, number> = {};
  const failures: string[] = [];
  // p99 gate applies only when host pauses are negligible in BOTH
  // runs (canon v2). Missing pause data = 0 (legacy reports gate p99).
  const p99Gated = (opts?.pauseSharePctA ?? 0) < P99_PAUSE_GATE_SHARE_PCT && (opts?.pauseSharePctB ?? 0) < P99_PAUSE_GATE_SHARE_PCT;
  const fields: (keyof SampleStats)[] = ['count', 'min', 'max', 'mean', 'p50', 'p95', 'p99'];
  for (const f of fields) {
    const av = a[f] as number;
    const bv = b[f] as number;
    const dev = Math.abs(av - bv) / Math.max(Math.abs(av), Math.abs(bv), 1e-9);
    deviations[f] = dev;
    if (exact.has(f)) {
      if (av !== bv) failures.push(`${f}: exact mismatch ${av} vs ${bv}`);
    } else if (GATED_RELATIVE_FIELDS.includes(f)) {
      if (dev > tol && Math.abs(av - bv) > TIMING_P50_FLOOR_MS) {
        failures.push(`${f}: deviation ${(dev * 100).toFixed(1)}% exceeds ${(tol * 100).toFixed(0)}% and ${TIMING_P50_FLOOR_MS}ms floor (${av} vs ${bv})`);
      }
    } else if (GATED_FLOOR_FIELDS.includes(f)) {
      if (dev > tol && Math.abs(av - bv) > floor) {
        failures.push(`${f}: deviation ${(dev * 100).toFixed(1)}% exceeds ${(tol * 100).toFixed(0)}% and ${floor}ms floor (${av} vs ${bv})`);
      }
    } else if (f === 'p99' && p99Gated) {
      if (dev > tol && Math.abs(av - bv) > TIMING_P99_FLOOR_MS) {
        failures.push(`${f}: deviation ${(dev * 100).toFixed(1)}% exceeds ${(tol * 100).toFixed(0)}% and ${TIMING_P99_FLOOR_MS}ms p99 floor (${av} vs ${bv})`);
      }
    }
    // min/max: deviations recorded, not gated (see canon above).
    // p99 with pause share >= 1%: recorded, not gated (canon v2).
  }
  return { ok: failures.length === 0, deviations, failures };
}

/** Round to a stable precision for report storage (keeps hashes stable
 * against float formatting noise). */
export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function roundedStats(s: SampleStats): SampleStats {
  const out: SampleStats = {
    count: s.count,
    min: round3(s.min), max: round3(s.max), mean: round3(s.mean),
    p50: round3(s.p50), p95: round3(s.p95), p99: round3(s.p99),
  };
  if (s.fpsFromMean !== undefined) out.fpsFromMean = round3(s.fpsFromMean);
  if (s.fpsFromP95 !== undefined) out.fpsFromP95 = round3(s.fpsFromP95);
  return out;
}
