// M3 World Builder verification: spatial correctness + auditor fault injection.
import { describe, it, expect } from 'vitest';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  serializeScene, deserializeScene, stateHash,
  sampleHeight, samplePath, bridgePiers, auditWorld,
  type SceneData, type CommandEnvelope,
} from '../src/index.js';

async function makeExecutor(): Promise<{ exec: CommandExecutor; submit: (type: string, params: Record<string, unknown>) => Promise<void> }> {
  const scene0 = emptyScene('wb-test', 'WB');
  const exec = new CommandExecutor({
    initialScene: scene0,
    persistence: new MemoryPersistence(scene0),
    registry: builtinRegistry(),
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
  });
  await exec.recover();
  let n = 0;
  const submit = async (type: string, params: Record<string, unknown>) => {
    const cmd: CommandEnvelope = { commandId: `wb-${n++}`, actor: 'owner', baseRevision: exec.revision, type, params };
    const r = await exec.submit(cmd);
    if (r.status !== 'committed') throw new Error(`${type} rejected: ${r.code} ${r.message ?? ''}`);
  };
  await submit('terrain.generate', {
    seed: 5, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 22,
    originX: -128, originZ: -128, waterLevel: 2,
  });
  return { exec, submit };
}

const ROAD_POINTS = [{ x: -90, z: -60 }, { x: -30, z: -10 }, { x: 30, z: 25 }, { x: 90, z: 70 }];

