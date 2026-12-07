// M18 acceptance tests — one block per bridge #27 acceptance criterion.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, canonicalStringify, emptyScene,
  sha256Hex, stateHash, type SceneData,
} from '@aether/engine-core';
import {
  AuditLog, VersionStore, assessCompatibility, assessEngineLine, assessProjectOpen,
  buildAssetVersionIndex, diffScenes, listFormats, migrateData,
  nextFeatureVersion, nextPatchVersion, parseEngineVersion, registerFormat,
  registerMigration, resetFormatRegistryForTests, resetMigrationsForTests,
  versionBumpKind, versionInfo, MigrationFailure, type SceneAuthority,
} from '../src/index.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m18-'));
  resetMigrationsForTests();
  resetFormatRegistryForTests();
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function initExecutor(scene: SceneData): CommandExecutor {
  return new CommandExecutor({
    initialScene: scene,
    registry: builtinRegistry(),
    persistence: new MemoryPersistence(scene),
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'], guest: ['scene.edit'] },
  });
}

function authorityOf(ex: CommandExecutor): SceneAuthority {
  return {
    getState: () => ex.getState(),
    getStateHash: () => ex.getStateHash(),
    get revision() { return ex.currentRevision; },
    submit: (env) => ex.submit(env),
  };
}

async function addEntity(ex: CommandExecutor, id: string, name: string): Promise<void> {
  const r = await ex.submit({
    commandId: `c-${id}`, actor: 'owner', baseRevision: ex.currentRevision,
    type: 'entity.create', params: { entityId: id, name },
  });
  expect(r.status).toBe('committed');
}

const emptyAssets = { formatVersion: 1, entries: [] };

describe('acceptance #1: four version domains distinguished and queryable', () => {
  it('engine, sdk, project and resource formats are separately listed', () => {
    const info = versionInfo();
    expect(info.engine).toBe('2.2.0');
    expect(info.sdk).toBe('1.0.0');
    expect(info.versionRule.nextFeature).toBe('2.3.0');
    expect(info.versionRule.nextPatch).toBe('2.2.1');
    const domains = new Set(info.formats.map((f) => f.domain));
    expect(domains.has('project')).toBe(true);
    expect(domains.has('resource')).toBe(true);
    const scene = listFormats().find((f) => f.formatId === 'aether.scene');
    expect(scene?.currentVersion).toBe(2);
  });

  it('asset versions: ordinal per logical name, content hash identity', () => {
    const idx = buildAssetVersionIndex([
      { assetId: 'a1', contentHash: 'h1', size: 10, publishedAt: '2026-01-01T00:00:00Z', originalName: 'tree.glb' },
      { assetId: 'a2', contentHash: 'h2', size: 12, publishedAt: '2026-01-02T00:00:00Z', originalName: 'tree.glb' },
      { assetId: 'a3', contentHash: 'h2', size: 12, publishedAt: '2026-01-03T00:00:00Z', originalName: 'tree.glb' },
      { assetId: 'b1', contentHash: 'h9', size: 5, publishedAt: '2026-01-01T00:00:00Z', originalName: 'rock.glb' },
    ]);
    const tree = idx.entries.filter((e) => e.logicalName === 'tree.glb');
    expect(tree.map((e) => e.version)).toEqual([1, 2]);
    expect(tree[1]!.contentHash).toBe('h2');
  });
});

describe('acceptance #3/#7: compatibility identification, never misread old as new', () => {
  it('current -> COMPATIBLE, older with chain -> MIGRATION_REQUIRED, newer -> INCOMPATIBLE', () => {
    expect(assessCompatibility('aether.scene', 2).verdict).toBe('COMPATIBLE');
    const old = assessCompatibility('aether.scene', 0);
    expect(old.verdict).toBe('MIGRATION_REQUIRED');
    expect(old.migrationPath).toEqual(['scene.v0-to-v1', 'scene.v1-to-v2']);
    expect(assessCompatibility('aether.scene', 99).verdict).toBe('INCOMPATIBLE');
  });

  it('missing version: legacy v0 only where defined, refused elsewhere', () => {
    const scene = assessCompatibility('aether.scene', undefined);
    expect(scene.verdict).toBe('MIGRATION_REQUIRED');
    expect(scene.assumedLegacyZero).toBe(true);
    expect(assessCompatibility('aether.vn-story', undefined).verdict).toBe('INCOMPATIBLE');
  });

  it('malformed versions and unknown formats are refused, never guessed', () => {
    for (const bad of ['2', 1.5, -1, Number.NaN, {}, []]) {
      expect(assessCompatibility('aether.scene', bad).verdict).toBe('INCOMPATIBLE');
    }
    expect(assessCompatibility('aether.nope', 1).verdict).toBe('UNKNOWN_FORMAT');
  });
});

