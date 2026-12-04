// M32 QA Lab — environment fingerprint for test runs.
//
// Every QA run binds its results to a fingerprint so that "same code,
// different result" is attributable: if the fingerprint changed, the
// environment changed; if it did not, the code or the test changed.
// The fingerprint hash covers stable environment facts only (not
// timestamps or memory readings, which are recorded separately).
import { sha256Hex } from '@aether/engine-core';
import { memorySnapshot } from '@aether/perf-lab';

export interface EnvironmentFacts {
  node: string;
  platform: string;
  arch: string;
  cpuCount: number;
  cpuModel: string;
  totalMemoryMiB: number;
  /** Renderer string when a browser was involved ('' otherwise). */
  renderer: string;
  /** Repository HEAD the run executed against ('' when unknown). */
  repoHead: string;
  /** Extra caller-supplied stable facts (tool versions etc.). */
  extra: Record<string, string>;
}

export interface EnvironmentFingerprint {
  facts: EnvironmentFacts;
  /** sha256 over the canonical facts JSON. */
  hash: string;
  /** Volatile readings, recorded but not hashed. */
  volatile: { rssMiB: number; heapUsedMiB: number; loadAvg1m: number };
  capturedAt: string;
}

interface OsLike {
  cpus(): { model: string }[];
  totalmem(): number;
  loadavg(): number[];
}

async function loadOs(): Promise<OsLike | null> {
  try {
    const spec = 'node:os';
    return (await import(/* @vite-ignore */ spec)) as OsLike;
  } catch {
    return null;
  }
}

export function fingerprintFromFacts(facts: EnvironmentFacts, volatile?: EnvironmentFingerprint['volatile']): EnvironmentFingerprint {
  const canonical = JSON.stringify({
    node: facts.node, platform: facts.platform, arch: facts.arch,
    cpuCount: facts.cpuCount, cpuModel: facts.cpuModel,
    totalMemoryMiB: facts.totalMemoryMiB, renderer: facts.renderer,
    repoHead: facts.repoHead,
    extra: Object.fromEntries(Object.entries(facts.extra).sort(([a], [b]) => a.localeCompare(b))),
  });
  return {
    facts,
    hash: sha256Hex(canonical),
    volatile: volatile ?? { rssMiB: 0, heapUsedMiB: 0, loadAvg1m: 0 },
    capturedAt: new Date().toISOString(),
  };
}

export async function collectEnvironmentFingerprint(opts?: {
  renderer?: string;
  repoHead?: string;
  extra?: Record<string, string>;
}): Promise<EnvironmentFingerprint> {
  const os = await loadOs();
  const proc = (globalThis as { process?: { version?: string; platform?: string; arch?: string } }).process;
  const mem = memorySnapshot();
  const facts: EnvironmentFacts = {
    node: proc?.version ?? 'unknown',
    platform: proc?.platform ?? 'unknown',
    arch: proc?.arch ?? 'unknown',
    cpuCount: os ? os.cpus().length : 0,
    cpuModel: os && os.cpus().length > 0 ? os.cpus()[0]!.model : 'unknown',
    totalMemoryMiB: os ? Math.round(os.totalmem() / 1048576) : 0,
    renderer: opts?.renderer ?? '',
    repoHead: opts?.repoHead ?? '',
    extra: opts?.extra ?? {},
  };
  return fingerprintFromFacts(facts, {
    rssMiB: mem.rssMiB,
    heapUsedMiB: mem.heapUsedMiB,
    loadAvg1m: os ? os.loadavg()[0] ?? 0 : 0,
  });
}

/** Field-level diff between two fingerprints (environment-change detection). */
export function diffFingerprints(a: EnvironmentFingerprint, b: EnvironmentFingerprint): { changed: boolean; fields: string[] } {
  const fields: string[] = [];
  const fa = a.facts, fb = b.facts;
  const keys: (keyof EnvironmentFacts)[] = ['node', 'platform', 'arch', 'cpuCount', 'cpuModel', 'totalMemoryMiB', 'renderer', 'repoHead'];
  for (const k of keys) if (fa[k] !== fb[k]) fields.push(k);
  const extraKeys = new Set([...Object.keys(fa.extra), ...Object.keys(fb.extra)]);
  for (const k of extraKeys) if (fa.extra[k] !== fb.extra[k]) fields.push(`extra.${k}`);
  return { changed: fields.length > 0, fields };
}
