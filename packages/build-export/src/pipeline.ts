// Transactional build pipeline (review #21): Preflight → License Gate →
// Quality Gate → Staging Build → Package Verify → Atomic Publish.
// Any failure leaves the previous good build byte-identical: builds happen
// in a staging directory and publish is a rename. Fault-injection hooks
// exist for tests (mid-build crash, disk-full, write failure, ...).
import {
  canonicalStringify, checkExport, sha256Hex,
  type ExportAssetRef, type LicenseRecord, type SceneData,
} from '@aether/engine-core';
import { gateGlbBytes } from '@aether/modeling';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BuildCache } from './cache.js';
import { computeClosure } from './closure.js';
import { BUILD_MANIFEST_VERSION, computeReproducibilityHash, hashObject, verifyManifest, type BuildFileEntry, type BuildManifest } from './manifest.js';
import { BuildStateStore } from './states.js';

export interface BuildAsset {
  assetId: string;
  name: string;
  bytes: Uint8Array;
  ext: string; // e.g. 'glb', 'png'
  license: LicenseRecord;
}

export interface BuildProject {
  name: string;
  scenes: SceneData[];
  graphs: { graphId: string; document: unknown }[];
  assets: BuildAsset[];
  /** Directory containing the built player bundle (index.html + assets/). */
  playerBundleDir: string;
  commitSha: string;
  engineVersion: string;
}

export interface BuildOptions {
  target: 'web' | 'windows-portable';
  commercial: boolean;
  /** Final output directory (already allocated/claimed). */
  outputDir: string;
  cacheDir: string;
  stateDir: string;
  parameters?: Record<string, unknown>;
  /** Test-only fault injection points. */
  faults?: {
    crashAt?: 'staging' | 'verify' | 'publish';
    diskFull?: boolean;
    writeFailureAt?: string; // relative path whose write throws
    missingAssetId?: string; // simulate asset vanishing mid-build
  };
  onStage?: (stage: string) => void;
}

export interface BuildResult {
  ok: boolean;
  buildId: string;
  outputDir?: string;
  manifest?: BuildManifest;
  stage: string;
  errors: string[];
  cacheHits: number;
  cacheMisses: number;
}

function listFiles(dir: string, base = ''): { rel: string; abs: string }[] {
  const out: { rel: string; abs: string }[] = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(abs).isDirectory()) out.push(...listFiles(abs, rel));
    else out.push({ rel, abs });
  }
  return out;
}