describe('owner version-numbering rule: feature digit vs patch digit semantics', () => {
  it('feature updates bump the second digit, small updates bump the third', () => {
    expect(nextFeatureVersion('2.2.0')).toBe('2.3.0');
    expect(nextFeatureVersion('2.3.4')).toBe('2.4.0');
    expect(nextPatchVersion('2.3.0')).toBe('2.3.1');
    expect(nextPatchVersion('2.2.0')).toBe('2.2.1');
    expect(versionBumpKind('2.2.0', '2.3.0')).toBe('feature');
    expect(versionBumpKind('2.3.0', '2.3.1')).toBe('patch');
    expect(versionBumpKind('2.3.1', '2.3.1')).toBe('same');
    expect(versionBumpKind('2.3.0', '3.0.0')).toBe('generation');
    expect(versionBumpKind('2.3.0', '2.2.0')).toBe('downgrade');
    expect(versionBumpKind('2.3', '2.3.1')).toBe('malformed');
    expect(parseEngineVersion('2.3.1')).toEqual({ major: 2, feature: 3, patch: 1 });
    expect(parseEngineVersion('v2.3.1')).toBeNull();
  });

  it('engine line: same X.Y compatible, older X.Y migrates, newer X.Y refused', () => {
    expect(assessEngineLine('2.2.0', '2.2.0').verdict).toBe('COMPATIBLE');
    expect(assessEngineLine('2.2.7', '2.2.0').verdict).toBe('COMPATIBLE'); // newer patch, same line
    expect(assessEngineLine('2.2.0', '2.2.3').verdict).toBe('COMPATIBLE'); // older patch
    expect(assessEngineLine('2.1.9', '2.2.0').verdict).toBe('MIGRATION_REQUIRED');
    expect(assessEngineLine('1.9.0', '2.2.0').verdict).toBe('MIGRATION_REQUIRED');
    expect(assessEngineLine('2.3.0', '2.2.0').verdict).toBe('INCOMPATIBLE'); // newer feature line
    expect(assessEngineLine('3.0.0', '2.2.0').verdict).toBe('INCOMPATIBLE');
    expect(assessEngineLine('garbage', '2.2.0').verdict).toBe('INCOMPATIBLE');
    expect(assessEngineLine(undefined, '2.2.0').verdict).toBe('INCOMPATIBLE');
    expect(assessEngineLine('2.2.0', 'not-a-version').verdict).toBe('INCOMPATIBLE');
    expect(assessEngineLine('2.3.0', '2.2.0').reason).toMatch(/newer engine/);
    expect(assessEngineLine('2.2.7', '2.2.0').foundLine).toBe('2.2.x');
  });

  it('project open verdict aggregates engine line and scene formats', () => {
    const current = [{ sceneId: 's1', formatVersion: 2 }];
    expect(assessProjectOpen({ engineVersion: '2.2.9', scenes: current }).verdict).toBe('COMPATIBLE');
    const older = assessProjectOpen({ engineVersion: '2.1.0', scenes: [{ sceneId: 's1', formatVersion: 0 }] });
    expect(older.verdict).toBe('MIGRATION_REQUIRED');
    expect(older.sceneFormats[0]!.assessment.migrationPath).toEqual(['scene.v0-to-v1', 'scene.v1-to-v2']);
    const newer = assessProjectOpen({ engineVersion: '2.3.0', scenes: current });
    expect(newer.verdict).toBe('INCOMPATIBLE');
    expect(newer.reason).toMatch(/newer engine/);
    expect(assessProjectOpen({ scenes: current }).verdict).toBe('INCOMPATIBLE'); // missing engine version refused
    expect(assessProjectOpen({ engineVersion: '2.2.0', scenes: [{ sceneId: 's1', formatVersion: 99 }] }).verdict).toBe('INCOMPATIBLE');
  });

  it('store open assessment + rollback refuses a newer-feature-line target untouched', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    await addEntity(ex, 'e1', 'First');
    const store = new VersionStore(tmp, 'p1');
    expect(store.projectOpenAssessment().verdict).toBe('COMPATIBLE');
    const v1 = store.createSnapshot({
      label: 'v1', actor: 'owner', projectName: 'P',
      scenes: [{ sceneId: 's1', data: ex.getState(), revision: ex.currentRevision }],
      assets: emptyAssets,
    });
    expect(store.projectOpenAssessment().verdict).toBe('COMPATIBLE');
    // Simulate a snapshot recorded by the next feature line (2.3.0).
    const manifestPath = path.join(tmp, '.aether', 'versions', v1.snapshotId, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    manifest['engineVersion'] = '2.3.0';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const open = store.projectOpenAssessment();
    expect(open.verdict).toBe('INCOMPATIBLE');
    expect(open.engineLine?.foundLine).toBe('2.3.x');
    const hashBefore = ex.getStateHash();
    await expect(store.rollback(v1.version, {
      actor: 'owner', projectName: 'P',
      authorities: new Map([['s1', authorityOf(ex)]]), currentAssets: emptyAssets,
    })).rejects.toThrow(/newer engine/);
    expect(ex.getStateHash()).toBe(hashBefore);
    expect(store.listVersions()).toHaveLength(1); // refused before preserving anything
    expect(store.audit.list().some((a) => a.action === 'compat.reject')).toBe(true);
    expect(store.audit.verify().ok).toBe(true);
  });
});

