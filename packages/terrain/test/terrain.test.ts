// M1 terrain tests: generation determinism, brushes, splat, erosion,
// commands + persistence, migration, chunk geometry, scatter, heightmap IO.
import { describe, it, expect } from 'vitest';
import {
  emptyScene, serializeScene, deserializeScene, CommandExecutor, MemoryPersistence, builtinRegistry,
  generateTerrain, terrainFromDescription, applyBrush, paintSplat, getSplat, getVertex,
  sampleHeight, sampleSlope, gridToArray, thermalErosion, computeSplat, createGrid,
  setVertex, carveChannel, flattenPath, CURRENT_FORMAT_VERSION,
} from '@aether/engine-core';
import { buildChunkGeometry, buildAllChunks, lodForDistance, scatter, exportHeightmapPng, importHeightmapPng, exportHeightmapJson, importHeightmapJson } from '../src/index.js';

const GEN = { seed: 42, preset: 'mountains' as const, width: 65, depth: 65, cellSize: 2, amplitude: 40, originX: -64, originZ: -64, waterLevel: 3 };

describe('M1 terrain generation', () => {
  it('TER-T01: generation is deterministic and non-flat (real geometry)', () => {
    const a = generateTerrain(GEN);
    const b = generateTerrain(GEN);
    expect(gridToArray(a)).toEqual(gridToArray(b));
    const heights = gridToArray(a);
    const min = Math.min(...heights), max = Math.max(...heights);
    expect(max - min).toBeGreaterThan(15); // mountains actually rise
    const distinct = new Set(heights.map((h) => h.toFixed(2)));
    expect(distinct.size).toBeGreaterThan(500); // not a flat/quantized fake
  });

  it('TER-T02: presets differ; island edges sink below water', () => {
    const island = generateTerrain({ ...GEN, preset: 'island', waterLevel: 4 });
    expect(sampleHeight(island, -64, -64)).toBeLessThan(4);
    expect(sampleHeight(island, 0, 0)).toBeGreaterThan(4);
    const plains = generateTerrain({ ...GEN, preset: 'plains', amplitude: 6 });
    const ph = gridToArray(plains);
    expect(Math.max(...ph) - Math.min(...ph)).toBeLessThan(3);
  });

  it('TER-T03: thermal erosion reduces extreme spikes', () => {
    const grid = createGrid(33, 33, 1, 0, 0);
    setVertex(grid, 16, 16, 30);
    const before = getVertex(grid, 16, 16);
    thermalErosion(grid, 30);
    expect(getVertex(grid, 16, 16)).toBeLessThan(before - 5);
    expect(getVertex(grid, 17, 16)).toBeGreaterThan(0.5); // material moved downhill
  });

  it('TER-T04: splat weights sum to 1; snow on peaks, sand at waterline', () => {
    const grid = generateTerrain(GEN);
    for (let z = 0; z < grid.depth; z += 7) {
      for (let x = 0; x < grid.width; x += 7) {
        const s = getSplat(grid, x, z);
        expect(s[0] + s[1] + s[2] + s[3]).toBeCloseTo(1, 5);
      }
    }
    // Find highest vertex: snow dominant or rock; lowest: sand dominant.
    let hi = { x: 0, z: 0, h: -Infinity }, lo = { x: 0, z: 0, h: Infinity };
    for (let z = 0; z < grid.depth; z++) for (let x = 0; x < grid.width; x++) {
      const h = getVertex(grid, x, z);
      if (h > hi.h) hi = { x, z, h };
      if (h < lo.h) lo = { x, z, h };
    }
    const hiSplat = getSplat(grid, hi.x, hi.z);
    expect(hiSplat[3] + hiSplat[1]).toBeGreaterThan(0.5);
    if (lo.h <= 3.4) expect(getSplat(grid, lo.x, lo.z)[2]).toBeGreaterThan(0.5);
  });

  it('TER-T05: brushes raise/lower/smooth/flatten/cut with falloff', () => {
    const grid = generateTerrain({ ...GEN, preset: 'plains', amplitude: 2 });
    const before = sampleHeight(grid, 0, 0);
    applyBrush(grid, { mode: 'raise', cx: 0, cz: 0, radius: 10, strength: 5 });
    expect(sampleHeight(grid, 0, 0)).toBeGreaterThan(before + 3);
    expect(sampleHeight(grid, 30, 30)).toBeLessThan(before + 1); // outside radius untouched-ish
    applyBrush(grid, { mode: 'flatten', cx: 0, cz: 0, radius: 12, strength: 1, targetHeight: 8 });
    expect(sampleHeight(grid, 0, 0)).toBeCloseTo(8, 0);
    const center = sampleHeight(grid, 0, 0);
    applyBrush(grid, { mode: 'lower', cx: 0, cz: 0, radius: 8, strength: 3 });
    expect(sampleHeight(grid, 0, 0)).toBeLessThan(center - 1.5);
    applyBrush(grid, { mode: 'cut', cx: 0, cz: 0, radius: 20, strength: 1, targetHeight: 2 });
    expect(sampleHeight(grid, 0, 0)).toBeLessThanOrEqual(2.6);
  });

  it('TER-T06: paint splat changes dominant layer', () => {
    const grid = generateTerrain({ ...GEN, preset: 'plains', amplitude: 2 });
    paintSplat(grid, 2, 0, 0, 10, 1);
    const vx = Math.round((0 - grid.originX) / grid.cellSize);
    const vz = Math.round((0 - grid.originZ) / grid.cellSize);
    expect(getSplat(grid, vx, vz)[2]).toBeGreaterThan(0.6);
  });

  it('TER-T07: carveChannel lowers a riverbed; flattenPath levels a road', () => {
    const grid = generateTerrain({ ...GEN, preset: 'hills', amplitude: 12 });
    const before = sampleHeight(grid, 0, 0);
    carveChannel(grid, [{ x: -40, z: 0 }, { x: 40, z: 0 }], 3, 2.5);
    expect(sampleHeight(grid, 0, 0)).toBeLessThan(before - 1);
    const grid2 = generateTerrain({ ...GEN, preset: 'hills', amplitude: 12 });
    flattenPath(grid2, [{ x: -40, z: -20 }, { x: 40, z: -20 }], 3, 1);
    const slopes = [-30, -10, 10, 30].map((x) => sampleSlope(grid2, x, -20));
    expect(Math.max(...slopes)).toBeLessThan(0.35);
  });

  it('TER-T08: description generation maps keywords to presets/features', () => {
    const r = terrainFromDescription('生成一个具有雪山、森林、山谷和河流的开放世界');
    expect(r.params.preset).toBe('mountains');
    expect(r.features).toContain('forest');
    expect(r.features).toContain('river');
    const island = terrainFromDescription('a tropical island with a lake');
    expect(island.params.preset).toBe('island');
    expect(island.features).toContain('lake');
  });
});

