import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { emptyScene, emptyEntity, createGrid, sha256Hex, type LicenseRecord, type SceneData } from '@aether/engine-core';
import { generatorById, writeGlb } from '@aether/modeling';
import { ALL_CAPABILITIES, type GraphDocument } from '@aether/scripting';
import {
  allocateOutputDir, buildProject, claimCustomDir, compareCsr, buildCsr,
  convertGraphToTs, OutdirError, validateCustomPath, verifyManifest,
  writeWinlockKit, compareBehavior, type BuildAsset, type BuildProject,
} from '../src/index.js';

function tmp(name: string): string {
  const d = join(tmpdir(), `aether-m8-${name}-${process.pid}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  return d;
}

const cc0: LicenseRecord = {
  asset: { licenseId: 'CC0-1.0', licenseName: 'CC0', terms: { commercialUse: 'allowed', attributionRequired: false, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: [] }, verification: 'verified' },
  author: 'test', sourceUrl: 'test://fixture', acquiredAt: '2026-12-05T00:00:00Z', verifiedBy: 'test', modificationHistory: [],
};
const nc: LicenseRecord = {
  ...cc0,
  asset: { ...cc0.asset, licenseId: 'CC-BY-NC-4.0', terms: { ...cc0.asset.terms, commercialUse: 'denied', embedInCommercialGame: 'denied' } },
};

function makeScene(): SceneData {
  const s = emptyScene('scene-test', 'Test Scene');
  const e = emptyEntity('ent-1', 'Crate', null);
  e.components = { Transform: { position: { x: 0, y: 0, z: 0 } }, MeshRenderer: { assetId: 'asset-crate' }, Interactable: { action: 'open' } };
  s.entities['ent-1'] = e;
  const p = emptyEntity('ent-player', 'PlayerStart', null);
  p.components = { PlayerStart: {}, Transform: { position: { x: 1, y: 0, z: 0 } } };
  s.entities['ent-player'] = p;
  return s;
}

function makeGraph(): GraphDocument {
  const n = (id: string, type: string, params: Record<string, unknown> = {}) => ({ id, type, x: 0, y: 0, params });
  const e = (id: string, fn: string, fp: string, tn: string, tp: string) => ({ id, from: { node: fn, port: fp }, to: { node: tn, port: tp } });
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'graph-test', name: 'Test', version: 1,
    permissions: [...ALL_CAPABILITIES], variables: [], groups: [],
    nodes: [
      n('ev1', 'event.onInteract', { entityId: 'ent-1' }),
      n('c1', 'math.constNumber', { value: 3 }),
      n('cnt', 'game.getItemCount', { itemId: 'crystal' }),
      n('cmp', 'math.compare', { op: '>=' }),
      n('br', 'flow.branch'),
      n('give', 'game.giveItem', { itemId: 'coin' }),
      n('quest', 'game.completeQuest', { questId: 'q1' }),
      n('msg', 'ui.showMessage', { text: 'locked' }),
      n('sfx', 'audio.playSfx', { name: 'click' }),
    ],
    edges: [
      e('e1', 'ev1', 'out', 'br', 'in'),
      e('e2', 'cnt', 'count', 'cmp', 'a'),
      e('e3', 'c1', 'value', 'cmp', 'b'),
      e('e4', 'cmp', 'result', 'br', 'condition'),
      e('e5', 'br', 'true', 'give', 'in'),
      e('e6', 'give', 'out', 'quest', 'in'),
      e('e7', 'br', 'false', 'msg', 'in'),
      e('e8', 'msg', 'out', 'sfx', 'in'),
    ],
  };
}

function makeProject(dir: string, license: LicenseRecord = cc0): BuildProject {
  const bundle = join(dir, 'bundle');
  mkdirSync(join(bundle, 'assets'), { recursive: true });
  writeFileSync(join(bundle, 'index.html'), '<html><body>player</body></html>');
  writeFileSync(join(bundle, 'assets', 'player.js'), 'console.log("player")');
  const mesh = generatorById('prop')!.generate({ variant: 'barrel' });
  const glb = writeGlb(mesh);
  const asset: BuildAsset = { assetId: 'asset-crate', name: 'Crate', bytes: glb, ext: 'glb', license };
  return {
    name: 'TestGame', scenes: [makeScene()], graphs: [{ graphId: 'graph-test', document: makeGraph() }],
    assets: [asset], playerBundleDir: bundle, commitSha: 'test-sha', engineVersion: '0.1.0',
  };
}

describe('M8 pipeline', () => {
  it('M8-T01 builds web package with manifest + LICENSES + states', () => {
    const dir = tmp('t01');
    const out = join(dir, 'game1');
    const r = buildProject(makeProject(dir), { target: 'web', commercial: true, outputDir: out, cacheDir: join(dir, 'cache'), stateDir: join(dir, 'states') });
    expect(r.ok, JSON.stringify(r.errors)).toBe(true);
    expect(existsSync(join(out, 'index.html'))).toBe(true);
    expect(existsSync(join(out, 'scenes/scene-test.json'))).toBe(true);
    expect(existsSync(join(out, 'assets/asset-crate.glb'))).toBe(true);
    expect(existsSync(join(out, 'LICENSES.txt'))).toBe(true);
    const m = JSON.parse(readFileSync(join(out, 'build-manifest.json'), 'utf8'));
    expect(verifyManifest(m).ok).toBe(true);
    expect(m.source.commitSha).toBe('test-sha');
    const states = JSON.parse(readFileSync(join(dir, 'states', `${r.buildId}.json`), 'utf8'));
    expect(states.map((s: { state: string }) => s.state)).toEqual(['BUILD_GENERATED', 'PACKAGE_VERIFIED']);
  });

  it('M8-T02 reproducible: same inputs → same reproducibilityHash; cache hits on rebuild', () => {
    const dir = tmp('t02');
    const p = makeProject(dir);
    const opts = { target: 'web' as const, commercial: true, cacheDir: join(dir, 'cache'), stateDir: join(dir, 'states') };
    const r1 = buildProject(p, { ...opts, outputDir: join(dir, 'g1') });
    const r2 = buildProject(p, { ...opts, outputDir: join(dir, 'g2') });
    expect(r1.ok && r2.ok).toBe(true);
    expect(r1.manifest!.reproducibilityHash).toBe(r2.manifest!.reproducibilityHash);
    expect(r2.cacheHits).toBeGreaterThan(0);
    // changed asset → different hash
    const p2 = makeProject(dir);
    p2.assets[0]!.bytes = writeGlb(generatorById('prop')!.generate({ variant: 'lantern' }));
    const r3 = buildProject(p2, { ...opts, outputDir: join(dir, 'g3') });
    expect(r3.manifest!.reproducibilityHash).not.toBe(r1.manifest!.reproducibilityHash);
  });

  it('M8-T03 commercial build blocked by NC asset; non-commercial passes', () => {
    const dir = tmp('t03');
    const p = makeProject(dir, nc);
    const r = buildProject(p, { target: 'web', commercial: true, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('license-gate');
    expect(existsSync(join(dir, 'g1'))).toBe(false);
    const r2 = buildProject(p, { target: 'web', commercial: false, outputDir: join(dir, 'g2'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(r2.ok).toBe(true);
  });

  it('M8-T04 missing asset reference fails preflight with referrer named', () => {
    const dir = tmp('t04');
    const p = makeProject(dir);
    p.assets = [];
    const r = buildProject(p, { target: 'web', commercial: false, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('preflight');
    expect(r.errors.join()).toContain('asset-crate');
  });

  it('M8-T04b duplicate scene ids and scene1 boot-alias collision fail preflight', () => {
    const dir = tmp('t04b');
    const opts = { target: 'web' as const, commercial: false, cacheDir: join(dir, 'c'), stateDir: join(dir, 's') };
    // Two scenes sharing an id would overwrite scenes/<id>.json in staging.
    const dup = makeProject(dir);
    dup.scenes.push({ ...makeScene(), name: 'Same Id, Other Scene' });
    const r1 = buildProject(dup, { ...opts, outputDir: join(dir, 'g1') });
    expect(r1.ok).toBe(false);
    expect(r1.stage).toBe('preflight');
    expect(r1.errors.join()).toContain('duplicate scene id scene-test');
    expect(existsSync(join(dir, 'g1'))).toBe(false);
    // Primary scene is aliased to scenes/scene1.json for the player boot;
    // a different scene literally named scene1 must not be overwritten by it.
    const alias = makeProject(dir);
    alias.scenes.push(emptyScene('scene1', 'Literal Scene One'));
    const r2 = buildProject(alias, { ...opts, outputDir: join(dir, 'g2') });
    expect(r2.ok).toBe(false);
    expect(r2.stage).toBe('preflight');
    expect(r2.errors.join()).toContain('scene1 collides with the player boot alias');
    expect(existsSync(join(dir, 'g2'))).toBe(false);
    // A primary scene that IS scene1 (plus another scene) stays legal.
    const legal = makeProject(dir);
    legal.scenes[0] = { ...makeScene(), sceneId: 'scene1' };
    legal.scenes.push(emptyScene('scene-two', 'Second Scene'));
    const r3 = buildProject(legal, { ...opts, outputDir: join(dir, 'g3') });
    expect(r3.ok, JSON.stringify(r3.errors)).toBe(true);
    expect(existsSync(join(dir, 'g3', 'scenes/scene1.json'))).toBe(true);
    expect(existsSync(join(dir, 'g3', 'scenes/scene-two.json'))).toBe(true);
  });

  it('M8-T05 fault injection: previous good build untouched in every failure mode', () => {
    const dir = tmp('t05');
    const p = makeProject(dir);
    const base = { target: 'web' as const, commercial: true, cacheDir: join(dir, 'c'), stateDir: join(dir, 's') };
    const good = buildProject(p, { ...base, outputDir: join(dir, 'good') });
    expect(good.ok).toBe(true);
    const goodHash = sha256Hex(readFileSync(join(dir, 'good', 'build-manifest.json')));
    const modes: { name: string; faults: NonNullable<Parameters<typeof buildProject>[1]['faults']> }[] = [
      { name: 'crash-staging', faults: { crashAt: 'staging' } },
      { name: 'crash-verify', faults: { crashAt: 'verify' } },
      { name: 'crash-publish', faults: { crashAt: 'publish' } },
      { name: 'disk-full', faults: { diskFull: true } },
      { name: 'write-failure', faults: { writeFailureAt: 'scenes/scene-test.json' } },
      { name: 'asset-vanished', faults: { missingAssetId: 'asset-crate' } },
    ];
    for (const m of modes) {
      const r = buildProject(p, { ...base, outputDir: join(dir, 'next-' + m.name), faults: m.faults });
      expect(r.ok, m.name).toBe(false);
      expect(existsSync(join(dir, 'next-' + m.name)), m.name).toBe(false);
      expect(sha256Hex(readFileSync(join(dir, 'good', 'build-manifest.json'))), m.name).toBe(goodHash);
    }
    // occupied output dir: publish refuses
    const occupied = join(dir, 'occupied');
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, 'keep.txt'), 'keep');
    const r = buildProject(p, { ...base, outputDir: occupied });
    expect(r.ok).toBe(false);
    expect(readFileSync(join(occupied, 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('M8-T06 windows-portable target carries launcher + honest unverified note', () => {
    const dir = tmp('t06');
    const r = buildProject(makeProject(dir), { target: 'windows-portable', commercial: false, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(r.ok).toBe(true);
    expect(existsSync(join(dir, 'g1', '启动游戏.bat'))).toBe(true);
    expect(readFileSync(join(dir, 'g1', 'WINDOWS-README.txt'), 'utf8')).toContain('NOT verified');
  });
});

describe('M8 output directory governance', () => {
  it('M8-T10 monotonic allocation never reuses numbers', () => {
    const dir = tmp('t10');
    const src = join(dir, 'src'); mkdirSync(src);
    const a1 = allocateOutputDir({ root: join(dir, 'builds'), sourceProjectDir: src }, 'b1');
    const a2 = allocateOutputDir({ root: join(dir, 'builds'), sourceProjectDir: src }, 'b2');
    expect(a1.n).toBe(1); expect(a2.n).toBe(2);
    rmSync(a1.dir, { recursive: true });
    const a3 = allocateOutputDir({ root: join(dir, 'builds'), sourceProjectDir: src }, 'b3');
    expect(a3.n).toBe(3); // gap at 1 not reused
  });

  it('M8-T11 TD-010 fail-closed: unverified lock mechanism refuses allocation', () => {
    const dir = tmp('t11');
    const src = join(dir, 'src'); mkdirSync(src);
    expect(() => allocateOutputDir({
      root: join(dir, 'builds'), sourceProjectDir: src,
      lockProvider: () => ({ mechanism: 'windows-lockfileex', state: 'unverified', release() {} }),
    }, 'b1')).toThrowError(/fail-closed|unverified/);
    expect(existsSync(join(dir, 'builds', 'game1'))).toBe(false);
  });

  it('M8-T12 custom path validation: inside-source, reserved names, non-empty refusal', () => {
    const dir = tmp('t12');
    const src = join(dir, 'src'); mkdirSync(src);
    expect(() => validateCustomPath(join(src, 'out'), src)).toThrowError(OutdirError);
    expect(() => validateCustomPath(join(dir, 'CON'), src)).toThrowError(/reserved/);
    const nonempty = join(dir, 'ne'); mkdirSync(nonempty); writeFileSync(join(nonempty, 'x'), 'x');
    expect(() => claimCustomDir(nonempty, { sourceProjectDir: src })).toThrowError(/non-empty/);
    expect(() => allocateOutputDir({ root: join(dir, 'b'), sourceProjectDir: src, freeBytes: () => 0 }, 'b')).toThrowError(/free space/);
  });

  it('M8-T13 winlock kit written with harness + fail-closed note', () => {
    const dir = tmp('t13');
    const files = writeWinlockKit(join(dir, 'kit'));
    expect(files.length).toBe(3);
    expect(readFileSync(join(dir, 'kit', 'verify-winlock.mjs'), 'utf8')).toContain('W1_mutual_exclusion');
    expect(readFileSync(join(dir, 'kit', 'README.md'), 'utf8')).toContain('NOT VERIFIED');
  });
});

describe('M8-FX conversion units', () => {
  it('M8-T20 CSR round-trip equivalence + tamper detection', () => {
    const scene = makeScene();
    const hashes = new Map([['asset-crate', 'abc']]);
    const a = buildCsr(scene, hashes, [{ graphId: 'g', nodes: [{ type: 'flow.branch' }] }]);
    const b = buildCsr(JSON.parse(JSON.stringify(scene)), hashes, [{ graphId: 'g', nodes: [{ type: 'flow.branch' }] }]);
    expect(compareCsr(a, b).equivalent).toBe(true);
    const tampered = JSON.parse(JSON.stringify(scene));
    tampered.entities['ent-1'].components.Transform.position.x = 99;
    const c = buildCsr(tampered, hashes, [{ graphId: 'g', nodes: [{ type: 'flow.branch' }] }]);
    const diff = compareCsr(a, c);
    expect(diff.equivalent).toBe(false);
    expect(diff.changedEntities[0]?.fields.join()).toContain('position');
  });

  it('M8-T21 graph→TS: coverage by count and importance; sfx node degraded-marked', () => {
    const conv = convertGraphToTs(makeGraph());
    expect(conv.coverageByCount).toBeGreaterThan(0.8);
    expect(conv.coverageByImportance).toBeGreaterThan(conv.coverageByCount); // sfx is low-importance
    expect(conv.interpreterNodes.map((n) => n.type)).toContain('audio.playSfx');
    expect(conv.tsSource).toContain('RESTRICTED COMPATIBILITY INTERPRETER');
    expect(conv.tsSource).toContain('completeQuest');
  });

  it('M8-T22 G4 behavior equivalence: Aether executor vs converted TS', async () => {
    const dir = tmp('t22');
    const tsx = join(process.cwd(), '..', '..', 'node_modules', '.bin', 'tsx');
    const events = [
      { eventId: 'e1', type: 'interact', payload: { entityId: 'ent-1' } },
      { eventId: 'e2', type: 'pickup', payload: { itemId: 'crystal' } },
      { eventId: 'e3', type: 'interact', payload: { entityId: 'ent-1' } },
    ];
    const cmp = await compareBehavior(makeGraph(), events, join(dir, 'beh'), tsx);
    expect(cmp.mismatches).toEqual([]);
    expect(cmp.equivalent).toBe(true);
    expect(cmp.aetherEvents.map((e) => e.kind)).toContain('showMessage');
  }, 120_000);
});

describe('FID-03 export disposition in pipeline', () => {
  const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
  function addEntity(p: BuildProject, id: string, components: Record<string, unknown>): void {
    const e = emptyEntity(id, id, null);
    e.components = components as typeof e.components;
    p.scenes[0]!.entities[id] = e;
  }
  const questGhost = (p: BuildProject) => addEntity(p, 'quest-ghost', {
    Transform: T(0, 0, 5),
    Quest: { questId: 'ghost-quest', title: 'Ghost', objectiveKind: 'collect', targetId: 'ghost-item', count: 1, rewardItemId: '' },
  });

  it('FID03-B01: QA block fails at qa-disposition with rule+location; previous build untouched, no output', () => {
    const dir = tmp('fidb01');
    const good = buildProject(makeProject(dir), { target: 'web', commercial: true, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(good.ok).toBe(true);
    const goodManifest = readFileSync(join(dir, 'g1', 'build-manifest.json'), 'utf8');

    const p = makeProject(dir);
    questGhost(p);
    const r = buildProject(p, { target: 'web', commercial: true, outputDir: join(dir, 'g2'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('qa-disposition');
    expect(r.errors.join('\n')).toContain('qa.FLOW_QUEST_TARGET_MISSING');
    expect(r.errors.join('\n')).toContain('quest-ghost');
    expect(r.disposition?.verdict).toBe('blocked');
    expect(existsSync(join(dir, 'g2'))).toBe(false);
    expect(existsSync(join(dir, 'g2.staging-' + process.pid))).toBe(false);
    expect(readFileSync(join(dir, 'g1', 'build-manifest.json'), 'utf8')).toBe(goodManifest);
  });

  it('FID03-B02: warn-only findings allow export; disposition summary in manifest + report file shipped', () => {
    const dir = tmp('fidb02');
    const p = makeProject(dir);
    p.scenes[0]!.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
    addEntity(p, 'floater', {
      Transform: T(5, 6, 5),
      Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    });
    const r = buildProject(p, { target: 'web', commercial: true, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(r.ok, JSON.stringify(r.errors)).toBe(true);
    expect(r.manifest!.qaDisposition?.verdict).toBe('pass');
    expect(r.manifest!.qaDisposition!.warningCount).toBeGreaterThanOrEqual(1);
    expect(r.manifest!.qaDisposition!.blockingCount).toBe(0);
    const shipped = JSON.parse(readFileSync(join(dir, 'g1', 'qa-disposition.json'), 'utf8'));
    expect(shipped.reportHash).toBe(r.manifest!.qaDisposition!.reportHash);
    expect(shipped.warnings.some((f: { ruleId: string }) => f.ruleId === 'qa.FLOATING')).toBe(true);
    expect(verifyManifest(r.manifest!).ok).toBe(true);
  });

  it('FID03-B03: audited waiver unblocks; manifest records operator/reason; hash stable across waiver timestamps', () => {
    const dir = tmp('fidb03');
    const p = makeProject(dir);
    questGhost(p);
    const mk = (at: string) => [{ ruleId: 'qa.FLOW_QUEST_TARGET_MISSING', operator: 'zhonglike', reason: 'demo quest is decorative', at }];
    const r1 = buildProject(p, { target: 'web', commercial: true, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's'), qa: { waivers: mk('2026-12-05T01:00:00.000Z') } });
    expect(r1.ok, JSON.stringify(r1.errors)).toBe(true);
    expect(r1.manifest!.qaDisposition!.waiversApplied).toEqual(mk('2026-12-05T01:00:00.000Z'));
    const r2 = buildProject(p, { target: 'web', commercial: true, outputDir: join(dir, 'g2'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's'), qa: { waivers: mk('2026-12-06T09:30:00.000Z') } });
    expect(r2.ok).toBe(true);
    expect(r2.manifest!.reproducibilityHash).toBe(r1.manifest!.reproducibilityHash);
    expect(readFileSync(join(dir, 'g2', 'qa-disposition.json'), 'utf8')).toBe(readFileSync(join(dir, 'g1', 'qa-disposition.json'), 'utf8'));
  });

  it('FID03-B04: stale precomputed report rejected and recomputed fresh', async () => {
    const { computeExportDisposition } = await import('@aether/engine-core');
    const dir = tmp('fidb04');
    const p = makeProject(dir);
    const stale = computeExportDisposition({ scenes: [{ scene: p.scenes[0]!, sceneRevision: 3 }], commercial: true, assetIndex: [{ assetId: 'asset-crate', licenseStatus: 'commercial' }] });
    expect(stale.verdict).toBe('pass');
    questGhost(p); // scene changes after the report was computed
    const r = buildProject(p, {
      target: 'web', commercial: true, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's'),
      qa: { precomputedReport: stale, sceneRevisions: { 'scene-test': 3 } },
    });
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('qa-disposition');
    expect(r.dispositionStaleReasons?.join(' ')).toContain('content changed');
    expect(r.disposition?.verdict).toBe('blocked');
  });

  it('FID03-B05: graph compile failure blocks export (core)', () => {
    const dir = tmp('fidb05');
    const p = makeProject(dir);
    const g = makeGraph();
    g.nodes.push({ id: 'bad', type: 'no.such.node', x: 0, y: 0, params: {} });
    p.graphs = [{ graphId: 'graph-test', document: g }];
    const r = buildProject(p, { target: 'web', commercial: false, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's') });
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('qa-disposition');
    expect(r.errors.join('\n')).toContain('compile.graph-failure');
  });

  it('FID03-B06: asset hash mismatch blocks; core waiver attempt rejected and audited', () => {
    const dir = tmp('fidb06');
    const p = makeProject(dir);
    p.assets[0]!.expectedContentHash = 'f'.repeat(64);
    const r = buildProject(p, {
      target: 'web', commercial: false, outputDir: join(dir, 'g1'), cacheDir: join(dir, 'c'), stateDir: join(dir, 's'),
      qa: { waivers: [{ ruleId: 'security.asset-hash-mismatch', operator: 'op', reason: 'trust me', at: '2026-12-05T00:00:00.000Z' }] },
    });
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('qa-disposition');
    expect(r.errors.join('\n')).toContain('security.asset-hash-mismatch');
    expect(r.disposition!.waiversRejected[0]!.reason).toContain('core rule');
  });
});

describe('M35 locale export', () => {
  it('M35-T21: export includes locale resources; license manifest unchanged', () => {
    const dir = tmp('m35t21');
    const out = join(dir, 'game1');
    const result = buildProject(makeProject(dir), { target: 'web', commercial: false, outputDir: out, cacheDir: join(dir, 'cache'), stateDir: join(dir, 'states') });
    expect(result.ok, JSON.stringify(result.errors)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(out, 'build-manifest.json'), 'utf8')) as { files: Array<{ path: string; kind: string }> };
    const localeFiles = manifest.files.filter((f) => f.kind === 'locale').map((f) => f.path).sort();
    expect(localeFiles).toEqual(['locales/game.de.json', 'locales/game.en.json', 'locales/game.zh-CN.json']);
    for (const p of localeFiles) {
      const table = JSON.parse(readFileSync(join(out, p), 'utf8')) as { locale: string; entries: Record<string, unknown> };
      expect(Object.keys(table.entries).length).toBeGreaterThan(50);
    }
    expect(existsSync(join(out, 'LICENSES.txt'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});