describe('acceptance #5/#6: migration failure aborts safely; re-runs are idempotent', () => {
  const v0Scene = (): Record<string, unknown> => ({
    sceneId: 's1', name: 'Legacy', formatVersion: 0,
    entities: [{ id: 'e1', name: 'Cube', parentId: null, tags: [], components: {} }],
  });

  it('v0 -> v2 chain produces a valid current scene', () => {
    const r = migrateData('aether.scene', v0Scene());
    expect(r.appliedSteps).toEqual(['scene.v0-to-v1', 'scene.v1-to-v2']);
    expect(r.data['formatVersion']).toBe(2);
    expect((r.data['entities'] as Record<string, unknown>)['e1']).toBeDefined();
  });

  it('idempotent: migrating the result again is a no-op with identical hash', () => {
    const once = migrateData('aether.scene', v0Scene());
    const twice = migrateData('aether.scene', once.data);
    expect(twice.noop).toBe(true);
    expect(twice.resultHash).toBe(once.resultHash);
    const again = migrateData('aether.scene', v0Scene());
    expect(again.resultHash).toBe(once.resultHash);
  });

  it('a step that throws mid-chain aborts with MigrationFailure and no mutation', () => {
    // Register a synthetic format with a 2-step chain whose second step
    // throws: the failure must surface as MigrationFailure and the
    // caller's original object must be byte-identical afterwards.
    registerFormat({
      formatId: 'test.chain', domain: 'resource', currentVersion: 3, minReadableVersion: 1,
      legacyZeroWhenMissing: false,
      migrationSteps: { 1: 'test.chain.v1-to-v2', 2: 'test.chain.v2-to-v3' },
      description: 'synthetic failing chain',
    });
    registerMigration({
      id: 'test.chain.v1-to-v2', formatId: 'test.chain', fromVersion: 1, toVersion: 2,
      apply: (d) => ({ ...d, formatVersion: 2, step1: true }),
    });
    registerMigration({
      id: 'test.chain.v2-to-v3', formatId: 'test.chain', fromVersion: 2, toVersion: 3,
      apply: () => { throw new Error('disk on fire'); },
    });
    const original = { formatVersion: 1, payload: { n: 42 } };
    const before = canonicalStringify(original);
    expect(() => migrateData('test.chain', original)).toThrow(MigrationFailure);
    expect(canonicalStringify(original)).toBe(before);
    // Retryable: same call fails the same way, still no mutation.
    expect(() => migrateData('test.chain', original)).toThrow(/disk on fire/);
    expect(canonicalStringify(original)).toBe(before);
  });

  it('a step producing the wrong output version is rejected', () => {
    registerFormat({
      formatId: 'test.wrongver', domain: 'resource', currentVersion: 2, minReadableVersion: 1,
      legacyZeroWhenMissing: false, migrationSteps: { 1: 'test.wrongver.v1-to-v2' },
      description: 'synthetic wrong-version step',
    });
    registerMigration({
      id: 'test.wrongver.v1-to-v2', formatId: 'test.wrongver', fromVersion: 1, toVersion: 2,
      apply: (d) => ({ ...d, formatVersion: 7 }),
    });
    expect(() => migrateData('test.wrongver', { formatVersion: 1 })).toThrow(MigrationFailure);
  });
});

