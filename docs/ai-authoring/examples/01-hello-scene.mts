// Example 01 — Hello scene: the smallest end-to-end M0 session.
// Run: ./node_modules/.bin/tsx docs/ai-authoring/examples/01-hello-scene.mts
// Covers: executor setup, terrain.generate, entity.create, component.set,
// entity.placeOnTerrain, undo/redo, permission denial, stale revision,
// idempotent resubmission, and a clean diagnostics pass.
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, diagnoseScene, emptyScene,
  type CommandEnvelope,
} from '../../../packages/engine-core/src/index.js';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok: ${msg}`);
}

const scene0 = emptyScene('hello', 'Hello Scene');
const ex = new CommandExecutor({
  initialScene: scene0,
  registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS),
  persistence: new MemoryPersistence(scene0),
});
await ex.recover();

let seq = 0;
function cmd(type: string, params: Record<string, unknown>, extra: Partial<CommandEnvelope> = {}): CommandEnvelope {
  return { commandId: `hello-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, type, params, ...extra };
}
async function submitOk(type: string, params: Record<string, unknown>): Promise<CommandEnvelope> {
  const c = cmd(type, params);
  const r = await ex.submit(c);
  assert(r.status === 'committed', `${type} committed (rev ${ex.currentRevision})`);
  return c;
}

// 1) Terrain: a small flat-ish plain centred on the origin.
await submitOk('terrain.generate', {
  preset: 'plains', seed: 7, width: 33, depth: 33, cellSize: 2,
  amplitude: 2, originX: -32, originZ: -32, waterLevel: -2,
});

// 2) Player start + one pickup crystal, grounded with placeOnTerrain.
await submitOk('entity.create', {
  entityId: 'player-start', name: 'Player Start',
  components: { Transform: { position: { x: 0, y: 0, z: 6 } }, PlayerStart: { yaw: 0 } },
});
await submitOk('entity.placeOnTerrain', { entityId: 'player-start', x: 0, z: 6 });
await submitOk('entity.create', {
  entityId: 'crystal-1', name: 'Crystal',
  components: {
    Transform: { position: { x: 0, y: 0, z: 0 } },
    Item: { itemId: 'crystal' },
    Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Collect crystal', range: 3.2, once: true },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'cone', material: 'default' },
    Collider: { shape: 'box', size: { x: 0.7, y: 1.2, z: 0.7 }, offset: { x: 0, y: 0.6, z: 0 }, isTrigger: true },
  },
});
await submitOk('entity.placeOnTerrain', { entityId: 'crystal-1', x: 0, z: 0 });

// 3) component.set adds a component the entity did not have.
await submitOk('entity.create', { entityId: 'lamp', name: 'Lamp' });
await submitOk('component.set', { entityId: 'lamp', componentType: 'Light', fields: { kind: 'point', intensity: 2 } });
assert(ex.getState().entities['lamp']!.components['Light'] !== undefined, 'component.set created Light');

// 4) Undo removes it, redo restores it.
const undoR = await ex.undo('owner');
assert(undoR.status === 'committed', 'undo committed');
assert(ex.getState().entities['lamp']!.components['Light'] === undefined, 'undo removed Light');
const redoR = await ex.redo('owner');
assert(redoR.status === 'committed', 'redo committed');
assert(ex.getState().entities['lamp']!.components['Light'] !== undefined, 'redo restored Light');

// 5) An actor without scene.edit is rejected, and the rejection is durable.
const guestR = await ex.submit(cmd('entity.rename', { entityId: 'lamp', name: 'Hacked' }, { actor: 'guest' }));
assert(guestR.status === 'rejected' && guestR.code === 'PERMISSION_DENIED', `guest rejected with PERMISSION_DENIED (got ${guestR.status}/${guestR.code})`);
assert(ex.getState().entities['lamp']!.name === 'Lamp', 'rejected command changed nothing');

// 6) A baseRevision from the future is rejected.
const futureR = await ex.submit(cmd('entity.rename', { entityId: 'lamp', name: 'Future' }, { baseRevision: ex.currentRevision + 5 }));
assert(futureR.status === 'rejected' && futureR.code === 'INVALID_REVISION', `future baseRevision rejected (got ${futureR.status}/${futureR.code})`);

// 7) Idempotency: resubmitting the exact same envelope replays the result.
const renameCmd = cmd('entity.rename', { entityId: 'lamp', name: 'Street Lamp' });
const r1 = await ex.submit(renameCmd);
const revAfter = ex.currentRevision;
const r2 = await ex.submit(renameCmd);
assert(r1.status === 'committed' && r2.status === 'committed', 'idempotent resubmission returns committed');
assert(ex.currentRevision === revAfter, 'idempotent resubmission did not advance revision');

// 8) Diagnostics: the grounded crystal must be clean.
const report = diagnoseScene(ex.getState(), ex.currentRevision);
const errors = report.issues.filter((i) => i.severity === 'error');
assert(errors.length === 0, `diagnostics clean (${report.issues.length} issues total)`);

console.log(`PASS 01-hello-scene: revision=${ex.currentRevision} hash=${ex.getStateHash().slice(0, 12)} entities=${Object.keys(ex.getState().entities).length}`);
