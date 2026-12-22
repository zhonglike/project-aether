// M38 pre-stage (review #14 actions): quality-gate evidence upgrades.
// Evidence category: SYNTHETIC FIXTURES + REAL LOCAL PARSE/EXECUTION of the
// in-repo parsers (no external tool, no remote call).
import { describe, expect, it } from 'vitest';
import { MeshBuilder, boundingBox, triangleCount, type MeshData } from '../src/mesh.js';
import { analyzeMesh, qualityGate, QUALITY_ALGORITHM_VERSION } from '../src/quality.js';
import { simplifyMesh } from '../src/lod.js';
import { readGlb, writeGlb } from '../src/gltf.js';
import { gateModelBytes, parseMtl, parseObj, parseStl } from '../src/mesh-import.js';

const ATLAS = [{ name: 'atlas', baseColor: [0.8, 0.8, 0.8, 1] as [number, number, number, number], metallic: 0, roughness: 0.8, uvMode: 'atlas' as const }];
const PLAIN = [{ name: 'plain', baseColor: [0.8, 0.8, 0.8, 1] as [number, number, number, number], metallic: 0, roughness: 0.8 }];

function twoBoxes(intent: boolean): MeshData {
  const b = new MeshBuilder();
  b.beginSolid('left');
  b.beginGroup('left', 0);
  b.box(-0.75, 0.5, 0, 1, 1, 1);
  b.beginSolid('right');
  b.beginGroup('right', 0);
  b.box(0.75, 0.5, 0, 1, 1, 1);
  const mesh = b.build('two-boxes', ATLAS);
  if (intent) for (const g of mesh.groups) g.uvIntent = 'mirrored';
  return mesh;
}

function overlappingBoxes(): MeshData {
  const b = new MeshBuilder();
  b.beginSolid('a');
  b.beginGroup('a', 0);
  b.box(-0.25, 0.5, 0, 1, 1, 1);
  b.beginSolid('b');
  b.beginGroup('b', 0);
  b.box(0.25, 0.5, 0, 1, 1, 1, [0, 0, 0.5, 0.5]);
  return b.build('overlap', PLAIN);
}

