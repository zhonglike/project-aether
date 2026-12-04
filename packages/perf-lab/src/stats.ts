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

/** Reproducibility tolerance (M26 canon, revised after two-run evidence
 * attempts — see docs/M26_PERF_LAB.md "Tolerance"):
 * - p50: 25% relative deviation OR 0.1 ms absolute (frame work here is
 *   0.05–1 ms; at the 50 µs scale a relative-only gate measures
 *   scheduler jitter on the shared core, not the system under test).
 * - mean/p95/p99: 25% relative OR 0.5 ms absolute, whichever is larger.
 * - max: reported but NOT gated. A single-sample worst case on a
 *   shared-core VM is dominated by GC/scheduler pauses (observed
 *   0.5 ms vs 52 ms for identical work); p99 is the gated tail metric.
 * - min: not gated (single-sample, timer-resolution bound).
 * - exact-count fields must match exactly.
 * Measurement hygiene (benchmark.ts): a discarded process warm-up run
 * settles JIT/WASM before measured scenes, and measured windows are
 * 1200 frames so percentiles rest on a stable sample. */
export const TIMING_TOLERANCE = 0.25;
export const TIMING_ABS_FLOOR_MS = 0.5;
export const TIMING_P50_FLOOR_MS = 0.1;
const GATED_RELATIVE_FIELDS: (keyof SampleStats)[] = ['p50'];
const GATED_FLOOR_FIELDS: (keyof SampleStats)[] = ['mean', 'p95', 'p99'];

export function compareStats(
  a: SampleStats,
  b: SampleStats,
  opts?: { tolerance?: number; exactFields?: (keyof SampleStats)[]; absFloorMs?: number },
): ToleranceResult {
  const tol = opts?.tolerance ?? TIMING_TOLERANCE;
  const floor = opts?.absFloorMs ?? TIMING_ABS_FLOOR_MS;
  const exact = new Set<string>(opts?.exactFields ?? ['count']);
  const deviations: Record<string, number> = {};
  const failures: string[] = [];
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
    }
    // min/max: deviations recorded, not gated (see canon above).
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