describe('M3 world builder', () => {
  it('WB-T01: road conforms to terrain with bounded grade', async () => {
    const { exec, submit } = await makeExecutor();
    await submit('world.buildRoad', { entityId: 'road1', points: ROAD_POINTS, width: 5 });
    const scene = exec.getState();
    const grid = scene.terrain.grid!;
    const samples = samplePath(ROAD_POINTS, 2);
    let prev: { h: number; dist: number } | null = null;
    let maxGrade = 0;
    for (const s of samples) {
      const h = sampleHeight(grid, s.x, s.z);
      if (prev) maxGrade = Math.max(maxGrade, Math.abs(h - prev.h) / (s.dist - prev.dist));
      prev = { h, dist: s.dist };
      // Cross profile: edges within 0.35 of centerline (flattened).
      const px = -s.dirZ, pz = s.dirX;
      const eL = sampleHeight(grid, s.x + px * 2.5, s.z + pz * 2.5);
      const eR = sampleHeight(grid, s.x - px * 2.5, s.z - pz * 2.5);
      expect(Math.abs(eL - h)).toBeLessThan(0.4);
      expect(Math.abs(eR - h)).toBeLessThan(0.4);
    }
    expect(maxGrade).toBeLessThan(0.38);
    const report = auditWorld(scene);
    expect(report.issues.filter((i) => i.objectId === 'road1')).toHaveLength(0);
  }, 30_000);

  it('WB-T02: river water sits below banks and above a descending bed', async () => {
    const { exec, submit } = await makeExecutor();
    const pts = [{ x: -100, z: 80 }, { x: -40, z: 40 }, { x: 20, z: 10 }, { x: 80, z: -30 }];
    await submit('world.buildRiver', { entityId: 'river1', points: pts, width: 6, depth: 2.4 });
    const scene = exec.getState();
    const grid = scene.terrain.grid!;
    const river = scene.entities['river1']!.components['River']!;
    const wl = river['waterLevel'] as number;
    const samples = samplePath(pts, 2);
    let prevBed = Infinity;
    for (const s of samples) {
      const bed = sampleHeight(grid, s.x, s.z);
      const px = -s.dirZ, pz = s.dirX;
      const bank = Math.min(
        sampleHeight(grid, s.x + px * 4.5, s.z + pz * 4.5),
        sampleHeight(grid, s.x - px * 4.5, s.z - pz * 4.5),
      );
      expect(wl).toBeLessThan(bank);
      expect(bed).toBeLessThanOrEqual(prevBed + 0.05); // descending bed
      prevBed = bed;
    }
    expect(auditWorld(scene).issues.filter((i) => i.objectId === 'river1')).toHaveLength(0);
  }, 30_000);

  it('WB-T03: bridge deck clears terrain, ends connect, piers grounded', async () => {
    const { exec, submit } = await makeExecutor();
    await submit('world.buildRiver', { entityId: 'river1', points: [{ x: -60, z: 0 }, { x: 60, z: 0 }], width: 8, depth: 3 });
    await submit('world.buildBridge', { entityId: 'bridge1', from: { x: 0, z: -14 }, to: { x: 0, z: 14 }, width: 4 });
    const scene = exec.getState();
    const grid = scene.terrain.grid!;
    const bridge = scene.entities['bridge1']!.components['Bridge']!;
    const deck = bridge['deckHeight'] as number;
    expect(deck - sampleHeight(grid, 0, -14)).toBeLessThan(2.4);
    expect(deck - sampleHeight(grid, 0, 14)).toBeLessThan(2.4);
    const piers = bridgePiers(grid, { x: 0, z: -14 }, { x: 0, z: 14 }, 8);
    expect(piers.length).toBeGreaterThan(0);
    for (const p of piers) expect(deck - 0.4).toBeGreaterThan(p.groundY);
    const report = auditWorld(scene);
    expect(report.issues.filter((i) => i.objectId === 'bridge1')).toHaveLength(0);
  }, 30_000);

  it('WB-T04: building on a slope is grounded with a reaching foundation', async () => {
    const { exec, submit } = await makeExecutor();
    await submit('world.placeBuilding', { entityId: 'house1', x: 20, z: -30, rotationY: 25, width: 7, depth: 6, height: 3.4 });
    const scene = exec.getState();
    const report = auditWorld(scene);
    expect(report.issues.filter((i) => i.objectId === 'house1')).toHaveLength(0);
    const b = scene.entities['house1']!.components['Building']!;
    expect(b['foundationDepth'] as number).toBeGreaterThanOrEqual(0.5);
  }, 30_000);

  // Explicit timeout: town generation ×2 + full audit takes ~3.2s alone and
  // ~5.9s under parallel suite load on the 1.5-core VM, exceeding vitest's
  // 5s default (P3 re-verification 2026-12-04). Budget only; assertions unchanged.
  it('WB-T05: town generation is deterministic and audits clean', async () => {
    const a = await makeExecutor();
    await a.submit('world.generateTown', { prefix: 'town', cx: 0, cz: 0, radius: 55, seed: 3, buildingCount: 9 });
    const b = await makeExecutor();
    await b.submit('world.generateTown', { prefix: 'town', cx: 0, cz: 0, radius: 55, seed: 3, buildingCount: 9 });
    expect(stateHash(a.exec.getState())).toBe(stateHash(b.exec.getState()));
    const scene = a.exec.getState();
    const houses = Object.values(scene.entities).filter((e) => e.components['Building']);
    expect(houses.length).toBeGreaterThanOrEqual(5);
    const report = auditWorld(scene);
    expect(report.checked.buildings).toBe(houses.length);
    expect(report.issues.filter((i) => i.severity === 'error')).toHaveLength(0);
  }, 30_000);

  it('WB-T06: auditor detects injected spatial errors with evidence', async () => {
    const { exec, submit } = await makeExecutor();
    await submit('world.placeBuilding', { entityId: 'house1', x: -20, z: 20, width: 6, depth: 5, height: 3 });
    await submit('world.placeBuilding', { entityId: 'house2', x: 30, z: 40, width: 6, depth: 5, height: 3 });
    // Inject via commands (getState returns a clone): float house1,
    // overlap house2 onto house1, tree inside house2.
    const scene = exec.getState();
    const p1 = scene.entities['house1']!.components['Transform']!['position'] as { x: number; y: number; z: number };
    await submit('component.set', { entityId: 'house1', componentType: 'Transform', fields: { position: { x: p1.x, y: p1.y + 3, z: p1.z } } });
    const p2 = scene.entities['house2']!.components['Transform']!['position'] as { x: number; y: number; z: number };
    await submit('component.set', { entityId: 'house2', componentType: 'Transform', fields: { position: { x: -19, y: p2.y, z: 21 } } });
    await submit('entity.create', { entityId: 'tree-x', name: 'tree-x' });
    await submit('component.set', { entityId: 'tree-x', componentType: 'Transform', fields: { position: { x: -19, y: sampleHeight(scene.terrain.grid!, -19, 21), z: 21 } } });
    await submit('component.set', { entityId: 'tree-x', componentType: 'MeshRenderer', fields: { primitive: 'tree' } });

    const report = auditWorld(exec.getState());
    const types = report.issues.map((i) => i.type);
    expect(types).toContain('BUILDING_FLOATING');
    expect(types).toContain('BUILDING_OVERLAP');
    expect(types).toContain('VEGETATION_IN_BUILDING');
    const floating = report.issues.find((i) => i.type === 'BUILDING_FLOATING')!;
    expect(floating.objectId).toBe('house1');
    expect(floating.evidence).toContain('above lowest corner');
    expect(floating.fix.length).toBeGreaterThan(10);
    expect(report.ok).toBe(false);
  }, 30_000);

  it('WB-T07: fixing detected errors makes the re-audit clean', async () => {
    const { exec, submit } = await makeExecutor();
    await submit('world.placeBuilding', { entityId: 'house1', x: -20, z: 20, width: 6, depth: 5, height: 3 });
    const p1 = exec.getState().entities['house1']!.components['Transform']!['position'] as { x: number; y: number; z: number };
    await submit('component.set', { entityId: 'house1', componentType: 'Transform', fields: { position: { x: p1.x, y: p1.y + 3, z: p1.z } } });
    expect(auditWorld(exec.getState()).issues.some((i) => i.type === 'BUILDING_FLOATING')).toBe(true);
    // Fix: delete + re-place at the same spot (re-flattens pad, re-grounds).
    await submit('entity.delete', { entityId: 'house1' });
    await submit('world.placeBuilding', { entityId: 'house1', x: -20, z: 20, width: 6, depth: 5, height: 3 });
    const report = auditWorld(exec.getState());
    expect(report.issues.filter((i) => i.objectId === 'house1')).toHaveLength(0);
    expect(report.ok).toBe(true);
  }, 30_000);

  it('WB-T08: world survives serialization round-trip with identical audit', async () => {
    const { exec, submit } = await makeExecutor();
    // River + lake first, then the town conforms to the final terrain.
    await submit('world.buildRiver', { entityId: 'river1', points: [{ x: -90, z: 60 }, { x: 0, z: 30 }, { x: 90, z: 55 }], width: 6 });
    await submit('world.buildLake', { entityId: 'lake1', cx: -60, cz: -60, radius: 16, depth: 3 });
    await submit('world.generateTown', { prefix: 'town', cx: 10, cz: -5, radius: 50, seed: 9, buildingCount: 7 });
    const before = exec.getState();
    const restored = deserializeScene(serializeScene(before)) as SceneData;
    expect(stateHash(restored)).toBe(stateHash(before));
    const a1 = auditWorld(before);
    const a2 = auditWorld(restored);
    expect(a2.issues).toHaveLength(a1.issues.length);
    expect(a1.issues.filter((i) => i.severity === 'error')).toHaveLength(0);
  }, 30_000);

  it('WB-T09 (IT-02): terrain change flags road, rebuild re-conforms it', async () => {
    const { exec, submit } = await makeExecutor();
    await submit('world.buildRoad', { entityId: 'road1', points: ROAD_POINTS, width: 5 });
    expect(auditWorld(exec.getState()).issues.filter((i) => i.objectId === 'road1')).toHaveLength(0);
    // Raise a hill across the road.
    await submit('terrain.brush', { mode: 'raise', cx: 0, cz: 7, radius: 14, strength: 7 });
    const flagged = auditWorld(exec.getState()).issues.filter((i) => i.objectId === 'road1');
    expect(flagged.length).toBeGreaterThan(0);
    // Rebuild: delete + build again with same points.
    await submit('entity.delete', { entityId: 'road1' });
    await submit('world.buildRoad', { entityId: 'road1', points: ROAD_POINTS, width: 5 });
    const after = auditWorld(exec.getState()).issues.filter((i) => i.objectId === 'road1');
    expect(after.filter((i) => i.severity === 'error')).toHaveLength(0);
  }, 30_000);

  it('WB-T10: lake water stays below its rim', async () => {
    const { exec, submit } = await makeExecutor();
    await submit('world.buildLake', { entityId: 'lake1', cx: 40, cz: 50, radius: 18, depth: 3 });
    const scene = exec.getState();
    const grid = scene.terrain.grid!;
    const lake = scene.entities['lake1']!.components['WaterBody']!;
    const wl = lake['waterLevel'] as number;
    let rimMin = Infinity;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      rimMin = Math.min(rimMin, sampleHeight(grid, 40 + Math.cos(a) * 18, 50 + Math.sin(a) * 18));
    }
    expect(wl).toBeLessThan(rimMin);
    expect(auditWorld(scene).issues.filter((i) => i.objectId === 'lake1')).toHaveLength(0);
  }, 30_000);
});