describe('M38 pre-stage: UV intent + waivers + hash (review #14)', () => {
  it('M38-T01: undeclared atlas overlap is accidental and blocks', () => {
    const report = analyzeMesh(twoBoxes(false));
    expect(report.verdict).toBe('fail');
    expect(report.metrics.uvOverlapAccidentalRatio).toBeGreaterThan(0.5);
    expect(report.metrics.uvOverlapIntentionalRatio).toBe(0);
    const detail = report.metrics.uvOverlapDetails[0]!;
    expect(detail.method).toContain('256x256');
    expect(detail.affectedBounds).toBeDefined();
    expect(report.issues.some((i) => i.type === 'uv-overlap' && i.severity === 'error')).toBe(true);
  });

  it('M38-T02: declared mirrored UV is intentional, reported, and passes', () => {
    const report = analyzeMesh(twoBoxes(true));
    expect(report.metrics.uvOverlapAccidentalRatio).toBe(0);
    expect(report.metrics.uvOverlapIntentionalRatio).toBeGreaterThan(0.5);
    expect(report.metrics.uvOverlapTotalRatio).toBeGreaterThan(0.5);
    expect(report.issues.some((i) => i.type === 'uv-overlap-intentional' && i.severity === 'info')).toBe(true);
    expect(report.issues.some((i) => i.type === 'uv-overlap')).toBe(false);
    expect(report.verdict).toBe('pass');
  });

  it('M38-T03: part intersections warn in production, block in strict, waiver is explicit', () => {
    const mesh = overlappingBoxes();
    const prod = analyzeMesh(mesh);
    expect(prod.metrics.partIntersections).toBeGreaterThan(0);
    expect(prod.issues.find((i) => i.type === 'part-intersection')?.severity).toBe('warning');
    expect(prod.verdict).toBe('pass');

    const strict = analyzeMesh(mesh, { mode: 'strict' });
    expect(strict.issues.find((i) => i.type === 'part-intersection')?.severity).toBe('error');
    expect(strict.verdict).toBe('fail');

    const waived = analyzeMesh(mesh, {
      mode: 'strict',
      waivers: [{ id: 'W-1', issueType: 'part-intersection', reason: 'kitbash overlap reviewed', scope: { issueId: 'Q-PARTINT' } }],
    });
    expect(waived.verdict).toBe('pass');
    expect(waived.effectiveWaivers).toContain('W-1');
    const issue = waived.issues.find((i) => i.type === 'part-intersection')!;
    expect(issue.waived).toBe(true);
    expect(issue.originalSeverity).toBe('error');
    expect(issue.waiverReason).toContain('kitbash');
    expect(waived.reportHash).not.toBe(strict.reportHash);
  });

  it('M38-T04: invalid and non-waivable waivers fail loudly', () => {
    const mesh = overlappingBoxes();
    const invalid = analyzeMesh(mesh, {
      waivers: [{ id: 'W-2', issueType: 'part-intersection', reason: '  ', scope: { issueId: 'Q-PARTINT' } }],
    });
    expect(invalid.verdict).toBe('fail');
    expect(invalid.issues.some((i) => i.type === 'waiver-invalid')).toBe(true);

    const nonWaivable = analyzeMesh(mesh, {
      waivers: [{ id: 'W-3', issueType: 'degenerate-face', reason: 'please ignore', scope: { issueId: 'Q-DEGEN-0' } }],
    });
    expect(nonWaivable.issues.some((i) => i.type === 'waiver-invalid' && i.message.includes('non-waivable'))).toBe(true);
  });

  it('M38-T05: thresholds and algorithm version enter the report hash', () => {
    const mesh = twoBoxes(true);
    const a = analyzeMesh(mesh);
    const b = analyzeMesh(mesh);
    expect(a.reportHash).toBe(b.reportHash);
    expect(a.algorithmVersion).toBe(QUALITY_ALGORITHM_VERSION);
    const c = analyzeMesh(mesh, { maxUvOverlapAtlas: 0.5 });
    expect(c.reportHash).not.toBe(a.reportHash);
    const d = analyzeMesh(mesh, { mode: 'strict' });
    expect(d.reportHash).not.toBe(a.reportHash);
    expect(d.thresholds.partIntersectionSeverity).toBe('error');
  });

  it('M38-T06: declared decorative open mesh warns instead of erroring', () => {
    const build = (decorative: boolean) => {
      const b = new MeshBuilder();
      b.beginSolid('plane');
      b.beginGroup('plane', 0);
      const a = b.vertex({ x: -0.5, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, [0, 0]);
      const c = b.vertex({ x: 0.5, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, [1, 0]);
      const d = b.vertex({ x: 0.5, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, [1, 1]);
      const e = b.vertex({ x: -0.5, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, [0, 1]);
      b.quad(a, c, d, e);
      return b.build('plane', [{ ...PLAIN[0]!, ...(decorative ? { decorative: true, doubleSided: true } : {}) }]);
    };
    const plain = analyzeMesh(build(false));
    expect(plain.issues.find((i) => i.type === 'boundary-edge')?.severity).toBe('error');
    const deco = analyzeMesh(build(true));
    const issue = deco.issues.find((i) => i.type === 'boundary-edge')!;
    expect(issue.severity).toBe('warning');
    expect(issue.evidence?.specialMesh).toBe('decorative-material');
  });
});

describe('M38 pre-stage: TD-025 LOD seams/edges/thin sheets', () => {
  it('M38-T07: hard-edge cube keeps axis-aligned normals after clustering', () => {
    const b = new MeshBuilder();
    b.beginSolid('cube');
    b.beginGroup('cube', 0);
    b.box(0, 0.5, 0, 1, 1, 1);
    const lod = simplifyMesh(b.build('cube', PLAIN), 0.6);
    expect(lod.faceCountAfter).toBeGreaterThan(0);
    const normals = lod.mesh.normals!;
    for (let i = 0; i < normals.length; i += 3) {
      const m = Math.max(Math.abs(normals[i]!), Math.abs(normals[i + 1]!), Math.abs(normals[i + 2]!));
      expect(m).toBeGreaterThan(0.99);
    }
  });

  it('M38-T08: cylinder UV seam survives clustering (no cross-seam triangles)', () => {
    const b = new MeshBuilder();
    b.beginSolid('cyl');
    b.beginGroup('cyl', 0);
    b.cylinder(0, 0.5, 0, 0.5, 1, 48);
    const lod = simplifyMesh(b.build('cyl', PLAIN), 0.3);
    const uvs = lod.mesh.uvs!;
    const idx = lod.mesh.indices;
    let minU = 1, maxU = 0;
    for (let t = 0; t < idx.length / 3; t++) {
      const us = [0, 1, 2].map((e) => uvs[idx[t * 3 + e]! * 2]!);
      minU = Math.min(minU, ...us);
      maxU = Math.max(maxU, ...us);
      expect(Math.max(...us) - Math.min(...us)).toBeLessThan(0.5);
    }
    expect(minU).toBeLessThan(0.05);
    expect(maxU).toBeGreaterThan(0.95);
  });

  it('M38-T09: thin double sheet does not collapse into one plane', () => {
    const b = new MeshBuilder();
    b.beginSolid('sheet-a');
    b.beginGroup('a', 0);
    b.box(0, 0.02, 0, 1, 0.04, 1);
    b.beginSolid('sheet-b');
    b.beginGroup('b', 0);
    b.box(0, 0.08, 0, 1, 0.04, 1);
    const lod = simplifyMesh(b.build('sheets', PLAIN), 0.1);
    expect(lod.faceCountAfter).toBeGreaterThanOrEqual(12);
    const bb = boundingBox(lod.mesh);
    expect(bb.max.y).toBeGreaterThan(0.09);
    expect(bb.min.y).toBeLessThan(0.04);
    expect(lod.surfaceError).toBeLessThanOrEqual(lod.maxError + 1e-6);
  });

  it('M38-T10: silhouette error stays within the cluster bound', () => {
    const b = new MeshBuilder();
    b.beginSolid('cyl');
    b.beginGroup('cyl', 0);
    b.cylinder(0, 0.5, 0, 0.5, 1, 64);
    const lod = simplifyMesh(b.build('cyl', PLAIN), 0.2);
    expect(lod.surfaceError).toBeLessThanOrEqual(lod.maxError + 0.05);
    expect(lod.silhouetteError.bboxSizeDelta.x).toBeLessThanOrEqual(lod.maxError * 2 + 1e-6);
    expect(lod.silhouetteError.bboxSizeDelta.y).toBeLessThanOrEqual(lod.maxError * 2 + 1e-6);
    expect(lod.silhouetteError.bboxSizeDelta.z).toBeLessThanOrEqual(lod.maxError * 2 + 1e-6);
  });
});

describe('M38 pre-stage: TD-026 large-mesh quality performance', () => {
  const sphere = (segments: number, profilePoints: number): MeshData => {
    const b = new MeshBuilder();
    b.beginSolid('sphere');
    b.beginGroup('sphere', 0);
    const profile: [number, number][] = [];
    for (let i = 0; i < profilePoints; i++) {
      const phi = (i / (profilePoints - 1)) * Math.PI;
      profile.push([Math.sin(phi), 1 - Math.cos(phi)]);
    }
    profile[0] = [0, 0];
    profile[profilePoints - 1] = [0, 2];
    b.lathe(0, 0, profile, segments);
    return b.build('sphere', PLAIN);
  };

  it('M38-T11: multi-scale quality checks complete inside explicit budgets', () => {
    // Min of two runs: the budget asserts algorithmic capability, not
    // wall-clock under parallel test-runner contention on a 1.5-core VM.
    // An algorithmic regression raises the minimum too, so the gate keeps
    // its teeth; scheduler noise does not.
    const bestOf2 = (mesh: ReturnType<typeof sphere>) => {
      let best = Number.POSITIVE_INFINITY;
      let report = analyzeMesh(mesh);
      for (let i = 0; i < 2; i++) {
        const t = performance.now();
        report = analyzeMesh(mesh);
        best = Math.min(best, performance.now() - t);
      }
      return { report, ms: best };
    };
    const small = sphere(72, 25);
    const smallRun = bestOf2(small);
    expect(smallRun.report.metrics.triangles).toBeGreaterThan(3000);
    expect(smallRun.ms).toBeLessThan(8000);

    const large = sphere(360, 61);
    expect(triangleCount(large)).toBeGreaterThan(40000);
    const largeRun = bestOf2(large);
    expect(largeRun.report.metrics.internalFaces).toBe(0);
    expect(largeRun.ms).toBeLessThan(8000);
  }, 60000);
});

describe('M38 pre-stage: TD-027 GLB scene graph', () => {
  function buildMultiMeshGlb(): Uint8Array {
    const mkBox = (name: string) => {
      const b = new MeshBuilder();
      b.beginSolid(name);
      b.beginGroup(name, 0);
      b.box(0, 0.5, 0, 1, 1, 1);
      return b.build(name, PLAIN);
    };
    const boxA = mkBox('a');
    const boxB = mkBox('b');
    const chunks: { data: Uint8Array; type: number }[] = [];
    const views: Record<string, unknown>[] = [];
    const accessors: Record<string, unknown>[] = [];
    let offset = 0;
    const binParts: Uint8Array[] = [];
    const addView = (data: Uint8Array, target?: number) => {
      const pad = (4 - (offset % 4)) % 4;
      if (pad > 0) { binParts.push(new Uint8Array(pad)); offset += pad; }
      views.push({ buffer: 0, byteOffset: offset, byteLength: data.length, ...(target ? { target } : {}) });
      binParts.push(data);
      offset += data.length;
      return views.length - 1;
    };
    const f32 = (a: Float32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const addAcc = (view: number, ct: number, count: number, type: string) => {
      accessors.push({ bufferView: view, componentType: ct, count, type });
      return accessors.length - 1;
    };
    const meshPrim = (mesh: MeshData) => ({
      attributes: {
        POSITION: addAcc(addView(f32(mesh.positions), 34962), 5126, mesh.positions.length / 3, 'VEC3'),
        NORMAL: addAcc(addView(f32(mesh.normals!), 34962), 5126, mesh.normals!.length / 3, 'VEC3'),
        TEXCOORD_0: addAcc(addView(f32(mesh.uvs!), 34962), 5126, mesh.uvs!.length / 2, 'VEC2'),
      },
      indices: addAcc(addView(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength), 34963), 5125, mesh.indices.length, 'SCALAR'),
      material: 0,
      mode: 4,
    });
    // Triangle-strip quad mesh.
    const stripPos = new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]);
    const stripNorm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const stripUv = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
    const stripIdx = new Uint32Array([0, 1, 2, 3]);
    const stripPrim = {
      attributes: {
        POSITION: addAcc(addView(f32(stripPos), 34962), 5126, 4, 'VEC3'),
        NORMAL: addAcc(addView(f32(stripNorm), 34962), 5126, 4, 'VEC3'),
        TEXCOORD_0: addAcc(addView(f32(stripUv), 34962), 5126, 4, 'VEC2'),
      },
      indices: addAcc(addView(new Uint8Array(stripIdx.buffer), 34963), 5125, 4, 'SCALAR'),
      material: 0,
      mode: 5,
    };
    const primA = meshPrim(boxA);
    const primB = meshPrim(boxB);
    const binLength = binParts.reduce((s, p) => s + p.length, 0);
    const bin = new Uint8Array(binLength);
    let cursor = 0;
    for (const part of binParts) { bin.set(part, cursor); cursor += part.length; }
    const json = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0, 2, 3] }],
      nodes: [
        { name: 'mirror-root', translation: [2, 0, 0], scale: [-1, 1, 1], children: [1] },
        { name: 'box-a-node', mesh: 0 },
        { name: 'box-b-node', mesh: 1, translation: [-2, 0, 0] },
        { name: 'strip-node', mesh: 2, translation: [0, 2, 0] },
      ],
      meshes: [
        { name: 'box-a', primitives: [primA] },
        { name: 'box-b', primitives: [primB] },
        { name: 'strip', primitives: [stripPrim] },
      ],
      materials: [{ name: 'plain', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
      bufferViews: views,
      accessors,
      buffers: [{ byteLength: binLength }],
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
    const binPad = (4 - (bin.length % 4)) % 4;
    const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad;
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsonBytes.length + jsonPad, true);
    dv.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
    const binStart = 20 + jsonBytes.length + jsonPad;
    dv.setUint32(binStart, bin.length + binPad, true);
    dv.setUint32(binStart + 4, 0x004e4942, true);
    out.set(bin, binStart + 8);
    void chunks;
    return out;
  }

  it('M38-T12: multi-mesh hierarchy, negative scale and strip primitives import fully', () => {
    const { mesh, warnings } = readGlb(buildMultiMeshGlb());
    expect(warnings.filter((w) => w.startsWith('unsupported'))).toHaveLength(0);
    expect(mesh.groups).toHaveLength(3);
    expect(mesh.solids).toHaveLength(3);
    expect(triangleCount(mesh)).toBe(26);
    const bb = boundingBox(mesh);
    expect(bb.min.x).toBeCloseTo(-2.5, 5);
    expect(bb.max.x).toBeCloseTo(2.5, 5);
    expect(bb.max.y).toBeCloseTo(3, 5);
    // Negative-scale winding flip: both boxes keep positive volume, no flipped faces.
    const gate = qualityGate(mesh, { requireOrigin: false });
    expect(gate.report.metrics.flippedFaces).toBe(0);
    expect(gate.report.metrics.signedVolume).toBeGreaterThan(1.9);
  });

  it('M38-T13: Aether GLB round-trip preserves UV intent and group names', () => {
    const mesh = twoBoxes(true);
    const { mesh: back, warnings } = readGlb(writeGlb(mesh));
    expect(warnings).toHaveLength(0);
    expect(back.groups.map((g) => g.name)).toEqual(['left', 'right']);
    expect(back.groups.every((g) => g.uvIntent === 'mirrored')).toBe(true);
    const report = analyzeMesh(back);
    expect(report.metrics.uvOverlapAccidentalRatio).toBe(0);
    expect(report.verdict).toBe('pass');
  });
});