describe('acceptance #2: auditable, tamper-evident version changes', () => {
  it('hash chain verifies; tampering is detected', () => {
    const log = new AuditLog(tmp);
    log.append({ actor: 'owner', action: 'snapshot.create', domain: 'project', subject: 'p1', fromVersion: null, toVersion: 1, basis: 'v1-abc' });
    log.append({ actor: 'owner', action: 'migration.apply', domain: 'resource', subject: 's1', fromVersion: 0, toVersion: 2, basis: 'scene.v0-to-v1,scene.v1-to-v2' });
    expect(log.verify().ok).toBe(true);
    const file = path.join(tmp, 'audit.jsonl');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    const rec = JSON.parse(lines[0]!) as Record<string, unknown>;
    rec['toVersion'] = 999;
    lines[0] = JSON.stringify(rec);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const reloaded = new AuditLog(tmp);
    const v = reloaded.verify();
    expect(v.ok).toBe(false);
    expect(v.brokenAtSeq).toBe(1);
  });
});

describe('acceptance #4: rollback never silently loses new data', () => {
  it('snapshot -> edit -> rollback restores target and preserves newer edits as a version', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    await addEntity(ex, 'e1', 'First');
    const store = new VersionStore(tmp, 'p1');
    const v1 = store.createSnapshot({
      label: 'v1', actor: 'owner', projectName: 'P',
      scenes: [{ sceneId: 's1', data: ex.getState(), revision: ex.currentRevision }],
      assets: emptyAssets,
    });
    await addEntity(ex, 'e2', 'Second');
    const hashAfterEdit = ex.getStateHash();

    const result = await store.rollback(v1.version, {
      actor: 'owner', projectName: 'P',
      authorities: new Map([['s1', authorityOf(ex)]]),
      currentAssets: emptyAssets,
    });
    expect(result.ok).toBe(true);
    expect(result.restoredScenes).toEqual(['s1']);
    // Rolled back: e2 gone from live state...
    expect(ex.getState().entities['e2']).toBeUndefined();
    expect(ex.getState().entities['e1']).toBeDefined();
    // ...but preserved in the pre-rollback version, byte-identical.
    const preserved = store.readScene(result.preservedVersion, 's1');
    expect(stateHash(preserved)).toBe(hashAfterEdit);
    expect(preserved.entities['e2']).toBeDefined();
    // Rollback itself went through M0: undoable, WAL revision advanced.
    const undo = await ex.undo('owner');
    expect(undo.status).toBe('committed');
    expect(ex.getState().entities['e2']).toBeDefined();
  });

  it('rollback refuses to overwrite when the scene changed after preparation (hash guard)', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    await addEntity(ex, 'e1', 'First');
    const store = new VersionStore(tmp, 'p1');
    const v1 = store.createSnapshot({
      label: 'v1', actor: 'owner', projectName: 'P',
      scenes: [{ sceneId: 's1', data: ex.getState(), revision: ex.currentRevision }],
      assets: emptyAssets,
    });
    await addEntity(ex, 'e2', 'Second');
    // Direct restore with a stale expected hash must be rejected by M0.
    const target = store.readScene(v1.version, 's1');
    const r = await ex.submit({
      commandId: 'stale-restore', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'scene.restoreVersion',
      params: { scene: target, expectedCurrentHash: 'deadbeef'.repeat(8) },
    });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.code).toBe('CONFLICT');
    expect(ex.getState().entities['e2']).toBeDefined();
  });

  it('plugins (scene.edit only) cannot restore: scene.admin gate holds', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    const r = await ex.submit({
      commandId: 'guest-restore', actor: 'guest', baseRevision: ex.currentRevision,
      type: 'scene.restoreVersion',
      params: { scene: ex.getState() },
    });
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.code).toBe('PERMISSION_DENIED');
  });

  it('restore of a different sceneId is rejected', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    const other = emptyScene('s2', 'Other');
    const r = await ex.submit({
      commandId: 'wrong-scene', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'scene.restoreVersion',
      params: { scene: other },
    });
    expect(r.status).toBe('rejected');
  });
});

