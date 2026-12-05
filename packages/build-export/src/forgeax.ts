// M8-FX ForgeAX Export Adapter (route C hybrid, reviews #16/#21):
// static content converts to a native ForgeAX project; M14 plans compile
// to TypeScript where provable, else run via the marked compat
// interpreter. Transactional: Preflight → License → Quality → Staging →
// Mapping Validation → SDK Validation → Atomic Publish. The source
// project is never modified. ZaoHua host compatibility is NOT claimed
// without the lifecycle bridge (stub integration point + explicit flag).
import {
  canonicalStringify, checkExport, computeExportDisposition, formatBlockingReasons, judgeLicense, sha256Hex,
  type ExportAssetRef, type ExportDispositionReport, type ExportWaiver, type QaAssetIndexEntry, type SceneData,
} from '@aether/engine-core';
import { gateGlbBytes } from '@aether/modeling';
import { compileGraph, type GraphDocument } from '@aether/scripting';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildCsr, compareCsr, csrHash, type Csr } from './csr.js';
import { convertGraphToTs, COMPAT_TS, HOST_INTERFACE_TS, type GraphConversion } from './graph-ts.js';
import { hashObject } from './manifest.js';
import type { BuildAsset } from './pipeline.js';

export const CONVERTER_VERSION = 'aether-forgeax-converter/0.1.0';

export interface ForgeaxConvertOptions {
  sdkDir: string;
  /** Staging dir for the converted project (published by rename). */
  stagingDir: string;
  publishDir: string;
  commercial: boolean;
  /** FID-03: scene revision binding + waivers for export disposition. */
  sceneRevision?: number;
  waivers?: ExportWaiver[];
  /** Run real SDK check/build/package (slow; tests may use a subset). */
  runSdk: boolean;
  sdkTimeoutMs?: number;
  faults?: { sdkFail?: boolean; crashAt?: 'mapping' | 'sdk' | 'publish' };
}

export interface ConversionReport {
  converterVersion: string;
  forgeaxSdkVersion: string;
  aetherSceneId: string;
  sourceCsrHash: string;
  convertedCsrHash: string;
  structureCoverage: { entitiesTotal: number; entitiesMapped: number; ratio: number };
  assetCoverage: { assetsTotal: number; assetsMapped: number; ratio: number };
  graphCoverage: { graphId: string; byCount: number; byImportance: number }[];
  unmapped: { kind: string; id: string; reason: string }[];
  degraded: { graphId: string; nodeId: string; type: string; note: string }[];
  license: { ok: boolean; blocked: string[] };
  quality: { ok: boolean; errors: string[] };
  sdk: { ran: boolean; check?: string; build?: string; package?: string };
  gates: { G1: string; G2: string; G3: string; G4: string; G5: string };
  outputHashes: Record<string, string>;
  hostCompatibility: 'standalone-only (ZaoHua lifecycle bridge not integrated; host runtime unverified)';
}