describe('M1 terrain commands + persistence', () => {
  it('TER-T09: generate -> brush -> undo/redo -> serialize round-trip identical', async () => {
    const scene = emptyScene('ter-scene', 'Terrain Test');
    const ex = new CommandExecutor({ initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene), initialGrants: { owner: ['scene.edit', 'scene.force-undo'] } });
    await ex.recover();
    const r1 = await ex.submit({ commandId: 't1', actor: 'owner', baseRevision: 0, type: 'terrain.generate', params: { ...GEN } });
    expect(r1.status).toBe('committed');
    const h1 = sampleHeight(ex.getState().terrain.grid!, 0, 0);
    const r2 = await ex.submit({ commandId: 't2', actor: 'owner', baseRevision: 1, type: 'terrain.brush', params: { mode: 'raise', cx: 0, cz: 0, radius: 12, strength: 6 } });
    expect(r2.status).toBe('committed');
    expect(sampleHeight(ex.getState().terrain.grid!, 0, 0)).toBeGreaterThan(h1 + 2);
    await ex.undo('owner');
    expect(sampleHeight(ex.getState().terrain.grid!, 0, 0)).toBeCloseTo(h1, 5);
    await ex.redo('owner');
    expect(sampleHeight(ex.getState().terrain.grid!, 0, 0)).toBeGreaterThan(h1 + 2);
    const json = serializeScene(ex.getState());
    const back = deserializeScene(json);
    expect(gridToArray(back.terrain.grid!)).toEqual(gridToArray(ex.getState().terrain.grid!));
    expect(back.formatVersion).toBe(CURRENT_FORMAT_VERSION);
  });

  it('TER-T10: v1 sparse terrain migrates to v2 grid preserving heights', () => {
    const v1 = {
      formatVersion: 1, sceneId: 'old', name: 'Old', settings: {}, entities: {},
      terrain: { heights: { '2,3': 7.5, '5,3': 9, '2,6': 1 } },
    };
    const migrated = deserializeScene(JSON.stringify(v1));
    expect(migrated.formatVersion).toBe(2);
    expect(migrated.terrain.grid).toBeDefined();
    expect(sampleHeight(migrated.terrain.grid!, 2, 3)).toBeCloseTo(7.5, 5);
    expect(sampleHeight(migrated.terrain.grid!, 5, 3)).toBeCloseTo(9, 5);
  });

  it('TER-T11: brush without terrain is rejected; placeOnTerrain follows grid', async () => {
    const scene = emptyScene('ter-scene2', 'Terrain Test 2');
    const ex = new CommandExecutor({ initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene), initialGrants: { owner: ['scene.edit', 'scene.force-undo'] } });
    await ex.recover();
    const bad = await ex.submit({ commandId: 'b1', actor: 'owner', baseRevision: 0, type: 'terrain.brush', params: { mode: 'raise', cx: 0, cz: 0, radius: 5, strength: 1 } });
    expect(bad.status).toBe('rejected');
    await ex.submit({ commandId: 'g1', actor: 'owner', baseRevision: 0, type: 'terrain.generate', params: { ...GEN } });
    await ex.submit({ commandId: 'e1', actor: 'owner', baseRevision: 1, type: 'entity.create', params: { entityId: 'p1', name: 'P' } });
    const placed = await ex.submit({ commandId: 'e2', actor: 'owner', baseRevision: 2, type: 'entity.placeOnTerrain', params: { entityId: 'p1', x: 10, z: -6 } });
    expect(placed.status).toBe('committed');
    const pos = ex.getState().entities['p1']!.components['Transform']!['position'] as { y: number };
    expect(pos.y).toBeCloseTo(sampleHeight(ex.getState().terrain.grid!, 10, -6), 5);
  });
});

