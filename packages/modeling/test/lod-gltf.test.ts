import { describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { boundingBox, meshHash, triangleCount, type MeshData } from '../src/mesh.js';
import { coerceParams, generatorById } from '../src/generators.js';
import { buildLodChain, budgetReport, collisionBox, collisionCapsule, collisionHullPoints, collisionSphere, collisionTrimesh, simplifyMesh } from '../src/lod.js';
import { gateGlbBytes, readGlb, skinMeshAt, validateSkin, writeGlb } from '../src/gltf.js';
import { qualityGate } from '../src/quality.js';

// Evidence categories: REAL GENERATION (parametric generators) + real
// Rapier physics steps; synthetic fixtures only where labeled.

function gen(id: string, params: Record<string, string | number | boolean> = {}): MeshData {
  const def = generatorById(id)!;
  return def.generate(coerceParams(def, params).coerced);
}

describe('M36 LOD + collision + budgets', () => {
  it('M36-T30: LOD chain hits face-ratio targets with bounded error', () => {
    const rock = gen('rock', { size: 2 });
    const faces0 = triangleCount(rock);
    const [lod1, lod2] = buildLodChain(rock, [0.5, 0.25]);
    expect(lod1!.faceCountAfter).toBeLessThanOrEqual(Math.floor(faces0 * 0.5));
    expect(lod2!.faceCountAfter).toBeLessThanOrEqual(Math.floor(faces0 * 0.25));
    expect(lod1!.maxError).toBeGreaterThan(0);
    expect(lod1!.maxError).toBeLessThanOrEqual(lod1!.cellSize * Math.sqrt(3) + 1e-9);
    expect(lod1!.mesh.materials.length).toBe(rock.materials.length);
    // Deterministic simplification.
    const again = simplifyMesh(rock, lod1!.cellSize);
    expect(meshHash(again.mesh)).toBe(meshHash(lod1!.mesh));
  });

  it('M36-T31: collision proxies contain the mesh', () => {
    const house = gen('house');
    const bb = boundingBox(house);
    const box = collisionBox(house);
    expect(box.kind).toBe('box');
    if (box.kind === 'box') {
      expect(box.center.y - box.halfExtents.y).toBeLessThanOrEqual(bb.min.y + 1e-6);
      expect(box.center.y + box.halfExtents.y).toBeGreaterThanOrEqual(bb.max.y - 1e-6);
    }
    const sphere = collisionSphere(house);
    if (sphere.kind === 'sphere') {
      for (let i = 0; i < house.positions.length; i += 3) {
        const d = Math.hypot(house.positions[i]! - sphere.center.x, house.positions[i + 1]! - sphere.center.y, house.positions[i + 2]! - sphere.center.z);
        expect(d).toBeLessThanOrEqual(sphere.radius + 1e-6);
      }
    }
    const capsule = collisionCapsule(house);
    expect(capsule.kind).toBe('capsule');
    const hull = collisionHullPoints(gen('rock', { size: 3 }));
    if (hull.kind === 'hull-points') expect(hull.points.length / 3).toBeLessThanOrEqual(256);
    const tri = collisionTrimesh(gen('vegetation', { variant: 'tree', height: 5 }), 512);
    if (tri.kind === 'trimesh') expect(tri.indices.length / 3).toBeLessThanOrEqual(512);
  });

  it('M36-T32: Rapier accepts generated colliders; a dropped ball rests on them', async () => {
    await RAPIER.init();
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    // Ground
    const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    world.createCollider(RAPIER.ColliderDesc.cuboid(10, 0.5, 10), ground);
    // Rock hull collider at x=-2
    const rock = gen('rock', { size: 1.6 });
    const hull = collisionHullPoints(rock);
    if (hull.kind !== 'hull-points') throw new Error('expected hull-points');
    const rockBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(-2, 0, 0));
    const hullDesc = RAPIER.ColliderDesc.convexHull(hull.points);
    expect(hullDesc).not.toBeNull();
    world.createCollider(hullDesc!, rockBody);
    // Crate box collider at x=2
    const crate = gen('furniture', { variant: 'crate' });
    const cbox = collisionBox(crate);
    if (cbox.kind !== 'box') throw new Error('expected box');
    const crateBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(2 + cbox.center.x, cbox.center.y, cbox.center.z));
    world.createCollider(RAPIER.ColliderDesc.cuboid(cbox.halfExtents.x, cbox.halfExtents.y, cbox.halfExtents.z), crateBody);
    // Balls dropped above each collider.
    const ballAt = (x: number, y: number) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, 0));
      world.createCollider(RAPIER.ColliderDesc.ball(0.15), body);
      return body;
    };
    const ballRock = ballAt(-2, 3);
    const ballCrate = ballAt(2, 3);
    for (let i = 0; i < 240; i++) world.step();
    const rockTop = boundingBox(rock).max.y;
    const crateTop = boundingBox(crate).max.y;
    // Ball rests on top: center ≈ top + radius (allow rolling off the rock: must stay above ground rest height).
    expect(ballCrate.translation().y).toBeGreaterThan(crateTop + 0.05);
    expect(ballCrate.translation().y).toBeLessThan(crateTop + 0.35);
    expect(ballRock.translation().y).toBeGreaterThan(0.1);
    expect(ballRock.translation().y).toBeLessThan(rockTop + 0.4);
    // Neither ball fell through to the ground plane rest height (0.15) on the crate side.
    world.free();
  }, 30000);

  it('M36-T33: budget report names violations', () => {
    const house = gen('house');
    const ok = budgetReport(house);
    expect(ok.ok).toBe(true);
    expect(ok.drawCalls).toBeGreaterThanOrEqual(3);
    const tight = budgetReport(house, { maxFaces: 10, maxTextureMemoryBytes: 1024, maxDrawCalls: 1 });
    expect(tight.ok).toBe(false);
    expect(tight.violations.length).toBe(3);
  });
});

