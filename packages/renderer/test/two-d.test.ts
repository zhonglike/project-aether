// G2 renderer 2D tests: tilemap merged geometry (counts/UV/palette),
// sprite sync + render ordering, missing-texture honesty, camera
// override, dispose. Headless: texture loading is stubbed.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { emptyScene, type EntityData, type SceneData } from '@aether/engine-core';
import { TwoDRenderer, buildTilemapLayerGeometry, tilePaletteColor } from '../src/two-d.js';

function ent(id: string, components: EntityData['components']): EntityData {
  return { id, name: id, parentId: null, tags: [], components };
}
function tf(x: number, y: number): Record<string, unknown> {
  return { position: { x, y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
}
const TILESET = { name: 't', tileWidth: 32, tileHeight: 32, columns: 2, tiles: [{ id: 1, solid: true }, { id: 2, solid: true }] };
const SHEET = {
  frameWidth: 32, frameHeight: 32, columns: 2, rows: 1,
  animations: [{ name: 'idle', frames: [0, 1], fps: 4, loop: true }],
};

function buildScene(): SceneData {
  const scene = emptyScene('scene1', 'G2 Render Test');
  scene.settings = { twoD: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background: '#102030' } };
  scene.entities['map'] = ent('map', {
    Transform: tf(0, 0),
    Tilemap: {
      tileset: structuredClone(TILESET), texture: { assetId: 'tiles' },
      width: 3, height: 2, tileSize: 1,
      layers: [{ name: 'ground', collision: true, tiles: [1, 2, 0, 0, 1, 2] }],
    },
  });
  scene.entities['hero'] = ent('hero', {
    Transform: tf(1.5, 1),
    SpriteRenderer: { texture: { assetId: 'hero' }, sheet: structuredClone(SHEET), animation: 'idle', frame: 0, flipX: false, flipY: false, layer: 'Default', orderInLayer: 5, ySort: false, pivotX: 0.5, pivotY: 0, playing: true, speed: 1, color: '#ffffff' },
  });
  scene.entities['bg'] = ent('bg', {
    Transform: tf(0.5, 1),
    SpriteRenderer: { texture: { assetId: 'hero' }, sheet: structuredClone(SHEET), animation: 'idle', frame: 1, flipX: true, flipY: false, layer: 'Background', orderInLayer: 0, ySort: false, pivotX: 0.5, pivotY: 0, playing: false, speed: 1, color: '#ffffff' },
  });
  scene.entities['cam'] = ent('cam', {
    Transform: tf(1.5, 1),
    Camera2D: { zoom: 1, viewHeight: 6, followEntityId: '', smoothing: 0, bounds: null, offsetX: 0, offsetY: 0 },
  });
  return scene;
}

function groupsFor(scene: SceneData): Map<string, THREE.Group> {
  const m = new Map<string, THREE.Group>();
  for (const id of Object.keys(scene.entities)) m.set(id, new THREE.Group());
  return m;
}

describe('buildTilemapLayerGeometry', () => {
  it('merges non-empty tiles into one quad each with correct UVs', () => {
    const data = {
      width: 3, height: 2, tileSize: 1,
      layers: [{ name: 'ground', collision: true, tiles: [1, 2, 0, 0, 1, 2] }],
    };
    const g = buildTilemapLayerGeometry(data, 0, TILESET, 1);
    expect(g.quadCount).toBe(4);
    expect(g.positions.length).toBe(4 * 4 * 3);
    expect(g.indices.length).toBe(4 * 6);
    // First quad = tile (0,0) id 1 -> atlas cell 0: u 0..0.5, v 0..1 (rows=1).
    expect([...g.uvs.slice(0, 8)]).toEqual([0, 0, 0.5, 0, 0.5, 1, 0, 1]);
    // Positions: (0,0)-(1,1).
    expect([...g.positions.slice(0, 12)]).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    // Colors carry palette (used when untextured).
    expect(tilePaletteColor(1)).not.toEqual(tilePaletteColor(2));
  });

  it('empty layer produces zero quads', () => {
    const g = buildTilemapLayerGeometry({ width: 2, height: 2, tileSize: 1, layers: [{ name: 'l', collision: false, tiles: [0, 0, 0, 0] }] }, 0, TILESET, 1);
    expect(g.quadCount).toBe(0);
  });
});

describe('TwoDRenderer', () => {
  it('syncs sprites + tilemap, orders by layer, camera from Camera2D', async () => {
    const r = new TwoDRenderer(async () => ({ texture: new THREE.Texture(), width: 64, height: 32 }));
    const scene = buildScene();
    const groups = groupsFor(scene);
    await r.sync(scene, async (id) => `mem://${id}`, groups);
    expect(r.active).toBe(true);
    const stats = r.stats();
    expect(stats.sprites).toBe(2);
    expect(stats.tilemaps).toBe(1);
    expect(stats.tileQuads).toBe(4);
    expect(stats.errors).toEqual([]);
    // Ordering: Background sprite renders before Default sprite.
    const heroInfo = r.info('hero')!;
    const bgInfo = r.info('bg')!;
    expect(bgInfo.renderOrder).toBeLessThan(heroInfo.renderOrder);
    // Camera: viewHeight 6 at aspect 16/9 -> halfY 3.
    r.update(0, 16 / 9);
    expect(r.camera.top).toBeCloseTo(3, 9);
    expect(r.camera.position.x).toBeCloseTo(1.5, 9);
    expect(r.background).toBe('#102030');
    r.dispose();
  });

  it('missing texture is an explicit named error + magenta quad, no crash', async () => {
    const r = new TwoDRenderer(async () => null);
    const scene = buildScene();
    const groups = groupsFor(scene);
    await r.sync(scene, async () => null, groups);
    const stats = r.stats();
    expect(stats.errors.some((e) => /could not be resolved|missing asset/.test(e.message))).toBe(true);
    expect(r.info('hero')!.textureOk).toBe(false);
    // Mesh still exists (magenta placeholder).
    const mesh = groups.get('hero')!.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    expect(mesh).toBeTruthy();
    const mat = mesh.material as THREE.MeshBasicMaterial;
    expect(mat.color.getHexString()).toBe('ff00ff');
    r.dispose();
  });

  it('frame animator advances frames deterministically via update', async () => {
    const r = new TwoDRenderer(async () => ({ texture: new THREE.Texture(), width: 64, height: 32 }));
    const scene = buildScene();
    const groups = groupsFor(scene);
    await r.sync(scene, async (id) => `mem://${id}`, groups);
    expect(r.info('hero')!.frame).toBe(0);
    r.update(0.3, 1); // 0.3s at 4fps -> frame index 1
    r.refreshFrames(scene);
    expect(r.info('hero')!.frame).toBe(1);
    r.update(0.3, 1); // loops back to 0
    r.refreshFrames(scene);
    expect(r.info('hero')!.frame).toBe(0);
    r.dispose();
  });

  it('camera override replaces authored camera; dispose clears state', async () => {
    const r = new TwoDRenderer(async () => ({ texture: new THREE.Texture(), width: 64, height: 32 }));
    const scene = buildScene();
    const groups = groupsFor(scene);
    await r.sync(scene, async (id) => `mem://${id}`, groups);
    r.setCameraOverride({ x: 10, y: 8, viewHeight: 20, zoom: 2 });
    r.update(0, 1);
    expect(r.camera.position.x).toBe(10);
    expect(r.camera.top).toBeCloseTo(5, 9); // 20/2/2
    r.setCameraOverride(null);
    r.update(0, 1);
    expect(r.camera.position.x).toBeCloseTo(1.5, 9);
    r.dispose();
    expect(r.stats().sprites).toBe(0);
    expect(r.stats().tilemaps).toBe(0);
    expect(r.active).toBe(false);
  });

  it('out-of-range frame is clamped and recorded', async () => {
    const r = new TwoDRenderer(async () => ({ texture: new THREE.Texture(), width: 64, height: 32 }));
    const scene = buildScene();
    (scene.entities['hero']!.components['SpriteRenderer']! as Record<string, unknown>)['frame'] = 99;
    const groups = groupsFor(scene);
    await r.sync(scene, async (id) => `mem://${id}`, groups);
    expect(r.info('hero')!.frame).toBe(1); // clamped to last frame
    expect(r.stats().errors.some((e) => /out of range/.test(e.message))).toBe(true);
    r.dispose();
  });
});