describe('M1 chunk geometry + scatter + IO', () => {
  it('TER-T12: chunk geometry heights match the heightfield (not a textured plane)', () => {
    const grid = generateTerrain(GEN);
    const geo = buildChunkGeometry(grid, 0, 0, 0);
    expect(geo.triangleCount).toBeGreaterThan(32 * 32 * 2);
    // Surface vertices (first 33x33) must sit exactly on the heightfield;
    // skirt vertices sit exactly skirtDepth below their border vertex.
    const surfaceCount = 33 * 33;
    for (let i = 0; i < surfaceCount; i += 37) {
      const x = geo.positions[i * 3]!, y = geo.positions[i * 3 + 1]!, z = geo.positions[i * 3 + 2]!;
      expect(Math.abs(y - sampleHeight(grid, x, z))).toBeLessThan(1e-4);
    }
    const skirtDepth = grid.cellSize * 1.5;
    for (let i = surfaceCount; i < geo.vertexCount; i += 11) {
      const x = geo.positions[i * 3]!, y = geo.positions[i * 3 + 1]!, z = geo.positions[i * 3 + 2]!;
      expect(Math.abs((sampleHeight(grid, x, z) - y) - skirtDepth)).toBeLessThan(1e-4);
    }
    const lod2 = buildChunkGeometry(grid, 0, 0, 2);
    expect(lod2.vertexCount).toBeLessThan(geo.vertexCount / 3);
    expect(lodForDistance(10, 2)).toBe(0);
    expect(lodForDistance(10000, 2)).toBe(3);
  });

  it('TER-T13: scatter respects slope/layer/spacing rules and is deterministic', () => {
    const grid = generateTerrain(GEN);
    const a = scatter(grid, 7);
    const b = scatter(grid, 7);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(20);
    for (const p of a) {
      expect(Math.abs(p.y - sampleHeight(grid, p.x, p.z))).toBeLessThan(0.01);
      if (p.kind === 'tree') expect(sampleSlope(grid, p.x, p.z)).toBeLessThanOrEqual(0.55);
    }
    const trees = a.filter((p) => p.kind === 'tree');
    for (let i = 0; i < trees.length; i++) {
      for (let j = i + 1; j < trees.length; j++) {
        expect(Math.hypot(trees[i]!.x - trees[j]!.x, trees[i]!.z - trees[j]!.z)).toBeGreaterThanOrEqual(3.4);
      }
    }
  });

  it('TER-T14: heightmap PNG + JSON round-trips', () => {
    const grid = generateTerrain({ ...GEN, width: 33, depth: 33 });
    const exp = exportHeightmapPng(grid);
    const back = importHeightmapPng(exp.png, grid.cellSize, exp.minHeight, exp.maxHeight, grid.originX, grid.originZ);
    const a = gridToArray(grid), b = gridToArray(back);
    for (let i = 0; i < a.length; i += 13) {
      expect(Math.abs(a[i]! - b[i]!)).toBeLessThan((exp.maxHeight - exp.minHeight) / 60000 + 1e-6);
    }
    const jsonBack = importHeightmapJson(exportHeightmapJson(grid));
    expect(gridToArray(jsonBack)).toEqual(a);
  });

  it('TER-T15: large terrain (257x257) chunk build performance', () => {
    const t0 = performance.now();
    const grid = generateTerrain({ seed: 9, preset: 'mountains', width: 257, depth: 257, cellSize: 2, amplitude: 50, originX: -256, originZ: -256 });
    const genMs = performance.now() - t0;
    const t1 = performance.now();
    const chunks = buildAllChunks(grid, { x: 0, z: 0 });
    const buildMs = performance.now() - t1;
    const tris = chunks.reduce((s, c) => s + c.triangleCount, 0);
    console.log(`[TER-T15] 257x257 generate ${genMs.toFixed(0)}ms, chunk build ${buildMs.toFixed(0)}ms, chunks ${chunks.length}, triangles ${tris}`);
    expect(chunks.length).toBe(64);
    expect(buildMs).toBeLessThan(5000);
  }, 60_000);
});