export function buildProject(project: BuildProject, opts: BuildOptions): BuildResult {
  const buildId = 'build-' + hashObject({ name: project.name, scenes: project.scenes.map((s) => sha256Hex(canonicalStringify(s))), target: opts.target }).slice(0, 12);
  const states = new BuildStateStore(opts.stateDir);
  const cache = new BuildCache(opts.cacheDir);
  let cacheHits = 0, cacheMisses = 0;
  const errors: string[] = [];
  const stage = (s: string) => opts.onStage?.(s);
  const staging = opts.outputDir + '.staging-' + process.pid;
  const fail = (st: string, errs: string[]): BuildResult => {
    try { rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
    states.append({ buildId, state: 'FAILED', at: new Date().toISOString(), detail: `${st}: ${errs.join('; ')}` });
    return { ok: false, buildId, stage: st, errors: errs, cacheHits, cacheMisses };
  };

  // ---- Preflight: closure ---------------------------------------------
  stage('preflight');
  const availAssets = new Map(project.assets.map((a) => [a.assetId, { contentHash: sha256Hex(a.bytes) }]));
  const closure = computeClosure(project.scenes, availAssets, new Set(project.graphs.map((g) => g.graphId)));
  if (closure.missingAssets.length) errors.push(...closure.missingAssets.map((m) => `missing asset ${m.assetId} (referenced by ${m.referencedBy.join(',')})`));
  if (closure.missingGraphs.length) errors.push(...closure.missingGraphs.map((g) => `missing script graph ${g}`));
  if (closure.missingScenes.length) errors.push(...closure.missingScenes.map((s) => `missing scene ${s}`));
  if (!existsSync(join(project.playerBundleDir, 'index.html'))) errors.push('player bundle missing index.html');
  if (errors.length) return fail('preflight', errors);

  // ---- License gate (M16) ---------------------------------------------
  stage('license-gate');
  const assetById = new Map(project.assets.map((a) => [a.assetId, a]));
  const qualityRefs = new Map<string, ExportAssetRef['quality']>();
  // ---- Quality gate (M36) runs before license report so warnings ride along
  stage('quality-gate');
  const qualityReports: Record<string, string> = {};
  for (const ca of closure.assets) {
    const a = assetById.get(ca.assetId)!;
    if (a.ext === 'glb') {
      const g = gateGlbBytes(a.bytes);
      if (g.report) qualityReports[a.assetId] = g.report.reportHash;
      if (!g.ok) errors.push(`quality gate: ${a.name}: ${g.errors.join('; ')}`);
      qualityRefs.set(a.assetId, {
        ...(g.report ? { reportHash: g.report.reportHash, verdict: g.ok ? 'pass' : 'fail' } : {}),
        warnings: g.warnings.map((w) => ({ type: 'quality', message: w })),
      });
    }
  }
  if (errors.length) return fail('quality-gate', errors);

  const exportRefs: ExportAssetRef[] = closure.assets.map((ca) => {
    const a = assetById.get(ca.assetId)!;
    const q = qualityRefs.get(a.assetId); return { assetId: a.assetId, name: a.name, contentHash: ca.contentHash, license: a.license, ...(q ? { quality: q } : {}) };
  });
  const lic = checkExport(exportRefs, { commercial: opts.commercial });
  if (!lic.ok) return fail('license-gate', lic.blocked.map((b) => `${b.name} (${b.menu}): ${b.reasons.join('; ')}`));

  // ---- Staging build ----------------------------------------------------
  stage('staging');
  const files: BuildFileEntry[] = [];
  const writeOut = (rel: string, bytes: Uint8Array, kind: string): void => {
    if (opts.faults?.diskFull) throw new Error('ENOSPC: simulated disk full');
    if (opts.faults?.writeFailureAt === rel) throw new Error(`EIO: simulated write failure at ${rel}`);
    const abs = join(staging, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, bytes);
    files.push({ path: rel, sha256: sha256Hex(bytes), size: bytes.length, kind });
  };
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    if (opts.faults?.crashAt === 'staging') throw new Error('simulated crash during staging');

    // Player bundle (cached as one unit by bundle hash).
    const bundleFiles = listFiles(project.playerBundleDir).filter((f) => !f.rel.startsWith('scenes/'));
    const bundleHash = hashObject(bundleFiles.map((f) => `${f.rel}:${sha256Hex(readFileSync(f.abs))}`));
    for (const f of bundleFiles) {
      const bytes = readFileSync(f.abs);
      writeOut(f.rel, bytes, 'runtime');
    }
    // Scenes (cached per scene hash). The player shell boots 'scene1';
    // the primary scene is aliased to scene1.json when its id differs.
    for (const s of project.scenes) {
      const json = canonicalStringify(s);
      const inputHash = BuildCache.inputHash('scene', { scene: sha256Hex(json) });
      let bytes = cache.get(inputHash);
      if (bytes) cacheHits++; else { cacheMisses++; bytes = new TextEncoder().encode(json); cache.put(inputHash, bytes); }
      writeOut(`scenes/${s.sceneId}.json`, bytes, 'scene');
    }
    const primary = project.scenes[0];
    if (primary && primary.sceneId !== 'scene1') {
      writeOut('scenes/scene1.json', new TextEncoder().encode(canonicalStringify(primary)), 'scene');
    }
    // Graphs.
    for (const g of project.graphs) {
      writeOut(`graphs/${g.graphId}.json`, new TextEncoder().encode(canonicalStringify(g.document)), 'graph');
    }
    // Assets (cached per content hash).
    for (const ca of closure.assets) {
      if (opts.faults?.missingAssetId === ca.assetId) throw new Error(`asset vanished mid-build: ${ca.assetId}`);
      const a = assetById.get(ca.assetId)!;
      const inputHash = BuildCache.inputHash('asset', { content: ca.contentHash });
      let bytes = cache.get(inputHash);
      if (bytes) cacheHits++; else { cacheMisses++; bytes = a.bytes; cache.put(inputHash, bytes); }
      writeOut(`assets/${a.assetId}.${a.ext}`, bytes, 'asset');
    }
    writeOut('LICENSES.txt', new TextEncoder().encode(lic.licensesManifest), 'license');

    if (opts.target === 'windows-portable') {
      writeOut('启动游戏.bat', new TextEncoder().encode('@echo off\r\nstart "" "%~dp0index.html"\r\n'), 'launcher');
      writeOut('WINDOWS-README.txt', new TextEncoder().encode(
        'Windows portable build (prepared on Linux; NOT verified on a real Windows machine — see build-manifest.json).\r\nOpen index.html in a browser, or serve this folder with any static server.\r\n'), 'launcher');
    }

    // Manifest.
    const manifestBase: Omit<BuildManifest, 'reproducibilityHash' | 'builtAt' | 'buildId'> = {
      manifestVersion: BUILD_MANIFEST_VERSION,
      target: opts.target,
      commercial: opts.commercial,
      source: {
        commitSha: project.commitSha,
        engineVersion: project.engineVersion,
        projectName: project.name,
        sceneHashes: Object.fromEntries(project.scenes.map((s) => [s.sceneId, sha256Hex(canonicalStringify(s))])),
      },
      toolchain: { node: process.version, builderVersion: 'aether-build-export/0.1.0', playerBundleHash: bundleHash },
      closureHash: closure.closureHash,
      licenseReportHash: hashObject({ blocked: lic.blocked, manifest: lic.licensesManifest }),
      qualityReportHash: hashObject(qualityReports),
      parameters: opts.parameters ?? {},
      files: [...files].sort((a, b) => a.path.localeCompare(b.path)),
    };
    const manifest: BuildManifest = {
      ...manifestBase,
      buildId,
      reproducibilityHash: computeReproducibilityHash(manifestBase),
      builtAt: new Date().toISOString(),
    };
    writeOut('build-manifest.json', new TextEncoder().encode(JSON.stringify(manifest, null, 2)), 'manifest');
    // Manifest file entry itself is appended after hashing (self-reference
    // avoided by design: reproducibilityHash covers payload files only).
    states.append({ buildId, state: 'BUILD_GENERATED', at: new Date().toISOString(), detail: `target=${opts.target}` });

    // ---- Package verify -------------------------------------------------
    stage('verify');
    if (opts.faults?.crashAt === 'verify') throw new Error('simulated crash during verify');
    const vm = verifyManifest(manifest);
    if (!vm.ok) return fail('verify', vm.problems);
    for (const f of manifest.files) {
      const abs = join(staging, f.path);
      if (!existsSync(abs)) return fail('verify', [`missing output file ${f.path}`]);
      if (sha256Hex(readFileSync(abs)) !== f.sha256) return fail('verify', [`hash mismatch ${f.path}`]);
    }
    states.append({ buildId, state: 'PACKAGE_VERIFIED', at: new Date().toISOString() });

    // ---- Atomic publish ---------------------------------------------------
    stage('publish');
    if (opts.faults?.crashAt === 'publish') throw new Error('simulated crash during publish');
    if (existsSync(opts.outputDir)) {
      // Allocated dirs are empty; custom dirs were claimed empty. A
      // non-empty target here means a previous build — never overwrite:
      // publish replaces only an empty dir.
      if (readdirSync(opts.outputDir).length > 0) return fail('publish', [`output dir not empty: ${opts.outputDir}`]);
      rmSync(opts.outputDir, { recursive: true });
    }
    renameSync(staging, opts.outputDir);
    return { ok: true, buildId, outputDir: opts.outputDir, manifest, stage: 'done', errors: [], cacheHits, cacheMisses };
  } catch (e) {
    return fail('staging', [e instanceof Error ? e.message : String(e)]);
  }
}
