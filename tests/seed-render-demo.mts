// Seed a demo scene for M31 render evidence: PBR presets + shadows + GLB.
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession, apiClient } = await import('../apps/editor/src/api.js');
const { useEditor } = await import('../apps/editor/src/store.js');

function buildCubeGlb(): Uint8Array {
  // Unit cube, 24 vertices, 36 indices
  const faces: [number[], number[]][] = [
    [[0, 0, 1], [-0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5]],
    [[0, 0, -1], [0.5, -0.5, -0.5, -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5]],
    [[0, 1, 0], [-0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5]],
    [[0, -1, 0], [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5]],
    [[1, 0, 0], [0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5]],
    [[-1, 0, 0], [-0.5, -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5]],
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  faces.forEach(([n, verts], f) => {
    positions.push(...verts);
    for (let i = 0; i < 4; i++) normals.push(...n);
    const b = f * 4;
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const posBuf = Buffer.from(new Float32Array(positions).buffer);
  const norBuf = Buffer.from(new Float32Array(normals).buffer);
  const idxBuf = Buffer.from(new Uint16Array(indices).buffer);
  const bin = Buffer.concat([posBuf, norBuf, idxBuf]);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'cube' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.85, 0.45, 0.25, 1], metallicFactor: 0.9, roughnessFactor: 0.35 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length },
      { buffer: 0, byteOffset: posBuf.length, byteLength: norBuf.length },
      { buffer: 0, byteOffset: posBuf.length + norBuf.length, byteLength: idxBuf.length },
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

await initSession();
const st = () => useEditor.getState();
await st().init();
await st().createProject('M31 Demo');
await st().createScene('Render Demo');

const s = st();
async function addEntity(name: string, pos: [number, number, number], scale: [number, number, number], material: string): Promise<string> {
  await s.submit('entity.create', { name });
  const e = Object.values(st().mirror!.entities).find((x) => x.name === name)!;
  await s.submit('component.set', {
    entityId: e.id, componentType: 'Transform',
    fields: { position: { x: pos[0], y: pos[1], z: pos[2] }, scale: { x: scale[0], y: scale[1], z: scale[2] } },
  });
  await s.submit('component.set', { entityId: e.id, componentType: 'MeshRenderer', fields: { material } });
  return e.id;
}

await addEntity('Ground', [0, -0.25, 0], [24, 0.5, 24], 'stone');
await addEntity('MetalBox', [-2.5, 0.6, 0], [1.2, 1.2, 1.2], 'metal');
await addEntity('GoldBox', [0, 0.5, 1.5], [1, 1, 1], 'gold');
await addEntity('WoodBox', [2.5, 0.5, -0.5], [1, 1, 1], 'wood');
await addEntity('GlowBox', [1.2, 1.6, -2], [0.6, 0.6, 0.6], 'emissive');

// Directional light
await s.submit('entity.create', { name: 'Sun' });
const sun = Object.values(st().mirror!.entities).find((x) => x.name === 'Sun')!;
await s.submit('component.set', { entityId: sun.id, componentType: 'Transform', fields: { position: { x: 6, y: 10, z: 4 } } });
await s.submit('component.set', { entityId: sun.id, componentType: 'Light', fields: { kind: 'directional', color: '#fff2dd', intensity: 1.4 } });

// GLB cube import + place
const glb = buildCubeGlb();
await s.importAssetFile(new File([glb.buffer as ArrayBuffer], 'copper-cube.glb'));
const asset = st().assets.find((a) => a.name === 'copper-cube.glb')!;
const cubeId = await addEntity('CopperCube', [-1, 0.75, 2.5], [1.5, 1.5, 1.5], 'default');
s.selectEntity(cubeId);
await s.placeAsset(asset);

await apiClient.checkpoint(st().sceneId!);
console.log('SEEDED', st().sceneId, 'revision', st().revision, 'assets', st().assets.length);
