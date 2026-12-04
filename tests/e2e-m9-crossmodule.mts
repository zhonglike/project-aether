// M9 cross-module loop (bridge#7 unit 9 / TD-013 evidence):
// select bridge -> gizmo move (M9) -> M0 single-transaction commit ->
// M3 World Audit detects BRIDGE_DISCONNECTED -> one-click fix as ONE M0
// transaction -> Undo fix (defect returns) -> Undo original edit (clean) ->
// close/reopen host scene -> revision + state hash identical.
// Run: npx tsx tests/e2e-m9-crossmodule.mts (backend on :8000)
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession } = await import('../apps/editor/src/api.js');
const { useEditor, entityTransform } = await import('../apps/editor/src/store.js');
const { auditWorld } = await import('../packages/engine-core/src/index.js');
const { buildFixCommands } = await import('../apps/editor/src/worldFix.js');

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`CROSSMODULE FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}
const st = () => useEditor.getState();
const disconnected = () => auditWorld(st().mirror!).issues.filter((i) => i.type === 'BRIDGE_DISCONNECTED');
function stateHash(): string {
  const m = st().mirror!;
  const ents = Object.values(m.entities).sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify({ settings: m.settings, entities: ents });
}

await initSession();
await st().init();
await st().createProject('M9 CrossModule');
await st().createScene('Bridge Loop');
const sceneId = st().sceneId!;
assert(sceneId !== null, 'scene opened');

let r = await st().submit('terrain.generate', { seed: 3, preset: 'hills', width: 65, depth: 65, cellSize: 2, amplitude: 0, originX: -64, originZ: -64, waterLevel: -2 });
assert(r.status === 'committed', 'terrain generated');
r = await st().submit('world.buildRoad', { entityId: 'road-w', points: [{ x: -40, z: 0 }, { x: -8, z: 0 }], width: 4, surface: 'stone' });
assert(r.status === 'committed', 'west road built');
r = await st().submit('world.buildRoad', { entityId: 'road-e', points: [{ x: 8, z: 0 }, { x: 40, z: 0 }], width: 4, surface: 'stone' });
assert(r.status === 'committed', 'east road built');
r = await st().submit('world.buildBridge', { entityId: 'bridge', from: { x: -8, z: 0 }, to: { x: 8, z: 0 }, width: 4 });
assert(r.status === 'committed', 'bridge built');
assert(disconnected().length === 0, 'audit: bridge connected after build');

// M9 gizmo move: drag the bridge 14m sideways (geometry follows).
const rev0 = st().revision;
st().setSelection(['bridge']);
st().beginGizmo();
const cur = entityTransform(st().mirror!.entities['bridge']!);
st().updateGizmo({ bridge: { position: { x: cur.position.x, y: cur.position.y, z: cur.position.z + 14 }, rotation: cur.rotation, scale: cur.scale } });
const gc = await st().commitGizmo();
assert(gc !== null && gc.status === 'committed', 'gizmo commit committed via M0');
assert(st().revision === rev0 + 1, 'gizmo move is exactly one M0 transaction');
const bridgeComp = st().mirror!.entities['bridge']!.components['Bridge']!;
assert((bridgeComp['from'] as { z: number }).z === 14, 'bridge geometry moved with gizmo (component coords)');
const flagged = disconnected();
assert(flagged.length > 0 && flagged[0]!.objectId === 'bridge', 'M3 audit detects BRIDGE_DISCONNECTED after gizmo move');

// One-click fix: single M0 transaction, snapped back to the roads.
const cmds = buildFixCommands(flagged[0]!, st().mirror!);
assert(cmds !== null && cmds.length === 2, 'fix = delete+rebuild command pair');
const rev1 = st().revision;
const fix = await st().submitTransaction(cmds!);
assert(fix.status === 'committed', 'fix transaction committed');
assert(st().revision === rev1 + 1, 'fix is exactly one transaction (TD-013)');
assert(disconnected().length === 0, 'audit clean after fix');

// Undo the fix: pre-fix (disconnected) state returns — transaction boundary.
await st().undo();
assert(st().revision === rev1 + 2, 'undo fix advances revision by one');
assert(disconnected().length > 0, 'undo fix restores the disconnected state');
// Undo the original gizmo edit: connected again.
await st().undo();
assert(disconnected().length === 0, 'undo original edit restores connected bridge');
const fixedFrom = st().mirror!.entities['bridge']!.components['Bridge']!['from'] as { x: number; z: number };
assert(fixedFrom.x === -8 && fixedFrom.z === 0, 'bridge geometry back at original endpoints');

// Restart: close + reopen; revision and state hash must match.
const revBefore = st().revision;
const hashBefore = stateHash();
await st().closeScene();
await st().openScene(sceneId);
assert(st().revision === revBefore, `revision preserved across restart (${revBefore})`);
assert(stateHash() === hashBefore, 'state hash identical after restart');
assert(disconnected().length === 0, 'audit still clean after restart');
await st().closeScene();
console.log('E2E M9 CROSSMODULE PASS');
