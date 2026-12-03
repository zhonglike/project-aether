// M33 screenshot seed: big box + ground + sun; prints project/scene ids.
// Usage: npx tsx tests/seed-material-demo.mts <materialName>
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession, apiClient } = await import('../apps/editor/src/api.js');
const { useEditor } = await import('../apps/editor/src/store.js');

const materialName = process.argv[2] ?? 'rusty';
await initSession();
const st = () => useEditor.getState();
await st().init();
const projects = st().projects;
const proj = projects.find((p) => p.name === 'M33 E2E')!;
await st().selectProject(proj.id);
const scene = st().scenes.find((s) => s.name === 'Material Scene')!;
await st().openScene(scene.id);
const s = st();

async function ensure(name: string, setup: (id: string) => Promise<void>): Promise<string> {
  let e = Object.values(st().mirror!.entities).find((x) => x.name === name);
  if (!e) {
    await s.submit('entity.create', { name });
    e = Object.values(st().mirror!.entities).find((x) => x.name === name)!;
  }
  await setup(e.id);
  return e.id;
}

await ensure('Ground', async (id) => {
  await s.submit('component.set', { entityId: id, componentType: 'Transform', fields: { position: { x: 0, y: -0.25, z: 0 }, scale: { x: 24, y: 0.5, z: 24 } } });
  await s.submit('component.set', { entityId: id, componentType: 'MeshRenderer', fields: { material: 'stone' } });
});
await ensure('Sun', async (id) => {
  await s.submit('component.set', { entityId: id, componentType: 'Transform', fields: { position: { x: 6, y: 10, z: 4 } } });
  await s.submit('component.set', { entityId: id, componentType: 'Light', fields: { kind: 'directional', color: '#fff2dd', intensity: 1.4 } });
});
await ensure('RustBox', async (id) => {
  await s.submit('component.set', { entityId: id, componentType: 'Transform', fields: { position: { x: 0, y: 1.2, z: 0 }, scale: { x: 2.4, y: 2.4, z: 2.4 } } });
  await s.submit('component.set', { entityId: id, componentType: 'MeshRenderer', fields: { material: materialName } });
});
await apiClient.checkpoint(st().sceneId!);
console.log(`IDS project=${proj.id} scene=${scene.id} material=${materialName}`);