describe('diff: scene and project summaries', () => {
  it('scene diff reports added/removed/changed entities and settings', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    await addEntity(ex, 'e1', 'First');
    const before = ex.getState();
    await addEntity(ex, 'e2', 'Second');
    const r = await ex.submit({
      commandId: 'rename', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'entity.rename', params: { entityId: 'e1', name: 'Renamed' },
    });
    expect(r.status).toBe('committed');
    const d = diffScenes(before, ex.getState());
    expect(d.entitiesAdded).toEqual(['e2']);
    expect(d.entitiesChanged[0]?.renamed).toEqual({ from: 'First', to: 'Renamed' });
    expect(d.identical).toBe(false);
    expect(diffScenes(before, before).identical).toBe(true);
  });

  it('project diff across snapshots', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    const store = new VersionStore(tmp, 'p1');
    const v1 = store.createSnapshot({
      label: 'a', actor: 'owner', projectName: 'P',
      scenes: [{ sceneId: 's1', data: ex.getState(), revision: ex.currentRevision }], assets: emptyAssets,
    });
    await addEntity(ex, 'e1', 'First');
    const v2 = store.createSnapshot({
      label: 'b', actor: 'owner', projectName: 'P',
      scenes: [{ sceneId: 's1', data: ex.getState(), revision: ex.currentRevision }], assets: emptyAssets,
    });
    const d = store.diffVersions(v1.version, v2.version);
    expect(d.scenesChanged).toHaveLength(1);
    expect(d.scenesChanged[0]!.entitiesAdded).toEqual(['e1']);
  });
});

describe('governed scene-file migration (acceptance #5 at file level)', () => {
  it('legacy v0 file migrates with backup; incompatible file is refused untouched', () => {
    const store = new VersionStore(tmp, 'p1');
    const file = path.join(tmp, 'scene.json');
    const v0 = {
      sceneId: 's1', name: 'Legacy', formatVersion: 0,
      entities: [{ id: 'e1', name: 'Cube', parentId: null, tags: [], components: {} }],
    };
    fs.writeFileSync(file, JSON.stringify(v0));
    const r = store.migrateSceneFile(file, { actor: 'owner', sceneId: 's1' });
    expect(r.appliedSteps).toEqual(['scene.v0-to-v1', 'scene.v1-to-v2']);
    expect(r.backupFile).not.toBeNull();
    expect(fs.existsSync(r.backupFile!)).toBe(true);
    const migrated = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(migrated['formatVersion']).toBe(2);
    // Idempotent at file level: second run is a no-op.
    const r2 = store.migrateSceneFile(file, { actor: 'owner', sceneId: 's1' });
    expect(r2.appliedSteps).toEqual([]);

    const future = path.join(tmp, 'future.json');
    fs.writeFileSync(future, JSON.stringify({ sceneId: 's1', name: 'F', formatVersion: 99, entities: {} }));
    const beforeBytes = fs.readFileSync(future, 'utf8');
    expect(() => store.migrateSceneFile(future, { actor: 'owner', sceneId: 's1' })).toThrow();
    expect(fs.readFileSync(future, 'utf8')).toBe(beforeBytes);
    const audit = store.audit.list();
    expect(audit.some((a) => a.action === 'compat.reject')).toBe(true);
    expect(store.audit.verify().ok).toBe(true);
  });
});

describe('snapshot integrity', () => {
  it('tampered snapshot scene is detected by hash on read', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    const store = new VersionStore(tmp, 'p1');
    const v1 = store.createSnapshot({
      label: 'a', actor: 'owner', projectName: 'P',
      scenes: [{ sceneId: 's1', data: ex.getState(), revision: ex.currentRevision }], assets: emptyAssets,
    });
    const sceneFile = path.join(tmp, '.aether', 'versions', v1.snapshotId, 'scenes', 's1.json');
    const data = JSON.parse(fs.readFileSync(sceneFile, 'utf8')) as Record<string, unknown>;
    data['name'] = 'Tampered';
    fs.writeFileSync(sceneFile, JSON.stringify(data));
    expect(() => store.readScene(v1.version, 's1')).toThrow(/hash mismatch/);
  });

  it('version numbers are monotonic and never reused across rollbacks', async () => {
    const scene = emptyScene('s1', 'Main');
    const ex = initExecutor(scene);
    const store = new VersionStore(tmp, 'p1');
    const snap = () => store.createSnapshot({
      label: 'x', actor: 'owner', projectName: 'P',
      scenes: [{ sceneId: 's1', data: ex.getState(), revision: ex.currentRevision }], assets: emptyAssets,
    });
    const v1 = snap();
    await addEntity(ex, 'e1', 'First');
    const rb = await store.rollback(v1.version, {
      actor: 'owner', projectName: 'P',
      authorities: new Map([['s1', authorityOf(ex)]]), currentAssets: emptyAssets,
    });
    expect(rb.ok).toBe(true);
    const versions = store.listVersions().map((v) => v.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
    expect(rb.preservedVersion).toBeGreaterThan(v1.version);
    expect(rb.resultVersion).toBeGreaterThan(rb.preservedVersion);
    expect(sha256Hex(canonicalStringify({ ok: true }))).toHaveLength(64);
  });
});
