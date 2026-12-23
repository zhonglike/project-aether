// Transactional build pipeline (review #21): Preflight → License Gate →
// Quality Gate → Staging Build → Package Verify → Atomic Publish.
// Any failure leaves the previous good build byte-identical: builds happen
// in a staging directory and publish is a rename. Fault-injection hooks
// exist for tests (mid-build crash, disk-full, write failure, ...).
import {
  canonicalStringify, checkExport, computeExportDisposition, formatBlockingReasons,
  judgeLicense, sha256Hex, validateDispositionReport,
  type ExportAssetRef, type ExportDispositionReport, type ExportWaiver,
  type LicenseRecord, type QaAssetIndexEntry, type SceneData,
} from '@aether/engine-core';
import { gateGlbBytes } from '@aether/modeling';
import { compileGraph, parseGraph } from '@aether/scripting';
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
  /** Registered content hash; mismatch with bytes is a FID-03 security block. */
  expectedContentHash?: string;
}

export interface BuildProject {
  name: string;
  /** M35: locale resource files to ship (file name -> JSON text). When
   *  omitted, the bundled game tables from @aether/localization are
   *  included; pass [] to ship none. License manifest is unaffected. */
  locales?: Array<{ fileName: string; json: string }>;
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
  /**
   * FID-03 export disposition inputs (review #23). The pipeline always
   * re-validates at export time; a precomputed report is used only when
   * its binding (scene hash/revision, rule version, policy version,
   * report hash) still validates — stale reports are rejected and the
   * disposition is recomputed fresh.
   */
  qa?: {
    sceneRevisions?: Record<string, number>;
    waivers?: ExportWaiver[];
    precomputedReport?: ExportDispositionReport;
    environmentFingerprint?: string;
  };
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
  /** FID-03 disposition report (present once the qa-disposition stage ran). */
  disposition?: ExportDispositionReport;
  /** Why a caller-supplied precomputed report was rejected as stale. */
  dispositionStaleReasons?: string[];
}

/**
 * FID-03 disposition for a build project — the single computation shared
 * by the pipeline's qa-disposition stage and the Core Host's export
 * preview, so panel and pipeline can never diverge. A precomputed report
 * is honored only while its binding validates; stale reports are
 * rejected (reasons returned) and the disposition recomputed fresh.
 */
export function computeBuildDisposition(
  project: BuildProject,
  commercial: boolean,
  qa?: BuildOptions['qa'],
): { report: ExportDispositionReport; staleReasons?: string[] } {
  const dispositionScenes = project.scenes.map((s) => ({
    scene: s, sceneRevision: qa?.sceneRevisions?.[s.sceneId] ?? 0,
  }));
  if (qa?.precomputedReport && !(qa.waivers?.length)) {
    const v = validateDispositionReport(qa.precomputedReport, { scenes: dispositionScenes, commercial });
    if (v.ok) return { report: qa.precomputedReport };
    const fresh = computeBuildDispositionFresh(project, commercial, qa, dispositionScenes);
    return { report: fresh, staleReasons: v.reasons };
  }
  return { report: computeBuildDispositionFresh(project, commercial, qa, dispositionScenes) };
}

