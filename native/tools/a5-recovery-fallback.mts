// G15-A A5: M18/M28 recovery + TS fallback with native-produced state.
//
// Input: docs/evidence/g15a-a5/native-produced-state.json, written by the
// Rust a5_integration test (adventure slice after move+2 gems, revision 3).
// The TS Core Host is the sole authority writer (Rust standalone lease NOT
// APPROVED, bridge #51): this script proves the TS authority path takes
// over native-produced state with hash continuity, M18 version rollback
// and M28 backup/restore round-trip on that state, and that the TS path
// stays fully available when the native backend is disabled/failing
// (native is EXPERIMENTAL, never the default; it is not wired into the
// TS export/player path at all — verified by source scan below).
//
// Exit 0 + JSON evidence on stdout; exit 1 on any mismatch.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  builtinRegistry, CommandExecutor, MemoryPersistence, stateHash,
  type SceneData,
} from '../../packages/engine-core/src/index.js';
import { SceneStore } from '../../packages/engine-core/src/node.js';
import { VersionStore, BackupStore } from '../../packages/versioning/src/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixturePath = path.join(repoRoot, 'docs/evidence/g15a-a5/native-produced-state.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  sceneId: string; revision: number; stateHash: string; state: SceneData;
};
// Rust uninterrupted adventure final hash (a5_integration slice A).
const RUST_FINAL_HASH = '20bc1229cdecd1c03abf2906146851ccdcf624672bc78de7608efce5eb57d12a';
const GRANTS = { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] };
const evidence: Record<string, unknown> = { fixture: fixturePath };
let failures = 0;
function check(name: string, ok: boolean, detail: unknown): void {
  evidence[name] = detail;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(detail)}`);
  if (!ok) failures += 1;
}

function tsExecutor(scene: SceneData): CommandExecutor {
  return new CommandExecutor({
    initialScene: scene,
    registry: builtinRegistry(),
    persistence: new MemoryPersistence(scene),
    initialGrants: GRANTS,
  });
}

async function adventureSecondHalf(ex: CommandExecutor): Promise<void> {
  const cmds = [
    { commandId: 'a5-adv-move2', type: 'component.set', params: { entityId: 'player', componentType: 'Transform', fields: { position: { x: 5, y: 0.5, z: 0 } } } },
    { commandId: 'a5-adv-gem3', type: 'scene.incrementCounter', params: { key: 'gems', by: 1 } },
    { commandId: 'a5-adv-settle', type: 'scene.setSetting', params: { key: 'adventureSettled', value: true } },
  ];
  for (const c of cmds) {
    const r = await ex.submit({ ...c, actor: 'owner', baseRevision: ex.currentRevision });
    if (r.status !== 'committed') throw new Error(`${c.commandId} rejected: ${JSON.stringify(r)}`);
  }
}

// 1. Cross-runtime hash continuity: TS stateHash(native state) == Rust hash.
const tsHashOfNative = stateHash(fixture.state);
check('crossRuntimeHashContinuity', tsHashOfNative === fixture.stateHash, {
  rustHash: fixture.stateHash, tsHash: tsHashOfNative, revision: fixture.revision,
});

// 2. TS authority takeover: continue the adventure to settle; final hash
//    must equal the Rust uninterrupted final hash (same command stream).
{
  const ex = tsExecutor(structuredClone(fixture.state));
  await adventureSecondHalf(ex);
  check('tsTakeoverSettleHash', ex.getStateHash() === RUST_FINAL_HASH, {
    tsFinalHash: ex.getStateHash(), rustFinalHash: RUST_FINAL_HASH,
    gems: ex.getState().settings['gems'], settled: ex.getState().settings['adventureSettled'],
  });
}

// 3. M18 version restore on native-produced state (via TS authority/M0).
{
  const tmp = fs.mkdtempSync(path.join(repoRoot, '.tmp/a5-m18-'));
  try {
    const ex = tsExecutor(structuredClone(fixture.state));
    const store = new VersionStore(tmp, 'a5-project');
    const v1 = store.createSnapshot({
      label: 'native-produced', actor: 'owner', projectName: 'A5',
      scenes: [{ sceneId: fixture.sceneId, data: ex.getState(), revision: ex.currentRevision }],
      assets: { formatVersion: 1, entries: [] },
    });
    await adventureSecondHalf(ex);
    const editedHash = ex.getStateHash();
    const result = await store.rollback(v1.version, {
      actor: 'owner', projectName: 'A5',
      authorities: new Map([[fixture.sceneId, {
        getState: () => ex.getState(),
        getStateHash: () => ex.getStateHash(),
        get revision() { return ex.currentRevision; },
        submit: (env: never) => ex.submit(env),
      }]]),
      currentAssets: { formatVersion: 1, entries: [] },
    });
    const preserved = store.readScene(result.preservedVersion, fixture.sceneId);
    check('m18VersionRestore', result.ok && ex.getStateHash() === fixture.stateHash
      && stateHash(preserved) === editedHash, {
      rollbackOk: result.ok, restoredHash: ex.getStateHash(),
      nativeHash: fixture.stateHash, preservedHash: stateHash(preserved), editedHash,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 4. M28 backup/restore round-trip involving native-produced state.
{
  const tmp = fs.mkdtempSync(path.join(repoRoot, '.tmp/a5-m28-'));
  const projectDir = path.join(tmp, 'projects', 'demo');
  const sceneDir = path.join(projectDir, 'scenes', fixture.sceneId);
  fs.mkdirSync(sceneDir, { recursive: true });
  async function openExecutor(): Promise<{ ex: CommandExecutor; store: SceneStore }> {
    const store = new SceneStore(sceneDir);
    if (!store.exists()) store.create(structuredClone(fixture.state));
    const ex = new CommandExecutor({
      initialScene: structuredClone(fixture.state),
      registry: builtinRegistry(),
      persistence: store,
      assets: store.assets,
      initialGrants: GRANTS,
    });
    await ex.recover();
    return { ex, store };
  }
  try {
    const s1 = await openExecutor();
    const cutHash = s1.ex.getStateHash();
    s1.store.close();
    const backups = new BackupStore(projectDir, 'demo');
    const manifest = await backups.createBackup({ actor: 'owner', label: 'a5', projectName: 'demo' });
    const verify = await backups.verifyBackup(manifest.backupId);
    // Post-backup edit through TS authority, then restore to the cut.
    const s2 = await openExecutor();
    await adventureSecondHalf(s2.ex);
    const postEditHash = s2.ex.getStateHash();
    s2.store.close();
    const restored = await backups.restoreBackup(manifest.backupId, { actor: 'owner', projectName: 'demo' });
    const s3 = await openExecutor();
    const restoredHash = s3.ex.getStateHash();
    s3.store.close();
    check('m28BackupRestore', verify.ok && restored.ok && cutHash === fixture.stateHash
      && postEditHash === RUST_FINAL_HASH && restoredHash === cutHash, {
      backupId: manifest.backupId, verifyOk: verify.ok, restoreOk: restored.ok,
      cutHash, postEditHash, restoredHash,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 5. Fallback: native disabled/failing -> TS path fully available.
//    (a) native binary missing/failing spawn; (b) TS export/player source
//    has no native-backend wiring (native EXPERIMENTAL, never default);
//    (c) TS full flow still settles with hash continuity.
{
  const spawn = spawnSync(path.join(repoRoot, 'native/target/release/aether-player-DOES-NOT-EXIST'),
    ['--version'], { timeout: 10000, encoding: 'utf8' });
  const nativeFailed = spawn.error !== undefined || spawn.status !== 0;
  const scanRoots = ['packages/build-export/src', 'apps/player/src'];
  let nativeWiringHits = 0;
  for (const root of scanRoots) {
    const dir = path.join(repoRoot, root);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
      if (!/\.(ts|tsx|mts)$/.test(name)) continue;
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      if (/nativeBackend|native-backend|target\/release\/aether/.test(text)) nativeWiringHits += 1; // not 'aether-player': that is the TS player localStorage key
    }
  }
  const ex = tsExecutor(structuredClone(fixture.state));
  await adventureSecondHalf(ex);
  check('fallbackTsPathIntact', nativeFailed && nativeWiringHits === 0
    && ex.getStateHash() === RUST_FINAL_HASH, {
    nativeSpawnFailed: nativeFailed, nativeWiringHits,
    tsFinalHash: ex.getStateHash(),
    note: 'native EXPERIMENTAL not wired into TS export/player; TS is the only/default path',
  });
}

evidence['result'] = failures === 0 ? 'PASS' : 'FAIL';
fs.writeFileSync(
  path.join(repoRoot, 'docs/evidence/g15a-a5/recovery-fallback.json'),
  JSON.stringify(evidence, null, 2),
);
console.log(`A5 recovery/fallback: ${failures === 0 ? 'PASS' : `${failures} FAIL`}`);
process.exit(failures === 0 ? 0 : 1);
