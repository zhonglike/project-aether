// M18 versioning E2E: real project on disk, real CLI subprocesses.
// Chain: create scene -> snapshot v1 -> edit -> snapshot v2 -> diff ->
// rollback to v1 (newer data preserved) -> roll forward -> legacy v0
// scene file migration -> audit verify -> reopen store, data intact.
// Run: npx tsx tests/e2e-m18-versioning.mts
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CommandExecutor, builtinRegistry, emptyScene, stateHash } from '../packages/engine-core/src/index.js';
import { SceneStore } from '../packages/engine-core/src/node.js';

const evidence: Record<string, unknown> = {
  evidenceClass: 'local-real (real SceneStore/WAL + real CLI subprocesses)',
  checks: [] as string[],
};
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
  (evidence['checks'] as string[]).push(msg);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m18-e2e-'));
const projectDir = path.join(root, 'projects', 'demo');
const sceneDir = path.join(projectDir, 'scenes', 'main');
fs.mkdirSync(sceneDir, { recursive: true });
const CLI = path.resolve('tools/cli/src/cli.ts');
const TSX = path.resolve('node_modules/.bin/tsx');

function cli(args: string[]): { code: number; out: string; json?: Record<string, unknown> } {
  try {
    const out = execFileSync(TSX, [CLI, 'version', ...args, '--project', projectDir, '--project-id', 'demo', '--json'], {
      encoding: 'utf8', timeout: 120_000,
    });
    return { code: 0, out, json: JSON.parse(out) as Record<string, unknown> };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}\n${err.stderr ?? ''}` };
  }
}

async function openExecutor(): Promise<CommandExecutor> {
  const store = new SceneStore(sceneDir);
  if (!store.exists()) store.create(emptyScene('main', 'Main'));
  const ex = new CommandExecutor({
    initialScene: emptyScene('main', 'Main'),
    registry: builtinRegistry(),
    persistence: store,
    assets: store.assets,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] },
  });
  await ex.recover();
  return ex;
}

async function addEntity(ex: CommandExecutor, id: string, name: string): Promise<void> {
  const r = await ex.submit({
    commandId: `e2e-${id}`, actor: 'owner', baseRevision: ex.currentRevision,
    type: 'entity.create', params: { entityId: id, name },
  });
  assert(r.status === 'committed', `entity ${id} created`);
}

console.log('== build project + snapshot v1 ==');
{
  const ex = await openExecutor();
  await addEntity(ex, 'hero', 'Hero');
  // Publish an asset so asset versions are exercised.
  const store = new SceneStore(sceneDir);
  const staged = store.assets.stage(new TextEncoder().encode('fake-glb-bytes'), 'hero.glb');
  store.assets.publish(staged.assetId);
}
const snap1 = cli(['snapshot', '--label', 'hero-added']);
assert(snap1.code === 0, `CLI snapshot v1 (${snap1.out.slice(0, 200)})`);
const v1 = (snap1.json!['manifest'] as { version: number }).version;
assert(v1 === 1, 'first snapshot is v1');

console.log('== edit + snapshot v2 + diff ==');
let hashV2 = '';
{
  const ex = await openExecutor();
  await addEntity(ex, 'sidekick', 'Sidekick');
  hashV2 = ex.getStateHash();
}
const snap2 = cli(['snapshot', '--label', 'sidekick-added']);
assert(snap2.code === 0, 'CLI snapshot v2');
const diff = cli(['diff', '--from', '1', '--to', '2']);
assert(diff.code === 0, 'CLI diff runs');
const diffObj = diff.json!['diff'] as { scenesChanged: { entitiesAdded: string[] }[] };
assert(diffObj.scenesChanged[0]?.entitiesAdded.includes('sidekick') === true, 'diff shows sidekick added');

console.log('== rollback to v1 (newer data preserved) ==');
const rb = cli(['rollback', '--to', '1']);
assert(rb.code === 0, `CLI rollback (${rb.out.slice(0, 200)})`);
const rbResult = rb.json!['result'] as { ok: boolean; preservedVersion: number };
assert(rbResult.ok, 'rollback ok');
assert(rbResult.preservedVersion > 2, 'pre-rollback version preserved newer data');
{
  const ex = await openExecutor();
  assert(ex.getState().entities['hero'] !== undefined, 'hero present after rollback');
  assert(ex.getState().entities['sidekick'] === undefined, 'sidekick rolled back');
}

console.log('== roll forward to preserved version (data intact) ==');
const fwd = cli(['rollback', '--to', String(rbResult.preservedVersion)]);
assert(fwd.code === 0, 'roll-forward ok');
{
  const ex = await openExecutor();
  assert(ex.getStateHash() === hashV2, 'state hash identical to pre-rollback (no data loss)');
  assert(ex.getState().entities['sidekick'] !== undefined, 'sidekick restored');
}

console.log('== legacy v0 scene file migration ==');
const legacyFile = path.join(root, 'legacy-scene.json');
fs.writeFileSync(legacyFile, JSON.stringify({
  sceneId: 'legacy', name: 'Legacy', formatVersion: 0,
  entities: [{ id: 'old1', name: 'Old Cube', parentId: null, tags: [], components: {} }],
}));
const mig = cli(['migrate', '--file', legacyFile]);
assert(mig.code === 0, `CLI migrate (${mig.out.slice(0, 200)})`);
const migrated = JSON.parse(fs.readFileSync(legacyFile, 'utf8')) as Record<string, unknown>;
assert(migrated['formatVersion'] === 2, 'legacy file migrated to format v2');
assert((migrated['entities'] as Record<string, unknown>)['old1'] !== undefined, 'legacy entity survived migration');
const mig2 = cli(['migrate', '--file', legacyFile]);
assert(mig2.code === 0 && (mig2.json!['appliedSteps'] as unknown[]).length === 0, 'second migration is a no-op (idempotent)');

console.log('== check + audit ==');
const check = cli(['check']);
assert(check.code === 0, `CLI check passes (${check.out.slice(0, 200)})`);
const checkObj = check.json! as { projectOpen: { verdict: string; engineLine: { foundLine: string } | null } };
assert(checkObj.projectOpen.verdict === 'COMPATIBLE', 'project open verdict COMPATIBLE on same engine line');
assert(checkObj.projectOpen.engineLine?.foundLine === '2.2.x', 'project recorded on 2.2.x line');
const audit = cli(['audit']);
assert(audit.code === 0, 'audit chain verifies');
const auditObj = audit.json! as { verify: { ok: boolean }; records: { action: string }[] };
assert(auditObj.verify.ok, 'audit verify ok');
assert(auditObj.records.some((r) => r.action === 'snapshot.rollback'), 'rollback audited');
assert(auditObj.records.some((r) => r.action === 'migration.apply'), 'migration audited');

console.log('== info ==');
const info = cli(['info']);
assert(info.code === 0 && info.json!['engine'] === '2.2.0', 'info reports engine 2.2.0');
const rule = info.json!['versionRule'] as { nextFeature: string; nextPatch: string; compatibility: Record<string, string> };
assert(rule.nextFeature === '2.3.0' && rule.nextPatch === '2.2.1', 'info reports numbering rule (feature 2.3.0, patch 2.2.1)');
assert(rule.compatibility['newerFeatureLine'] === 'INCOMPATIBLE', 'newer feature line refused by rule');

evidence['root'] = root;
fs.mkdirSync('docs/evidence/m18', { recursive: true });
fs.writeFileSync('docs/evidence/m18/e2e-m18-versioning.json', JSON.stringify(evidence, null, 2));
console.log('E2E PASS');
