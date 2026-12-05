// Example 04 — Diagnose and repair: inject two faults, detect them with
// the read-only detectors, repair through ONE authorized M0 transaction.
// Run: ./node_modules/.bin/tsx docs/ai-authoring/examples/04-diagnose-repair.mts
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, diagnoseQa, diagnoseScene, emptyScene, planBatchFix,
  qaReportAsDiagnosticReport,
  type CommandEnvelope, type TransactionEnvelope,
} from '../../../packages/engine-core/src/index.js';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok: ${msg}`);
}

const scene0 = emptyScene('repair', 'Repair Demo');
const ex = new CommandExecutor({
  initialScene: scene0, registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS),
  persistence: new MemoryPersistence(scene0),
});
await ex.recover();

let seq = 0;
async function submitOk(type: string, params: Record<string, unknown>): Promise<void> {
  const c: CommandEnvelope = { commandId: `repair-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, type, params };
  const r = await ex.submit(c);
  assert(r.status === 'committed', `${type} committed`);
}
async function submitTx(commands: { type: string; params: Record<string, unknown> }[]): Promise<void> {
  const tx: TransactionEnvelope = {
    transactionId: `repair-tx-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision,
    commands: commands.map((c) => ({ commandId: `repair-c-${++seq}`, type: c.type, params: c.params })),
  };
  const r = await ex.submitTransaction(tx);
  assert(r.status === 'committed', `repair transaction committed (${commands.length} commands)`);
}

await submitOk('terrain.generate', {
  preset: 'plains', seed: 1, width: 17, depth: 17, cellSize: 2,
  amplitude: 0, originX: -16, originZ: -16, waterLevel: -2,
});
const crate = (id: string, x: number, z: number) => submitOk('entity.create', {
  entityId: id, name: id,
  components: {
    Transform: { position: { x, y: 0, z } },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, offset: { x: 0, y: 0.5, z: 0 }, isTrigger: false },
  },
});
await crate('crate-a', 0, 0);
await crate('crate-b', 4, 0);
await crate('crate-c', 8, 0);
await submitOk('entity.placeOnTerrain', { entityId: 'crate-a', x: 0, z: 0 });
await submitOk('entity.placeOnTerrain', { entityId: 'crate-b', x: 4, z: 0 });
await submitOk('entity.placeOnTerrain', { entityId: 'crate-c', x: 8, z: 0 });

// Fault 1: lift crate-a five metres into the air.
const posA = ex.getState().entities['crate-a']!.components['Transform']!['position'] as { x: number; y: number; z: number };
await submitOk('component.set', {
  entityId: 'crate-a', componentType: 'Transform',
  fields: { position: { x: posA.x, y: posA.y + 5, z: posA.z } },
});
// Fault 2: move crate-b into crate-c (interpenetration at ground level).
const posC = ex.getState().entities['crate-c']!.components['Transform']!['position'] as { x: number; y: number; z: number };
await submitOk('component.set', {
  entityId: 'crate-b', componentType: 'Transform',
  fields: { position: { x: posC.x + 0.3, y: posC.y, z: posC.z } },
});

// Detect (read-only; detectors never write the scene).
const geo = diagnoseScene(ex.getState(), ex.currentRevision);
const floating = geo.issues.find((i) => i.type === 'FLOATING' && i.objectId === 'crate-a');
assert(floating !== undefined, `FLOATING detected for crate-a (gap=${floating!.measured['gap']})`);
const qa = diagnoseQa(ex.getState(), ex.currentRevision, {});
const collision = qa.issues.find((i) => i.type === 'COLLISION_INTERPENETRATION');
assert(collision !== undefined, `COLLISION_INTERPENETRATION detected (${collision!.objectId})`);

// Plan both repairs, then execute as authorized M0 transactions.
const geoPlan = planBatchFix(geo, [floating!.issueId], ex.getState(), ex.currentRevision);
assert(geoPlan.ok, `geometry repair planned (${geoPlan.commands.length} commands)`);
await submitTx(geoPlan.commands);

const qa2 = diagnoseQa(ex.getState(), ex.currentRevision, {});
const collision2 = qa2.issues.find((i) => i.type === 'COLLISION_INTERPENETRATION');
assert(collision2 !== undefined, 'collision still present after geometry repair (separate fault)');
const qaPlan = planBatchFix(qaReportAsDiagnosticReport(qa2), [collision2!.issueId], ex.getState(), ex.currentRevision);
assert(qaPlan.ok, `QA repair planned (${qaPlan.commands.length} commands)`);
await submitTx(qaPlan.commands);

// Retest: both detectors clean.
const geoAfter = diagnoseScene(ex.getState(), ex.currentRevision);
const qaAfter = diagnoseQa(ex.getState(), ex.currentRevision, {});
assert(geoAfter.issues.filter((i) => i.severity === 'error').length === 0, 'geometry clean after repair');
assert(qaAfter.issues.filter((i) => i.severity === 'error').length === 0, 'QA clean after repair');

console.log('PASS 04-diagnose-repair');
