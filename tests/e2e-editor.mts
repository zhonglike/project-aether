// Editor e2e: drives the real editor store/api code against a live backend.
// Run: AETHER_E2E_BASE=http://127.0.0.1:8000 npx tsx tests/e2e-editor.ts
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession } = await import('../apps/editor/src/api.js');
const { useEditor } = await import('../apps/editor/src/store.js');

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}

await initSession();
const s = useEditor.getState();
await s.init();
assert(useEditor.getState().ready, 'editor session initialized');

await s.createProject('E2E Project');
assert(useEditor.getState().projectId !== null, 'project created + selected');

await useEditor.getState().createScene('E2E Scene');
assert(useEditor.getState().sceneId !== null, 'scene created + opened');
assert(useEditor.getState().revision === 0, 'fresh scene revision 0');

const r1 = await useEditor.getState().submit('entity.create', { name: 'E2E Hero' });
assert(r1.status === 'committed', 'entity.create committed via editor');
const mirror1 = useEditor.getState().mirror!;
const hero = Object.values(mirror1.entities).find((e) => e.name === 'E2E Hero');
assert(hero !== undefined, 'mirror shows created entity');

const r2 = await useEditor.getState().submit('entity.rename', { entityId: hero!.id, name: 'E2E Hero Renamed' });
assert(r2.status === 'committed', 'rename committed');
assert(useEditor.getState().mirror!.entities[hero!.id]!.name === 'E2E Hero Renamed', 'mirror reflects rename');

await useEditor.getState().undo();
assert(useEditor.getState().mirror!.entities[hero!.id]!.name === 'E2E Hero', 'undo restores name in mirror');

const sceneId = useEditor.getState().sceneId!;
await useEditor.getState().closeScene();
assert(useEditor.getState().sceneId === null, 'scene closed');

await useEditor.getState().openScene(sceneId);
const mirror2 = useEditor.getState().mirror!;
assert(mirror2.entities[hero!.id]!.name === 'E2E Hero', 'reopen recovers entity (create->save->close->reopen)');
assert(useEditor.getState().revision === 3, 'revision preserved across reopen');
await useEditor.getState().closeScene();

console.log('E2E PASS');
