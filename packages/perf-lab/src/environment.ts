// M26 Perf Lab — environment fingerprint & evidence classification.
// Every report carries a fingerprint so runs are comparable and honest
// about what class of evidence they are. SwiftShader (software WebGL)
// is NEVER reported as GPU performance: GPU metrics stay NOT VERIFIED
// until a real-hardware run supplies them.
import { canonicalStringify, sha256Hex } from '@aether/engine-core';

export type EvidenceClass = 'automated-load' | 'software-rendering' | 'real-hardware';

export interface RendererFingerprint {
  backend: string; // e.g. 'three-webgl2'
  api: string; // 'WebGL2' | 'WebGPU' | 'native' | 'none'
  /** UNMASKED_RENDERER_WEBGL string when available (browser runs). */
  rendererString?: string;
  /** true when the renderer string indicates a software rasterizer. */
  softwareRenderer: boolean;
}

export interface EnvironmentFingerprint {
  platform: string;
  arch: string;
  nodeVersion: string;
  cpuModel: string;
  cpuCount: number;
  totalMemoryMiB: number;
  renderer: RendererFingerprint;
  evidenceClass: EvidenceClass;
  /** GPU performance verification state for this run. */
  gpuStatus: 'VERIFIED' | 'NOT_VERIFIED';
  gpuNote: string;
  /** Hash of the fingerprint fields above (stable across runs on same box). */
  fingerprintHash: string;
}

const SOFTWARE_MARKERS = ['swiftshader', 'llvmpipe', 'softpipe', 'software', 'angle (google, vulkan 1.3.0 (swiftshader'];

export function isSoftwareRenderer(rendererString: string | undefined): boolean {
  if (!rendererString) return false;
  const s = rendererString.toLowerCase();
  return SOFTWARE_MARKERS.some((m) => s.includes(m));
}

export function classifyEvidence(renderer: RendererFingerprint): { evidenceClass: EvidenceClass; gpuStatus: 'VERIFIED' | 'NOT_VERIFIED'; gpuNote: string } {
  if (renderer.api === 'none' || renderer.backend === 'none') {
    return {
      evidenceClass: 'automated-load',
      gpuStatus: 'NOT_VERIFIED',
      gpuNote: 'No renderer in this run (headless Node): CPU/physics/generation timings are real execution; GPU performance not measured. Re-run in the editor on real hardware to verify GPU metrics.',
    };
  }
  if (renderer.softwareRenderer) {
    return {
      evidenceClass: 'software-rendering',
      gpuStatus: 'NOT_VERIFIED',
      gpuNote: `Software rasterizer (${renderer.rendererString ?? 'unknown'}): draw calls/triangles are real, frame times are a software-rendering baseline only — NOT GPU performance evidence. Re-run on a real GPU to verify.`,
    };
  }
  return {
    evidenceClass: 'real-hardware',
    gpuStatus: 'VERIFIED',
    gpuNote: `Hardware renderer (${renderer.rendererString ?? renderer.backend}): frame times are real-hardware evidence for this device class.`,
  };
}

interface OsLike {
  platform(): string;
  arch(): string;
  cpus(): { model: string }[];
  totalmem(): number;
}

async function loadOs(): Promise<OsLike | null> {
  try {
    // Dynamic import keeps this module browser-safe (editor bundle).
    const spec = 'node:os';
    return (await import(/* @vite-ignore */ spec)) as OsLike;
  } catch {
    return null;
  }
}

export async function captureEnvironment(renderer?: Partial<RendererFingerprint>): Promise<EnvironmentFingerprint> {
  const os = await loadOs();
  const proc = (globalThis as { process?: { version?: string; platform?: string; arch?: string } }).process;
  const rend: RendererFingerprint = {
    backend: renderer?.backend ?? 'none',
    api: renderer?.api ?? 'none',
    ...(renderer?.rendererString ? { rendererString: renderer.rendererString } : {}),
    softwareRenderer: renderer?.softwareRenderer ?? isSoftwareRenderer(renderer?.rendererString),
  };
  const { evidenceClass, gpuStatus, gpuNote } = classifyEvidence(rend);
  const base = {
    platform: os?.platform() ?? proc?.platform ?? 'browser',
    arch: os?.arch() ?? proc?.arch ?? 'unknown',
    nodeVersion: proc?.version ?? 'browser',
    cpuModel: os?.cpus()?.[0]?.model ?? 'unknown',
    cpuCount: os?.cpus()?.length ?? 0,
    totalMemoryMiB: os ? Math.round(os.totalmem() / 1048576) : 0,
    renderer: rend,
    evidenceClass,
    gpuStatus,
    gpuNote,
  };
  return { ...base, fingerprintHash: sha256Hex(canonicalStringify(base)) };
}

export function memorySnapshot(): { rssMiB: number; heapUsedMiB: number; heapTotalMiB: number; externalMiB: number } {
  const proc = (globalThis as { process?: { memoryUsage?: () => { rss: number; heapUsed: number; heapTotal: number; external: number } } }).process;
  const m = proc?.memoryUsage?.();
  if (!m) return { rssMiB: 0, heapUsedMiB: 0, heapTotalMiB: 0, externalMiB: 0 };
  const mib = (n: number) => Math.round((n / 1048576) * 100) / 100;
  return { rssMiB: mib(m.rss), heapUsedMiB: mib(m.heapUsed), heapTotalMiB: mib(m.heapTotal), externalMiB: mib(m.external) };
}