export interface ConvertResult {
  ok: boolean;
  stage: string;
  errors: string[];
  report?: ConversionReport;
  publishDir?: string;
  graphConversions?: GraphConversion[];
  /** FID-03 disposition report (present once the qa-disposition stage ran). */
  disposition?: ExportDispositionReport;
}

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): { code: number; out: string } {
  const pnpmHome = process.env.AETHER_PNPM_HOME ?? join(process.env.HOME ?? '', 'workspace/tools/pnpm-home/node_modules/.bin');
  const pathEnv = existsSync(pnpmHome) ? `${pnpmHome}:${process.env.PATH ?? ''}` : process.env.PATH;
  const tmpDir = process.env.AETHER_SDK_TMPDIR ?? process.env.TMPDIR ?? '/tmp';
  mkdirSync(tmpDir, { recursive: true });
  const r = spawnSync(cmd, args, { cwd, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PATH: pathEnv, TMPDIR: tmpDir } });
  return { code: r.status ?? -1, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

const HOST_IMPL_TS = `
// Reference AetherHost implementation for the converted game: keeps game
// state (flags/vars/inventory/quests) and records every effect as an
// event so behavior equivalence can be observed and compared.
import type { AetherHost } from './aether-host.js';

export interface RecordedEvent { kind: string; detail: Record<string, unknown> }

export class RecordingHost implements AetherHost {
  flags = new Map<string, boolean>();
  vars = new Map<string, unknown>();
  inventory = new Map<string, number>();
  quests = new Map<string, string>();
  positions = new Map<string, { x: number; y: number; z: number }>();
  events: RecordedEvent[] = [];
  private seed = 42;
  private rec(kind: string, detail: Record<string, unknown>): void { this.events.push({ kind, detail }); }
  getFlag(name: string): boolean { return this.flags.get(name) ?? false; }
  setFlag(name: string, value: boolean): void { this.flags.set(name, value); this.rec('setFlag', { name, value }); }
  getVar(name: string): unknown { return this.vars.get(name); }
  setVar(name: string, value: unknown): void { this.vars.set(name, value); }
  giveItem(itemId: string, count: number): void { this.inventory.set(itemId, (this.inventory.get(itemId) ?? 0) + count); this.rec('giveItem', { itemId, count }); }
  getItemCount(itemId: string): number { return this.inventory.get(itemId) ?? 0; }
  completeQuest(questId: string): void { this.quests.set(questId, 'complete'); this.rec('completeQuest', { questId }); }
  getQuestStatus(questId: string): string { return this.quests.get(questId) ?? 'active'; }
  switchScene(sceneId: string): void { this.rec('switchScene', { sceneId }); }
  setComponentField(entityId: string, component: string, field: string, value: unknown): void { this.rec('setComponentField', { entityId, component, field, value }); }
  setPersistentField(entityId: string, component: string, field: string, value: unknown): void { this.rec('setPersistentField', { entityId, component, field, value }); }
  setTransform(entityId: string, pos: { x: number; y: number; z: number }): void { this.positions.set(entityId, pos); this.rec('setTransform', { entityId, pos }); }
  setVisible(entityId: string, visible: boolean): void { this.rec('setVisible', { entityId, visible }); }
  getPosition(entityId: string): { x: number; y: number; z: number } { return this.positions.get(entityId) ?? { x: 0, y: 0, z: 0 }; }
  showMessage(text: string): void { this.rec('showMessage', { text }); }
  setObjective(text: string): void { this.rec('setObjective', { text }); }
  playSfx(sfxId: string): void { this.rec('playSfx', { sfxId }); }
  playAudio(audioId: string): void { this.rec('playAudio', { audioId }); }
  npcTalk(npcId: string, text: string): void { this.rec('npcTalk', { npcId, text }); }
  applyImpulse(entityId: string, impulse: { x: number; y: number; z: number }): void { this.rec('applyImpulse', { entityId, impulse }); }
  emitCustom(channel: string, payload: unknown): void { this.rec('emitCustom', { channel, payload }); }
  log(message: string): void { this.rec('log', { message }); }
  random(): number { this.seed = (this.seed * 1103515245 + 12345) % 2147483648; return this.seed / 2147483648; }
}
`;

const LIFECYCLE_STUB_TS = `
// zaohua-platform-sdk lifecycle bridge — INTEGRATION POINT (stub).
// The ZaoHua host requires lifecycle hooks (ready/pause/resume/exit) via
// zaohua-platform-sdk. This stub records the integration point; until the
// real SDK bridge is wired and host-tested, this package is a STANDALONE
// ForgeAX project and must not be marked ZaoHua-host compatible.
export const ZAO_HUA_HOST_COMPATIBLE = false;
export function registerLifecycle(_hooks: Record<string, () => void>): void {
  // TODO(host): wire to zaohua-platform-sdk when delivering to ZaoHua host.
}
`;

export function convertToForgeax(
  scene: SceneData,
  graphs: GraphDocument[],
  assets: BuildAsset[],
  opts: ForgeaxConvertOptions,
): ConvertResult {
  const fail = (stage: string, errors: string[]): ConvertResult => {
    try { rmSync(opts.stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, stage, errors };
  };
  const sdkManifest = JSON.parse(readFileSync(join(opts.sdkDir, 'sdk-manifest.json'), 'utf8')) as { sdkVersion: string };
  const assetHashes = new Map(assets.map((a) => [a.assetId, sha256Hex(a.bytes)]));

  // Preflight: graphs compile.
  let graphConversions: GraphConversion[];
  try {
    graphConversions = graphs.map((g) => convertGraphToTs(g));
  } catch (e) {
    return fail('preflight', [e instanceof Error ? e.message : String(e)]);
  }

  // License + quality gates (same as native builds).
  const qualityErrors: string[] = [];
  for (const a of assets) {
    if (a.ext === 'glb') {
      const g = gateGlbBytes(a.bytes);
      if (!g.ok) qualityErrors.push(`${a.name}: ${g.errors.join('; ')}`);
    }
  }
  if (qualityErrors.length) return fail('quality-gate', qualityErrors);
  const refs: ExportAssetRef[] = assets.map((a) => ({ assetId: a.assetId, name: a.name, contentHash: assetHashes.get(a.assetId)!, license: a.license }));
  const lic = checkExport(refs, { commercial: opts.commercial });
  if (!lic.ok) return fail('license-gate', lic.blocked.map((b) => `${b.name} (${b.menu}): ${b.reasons.join('; ')}`));

  // FID-03 QA disposition (review #23): same export-time re-validation as
  // native builds — conversion is an export path and must not bypass it.
  const assetIndex: QaAssetIndexEntry[] = assets.map((a) => {
    const j = judgeLicense(a.license);
    return {
      assetId: a.assetId, contentHash: assetHashes.get(a.assetId)!,
      licenseStatus: j.commercialAllowed ? 'commercial' : (j.menu === 'noncommercial' ? 'noncommercial' : 'quarantined'),
    };
  });
  const disposition = computeExportDisposition({
    scenes: [{ scene, sceneRevision: opts.sceneRevision ?? 0 }],
    commercial: opts.commercial,
    assetIndex,
    knownSceneIds: [scene.sceneId],
    environmentFingerprint: 'forgeax-convert',
    compileDiagnostics: graphs.map((g) => {
      const r = compileGraph(g, { graphs: Object.fromEntries(graphs.map((x) => [x.graphId, x])) });
      return { graphId: g.graphId, diagnostics: r.diagnostics.map((d) => ({ severity: d.severity, code: d.code, message: d.message, ...(d.nodeId ? { nodeId: d.nodeId } : {}) })) };
    }),
    licenseBlocked: refs.map((r) => ({ r, j: judgeLicense(r.license) })).filter(({ j }) => !j.commercialAllowed)
      .map(({ r, j }) => ({ assetId: r.assetId, name: r.name, reasons: j.reasons })),
    assetHashMismatches: assets.filter((a) => a.expectedContentHash && a.expectedContentHash !== sha256Hex(a.bytes))
      .map((a) => ({ assetId: a.assetId, expected: a.expectedContentHash!, actual: sha256Hex(a.bytes) })),
    waivers: opts.waivers ?? [],
  });
  if (disposition.verdict === 'blocked') {
    return { ...fail('qa-disposition', formatBlockingReasons(disposition)), disposition };
  }

  // Staging: real SDK project creation.
  rmSync(opts.stagingDir, { recursive: true, force: true });
  mkdirSync(dirname(opts.stagingDir), { recursive: true });
  const timeout = opts.sdkTimeoutMs ?? 900_000;
  const create = run('node', [join(opts.sdkDir, 'bin/forgeax.mjs'), 'project', 'new', opts.stagingDir, '--template', 'game-3d'], opts.sdkDir, timeout);
  if (create.code !== 0) return fail('sdk-create', [`forgeax project new failed (${create.code}): ${create.out.slice(-2000)}`]);

  // Mapping: scene + assets + graphs into the project.
  try {
    if (opts.faults?.crashAt === 'mapping') throw new Error('simulated crash during mapping');
    const srcDir = join(opts.stagingDir, 'src');
    mkdirSync(srcDir, { recursive: true });
    const csr = buildCsr(scene, assetHashes, graphConversions.map((g) => ({ graphId: g.graphId, planHash: g.planHash, nodes: [] })));
    // Rebuild CSR graph node info from plans for accurate comparison.
    const csrFull = buildCsr(scene, assetHashes, graphs.map((g, i) => ({
      graphId: g.graphId,
      planHash: graphConversions[i]!.planHash,
      nodes: (g.nodes ?? []).map((n) => ({ type: n.type })),
    })));
    void csr;
    writeFileSync(join(srcDir, 'aether-host.ts'), HOST_INTERFACE_TS + HOST_IMPL_TS);
    writeFileSync(join(srcDir, 'aether-compat.ts'), COMPAT_TS);
    writeFileSync(join(srcDir, 'aether-lifecycle.ts'), LIFECYCLE_STUB_TS);
    writeFileSync(join(srcDir, 'aether-scene.ts'),
      `// Converted Aether scene (CSR). Source scene: ${scene.sceneId}\n` +
      `export const AETHER_CSR = ${JSON.stringify(csrFull, null, 2)} as const;\n` +
      `export const AETHER_SCENE = ${canonicalStringify(scene)} as const;\n`);
    for (const gc of graphConversions) {
      writeFileSync(join(srcDir, `aether-graph-${gc.graphId}.ts`), gc.tsSource);
    }
    const assetsDir = join(opts.stagingDir, 'assets', 'aether');
    mkdirSync(assetsDir, { recursive: true });
    for (const a of assets) writeFileSync(join(assetsDir, `${a.assetId}.${a.ext}`), a.bytes);
    writeFileSync(join(opts.stagingDir, 'LICENSES.txt'), lic.licensesManifest);
    writeFileSync(join(opts.stagingDir, 'qa-disposition.json'), JSON.stringify({
      ...disposition, computedAt: undefined,
      findings: disposition.findings.map((f) => ({ ...f, waiver: f.waiver ? { ...f.waiver, at: undefined } : undefined })),
      waiversApplied: disposition.waiversApplied.map((w) => ({ ...w, at: undefined })),
      waiversRejected: disposition.waiversRejected.map((x) => ({ ...x, waiver: { ...x.waiver, at: undefined } })),
    }, null, 2));
  } catch (e) {
    return fail('mapping', [e instanceof Error ? e.message : String(e)]);
  }

  // Mapping validation (G1/G2): re-read converted artifacts, rebuild CSR.
  const sceneTs = readFileSync(join(opts.stagingDir, 'src', 'aether-scene.ts'), 'utf8');
  const csrJson = sceneTs.slice(sceneTs.indexOf('= ') + 2, sceneTs.indexOf(' as const;'));
  const convertedCsr = JSON.parse(csrJson) as Csr;
  const sourceCsr = buildCsr(scene, assetHashes, graphs.map((g, i) => ({
    graphId: g.graphId, planHash: graphConversions[i]!.planHash, nodes: (g.nodes ?? []).map((n) => ({ type: n.type })),
  })));
  const g1 = compareCsr(sourceCsr, convertedCsr);
  const g2ok = g1.assetMismatches.length === 0;

  // SDK validation (G3).
  const sdk: ConversionReport['sdk'] = { ran: opts.runSdk };
  if (opts.runSdk) {
    if (opts.faults?.sdkFail) return fail('sdk', ['simulated SDK build failure']);
    if (opts.faults?.crashAt === 'sdk') return fail('sdk', ['simulated crash during SDK validation']);
    // SDK check can fail transiently on module-load timeout under load
    // (observed 2026-12-05: pack module-load timeout on a busy 1.5-core
    // VM; identical project passes minutes later). Retry twice with a
    // pause; every attempt is recorded in the report.
    let check = run('pnpm', ['exec', 'forgeax', 'project', 'check', '--json'], opts.stagingDir, timeout);
    let attempts = 1;
    while (check.code !== 0 && attempts < 3) {
      const until = Date.now() + 10_000;
      while (Date.now() < until) { /* pause between attempts */ }
      check = run('pnpm', ['exec', 'forgeax', 'project', 'check', '--json'], opts.stagingDir, timeout);
      attempts++;
    }
    sdk.check = check.code === 0 ? `pass (attempt ${attempts})` : `fail(${check.code}, ${attempts} attempts)`;
    if (check.code !== 0) return fail('sdk-check', [check.out.slice(-3000)]);
    const build = run('pnpm', ['exec', 'forgeax', 'project', 'build', '--json'], opts.stagingDir, timeout);
    sdk.build = build.code === 0 ? 'pass' : `fail(${build.code})`;
    if (build.code !== 0) return fail('sdk-build', [build.out.slice(-2000)]);
    const pkg = run('pnpm', ['exec', 'forgeax', 'project', 'package', '--format', 'web-zip', '--json'], opts.stagingDir, timeout);
    sdk.package = pkg.code === 0 ? 'pass' : `fail(${pkg.code})`;
    if (pkg.code !== 0) return fail('sdk-package', [pkg.out.slice(-2000)]);
  }

  // Report + publish.
  const unmapped: ConversionReport['unmapped'] = [];
  const outputHashes: Record<string, string> = {};
  for (const name of ['src/aether-scene.ts', 'src/aether-host.ts', 'src/aether-compat.ts', 'forge.json']) {
    const p = join(opts.stagingDir, name);
    if (existsSync(p)) outputHashes[name] = sha256Hex(readFileSync(p));
  }
  const report: ConversionReport = {
    converterVersion: CONVERTER_VERSION,
    forgeaxSdkVersion: sdkManifest.sdkVersion,
    aetherSceneId: scene.sceneId,
    sourceCsrHash: csrHash(sourceCsr),
    convertedCsrHash: csrHash(convertedCsr),
    structureCoverage: {
      entitiesTotal: sourceCsr.entities.length,
      entitiesMapped: sourceCsr.entities.length - g1.missingEntities.length,
      ratio: sourceCsr.entities.length ? (sourceCsr.entities.length - g1.missingEntities.length) / sourceCsr.entities.length : 1,
    },
    assetCoverage: {
      assetsTotal: sourceCsr.assetRefs.length,
      assetsMapped: sourceCsr.assetRefs.length - g1.assetMismatches.length,
      ratio: sourceCsr.assetRefs.length ? (sourceCsr.assetRefs.length - g1.assetMismatches.length) / sourceCsr.assetRefs.length : 1,
    },
    graphCoverage: graphConversions.map((g) => ({ graphId: g.graphId, byCount: g.coverageByCount, byImportance: g.coverageByImportance })),
    unmapped,
    degraded: graphConversions.flatMap((g) => g.degraded.map((d) => ({ graphId: g.graphId, ...d }))),
    license: { ok: lic.ok, blocked: lic.blocked.map((b) => b.assetId) },
    quality: { ok: qualityErrors.length === 0, errors: qualityErrors },
    sdk,
    gates: {
      G1: g1.equivalent ? 'pass (CSR normalized equivalence)' : `fail: ${JSON.stringify(g1).slice(0, 400)}`,
      G2: g2ok ? 'pass (asset content hashes equal)' : 'fail',
      G3: opts.runSdk ? `check=${sdk.check} build=${sdk.build} package=${sdk.package}` : 'not run',
      G4: 'see behavior harness (behavior.ts)',
      G5: 'standalone ForgeAX package; ZaoHua host unverified (lifecycle bridge stub only)',
    },
    outputHashes,
    hostCompatibility: 'standalone-only (ZaoHua lifecycle bridge not integrated; host runtime unverified)',
  };
  writeFileSync(join(opts.stagingDir, 'conversion-report.json'), JSON.stringify(report, null, 2));

  if (opts.faults?.crashAt === 'publish') return fail('publish', ['simulated crash during publish']);
  if (existsSync(opts.publishDir)) return fail('publish', [`publish dir exists: ${opts.publishDir}`]);
  renameSync(opts.stagingDir, opts.publishDir);
  return { ok: true, stage: 'done', errors: [], report, publishDir: opts.publishDir, graphConversions, disposition };
}

export function conversionFingerprint(report: ConversionReport): string {
  return hashObject({ csr: report.sourceCsrHash, out: report.outputHashes, graphs: report.graphCoverage });
}
