// M8 build manifest: every build records full provenance so artifacts are
// reproducible and traceable (review #21). The manifest hash covers inputs,
// toolchain and outputs; timestamps are recorded but excluded from the
// reproducibility hash (documented nondeterminism source #1).
import { canonicalStringify, sha256Hex } from '@aether/engine-core';

export const BUILD_MANIFEST_VERSION = 1;

export interface BuildFileEntry {
  /** Path relative to the build output root, POSIX separators. */
  path: string;
  sha256: string;
  size: number;
  /** Which pipeline stage produced it (scene/asset/runtime/manifest/...). */
  kind: string;
}

export interface BuildManifest {
  manifestVersion: number;
  buildId: string;
  target: string;
  commercial: boolean;
  /** Source provenance. */
  source: {
    commitSha: string;
    engineVersion: string;
    projectName: string;
    sceneHashes: Record<string, string>;
  };
  toolchain: {
    node: string;
    builderVersion: string;
    forgeaxSdk?: string;
    playerBundleHash?: string;
  };
  /** Hash of the canonical dependency closure (scenes+assets+graphs). */
  closureHash: string;
  licenseReportHash: string;
  qualityReportHash: string;
  /**
   * FID-03 export disposition summary (review #23). Waiver timestamps are
   * audit data recorded here but stripped from the reproducibility hash
   * (documented nondeterminism source #2). Absent on pre-FID-03 manifests.
   */
  qaDisposition?: {
    policyVersion: string;
    rulesVersion: string;
    reportHash: string;
    verdict: 'pass' | 'blocked';
    blockingCount: number;
    warningCount: number;
    waiversApplied: { ruleId: string; issueId?: string; operator: string; reason: string; at: string }[];
  };
  parameters: Record<string, unknown>;
  files: BuildFileEntry[];
  /** sha256 over canonical {source, toolchain, closureHash, license, quality, parameters, files}. */
  reproducibilityHash: string;
  /** Wall-clock build time — recorded, NOT part of reproducibilityHash. */
  builtAt: string;
}

export function hashObject(value: unknown): string {
  return sha256Hex(canonicalStringify(value));
}

export function computeReproducibilityHash(m: Omit<BuildManifest, 'reproducibilityHash' | 'builtAt' | 'buildId'>): string {
  return hashObject({
    manifestVersion: m.manifestVersion,
    target: m.target,
    commercial: m.commercial,
    source: m.source,
    toolchain: m.toolchain,
    closureHash: m.closureHash,
    licenseReportHash: m.licenseReportHash,
    qualityReportHash: m.qualityReportHash,
    // FID-03: waiver timestamps stripped (audit-only nondeterminism).
    ...(m.qaDisposition ? {
      qaDisposition: {
        ...m.qaDisposition,
        waiversApplied: m.qaDisposition.waiversApplied.map(({ at: _at, ...w }) => w),
      },
    } : {}),
    parameters: m.parameters,
    files: [...m.files].sort((a, b) => a.path.localeCompare(b.path)),
  });
}

export function verifyManifest(m: BuildManifest): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (m.manifestVersion !== BUILD_MANIFEST_VERSION) problems.push(`manifestVersion ${m.manifestVersion} != ${BUILD_MANIFEST_VERSION}`);
  const recomputed = computeReproducibilityHash(m);
  if (recomputed !== m.reproducibilityHash) problems.push('reproducibilityHash mismatch');
  const seen = new Set<string>();
  for (const f of m.files) {
    if (seen.has(f.path)) problems.push(`duplicate file path ${f.path}`);
    seen.add(f.path);
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) problems.push(`bad sha256 for ${f.path}`);
    if (f.path.includes('..') || f.path.startsWith('/')) problems.push(`unsafe path ${f.path}`);
  }
  return { ok: problems.length === 0, problems };
}
