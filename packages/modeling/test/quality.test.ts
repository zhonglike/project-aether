// M36 quality-suite tests. Evidence category: SYNTHETIC DEFECT FIXTURES
// (each defect class constructed deliberately; clean meshes must pass with
// zero errors — no false positives on production-shaped geometry).
import { describe, expect, it } from 'vitest';
import { MeshBuilder, normalizeOrigin, type MeshData } from '../src/mesh.js';
import { analyzeMesh, qualityGate } from '../src/quality.js';

const MAT = [{ name: 'plain', baseColor: [0.8, 0.8, 0.8, 1] as [number, number, number, number], metallic: 0, roughness: 0.8 }];

function cleanBox(): MeshData {
  const b = new MeshBuilder();
  b.beginSolid('box');
  b.beginGroup('body', 0);
  b.box(0, 0.5, 0, 1, 1, 1);
  return b.build('clean-box', MAT);
}

function clone(mesh: MeshData): MeshData {
  return {
    ...mesh,
    positions: new Float32Array(mesh.positions),
    normals: mesh.normals ? new Float32Array(mesh.normals) : undefined,
    uvs: mesh.uvs ? new Float32Array(mesh.uvs) : undefined,
    indices: new Uint32Array(mesh.indices),
    groups: mesh.groups.map((g) => ({ ...g })),
    solids: mesh.solids?.map((s) => ({ ...s })),
  };
}

describe('M36 quality suite: clean geometry', () => {
  it('M36-T01: clean box passes with zero errors', () => {
    const report = analyzeMesh(cleanBox());
    expect(report.verdict).toBe('pass');
    expect(report.issues.filter((i) => i.severity === 'error')).toHaveLength(0);
    expect(report.metrics.boundaryEdges).toBe(0);
    expect(report.metrics.nonManifoldEdges).toBe(0);
    expect(report.metrics.signedVolume).toBeCloseTo(1, 5);
  });

  it('M36-T02: cylinder and roof prism pass', () => {
    const b = new MeshBuilder();
    b.beginSolid('cyl');
    b.beginGroup('body', 0);
    b.cylinder(0, 0.5, 0, 0.4, 1, 16);
    const cyl = b.build('cyl', MAT);
    expect(analyzeMesh(cyl).verdict).toBe('pass');

    const b2 = new MeshBuilder();
    b2.beginSolid('roof');
    b2.beginGroup('roof', 0);
    b2.prismRoof(0, 0, 0, 2, 1, 3);
    const roof = normalizeOrigin(b2.build('roof', MAT));
    const rep = analyzeMesh(roof);
    expect(rep.issues.filter((i) => i.severity === 'error')).toHaveLength(0);
    expect(rep.verdict).toBe('pass');
  });

  it('M36-T03: report is reproducible (same mesh -> same hash)', () => {
    const a = analyzeMesh(cleanBox());
    const b = analyzeMesh(cleanBox());
    expect(a.reportHash).toBe(b.reportHash);
  });
});

