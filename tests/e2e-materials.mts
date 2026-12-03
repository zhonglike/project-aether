// M33 E2E: material edit -> checkpoint -> close -> reopen round-trip + undo.
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession } = await import('../apps/editor/src/api.js');
const { useEditor } = await import('../apps/editor/src/store.js');

let failures = 0;
function check(name: string, cond: boolean, extra = ''): void {
  console.log(`${cond ? '  ok' : 'FAIL'}: ${name}${extra ? ` (${extra})` : ''}`);
  if (!cond) failures++;
}

await initSession();
const st = () => useEditor.getState();
await st().init();
await st().createProject('M33 E2E');
await st().createScene('Material Scene');

const rust = {
  name: 'rusty',
  baseColor: '#7a4a2b', metalness: 0.6, roughness: 0.85,
  emissive: '#000000', emissiveIntensity: 0, opacity: 1,
  graph: {
    nodes: [
      { id: 'noise', type: 'uvNoise', params: { scale: 14 }, inputs: {} },
      { id: 'rustColor', type: 'constColor', params: { value: '#8a4b24' }, inputs: {} },
      { id: 'metalColor', type: 'constColor', params: { value: '#5a5f66' }, inputs: {} },
      { id: 'blend', type: 'mix', params: {}, inputs: { a: 'metalColor', b: 'rustColor', t: 'noise' } },
      { id: 'out', type: 'output', params: {}, inputs: { color: 'blend', roughness: 'noise' } },
    ],
  },
};

await st().submit('scene.setSetting', { key: 'materials', value: { rusty: rust } });
const mats1 = st().mirror!.settings['materials'] as Record<string, unknown>;
check('material in mirror after edit', JSON.stringify(mats1['rusty']) === JSON.stringify(rust));

// Apply to an entity
await st().submit('entity.create', { name: 'RustBox' });
const e = Object.values(st().mirror!.entities).find((x) => x.name === 'RustBox')!;
await st().submit('component.set', { entityId: e.id, componentType: 'MeshRenderer', fields: { material: 'rusty' } });
check('material applied to entity', (st().mirror!.entities[e.id]!.components['MeshRenderer']!['material'] as string) === 'rusty');

// Undo the application, redo it
await st().undo();
check('undo removes material application', (st().mirror!.entities[e.id]!.components['MeshRenderer']?.['material'] as string) !== 'rusty');
await st().redo();
check('redo restores material application', (st().mirror!.entities[e.id]!.components['MeshRenderer']!['material'] as string) === 'rusty');

// Close + reopen: material def must survive byte-identical
const sceneId = st().sceneId!;
await st().closeScene();
await st().openScene(sceneId);
const mats2 = st().mirror!.settings['materials'] as Record<string, unknown>;
check('material survives close/reopen byte-identical', JSON.stringify(mats2['rusty']) === JSON.stringify(rust));
check('entity material survives reopen', (st().mirror!.entities[e.id]!.components['MeshRenderer']!['material'] as string) === 'rusty');

console.log(failures === 0 ? 'M33 E2E PASS' : `M33 E2E FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
