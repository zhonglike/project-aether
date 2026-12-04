// M2 E2E: editor store -> backend -> Core Host asset pipeline -> asset.place
// -> close/reopen persistence. Requires backend on :8000 with AETHER_DEV=1.
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { useEditor } = await import('../apps/editor/src/store.js');
const { initSession } = await import('../apps/editor/src/api.js');

let failures = 0;
function check(name: string, cond: boolean, extra = ''): void {
  console.log(`${cond ? '  ok' : 'FAIL'}: ${name}${extra ? ` (${extra})` : ''}`);
  if (!cond) failures++;
}

function buildGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'tri' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  const jsonBuf = Buffer.from(JSON.stringify(json));
  const pad = (b: Buffer, byte: number) => (b.length % 4 === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), byte)]));
  const jsonPadded = pad(jsonBuf, 0x20);
  const binPadded = pad(bin, 0x00);
  const total = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonPadded.length, 12); out.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(out, 20);
  const binStart = 20 + jsonPadded.length;
  out.writeUInt32LE(binPadded.length, binStart); out.writeUInt32LE(0x004e4942, binStart + 4);
  binPadded.copy(out, binStart + 8);
  return new Uint8Array(out);
}

async function main(): Promise<void> {
  await initSession();
  const st = () => useEditor.getState();
  const s = st();
  await s.init();
  await s.createProject('M2 E2E Project');
  await s.createScene('M2 Scene');
  check('scene open', st().sceneId !== null);

  // Import GLB through the pipeline
  const glb = buildGlb();
  const file = new File([glb.buffer as ArrayBuffer], 'tri.glb');
  await s.importAssetFile(file);
  check('asset imported', st().assets.length === 1, st().lastResult);
  const asset = st().assets[0]!;
  check('asset format glb', asset.format === 'glb');
  check('asset metadata triangles=1', asset.metadata['triangles'] === 1);
  check('asset kind model', asset.kind === 'model');

  // Import garbage -> rejected with reason, list unchanged
  await s.importAssetFile(new File([new Uint8Array([1, 2, 3]).buffer as ArrayBuffer], 'junk.bin'));
  check('garbage rejected', st().assets.length === 1 && st().lastResult.includes('被拒'), st().lastResult);

  // Create entity and place asset
  await s.submit('entity.create', { name: 'TriEntity' });
  const entity = Object.values(st().mirror!.entities).find((e) => e.name === 'TriEntity')!;
  s.selectEntity(entity.id);
  await s.placeAsset(asset);
  const placed = st().mirror!.entities[entity.id]!;
  const mesh = (placed.components['MeshRenderer'] as { mesh?: { assetId?: string } } | undefined)?.mesh;
  check('asset placed on entity (MeshRenderer.mesh)', mesh?.assetId === asset.assetId, JSON.stringify(mesh));

  // Thumbnail endpoint returns real SVG preview
  const { apiClient } = await import('../apps/editor/src/api.js');
  const thumb = await apiClient.assetThumbnail(st().sceneId!, asset.assetId);
  check('thumbnail served', thumb.mime === 'image/svg+xml' && thumb.base64.length > 100);

  // Close + reopen: asset list and placement persist
  const sceneId = st().sceneId!;
  await s.closeScene();
  await s.openScene(sceneId);
  check('assets persist after reopen', st().assets.length === 1);
  const reopened = Object.values(st().mirror!.entities).find((e) => e.name === 'TriEntity')!;
  const mesh2 = (reopened.components['MeshRenderer'] as { mesh?: { assetId?: string } } | undefined)?.mesh;
  check('placement persists after reopen', mesh2?.assetId === asset.assetId);

  console.log(failures === 0 ? 'M2 E2E PASS' : `M2 E2E FAIL (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