function computeBuildDispositionFresh(
  project: BuildProject,
  commercial: boolean,
  qa: BuildOptions['qa'],
  dispositionScenes: { scene: SceneData; sceneRevision: number }[],
): ExportDispositionReport {
  const availAssets = new Map(project.assets.map((a) => [a.assetId, { contentHash: sha256Hex(a.bytes) }]));
  const closure = computeClosure(project.scenes, availAssets, new Set(project.graphs.map((g) => g.graphId)));
  const assetById = new Map(project.assets.map((a) => [a.assetId, a]));
  const assetIndex: QaAssetIndexEntry[] = closure.assets.map((ca) => {
    const a = assetById.get(ca.assetId)!;
    const j = judgeLicense(a.license);
    return {
      assetId: a.assetId, contentHash: ca.contentHash,
      licenseStatus: j.commercialAllowed ? 'commercial' : (j.menu === 'noncommercial' ? 'noncommercial' : 'quarantined'),
    };
  });
  const parsedGraphs = new Map(project.graphs.map((x) => [x.graphId, parseGraph(x.document)]));
  const compileDiagnostics = project.graphs.map((g) => {
    const parsed = parsedGraphs.get(g.graphId)!;
    const diags = parsed.diagnostics.map((d) => ({ severity: d.severity, code: d.code, message: d.message, ...(d.nodeId ? { nodeId: d.nodeId } : {}) }));
    if (parsed.graph) {
      const scope = Object.fromEntries([...parsedGraphs.entries()].filter(([, p]) => p.graph).map(([id, p]) => [id, p.graph!]));
      const r = compileGraph(parsed.graph, { graphs: scope });
      diags.push(...r.diagnostics.map((d) => ({ severity: d.severity, code: d.code, message: d.message, ...(d.nodeId ? { nodeId: d.nodeId } : {}) })));
    }
    return { graphId: g.graphId, diagnostics: diags };
  });
  const licenseBlocked = closure.assets
    .map((ca) => assetById.get(ca.assetId)!)
    .map((a) => ({ a, j: judgeLicense(a.license) }))
    .filter(({ j }) => !j.commercialAllowed)
    .map(({ a, j }) => ({ assetId: a.assetId, name: a.name, reasons: j.reasons }));
  const assetHashMismatches = closure.assets
    .map((ca) => assetById.get(ca.assetId)!)
    .filter((a) => a.expectedContentHash && a.expectedContentHash !== sha256Hex(a.bytes))
    .map((a) => ({ assetId: a.assetId, expected: a.expectedContentHash!, actual: sha256Hex(a.bytes) }));
  return computeExportDisposition({
    scenes: dispositionScenes,
    commercial,
    assetIndex,
    knownSceneIds: project.scenes.map((s) => s.sceneId),
    environmentFingerprint: qa?.environmentFingerprint ?? 'build-export',
    compileDiagnostics,
    missingAssets: closure.missingAssets,
    missingGraphs: closure.missingGraphs,
    missingScenes: closure.missingScenes,
    licenseBlocked,
    assetHashMismatches,
    waivers: qa?.waivers ?? [],
  });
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
  // Scene files are written as scenes/<sceneId>.json and the player shell
  // boots 'scene1' (the primary scene is aliased to scene1.json when its
  // id differs). Duplicate ids, or a non-primary scene literally named
  // 'scene1', would silently overwrite each other in staging — the
  // exported game would load the wrong scene and the manifest would list
  // the same path twice with different hashes. Reject both up front.
  const seenSceneIds = new Set<string>();
  for (const s of project.scenes) {
    if (seenSceneIds.has(s.sceneId)) errors.push(`duplicate scene id ${s.sceneId}`);
    seenSceneIds.add(s.sceneId);
  }
  const primaryScene = project.scenes[0];
  if (primaryScene && primaryScene.sceneId !== 'scene1' && seenSceneIds.has('scene1')) {
    errors.push(`scene id scene1 collides with the player boot alias for primary scene ${primaryScene.sceneId}; rename one of them`);
  }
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

  // ---- QA disposition (FID-03, review #23) -------------------------------
  // Export-time re-validation: fresh M13+M32 detectors + graph compile +
  // structure/resource/license/quality/security findings, bound to scene
  // revisions and rule version. Core blocks cannot be waived; waivers for
  // non-core blocks are audited into the manifest.
  stage('qa-disposition');
  const { report: disposition, staleReasons: dispositionStaleReasons } = computeBuildDisposition(project, opts.commercial, opts.qa);
  if (disposition.verdict === 'blocked') {
    const r = fail('qa-disposition', formatBlockingReasons(disposition));
    return { ...r, disposition, ...(dispositionStaleReasons ? { dispositionStaleReasons } : {}) };
  }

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
    // G3: asset index so the player can resolve assetId → file without
    // guessing extensions (skeletal models are binary GLB payloads).
    const assetIndex: Record<string, string> = {};
    for (const ca of closure.assets) {
      const a = assetById.get(ca.assetId)!;
      assetIndex[a.assetId] = `${a.assetId}.${a.ext}`;
    }
    writeOut('assets/index.json', new TextEncoder().encode(JSON.stringify(assetIndex, null, 2)), 'asset-index');
    writeOut('LICENSES.txt', new TextEncoder().encode(lic.licensesManifest), 'license');
    // M35: locale resources ship with the game (game tables; the player
    // bundle also embeds them, but loose files let authors patch text
    // without rebuilding). License manifest is unchanged by design.
    const localeFiles = project.locales ?? loadBundledGameLocales();
    for (const lf of localeFiles) {
      writeOut(`locales/${lf.fileName}`, new TextEncoder().encode(lf.json), 'locale');
    }
    // FID-03 disposition report ships with the build. Timestamps stripped
    // so identical inputs produce byte-identical outputs (reproducibility);
    // the audit copy with times lives in the manifest + build states.
    const dispositionFile = {
      ...disposition, computedAt: undefined,
      findings: disposition.findings.map((f) => ({ ...f, waiver: f.waiver ? { ...f.waiver, at: undefined } : undefined })),
      waiversApplied: disposition.waiversApplied.map((w) => ({ ...w, at: undefined })),
      waiversRejected: disposition.waiversRejected.map((x) => ({ ...x, waiver: { ...x.waiver, at: undefined } })),
    };
    writeOut('qa-disposition.json', new TextEncoder().encode(JSON.stringify(dispositionFile, null, 2)), 'qa-report');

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
      qaDisposition: {
        policyVersion: disposition.policyVersion,
        rulesVersion: disposition.rulesVersion,
        reportHash: disposition.reportHash,
        verdict: disposition.verdict,
        blockingCount: disposition.blocking.length,
        warningCount: disposition.warnings.length,
        waiversApplied: disposition.waiversApplied,
      },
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
    return { ok: true, buildId, outputDir: opts.outputDir, manifest, stage: 'done', errors: [], cacheHits, cacheMisses, disposition, ...(dispositionStaleReasons ? { dispositionStaleReasons } : {}) };
  } catch (e) {
    return fail('staging', [e instanceof Error ? e.message : String(e)]);
  }
}

/** Load the bundled game locale tables from the localization package.
 *  Returns [] when unavailable (export still succeeds; the manifest file
 *  list simply has no locale entries — never a silent fake). */
export function loadBundledGameLocales(): Array<{ fileName: string; json: string }> {
  const candidates = [
    join(process.cwd(), 'packages/localization/locales'),
    join(dirname(new URL(import.meta.url).pathname), '../../localization/locales'),
  ];
  for (const dir of candidates) {
    if (!existsSync(dir)) continue;
    const out: Array<{ fileName: string; json: string }> = [];
    for (const name of readdirSync(dir).sort()) {
      if (/^game\.[\w-]+\.json$/.test(name)) {
        out.push({ fileName: name, json: readFileSync(join(dir, name), 'utf8') });
      }
    }
    if (out.length) return out;
  }
  return [];
}
