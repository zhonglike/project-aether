// TD-050(2) SIGKILL fixture: commit one explicit-ID entity (durable WAL),
// then remove the entropy source and attempt a default-ID entity.create,
// which must be transiently rejected PERSISTENCE_FAULT with zero WAL.
// Writes the outcome to <readyFile>, then hangs so the parent test can
// SIGKILL this process mid-life (no close(), no cleanup) and verify that
// recovery sees exactly the committed state and that the same commandId
// retries successfully after restart (the rejection was never ledgered).
// Usage: tsx entropy-sigkill-child.mts <sceneDir> <readyFile>
import * as fs from 'node:fs';
import { builtinRegistry, emptyScene, CommandExecutor } from '../../src/index.js';
import { SceneStore } from '../../src/node.js';

const [sceneDir, readyFile] = process.argv.slice(2);
if (!sceneDir || !readyFile) throw new Error('usage: entropy-sigkill-child.mts <sceneDir> <readyFile>');

const store = new SceneStore(sceneDir);
const scene = emptyScene('scene-entropy-sigkill', 'Entropy SIGKILL');
if (!store.exists()) store.create(scene);
const ex = new CommandExecutor({
  initialScene: scene, registry: builtinRegistry(), persistence: store,
  assets: store.assets,
  initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
});
await ex.recover();

const explicit = await ex.submit({
  commandId: 'sigkill-explicit', actor: 'owner', baseRevision: ex.currentRevision,
  type: 'entity.create', params: { entityId: 'survivor', name: 'Survivor' },
});
if (explicit.status !== 'committed') throw new Error(`explicit create failed: ${JSON.stringify(explicit)}`);

// Entropy outage: no WebCrypto at all.
Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });

const rejected = await ex.submit({
  commandId: 'sigkill-auto', actor: 'owner', baseRevision: ex.currentRevision,
  type: 'entity.create', params: { name: 'Auto After Kill' },
});

fs.writeFileSync(readyFile, JSON.stringify({
  pid: process.pid,
  revision: ex.currentRevision,
  stateHash: ex.getStateHash(),
  rejected,
}));

// Hang until the parent SIGKILLs us. Deliberately no store.close().
setInterval(() => { /* keep alive */ }, 1000);
