// M26 Perf Lab — static render-cost estimation from SceneData.
// This is an ESTIMATE (labeled as such in reports): it counts what the
// Three backend will submit (one draw per mesh, shadow pass doubles
// casters) without a GL context. Browser runs replace these numbers
// with renderer.info measurements; the estimate exists so headless
// benchmarks still report draw-call/triangle scale honestly.
import type { SceneData } from '@aether/engine-core';
import { buildAllChunks } from '@aether/terrain';
import type { QualitySettings } from './presets.js';

/** Triangle counts of the backend's built-in primitives (three-backend.ts). */
export const PRIMITIVE_TRIANGLES: Record<string, { triangles: number; meshes: number }> = {
  box: { triangles: 12, meshes: 1 },
  sphere: { triangles: 20 * 14 * 2 - 20 * 2, meshes: 1 }, // SphereGeometry(0.5,20,14) ≈ 520
  cone: { triangles: 16 * 2, meshes: 1 },
  cylinder: { triangles: 16 * 4, meshes: 1 },
  capsule: { triangles: 14 * 6 * 2 + 14 * 2, meshes: 1 },
  tree: { triangles: 8 * 4 + 10 * 2 + 10 * 2, meshes: 3 },
  bush: { triangles: 12 * 9 * 2 * 2, meshes: 2 },
  rock: { triangles: 80, meshes: 1 },
  avatar: { triangles: 14 * 6 * 2 + 16 * 12 * 2, meshes: 2 },
  plane: { triangles: 2, meshes: 1 },
};

export interface RenderEstimate {
  kind: 'estimate';
  drawCalls: number;
  shadowDrawCalls: number;
  triangles: number;
  terrainTriangles: number;
  terrainChunks: number;
  meshEntities: number;
  /** Estimated GPU texture memory: shadow map + material textures. */
  textureMemoryBytes: number;
  shadowMapBytes: number;
  /** Framebuffer bytes at 1920x1080 * pixelRatio^2 (color+depth estimate). */
  framebufferBytes: number;
  notes: string[];
}

export function estimateRender(scene: SceneData, quality: QualitySettings, camera = { x: 0, z: 0 }): RenderEstimate {
  let drawCalls = 0;
  let shadowDrawCalls = 0;
  let triangles = 0;
  let meshEntities = 0;
  const notes: string[] = [
    'Static estimate from scene graph (no GL context); browser runs report measured renderer.info values.',
  ];
  for (const e of Object.values(scene.entities)) {
    if (e.visible === false) continue;
    const mr = e.components['MeshRenderer'];
    if (mr) {
      meshEntities++;
      const primitive = typeof mr['primitive'] === 'string' && mr['primitive'] ? (mr['primitive'] as string) : 'box';
      const spec = PRIMITIVE_TRIANGLES[primitive] ?? PRIMITIVE_TRIANGLES['box']!;
      const meshRef = mr['mesh'] as { assetId?: string } | undefined;
      if (meshRef?.assetId) {
        // GLB asset: unknown triangle count without parsing; count 1 draw
        // and flag the gap instead of inventing a number.
        drawCalls += 1;
        if (quality.shadows && mr['castShadow'] !== false) shadowDrawCalls += 1;
        notes.push(`entity ${e.id}: GLB asset triangles not estimated (asset ${meshRef.assetId})`);
      } else {
        drawCalls += spec.meshes;
        triangles += spec.triangles;
        if (quality.shadows && mr['castShadow'] !== false) shadowDrawCalls += spec.meshes;
      }
    }
    // World structures (M3) submit their own meshes.
    if (e.components['Road'] || e.components['River']) { drawCalls += 1; triangles += 200; }
    if (e.components['Bridge']) { drawCalls += 4; triangles += 120; }
    if (e.components['Building']) { drawCalls += 5; triangles += 80; }
    if (e.components['WaterBody']) { drawCalls += 1; triangles += 2; }
  }
  let terrainTriangles = 0;
  let terrainChunks = 0;
  if (scene.terrain?.grid) {
    const chunks = buildAllChunks(scene.terrain.grid, camera);
    terrainChunks = chunks.length;
    for (const c of chunks) terrainTriangles += c.indices.length / 3;
    drawCalls += terrainChunks;
    if (quality.shadows) shadowDrawCalls += terrainChunks;
    triangles += terrainTriangles;
    if (scene.terrain.grid.waterLevel !== undefined) drawCalls += 1;
  }
  const shadowMapBytes = quality.shadows ? quality.shadowMapSize * quality.shadowMapSize * 4 : 0;
  const framebufferBytes = Math.round(1920 * 1080 * quality.pixelRatio * quality.pixelRatio * 8);
  // Material textures: environment PMREM (~256^2*6*4B) + per-material maps
  // are procedural in this engine; count env + shadow as the floor.
  const textureMemoryBytes = shadowMapBytes + 256 * 256 * 6 * 4;
  return {
    kind: 'estimate',
    drawCalls: drawCalls + shadowDrawCalls,
    shadowDrawCalls,
    triangles,
    terrainTriangles,
    terrainChunks,
    meshEntities,
    textureMemoryBytes,
    shadowMapBytes,
    framebufferBytes,
    notes,
  };
}
