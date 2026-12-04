// E2E (M1): terrain generate -> brush -> scatter transaction -> undo/redo ->
// checkpoint -> close -> reopen hash-identical, through the real backend +
// Core Host. Also verifies editor mirror receives terrain deltas.
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession, apiClient } = await import('../apps/editor/src/api.js');
const { useEditor } = await import('../apps/editor/src/store.js');
const { sampleHeight } = await import('../packages/engine-core/src/index.js');

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`ok - ${msg}`);
}

async function main(): Promise<void> {
  await initSession();

  const s = useEditor.getState();
  await s.init();
  await s.createProject('E2E Terrain');
  await s.createScene('Terrain Demo');
  const sceneId = useEditor.getState().sceneId!;
  const projectId = useEditor.getState().projectId!;

  // Generate mountains terrain with water.
  let r = await useEditor.getState().submit('terrain.generate', {
    seed: 7, preset: 'mountains', width: 129, depth: 129, cellSize: 2, amplitude: 34,
    originX: -128, originZ: -128, waterLevel: 4,
  });
  assert(r.status === 'committed', `terrain.generate committed (${r.code ?? ''})`);
  let mirror = useEditor.getState().mirror!;
  assert(!!mirror.terrain.grid, 'mirror has terrain grid');
  const heights0 = JSON.stringify(mirror.terrain.grid!.tiles);
  const distinct = new Set(Object.values(mirror.terrain.grid!.tiles).flat().map((h) => Math.round(h * 10)));
  assert(distinct.size > 100, `terrain is real geometry (${distinct.size} distinct heights)`);

  // Brush sculpt + paint.
  r = await useEditor.getState().submit('terrain.brush', { mode: 'raise', cx: 0, cz: 0, radius: 20, strength: 6 });
  assert(r.status === 'committed', 'terrain.brush committed');
  r = await useEditor.getState().submit('terrain.paint', { layer: 3, cx: 0, cz: 0, radius: 24, strength: 0.8 });
  assert(r.status === 'committed', 'terrain.paint committed');
  mirror = useEditor.getState().mirror!;
  assert(JSON.stringify(mirror.terrain.grid!.tiles) !== heights0, 'brush changed heights');

  // Undo paint+brush, redo brush.
  await useEditor.getState().undo();
  await useEditor.getState().undo();
  mirror = useEditor.getState().mirror!;
  assert(JSON.stringify(mirror.terrain.grid!.tiles) === heights0, 'undo restored generated heights exactly');
  await useEditor.getState().redo();

  // Scatter transaction.
  const placed = await useEditor.getState().scatterVegetation(7);
  assert(placed > 20, `scatter placed ${placed} objects`);
  mirror = useEditor.getState().mirror!;
  const scatterCount = Object.values(mirror.entities).filter((e) => /^(tree|rock|bush)-/.test(e.name)).length;
  assert(scatterCount === placed, `mirror shows ${scatterCount} scatter entities`);
  // Every scatter entity sits on terrain height (within tolerance).
  let grounded = 0;
  for (const e of Object.values(mirror.entities)) {
    if (!/^(tree|rock|bush)-/.test(e.name)) continue;
    const pos = (e.components['Transform']?.['position'] ?? {}) as { x: number; y: number; z: number };
    if (Math.abs(pos.y - sampleHeight(mirror.terrain.grid!, pos.x, pos.z)) < 0.05) grounded++;
  }
  assert(grounded === scatterCount, `all scatter grounded on terrain (${grounded}/${scatterCount})`);

  // Checkpoint + close + reopen: hash identical.
  const before = await apiClient.state(sceneId);
  await apiClient.checkpoint(sceneId);
  await useEditor.getState().closeScene();
  await useEditor.getState().openScene(sceneId);
  const after = await apiClient.state(sceneId);
  assert(after.stateHash === before.stateHash, 'reopen state hash identical');
  assert(after.revision === before.revision, 'reopen revision identical');
  mirror = useEditor.getState().mirror!;
  assert(!!mirror.terrain.grid, 'terrain grid survives reopen');

  console.log(`E2E_TERRAIN_PROJECT=${projectId} E2E_TERRAIN_SCENE=${sceneId}`);
  console.log('E2E_TERRAIN_PASS');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
