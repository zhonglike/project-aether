// Example 02 — Build a village world from a blueprint and diagnose it.
// Run: ./node_modules/.bin/tsx docs/ai-authoring/examples/02-build-village.mts
// Covers: generateWorld (one atomic M0 transaction), AssetRegistry +
// LibraryStore wiring, diagnoseScene + diagnoseQa with a real assetIndex.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_COMMANDS, CommandExecutor, CommandRegistry, MemoryPersistence,
  builtinRegistry, diagnoseQa, diagnoseScene, emptyScene, judgeLicense,
  planBatchFix, qaReportAsDiagnosticReport,
  type TransactionEnvelope,
} from '../../../packages/engine-core/src/index.js';
import { AssetRegistry } from '../../../packages/engine-core/src/node.js';
import { LibraryStore } from '../../../packages/asset-library/src/index.js';
import { demoBlueprint, generateWorld } from '../../../packages/world-builder/src/index.js';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok: ${msg}`);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-example02-'));
const sceneDir = path.join(dir, 'scene');
const registry = new AssetRegistry(sceneDir);
const library = new LibraryStore(sceneDir, registry);

const scene0 = emptyScene('village', 'Village');
const ex = new CommandExecutor({
  initialScene: scene0,
  registry: builtinRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS),
  persistence: new MemoryPersistence(scene0),
  assets: registry,
});
await ex.recover();

const t0 = Date.now();
const report = await generateWorld(
  { executor: ex, library, readAssetBytes: (id) => registry.read(id), actor: 'owner' },
  demoBlueprint(),
);
console.log(`generated in ${Date.now() - t0}ms: ${report.entityCount} entities, ${report.commandCount} commands, revision ${report.revision}`);
console.log(`counts: ${JSON.stringify(report.counts)}`);
assert(report.entityCount > 100, 'world has structures, vegetation and POIs');
assert(report.counts.pois === 9, 'all 9 POIs placed (8 blueprint POIs + quest entity)');

// QA detectors with a real asset index built from the library.
const assetIndex = library.list({}).map((e) => ({
  assetId: e.assetId,
  contentHash: e.contentHash,
  licenseStatus: (judgeLicense(e.license).menu === 'commercial' ? 'commercial'
    : judgeLicense(e.license).menu === 'noncommercial' ? 'noncommercial' : 'quarantined') as 'commercial' | 'noncommercial' | 'quarantined',
}));

// The generated world is geometry-clean, but dense vegetation scatter can
// interpenetrate. The documented loop: diagnose (read-only) -> plan ->
// execute ONE authorized M0 transaction -> re-diagnose, until clean.
let seq = 0;
async function repairRound(): Promise<number> {
  const geo = diagnoseScene(ex.getState(), ex.currentRevision);
  const qa = diagnoseQa(ex.getState(), ex.currentRevision, { assetIndex, knownSceneIds: ['village'] });
  const geoErrors = geo.issues.filter((i) => i.severity === 'error');
  const qaErrors = qa.issues.filter((i) => i.severity === 'error');
  console.log(`diagnose: geometry ${geoErrors.length} errors, qa ${qaErrors.length} errors`);
  for (const i of [...geoErrors, ...qaErrors].slice(0, 3)) console.log(`  [${i.severity}] ${i.type} ${i.objectId}: ${i.evidence}`);
  if (geoErrors.length + qaErrors.length === 0) return 0;
  const commands: { type: string; params: Record<string, unknown> }[] = [];
  if (geoErrors.length) {
    const plan = planBatchFix(geo, geoErrors.map((i) => i.issueId), ex.getState(), ex.currentRevision);
    assert(plan.ok, `geometry plan ok (rejected: ${JSON.stringify(plan.rejected)})`);
    commands.push(...plan.commands);
  }
  if (qaErrors.length) {
    const plan = planBatchFix(qaReportAsDiagnosticReport(qa), qaErrors.map((i) => i.issueId), ex.getState(), ex.currentRevision);
    assert(plan.ok, `qa plan ok (rejected: ${JSON.stringify(plan.rejected)})`);
    commands.push(...plan.commands);
  }
  const tx: TransactionEnvelope = {
    transactionId: `example02-repair-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision,
    commands: commands.map((c) => ({ commandId: `example02-c-${++seq}`, type: c.type, params: c.params })),
  };
  const r = await ex.submitTransaction(tx);
  assert(r.status === 'committed', `repair transaction committed (${commands.length} commands)`);
  return geoErrors.length + qaErrors.length;
}
let rounds = 0;
while ((await repairRound()) > 0) {
  rounds++;
  assert(rounds <= 8, 'repair loop converges within 8 rounds');
}
console.log(`repair rounds needed: ${rounds}`);

console.log(`PASS 02-build-village: hash=${ex.getStateHash().slice(0, 12)} assets=${assetIndex.length} revision=${ex.currentRevision}`);