describe('M36 quality suite: defect fixtures', () => {
  it('M36-T04: open shell (missing face) detected as boundary edges', () => {
    const mesh = clone(cleanBox());
    // Drop the last 2 triangles (bottom face).
    mesh.indices = mesh.indices.slice(0, mesh.indices.length - 6);
    mesh.solids = [{ name: 'box', triangleStart: 0, triangleCount: 10 }];
    mesh.groups = [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: 10 }];
    const report = analyzeMesh(mesh);
    expect(report.verdict).toBe('fail');
    expect(report.metrics.boundaryEdges).toBe(4);
    expect(report.issues.some((i) => i.type === 'boundary-edge')).toBe(true);
  });

  it('M36-T05: declared-open mesh downgrades boundary to warning', () => {
    const mesh = clone(cleanBox());
    mesh.indices = mesh.indices.slice(0, mesh.indices.length - 6);
    mesh.solids = [{ name: 'box', triangleStart: 0, triangleCount: 10 }];
    mesh.groups = [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: 10 }];
    mesh.declaredOpen = true;
    const report = analyzeMesh(mesh);
    expect(report.issues.find((i) => i.type === 'boundary-edge')?.severity).toBe('warning');
  });

  it('M36-T06: non-manifold edge (3 faces on one edge) detected', () => {
    const mesh = clone(cleanBox());
    // Add a fin triangle sharing the bottom-front edge of the box.
    const positions = [...mesh.positions, 0, 0, 1.5];
    const normals = [...mesh.normals!, 0, 1, 0];
    const uvs = [...mesh.uvs!, 0.5, 0.5];
    // bottom-front edge endpoints: (-0.5,0,0.5) and (0.5,0,0.5); find welded
    // representatives by position search.
    const find = (x: number, y: number, z: number) => {
      for (let i = 0; i < positions.length / 3; i++) {
        if (positions[i * 3] === x && positions[i * 3 + 1] === y && positions[i * 3 + 2] === z) return i;
      }
      throw new Error('vertex not found');
    };
    const a = find(-0.5, 0, 0.5), b = find(0.5, 0, 0.5);
    const tip = positions.length / 3 - 1;
    mesh.positions = new Float32Array(positions);
    mesh.normals = new Float32Array(normals);
    mesh.uvs = new Float32Array(uvs);
    mesh.indices = new Uint32Array([...mesh.indices, a, b, tip]);
    mesh.solids = [{ name: 'box', triangleStart: 0, triangleCount: 13 }];
    mesh.groups = [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: 13 }];
    const report = analyzeMesh(mesh);
    expect(report.metrics.nonManifoldEdges).toBeGreaterThanOrEqual(1);
    expect(report.issues.some((i) => i.type === 'non-manifold-edge')).toBe(true);
    expect(report.verdict).toBe('fail');
  });

  it('M36-T07: degenerate + duplicate faces detected', () => {
    const mesh = clone(cleanBox());
    const firstTri = [mesh.indices[0]!, mesh.indices[1]!, mesh.indices[2]!];
    mesh.indices = new Uint32Array([...mesh.indices, ...firstTri, 0, 0, 1]);
    mesh.solids = [{ name: 'box', triangleStart: 0, triangleCount: 14 }];
    mesh.groups = [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: 14 }];
    const report = analyzeMesh(mesh);
    expect(report.metrics.duplicateFaces).toBe(1);
    expect(report.metrics.degenerateFaces).toBeGreaterThanOrEqual(1);
    expect(report.verdict).toBe('fail');
  });

  it('M36-T08: flipped winding detected (normals oppose + inverted volume)', () => {
    const mesh = clone(cleanBox());
    // Reverse every triangle: normals (unchanged) now oppose winding.
    const idx = new Uint32Array(mesh.indices);
    for (let t = 0; t < idx.length; t += 3) {
      const tmp = idx[t + 1]!;
      idx[t + 1] = idx[t + 2]!;
      idx[t + 2] = tmp;
    }
    mesh.indices = idx;
    const report = analyzeMesh(mesh);
    expect(report.metrics.flippedFaces).toBe(12);
    expect(report.metrics.signedVolume).toBeLessThan(0);
    expect(report.issues.some((i) => i.type === 'inverted-winding')).toBe(true);
    expect(report.verdict).toBe('fail');
  });

  it('M36-T09: self-intersecting solid detected', () => {
    // Twisted box: top corners swapped in x -> side faces cross each other.
    const b = new MeshBuilder();
    b.beginSolid('twist');
    b.beginGroup('body', 0);
    const n = { x: 0, y: 1, z: 0 };
    const c = [
      b.vertex({ x: -0.5, y: 0, z: -0.5 }, n, [0, 0]), // 0 bottom
      b.vertex({ x: 0.5, y: 0, z: -0.5 }, n, [1, 0]),  // 1
      b.vertex({ x: 0.5, y: 0, z: 0.5 }, n, [1, 1]),   // 2
      b.vertex({ x: -0.5, y: 0, z: 0.5 }, n, [0, 1]),  // 3
      b.vertex({ x: 0.5, y: 1, z: -0.5 }, n, [0, 0]),  // 4 top (x swapped)
      b.vertex({ x: -0.5, y: 1, z: -0.5 }, n, [1, 0]), // 5
      b.vertex({ x: -0.5, y: 1, z: 0.5 }, n, [1, 1]),  // 6
      b.vertex({ x: 0.5, y: 1, z: 0.5 }, n, [0, 1]),   // 7
    ];
    b.quad(c[0]!, c[1]!, c[2]!, c[3]!); // bottom (winding irrelevant here)
    b.quad(c[4]!, c[5]!, c[6]!, c[7]!); // top
    b.quad(c[0]!, c[4]!, c[5]!, c[1]!); // back side (twisted)
    b.quad(c[1]!, c[5]!, c[6]!, c[2]!); // right side (twisted)
    b.quad(c[2]!, c[6]!, c[7]!, c[3]!); // front side (twisted)
    b.quad(c[3]!, c[7]!, c[4]!, c[0]!); // left side (twisted)
    const mesh = b.build('twist', MAT);
    const report = analyzeMesh(mesh);
    expect(report.metrics.selfIntersections).toBeGreaterThan(0);
    expect(report.issues.some((i) => i.type === 'self-intersection')).toBe(true);
  });

  it('M36-T10: internal face detected inside a closed box', () => {
    const mesh = clone(cleanBox());
    const positions = [...mesh.positions, -0.2, 0.5, 0, 0.2, 0.5, 0, 0, 0.7, 0];
    const normals = [...mesh.normals!, 0, 0, 1, 0, 0, 1, 0, 0, 1];
    const uvs = [...mesh.uvs!, 0, 0, 1, 0, 0.5, 1];
    const base = mesh.positions.length / 3;
    mesh.positions = new Float32Array(positions);
    mesh.normals = new Float32Array(normals);
    mesh.uvs = new Float32Array(uvs);
    mesh.indices = new Uint32Array([...mesh.indices, base, base + 1, base + 2]);
    mesh.solids = [{ name: 'box', triangleStart: 0, triangleCount: 13 }];
    mesh.groups = [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: 13 }];
    const report = analyzeMesh(mesh);
    expect(report.metrics.internalFaces).toBeGreaterThanOrEqual(1);
  });

  it('M36-T11: origin + scale violations detected', () => {
    const mesh = clone(cleanBox());
    for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i + 1]! += 2;
    const report = analyzeMesh(mesh);
    expect(report.issues.some((i) => i.type === 'origin')).toBe(true);

    const huge = clone(cleanBox());
    for (let i = 0; i < huge.positions.length; i++) huge.positions[i]! *= 5000;
    const rep2 = analyzeMesh(normalizeOrigin(huge));
    expect(rep2.issues.some((i) => i.type === 'unit-scale')).toBe(true);
  });

  it('M36-T12: UV defects — missing UV on textured material, atlas overlap', () => {
    const noUv = clone(cleanBox());
    delete noUv.uvs;
    noUv.materials = [{ ...MAT[0]!, textures: { baseColor: 'tex1' } }];
    const rep1 = analyzeMesh(noUv);
    expect(rep1.issues.some((i) => i.type === 'missing-uv' && i.severity === 'error')).toBe(true);

    // Two boxes sharing the same atlas cell -> overlap.
    const b = new MeshBuilder();
    b.beginSolid('a'); b.beginGroup('a', 0);
    b.box(-1, 0.5, 0, 1, 1, 1, [0, 0, 1, 1]);
    b.beginSolid('b'); b.beginGroup('b', 0);
    b.box(1, 0.5, 0, 1, 1, 1, [0, 0, 1, 1]);
    const overlap = b.build('overlap', [{ ...MAT[0]!, uvMode: 'atlas' }]);
    const rep2 = analyzeMesh(overlap);
    expect(rep2.metrics.uvOverlapRatio).toBeGreaterThan(0.5);
    expect(rep2.issues.some((i) => i.type === 'uv-overlap' && i.severity === 'error')).toBe(true);
  });

  it('M36-T13: part intersection between solids is a warning, not an error', () => {
    const b = new MeshBuilder();
    b.beginSolid('a'); b.beginGroup('a', 0);
    b.box(0, 0.5, 0, 1, 1, 1, [0, 0, 0.5, 1]);
    b.beginSolid('b'); b.beginGroup('b', 0);
    b.box(0.5, 0.5, 0, 1, 1, 1, [0.5, 0, 1, 1]);
    const mesh = normalizeOrigin(b.build('parts', MAT));
    const report = analyzeMesh(mesh);
    expect(report.metrics.partIntersections).toBeGreaterThan(0);
    expect(report.metrics.selfIntersections).toBe(0);
    expect(report.issues.find((i) => i.type === 'part-intersection')?.severity).toBe('warning');
    expect(report.verdict).toBe('pass');
  });

  it('M36-T15: orphan vertices are reported', () => {
    const mesh = cleanBox();
    const positions = new Float32Array(mesh.positions.length + 3);
    positions.set(mesh.positions);
    positions.set([5, 5, 5], mesh.positions.length);
    const withOrphan: MeshData = { ...mesh, positions };
    const report = analyzeMesh(withOrphan);
    expect(report.issues.some((i) => i.type === 'orphan-vertex')).toBe(true);
  });

  it('M36-T14: qualityGate rejects defective mesh with named errors', () => {
    const mesh = clone(cleanBox());
    mesh.indices = mesh.indices.slice(0, mesh.indices.length - 6);
    mesh.solids = [{ name: 'box', triangleStart: 0, triangleCount: 10 }];
    mesh.groups = [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: 10 }];
    const gate = qualityGate(mesh);
    expect(gate.ok).toBe(false);
    expect(gate.errors.some((e) => e.includes('boundary-edge'))).toBe(true);
    expect(qualityGate(cleanBox()).ok).toBe(true);
  });
});