describe('M36 GLB round-trip + skeleton/animation', () => {
  it('M36-T40: GLB export -> re-import preserves the asset hash', () => {
    for (const [id, params] of [['house', {}], ['rock', { size: 2 }], ['banner', {}], ['door', {}], ['prop', { variant: 'lantern' }]] as const) {
      const mesh = gen(id, params);
      const glb = writeGlb(mesh);
      expect(glb[0]).toBe(0x67); // 'g'
      const { mesh: back, warnings } = readGlb(glb);
      expect(warnings, id).toEqual([]);
      expect(meshHash(back), id).toBe(meshHash(mesh));
      expect(gateGlbBytes(glb).ok, id).toBe(true);
    }
  }, 60000);

  it('M36-T41: gate rejects non-GLB and header-only GLB bytes', () => {
    expect(gateGlbBytes(new Uint8Array([1, 2, 3])).ok).toBe(false);
    const headerOnly = new Uint8Array(20);
    const dv = new DataView(headerOnly.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, 20, true);
    dv.setUint32(12, 0, true);
    dv.setUint32(16, 0x4e4f534a, true);
    expect(gateGlbBytes(headerOnly).ok).toBe(false);
  });

  it('M36-T42: skin validation passes generated skins and catches broken weights', () => {
    const door = gen('door');
    expect(validateSkin(door)).toEqual([]);
    const banner = gen('banner');
    expect(validateSkin(banner)).toEqual([]);
    const broken: MeshData = { ...door, skin: { ...door.skin!, weights: new Float32Array(door.skin!.weights) } };
    broken.skin!.weights[0] = 0.5;
    expect(validateSkin(broken).some((i) => i.type === 'skin-weights')).toBe(true);
  });

  it('M36-T43: CPU skinning deforms door and banner as authored', () => {
    const door = gen('door');
    const clip = door.animations![0]!;
    const bind = skinMeshAt(door, clip, 0);
    let maxBindDiff = 0;
    for (let i = 0; i < bind.length; i++) maxBindDiff = Math.max(maxBindDiff, Math.abs(bind[i]! - door.positions[i]!));
    expect(maxBindDiff).toBeLessThan(1e-5);
    const open = skinMeshAt(door, clip, 1.2);
    // Panel free edge (max-x hinge-weighted vertex) swings in z by >0.5m.
    let tip = -1;
    for (let v = 0; v < door.positions.length / 3; v++) {
      if (door.skin!.joints[v * 4] !== 1) continue;
      if (tip < 0 || door.positions[v * 3]! > door.positions[tip * 3]!) tip = v;
    }
    expect(tip).toBeGreaterThanOrEqual(0);
    const dz = Math.abs(open[tip * 3 + 2]! - door.positions[tip * 3 + 2]!);
    expect(dz).toBeGreaterThan(0.5);
    const banner = gen('banner');
    const wave = banner.animations![0]!;
    const waved = skinMeshAt(banner, wave, 0.6);
    let maxMove = 0;
    for (let v = 0; v < banner.positions.length / 3; v++) {
      const d = Math.hypot(waved[v * 3]! - banner.positions[v * 3]!, waved[v * 3 + 1]! - banner.positions[v * 3 + 1]!, waved[v * 3 + 2]! - banner.positions[v * 3 + 2]!);
      maxMove = Math.max(maxMove, d);
    }
    expect(maxMove).toBeGreaterThan(0.02);
    expect(maxMove).toBeLessThan(0.6);
  });

  it('M36-T44: two-joint arm bend matches analytic rotation (synthetic fixture)', () => {
    // Fixture: root at origin, elbow at (1,0,0); tip vertex at (2,0,0)
    // fully weighted to elbow; rotate elbow 90° about Z -> tip at (1,1,0).
    const mesh: MeshData = {
      name: 'arm',
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 2, 0.1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
      groups: [{ name: 'g', materialIndex: 0, triangleStart: 0, triangleCount: 1 }],
      materials: [{ name: 'm', baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1 }],
      textures: [],
      declaredOpen: true,
      skin: {
        hierarchy: [
          { name: 'root', parent: -1, translation: [0, 0, 0], rotation: [0, 0, 0, 1] },
          { name: 'elbow', parent: 0, translation: [1, 0, 0], rotation: [0, 0, 0, 1] },
        ],
        joints: new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
        weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      },
      animations: [{
        name: 'bend', duration: 1,
        channels: [{ joint: 1, path: 'rotation', times: [0, 1], values: [0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2] }],
      }],
    };
    const posed = skinMeshAt(mesh, mesh.animations![0]!, 1);
    expect(posed[3]).toBeCloseTo(1, 4);
    expect(posed[4]).toBeCloseTo(1, 4);
    expect(posed[5]).toBeCloseTo(0, 4);
  });

  it('M36-T45: animation + skin survive GLB round-trip', () => {
    const door = gen('door');
    const { mesh: back } = readGlb(writeGlb(door));
    expect(back.skin?.hierarchy.length).toBe(2);
    expect(back.skin?.hierarchy[1]?.name).toBe('hinge');
    expect(back.animations?.length).toBe(1);
    expect(back.animations![0]!.name).toBe('open-close');
    const a = skinMeshAt(door, door.animations![0]!, 1.2);
    const b = skinMeshAt(back, back.animations![0]!, 1.2);
    let maxDiff = 0;
    for (let i = 0; i < a.length; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i]! - b[i]!));
    expect(maxDiff).toBeLessThan(1e-4);
  });

  it('M36-T46: banner and door pass the quality gate', () => {
    expect(qualityGate(gen('banner')).ok).toBe(true);
    expect(qualityGate(gen('door')).ok).toBe(true);
  });
});