describe('M38 pre-stage: OBJ/STL model gate', () => {
  it('M38-T14: OBJ cube parses and passes the model gate', () => {
    const obj = [
      'mtllib cube.mtl',
      'o cube',
      'v -0.5 0 -0.5', 'v 0.5 0 -0.5', 'v 0.5 1 -0.5', 'v -0.5 1 -0.5',
      'v -0.5 0 0.5', 'v 0.5 0 0.5', 'v 0.5 1 0.5', 'v -0.5 1 0.5',
      'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1',
      'vn 0 0 1', 'vn 0 0 -1', 'vn 1 0 0', 'vn -1 0 0', 'vn 0 1 0', 'vn 0 -1 0',
      'usemtl plain',
      'f 5/1/1 6/2/1 7/3/1 8/4/1',
      'f 2/1/2 1/2/2 4/3/2 3/4/2',
      'f 6/1/3 2/2/3 3/3/3 7/4/3',
      'f 1/1/4 5/2/4 8/3/4 4/4/4',
      'f 8/1/5 7/2/5 3/3/5 4/4/5',
      'f 1/1/6 2/2/6 6/3/6 5/4/6',
    ].join('\n');
    const parsed = parseObj(new TextEncoder().encode(obj), 'cube');
    expect(parsed.warnings.some((w) => w.includes('MTL'))).toBe(true);
    const gate = gateModelBytes(new TextEncoder().encode(obj), 'cube.obj');
    expect(gate.format).toBe('obj');
    expect(gate.errors).toEqual([]);
    expect(gate.ok).toBe(true);
  });

  it('TD-029: supplied MTL library is evaluated (Kd/d/Ke/Ns/map_Kd), unused materials skipped', () => {
    const obj = [
      'mtllib cube.mtl',
      'o cube',
      'v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0',
      'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1',
      'usemtl painted',
      'f 1/1 2/2 3/3 4/4',
      'usemtl ghost',
      'f 4/4 3/3 2/2 1/1',
    ].join('\n');
    const mtl = [
      'newmtl painted',
      'Kd 0.25 0.5 0.75',
      'd 0.5',
      'Ke 0.1 0.2 0.3',
      'Ns 100',
      'map_Kd -s 1 1 1 textures/paint.png',
      'newmtl ghost',
      'Kd 1 0 0',
      'Tr 0.25',
      'map_Kd missing.png',
      'newmtl unused',
      'Kd 0 1 0',
    ].join('\n');
    // Minimal PNG header: signature + IHDR with width/height 4x2 (imageSize reads IHDR only).
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(png.buffer).setUint32(16, 4);
    new DataView(png.buffer).setUint32(20, 2);
    const deps = new Map<string, Uint8Array>([
      ['cube.mtl', new TextEncoder().encode(mtl)],
      ['paint.png', png],
    ]);
    const parsed = parseObj(new TextEncoder().encode(obj), 'cube', deps);
    const painted = parsed.mesh.materials.find((m) => m.name === 'painted')!;
    expect(painted.baseColor).toEqual([0.25, 0.5, 0.75, 0.5]);
    expect(painted.alphaMode).toBe('blend');
    expect(painted.emissive).toEqual([0.1, 0.2, 0.3]);
    expect(painted.roughness).toBeCloseTo(Math.sqrt(2 / 102), 10);
    expect(painted.textures?.baseColor).toBe('paint.png');
    expect(parsed.mesh.textures).toHaveLength(1);
    expect(parsed.mesh.textures[0]).toMatchObject({ id: 'paint.png', width: 4, height: 2, source: 'mtl-import' });
    const ghost = parsed.mesh.materials.find((m) => m.name === 'ghost')!;
    expect(ghost.baseColor).toEqual([1, 0, 0, 0.75]); // Tr 0.25 -> opacity 0.75
    expect(parsed.mesh.materials.some((m) => m.name === 'unused')).toBe(false);
    expect(parsed.warnings.some((w) => w.includes('missing.png'))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes('not evaluated'))).toBe(false);
    // Round-trip: evaluated MTL parameters survive GLB export/import.
    const back = readGlb(writeGlb(parsed.mesh)).mesh;
    const backPainted = back.materials.find((m) => m.name === 'painted')!;
    expect(backPainted.baseColor[0]).toBeCloseTo(0.25, 6);
    expect(backPainted.baseColor[3]).toBeCloseTo(0.5, 6);
    expect(back.textures.length).toBeGreaterThanOrEqual(1);
    // Malformed numbers are ignored, not fatal.
    const bad = parseMtl(new TextEncoder().encode('newmtl x\nKd a b c\nd nope\nNs -5\n'));
    expect(bad.get('x')).toEqual({ name: 'x' });
  });

  it('M38-T15: ASCII STL tetrahedron passes with missing-UV warning only', () => {
    const stl = [
      'solid tetra',
      'facet normal 0 0 0', 'outer loop',
      'vertex 0 0 0', 'vertex 1 0 0', 'vertex 0.5 1 0',
      'endloop', 'endfacet',
      'facet normal 0 0 0', 'outer loop',
      'vertex 1 0 0', 'vertex 0 0 0', 'vertex 0.5 0 1',
      'endloop', 'endfacet',
      'facet normal 0 0 0', 'outer loop',
      'vertex 0.5 1 0', 'vertex 0 0 0', 'vertex 0.5 0 1',
      'endloop', 'endfacet',
      'facet normal 0 0 0', 'outer loop',
      'vertex 1 0 0', 'vertex 0.5 1 0', 'vertex 0.5 0 1',
      'endloop', 'endfacet',
      'endsolid tetra',
    ].join('\n');
    const parsed = parseStl(new TextEncoder().encode(stl), 'tetra');
    expect(triangleCount(parsed.mesh)).toBe(4);
    const gate = gateModelBytes(new TextEncoder().encode(stl), 'tetra.stl', { requireOrigin: false });
    expect(gate.ok).toBe(true);
    expect(gate.warnings.some((w) => w.includes('STL carries no UVs'))).toBe(true);
  });

  it('malformed OBJ/STL coordinates are rejected by name instead of becoming NaN', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const tri = (v: string) => `${v}\nv 1 0 0\nv 0 1 0\nf 1 2 3\n`;
    expect(() => parseObj(enc(tri('v 0 two 0')), 'bad')).toThrow(/invalid OBJ vertex/);
    expect(() => parseObj(enc(tri('v 0 0')), 'bad')).toThrow(/invalid OBJ vertex/);
    expect(() => parseObj(enc('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0.5 nope\nf 1/1 2/1 3/1\n'), 'bad')).toThrow(/invalid OBJ uv/);
    expect(() => parseObj(enc('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 Infinity\nf 1//1 2//1 3//1\n'), 'bad')).toThrow(/invalid OBJ normal/);
    // Single-coordinate vt is legal OBJ: v defaults to 0.
    const oneCoord = parseObj(enc('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0.25\nf 1/1 2/1 3/1\n'), 'ok');
    expect([...oneCoord.mesh.uvs!]).toEqual([0.25, 0, 0.25, 0, 0.25, 0]);
    expect(() => parseStl(enc('solid x\nfacet normal 0 0 0\nouter loop\nvertex 0 0 nan\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n'), 'bad')).toThrow(/invalid STL vertex/);
    // Binary STL: zero facets and non-finite vertices are named errors, not empty/NaN meshes.
    const empty = new Uint8Array(84);
    expect(() => parseStl(empty, 'bad')).toThrow(/no facets/);
    const oneFacet = new Uint8Array(84 + 50);
    const dv = new DataView(oneFacet.buffer);
    dv.setUint32(80, 1, true);
    dv.setFloat32(84 + 12, Number.NaN, true);
    expect(() => parseStl(oneFacet, 'bad')).toThrow(/non-finite vertex/);
    // The gate surfaces the parse error instead of a poisoned mesh.
    const gate = gateModelBytes(enc(tri('v 0 two 0')), 'bad.obj');
    expect(gate.ok).toBe(false);
    expect(gate.parseError).toMatch(/invalid OBJ vertex/);
  });

  it('malformed OBJ face indices are rejected instead of being truncated by parseInt', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const base = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvn 0 0 1\n';
    // parseInt("1.5") / parseInt("1abc") used to import vertex 1 silently.
    expect(() => parseObj(enc(`${base}f 1.5 2 3\n`), 'bad')).toThrow(/invalid OBJ index 1\.5/);
    expect(() => parseObj(enc(`${base}f 1abc 2 3\n`), 'bad')).toThrow(/invalid OBJ index 1abc/);
    expect(() => parseObj(enc(`${base}f 1/x 2/1 3/1\n`), 'bad')).toThrow(/invalid OBJ index x/);
    expect(() => parseObj(enc(`${base}f 1//1.0 2//1 3//1\n`), 'bad')).toThrow(/invalid OBJ index 1\.0/);
    expect(() => parseObj(enc(`${base}f 0 2 3\n`), 'bad')).toThrow(/invalid OBJ index 0/);
    // Extra slash fields are not a legal face vertex.
    expect(() => parseObj(enc(`${base}f 1/1/1/1 2/1/1 3/1/1\n`), 'bad')).toThrow(/invalid OBJ face vertex/);
    // A bare vt (no u) used to push undefined into the uv array.
    expect(() => parseObj(enc(`${base}vt\nf 1/1 2/1 3/1\n`), 'bad')).toThrow(/invalid OBJ uv/);
    // Negative (relative) indices stay legal and resolve from the end.
    const rel = parseObj(enc(`${base}f -3/-1/-1 -2/-1/-1 -1/-1/-1\n`), 'ok');
    expect([...rel.mesh.positions]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });
});
