// E2E (M3): generate terrain -> generate town -> build river + bridge ->
// spatial audit clean -> inject floating-building error -> audit flags it ->
// fix via world.placeBuilding rebuild -> audit clean -> checkpoint/close/
// reopen hash-identical. Real backend + Core Host + editor store.
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession, apiClient } = await import('../apps/editor/src/api.js');
const { useEditor } = await import('../apps/editor/src/store.js');
const { auditWorld } = await import('../packages/engine-core/src/index.js');

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`ok - ${msg}`);
}

async function main(): Promise<void> {
  await initSession();
  const s = useEditor.getState();
  await s.init();
  await s.createProject('E2E World');
  await s.createScene('World Demo');
  const sceneId = useEditor.getState().sceneId!;

  let r = await useEditor.getState().submit('terrain.generate', {
    seed: 11, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 18,
    originX: -128, originZ: -128, waterLevel: -2,
  });
  assert(r.status === 'committed', `terrain.generate committed (${r.code ?? ''})`);

  r = await useEditor.getState().submit('world.generateTown', {
    prefix: 'town', cx: -30, cz: -20, radius: 26, seed: 5, buildingCount: 6,
  });
  assert(r.status === 'committed', `world.generateTown committed (${r.code ?? ''})`);
  let mirror = useEditor.getState().mirror!;
  const buildings = Object.values(mirror.entities).filter((e) => e.components['Building']);
  assert(buildings.length >= 4, `town has ${buildings.length} buildings`);
  const townRoad = Object.values(mirror.entities).find((e) => e.components['Road']);
  assert(!!townRoad, 'town has a road');

  // River across the map + bridge over it.
  r = await useEditor.getState().submit('world.buildRiver', {
    entityId: 'river-main', points: [{ x: 60, z: -90 }, { x: 48, z: -30 }, { x: 55, z: 30 }, { x: 44, z: 90 }], width: 7,
  });
  assert(r.status === 'committed', `world.buildRiver committed (${r.code ?? ''})`);
  r = await useEditor.getState().submit('world.buildBridge', {
    entityId: 'bridge-main', from: { x: 30, z: 0 }, to: { x: 78, z: 0 }, width: 5,
  });
  assert(r.status === 'committed', `world.buildBridge committed (${r.code ?? ''})`);
  r = await useEditor.getState().submit('world.buildRoad', {
    entityId: 'road-east', points: [{ x: -10, z: 0 }, { x: 30, z: 0 }], width: 5, surface: 'stone',
  });
  assert(r.status === 'committed', `world.buildRoad committed (${r.code ?? ''})`);
  // Far-bank road so the bridge span actually connects at both ends
  // (M9 BRIDGE_DISCONNECTED audit check).
  r = await useEditor.getState().submit('world.buildRoad', {
    entityId: 'road-far', points: [{ x: 81, z: 0 }, { x: 110, z: 0 }], width: 5, surface: 'stone',
  });
  assert(r.status === 'committed', `world.buildRoad far-bank committed (${r.code ?? ''})`);

  mirror = useEditor.getState().mirror!;
  let report = auditWorld(mirror);
  const errors = report.issues.filter((i) => i.severity === 'error');
  assert(errors.length === 0, `audit clean after build (${report.issues.length} issues, ${errors.length} errors)${errors.length ? ': ' + errors.map((i) => `${i.type}@${i.objectId}`).join(', ') : ''}`);

  // Inject error: lift a building 6m into the air via transform.set.
  const victim = buildings[0]!;
  const pos = (victim.components['Transform']?.['position'] ?? { x: 0, y: 0, z: 0 }) as { x: number; y: number; z: number };
  r = await useEditor.getState().submit('component.set', {
    entityId: victim.id, componentType: 'Transform',
    fields: { position: { x: pos.x, y: pos.y + 6, z: pos.z } },
  });
  assert(r.status === 'committed', `component.set committed (${r.code ?? ''})`);
  mirror = useEditor.getState().mirror!;
  report = auditWorld(mirror);
  const flagged = report.issues.find((i) => i.objectId === victim.id && i.type === 'BUILDING_FLOATING');
  assert(!!flagged, `audit flags injected floating building (${report.issues.length} issues)`);
  assert(!!flagged!.evidence && !!flagged!.fix, 'issue carries evidence + fix suggestion');

  // Fix (same flow as WorldPanel one-click fix): delete + re-place building.
  const b = victim.components['Building']!;
  r = await useEditor.getState().submit('entity.delete', { entityId: victim.id });
  assert(r.status === 'committed', `entity.delete committed (${r.code ?? ''})`);
  r = await useEditor.getState().submit('world.placeBuilding', {
    entityId: victim.id, x: pos.x, z: pos.z,
    rotationY: ((victim.components['Transform']?.['rotation'] as { y: number } | undefined)?.y ?? 0),
    width: b['width'], depth: b['depth'], height: b['height'],
    roofStyle: b['roofStyle'], wallColor: b['wallColor'], roofColor: b['roofColor'],
  });
  assert(r.status === 'committed', `world.placeBuilding fix committed (${r.code ?? ''})`);
  mirror = useEditor.getState().mirror!;
  report = auditWorld(mirror);
  const stillBad = report.issues.filter((i) => i.objectId === victim.id && i.severity === 'error');
  assert(stillBad.length === 0, `audit clean for fixed building (${stillBad.map((i) => i.type).join(', ')})`);

  // Undo fix (re-place, then delete) -> floating again; redo both -> clean.
  await useEditor.getState().undo();
  await useEditor.getState().undo();
  mirror = useEditor.getState().mirror!;
  report = auditWorld(mirror);
  assert(report.issues.some((i) => i.objectId === victim.id && i.type === 'BUILDING_FLOATING'), 'undo restores injected error');
  await useEditor.getState().redo();
  await useEditor.getState().redo();
  mirror = useEditor.getState().mirror!;
  report = auditWorld(mirror);
  assert(!report.issues.some((i) => i.objectId === victim.id && i.severity === 'error'), 'redo restores fix');

  // Checkpoint + close + reopen: hash identical, audit still clean.
  const before = await apiClient.state(sceneId);
  await apiClient.checkpoint(sceneId);
  await useEditor.getState().closeScene();
  await useEditor.getState().openScene(sceneId);
  const after = await apiClient.state(sceneId);
  assert(after.stateHash === before.stateHash, 'reopen state hash identical');
  assert(after.revision === before.revision, 'reopen revision identical');
  mirror = useEditor.getState().mirror!;
  report = auditWorld(mirror);
  assert(report.issues.filter((i) => i.severity === 'error').length === 0, 'audit still clean after reopen');
  console.log(`E2E WORLD PASS (scene ${sceneId}, revision ${after.revision}, hash ${after.stateHash.slice(0, 12)})`);
}

main().catch((err) => {
  console.error('E2E WORLD FAIL:', err);
  process.exit(1);
});
