// G2 2D renderer (2.3.0): sprites, tilemaps and the orthographic
// camera path inside the Three.js backend. Presentation only —
// authoritative state stays in SceneData (M0); frame animation here
// mirrors the component state through the same deterministic
// FrameAnimator the runtime uses, with editor-local preview
// overrides that never write scene data.
//
// Failure honesty: a missing texture renders a magenta quad AND
// records a named error in twoDInfo/twoDStats; an out-of-range frame
// is clamped and recorded. Nothing fails silently.
import * as THREE from 'three';
import type { EntityData, SceneData, SpriteSheetDef, TilemapData, TilesetDef } from '@aether/engine-core';
import {
  FrameAnimator, assignRenderOrder, frameUvRect, tileUvRect,
  type Camera2DState, type Drawable2D,
} from '@aether/two-d';
import type { AssetResolver } from './backend.js';

export interface TwoDEntityInfo {
  entityId: string;
  kind: 'sprite' | 'tilemap';
  frame: number;
  animation: string;
  state: string | null;
  /** Assigned draw order (layer/orderInLayer/ySort resolved). */
  renderOrder: number;
  /** False when a referenced texture failed to resolve/decode. */
  textureOk: boolean;
  errors: string[];
}

export interface TwoDStats {
  active: boolean;
  sprites: number;
  tilemaps: number;
  tileQuads: number;
  textures: number;
  errors: { entityId: string; message: string }[];
}

export interface SpritePreviewOverride {
  playing?: boolean;
  speed?: number;
  forceState?: string;
  params?: Record<string, number | boolean>;
}

export interface TwoDCameraOverride {
  x: number;
  y: number;
  zoom: number;
  /** Optional vertical view size override (world units at zoom 1). */
  viewHeight?: number;
}

interface TextureEntry {
  texture: THREE.Texture;
  width: number;
  height: number;
}

export type TextureLoader = (bytes: Uint8Array) => Promise<TextureEntry>;

async function defaultTextureLoader(bytes: Uint8Array): Promise<TextureEntry> {
  const blob = new Blob([bytes as BlobPart]);
  // UV convention in @aether/two-d: v=0 at image bottom. WebGL
  // ignores UNPACK_FLIP_Y for ImageBitmap uploads, so flip at
  // decode time (imageOrientation) and upload unflipped.
  let source: ImageBitmap | HTMLCanvasElement;
  let width = 0;
  let height = 0;
  try {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'flipY' });
    source = bitmap;
    width = bitmap.width;
    height = bitmap.height;
  } catch {
    // Fallback: draw to a canvas (canvas uploads honor flipY).
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    source = canvas;
    width = bitmap.width;
    height = bitmap.height;
  }
  const texture = new THREE.CanvasTexture(source as HTMLCanvasElement);
  texture.flipY = source instanceof HTMLCanvasElement;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  return { texture, width, height };
}

/** Deterministic palette for untextured tiles (by tile id). */
export function tilePaletteColor(tileId: number): { r: number; g: number; b: number } {
  const palette = [
    [0.45, 0.65, 0.35], [0.55, 0.42, 0.28], [0.5, 0.5, 0.55], [0.7, 0.55, 0.3],
    [0.35, 0.55, 0.7], [0.75, 0.4, 0.4], [0.6, 0.6, 0.35], [0.45, 0.4, 0.6],
  ];
  const c = palette[(tileId - 1) % palette.length]!;
  return { r: c[0]!, g: c[1]!, b: c[2]! };
}

export interface TilemapGeometryData {
  positions: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  quadCount: number;
}

/**
 * Build merged quad geometry for one tilemap layer (local coords,
 * origin at tile (0,0) bottom-left). Pure data — testable headlessly.
 * `rows` is the tileset texture row count for UVs.
 */
export function buildTilemapLayerGeometry(
  data: TilemapData,
  layerIndex: number,
  tileset: TilesetDef,
  rows: number,
): TilemapGeometryData {
  const layer = data.layers[layerIndex]!;
  const ts = data.tileSize;
  let quadCount = 0;
  for (const t of layer.tiles) if (t !== 0) quadCount++;
  const positions = new Float32Array(quadCount * 4 * 3);
  const uvs = new Float32Array(quadCount * 4 * 2);
  const colors = new Float32Array(quadCount * 4 * 3);
  const indices = new Uint32Array(quadCount * 6);
  let q = 0;
  for (let ty = 0; ty < data.height; ty++) {
    for (let tx = 0; tx < data.width; tx++) {
      const id = layer.tiles[ty * data.width + tx]!;
      if (id === 0) continue;
      const x0 = tx * ts;
      const y0 = ty * ts;
      const x1 = x0 + ts;
      const y1 = y0 + ts;
      const p = q * 12;
      positions.set([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0], p);
      const uv = tileUvRect(id, tileset.columns, rows);
      uvs.set([uv.u0, uv.v0, uv.u1, uv.v0, uv.u1, uv.v1, uv.u0, uv.v1], q * 8);
      const c = tilePaletteColor(id);
      colors.set([c.r, c.g, c.b, c.r, c.g, c.b, c.r, c.g, c.b, c.r, c.g, c.b], p);
      const v = q * 4;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], q * 6);
      q++;
    }
  }
  return { positions, uvs, colors, indices, quadCount };
}

interface SpriteEntry {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  geometry: THREE.BufferGeometry;
  animator: FrameAnimator | null;
  sig: string;
  frame: number;
  state: string | null;
  errors: string[];
  preview: SpritePreviewOverride | null;
  assetId: string;
  sheet: SpriteSheetDef | null;
  rows: number;
}

interface TilemapEntry {
  meshes: THREE.Mesh[];
  sig: string;
  quadCount: number;
  errors: string[];
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export class TwoDRenderer {
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
  active = false;
  background = '#101318';
  private sprites = new Map<string, SpriteEntry>();
  private tilemaps = new Map<string, TilemapEntry>();
  private textures = new Map<string, Promise<TextureEntry | null>>();
  private textureErrors = new Map<string, string>();
  private cameraOverride: TwoDCameraOverride | null = null;
  private camState: Camera2DState = { center: { x: 0, y: 0 }, viewHeight: 12, zoom: 1, aspect: 16 / 9 };
  private layerOrder: string[] = ['Background', 'Default', 'Foreground', 'UI'];
  private pixelsPerUnit = 32;
  private loadTexture: TextureLoader;

  constructor(loadTexture: TextureLoader = defaultTextureLoader) {
    this.loadTexture = loadTexture;
    this.camera.position.set(0, 0, 10);
  }

  setCameraOverride(override: TwoDCameraOverride | null): void {
    this.cameraOverride = override;
  }

  /** Effective camera (override applied) for editor pan/zoom seeding. */
  effectiveCamera(): { x: number; y: number; zoom: number; viewHeight: number } {
    const ov = this.cameraOverride;
    return {
      x: ov?.x ?? this.camState.center.x,
      y: ov?.y ?? this.camState.center.y,
      zoom: ov?.zoom ?? this.camState.zoom,
      viewHeight: ov?.viewHeight ?? this.camState.viewHeight,
    };
  }

  setSpritePreview(entityId: string, preview: SpritePreviewOverride | null): void {
    const ent = this.sprites.get(entityId);
    if (ent) ent.preview = preview;
  }

  private resolveTexture(assetId: string, resolveAsset: AssetResolver): Promise<TextureEntry | null> {
    let p = this.textures.get(assetId);
    if (!p) {
      p = (async () => {
        const bytes = await resolveAsset(assetId);
        if (!bytes) {
          this.textureErrors.set(assetId, `texture asset '${assetId}' could not be resolved (missing asset bytes)`);
          return null;
        }
        try {
          return await this.loadTexture(bytes);
        } catch (e) {
          this.textureErrors.set(assetId, `texture asset '${assetId}' failed to decode: ${(e as Error).message}`);
          return null;
        }
      })();
      this.textures.set(assetId, p);
    }
    return p;
  }

  async sync(scene: SceneData, resolveAsset: AssetResolver, groups: Map<string, THREE.Group>): Promise<void> {
    const settings = (scene.settings?.['twoD'] ?? {}) as Record<string, unknown>;
    this.pixelsPerUnit = num(settings['pixelsPerUnit'], 32);
    this.layerOrder = Array.isArray(settings['layers']) ? (settings['layers'] as string[]) : this.layerOrder;
    this.background = typeof settings['background'] === 'string' ? settings['background'] : '#101318';
    const entities = Object.values(scene.entities);
    this.active = settings['enabled'] === true
      || entities.some((e) => e.components['SpriteRenderer'] || e.components['Tilemap'] || e.components['Camera2D']);
    if (!this.active) return;

    const seenSprites = new Set<string>();
    const seenTilemaps = new Set<string>();
    for (const entity of entities) {
      const group = groups.get(entity.id);
      if (!group) continue;
      if (entity.components['SpriteRenderer']) {
        seenSprites.add(entity.id);
        await this.syncSprite(entity, group, resolveAsset);
      }
      if (entity.components['Tilemap']) {
        seenTilemaps.add(entity.id);
        await this.syncTilemap(entity, group, resolveAsset);
      }
    }
    for (const [id, ent] of this.sprites) {
      if (!seenSprites.has(id)) {
        ent.mesh.parent?.remove(ent.mesh);
        ent.geometry.dispose();
        ent.material.dispose();
        this.sprites.delete(id);
      }
    }
    for (const [id, ent] of this.tilemaps) {
      if (!seenTilemaps.has(id)) {
        for (const m of ent.meshes) {
          m.parent?.remove(m);
          m.geometry.dispose();
          (m.material as THREE.Material).dispose();
        }
        this.tilemaps.delete(id);
      }
    }
    this.applyOrdering(scene);
    this.syncCamera(scene);
  }

  private async syncSprite(entity: EntityData, group: THREE.Group, resolveAsset: AssetResolver): Promise<void> {
    const sr = entity.components['SpriteRenderer']!;
    const texRef = sr['texture'] as { assetId?: string } | undefined;
    const assetId = texRef?.assetId ?? '';
    const sheet = (sr['sheet'] ?? null) as SpriteSheetDef | null;
    const anim = entity.components['Animator'];
    const sig = JSON.stringify({ assetId, sheet, sm: anim?.['stateMachine'] ?? null, ppu: this.pixelsPerUnit });
    let ent = this.sprites.get(entity.id);
    if (!ent || ent.sig !== sig) {
      if (ent) {
        ent.mesh.parent?.remove(ent.mesh);
        ent.geometry.dispose();
        ent.material.dispose();
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
        -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
      ]), 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      const material = new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData['entityId'] = entity.id;
      mesh.userData['twoD'] = true;
      group.add(mesh);
      let animator: FrameAnimator | null = null;
      const errors: string[] = [];
      if (sheet) {
        try {
          const sm = (anim?.['stateMachine'] ?? null) as never;
          const direct = typeof sr['animation'] === 'string' && sr['animation'] !== '' ? sr['animation'] : undefined;
          animator = new FrameAnimator(sheet, sm, direct);
        } catch (e) {
          errors.push((e as Error).message);
        }
      }
      ent = {
        mesh, material, geometry, animator, sig,
        frame: num(sr['frame'], 0), state: null, errors,
        preview: ent?.preview ?? null, assetId, sheet, rows: sheet?.rows ?? 1,
      };
      this.sprites.set(entity.id, ent);
    }
    // Texture.
    if (assetId) {
      const tex = await this.resolveTexture(assetId, resolveAsset);
      if (tex) {
        ent.material.map = tex.texture;
        ent.material.color.set('#ffffff');
        if (sheet) ent.rows = sheet.rows ?? Math.max(1, Math.floor(tex.height / sheet.frameHeight));
      } else {
        ent.material.map = null;
        ent.material.color.set('#ff00ff');
        const msg = this.textureErrors.get(assetId) ?? `texture asset '${assetId}' unresolved`;
        if (!ent.errors.includes(msg)) ent.errors.push(msg);
      }
    } else {
      ent.material.map = null;
      ent.material.color.set(typeof sr['color'] === 'string' ? sr['color'] : '#ffffff');
    }
    ent.material.needsUpdate = true;
    // Authored playback sync (mirrors skeletal syncAnimator).
    if (ent.animator) {
      const fa = ent.animator;
      fa.playing = sr['playing'] !== false && anim?.['playing'] !== false;
      fa.speed = num(sr['speed'], num(anim?.['speed'], 1));
      const params = (anim?.['parameters'] ?? {}) as Record<string, number | boolean>;
      for (const [k, v] of Object.entries(params)) {
        try { fa.setParam(k, v); } catch { /* param not in this machine */ }
      }
      const cs = anim?.['currentState'];
      if (typeof cs === 'string' && cs !== '' && cs !== fa.state && !ent.preview?.forceState) {
        try { fa.play(cs, 0); } catch { /* state not in machine */ }
      }
    } else {
      ent.frame = num(sr['frame'], 0);
    }
    this.layoutSprite(entity, ent);
  }

  private layoutSprite(entity: EntityData, ent: SpriteEntry): void {
    const sr = entity.components['SpriteRenderer']!;
    const sheet = ent.sheet;
    const w = sheet ? sheet.frameWidth / this.pixelsPerUnit : 1;
    const h = sheet ? sheet.frameHeight / this.pixelsPerUnit : 1;
    const pivotX = num(sr['pivotX'], 0.5);
    const pivotY = num(sr['pivotY'], 0.5);
    ent.mesh.scale.set(w, h, 1);
    ent.mesh.position.set((0.5 - pivotX) * w, (0.5 - pivotY) * h, ent.mesh.position.z);
    this.applyFrameUv(entity, ent);
  }

  private applyFrameUv(entity: EntityData, ent: SpriteEntry): void {
    const sr = entity.components['SpriteRenderer']!;
    const sheet = ent.sheet;
    const uvAttr = ent.geometry.getAttribute('uv') as THREE.BufferAttribute;
    if (!sheet) {
      uvAttr.setXY(0, 0, 0); uvAttr.setXY(1, 1, 0); uvAttr.setXY(2, 1, 1); uvAttr.setXY(3, 0, 1);
      uvAttr.needsUpdate = true;
      return;
    }
    const frameCount = sheet.columns * ent.rows;
    let frame = ent.frame;
    if (frame >= frameCount || frame < 0) {
      const msg = `frame ${frame} out of range (sheet has ${frameCount} frames); clamped`;
      if (!ent.errors.includes(msg)) ent.errors.push(msg);
      frame = Math.max(0, Math.min(frameCount - 1, frame));
      ent.frame = frame;
    }
    const uv = frameUvRect(frame, sheet.columns, ent.rows);
    const flipX = sr['flipX'] === true;
    const flipY = sr['flipY'] === true;
    const u0 = flipX ? uv.u1 : uv.u0;
    const u1 = flipX ? uv.u0 : uv.u1;
    const v0 = flipY ? uv.v1 : uv.v0;
    const v1 = flipY ? uv.v0 : uv.v1;
    uvAttr.setXY(0, u0, v0); uvAttr.setXY(1, u1, v0); uvAttr.setXY(2, u1, v1); uvAttr.setXY(3, u0, v1);
    uvAttr.needsUpdate = true;
  }

  private async syncTilemap(entity: EntityData, group: THREE.Group, resolveAsset: AssetResolver): Promise<void> {
    const tm = entity.components['Tilemap']!;
    const tileset = tm['tileset'] as TilesetDef | null;
    const texRef = tm['texture'] as { assetId?: string } | undefined;
    const assetId = texRef?.assetId ?? '';
    let tex: TextureEntry | null = null;
    if (assetId) tex = await this.resolveTexture(assetId, resolveAsset);
    const rows = tileset
      ? (tex ? Math.max(1, Math.floor(tex.height / tileset.tileHeight)) : Math.max(1, Math.ceil(Math.max(...tileset.tiles.map((t) => t.id)) / tileset.columns)))
      : 1;
    const sig = JSON.stringify({ tm, rows, tex: !!tex });
    const existing = this.tilemaps.get(entity.id);
    if (existing && existing.sig === sig) return;
    if (existing) {
      for (const m of existing.meshes) {
        m.parent?.remove(m);
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    }
    const errors: string[] = [];
    const meshes: THREE.Mesh[] = [];
    let quadCount = 0;
    if (!tileset) {
      errors.push('Tilemap has no tileset (nothing rendered)');
    } else {
      const data: TilemapData = {
        width: tm['width'] as number, height: tm['height'] as number,
        tileSize: tm['tileSize'] as number, layers: tm['layers'] as TilemapData['layers'],
      };
      data.layers.forEach((layer, li) => {
        const geo = buildTilemapLayerGeometry(data, li, tileset, rows);
        quadCount += geo.quadCount;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(geo.positions, 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(geo.uvs, 2));
        geometry.setAttribute('color', new THREE.BufferAttribute(geo.colors, 3));
        geometry.setIndex(new THREE.BufferAttribute(geo.indices, 1));
        const material = new THREE.MeshBasicMaterial({
          map: tex?.texture ?? null,
          vertexColors: !tex,
          transparent: true, depthWrite: false, side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData['entityId'] = entity.id;
        mesh.userData['twoD'] = true;
        mesh.userData['layerIndex'] = li;
        group.add(mesh);
        meshes.push(mesh);
      });
      if (assetId && !tex) {
        errors.push(this.textureErrors.get(assetId) ?? `tileset texture '${assetId}' unresolved; rendering palette colors`);
      }
    }
    this.tilemaps.set(entity.id, { meshes, sig, quadCount, errors });
  }

  private applyOrdering(scene: SceneData): void {
    const drawables: (Drawable2D & { apply: (order: number) => void })[] = [];
    for (const entity of Object.values(scene.entities)) {
      const pos = entity.components['Transform']?.['position'] as { y?: number } | undefined;
      const y = typeof pos?.y === 'number' ? pos.y : 0;
      const sr = entity.components['SpriteRenderer'];
      if (sr && this.sprites.has(entity.id)) {
        const ent = this.sprites.get(entity.id)!;
        drawables.push({
          id: entity.id,
          layer: typeof sr['layer'] === 'string' ? sr['layer'] : 'Default',
          orderInLayer: num(sr['orderInLayer'], 0),
          ySort: sr['ySort'] === true,
          y,
          apply: (order) => {
            ent.mesh.renderOrder = order;
            ent.mesh.position.z = order * 0.01;
          },
        });
      }
      const tm = this.tilemaps.get(entity.id);
      if (tm) {
        tm.meshes.forEach((mesh, li) => {
          drawables.push({
            id: `${entity.id}#layer${li}`,
            layer: 'Background',
            orderInLayer: li - 1000,
            ySort: false,
            y,
            apply: (order) => {
              mesh.renderOrder = order;
              mesh.position.z = order * 0.01;
            },
          });
        });
      }
    }
    for (const d of assignRenderOrder(drawables, this.layerOrder)) d.apply(d.renderOrder);
  }

  private syncCamera(scene: SceneData): void {
    const camEnt = Object.values(scene.entities).find((e) => e.components['Camera2D']);
    const cam = camEnt?.components['Camera2D'];
    if (cam) {
      this.camState.viewHeight = num(cam['viewHeight'], 12);
      this.camState.zoom = num(cam['zoom'], 1);
      if (typeof cam['camX'] === 'number' && typeof cam['camY'] === 'number') {
        this.camState.center = { x: cam['camX'], y: cam['camY'] };
      } else {
        const p = camEnt!.components['Transform']?.['position'] as { x?: number; y?: number } | undefined;
        this.camState.center = { x: num(p?.x, 0), y: num(p?.y, 0) };
      }
    }
    if (this.cameraOverride) {
      this.camState.center = { x: this.cameraOverride.x, y: this.cameraOverride.y };
      this.camState.zoom = this.cameraOverride.zoom;
    }
  }

  /** Advance frame animators and refresh the ortho frustum. */
  update(dt: number, aspect: number): void {
    if (!this.active) return;
    this.camState.aspect = aspect > 0 ? aspect : this.camState.aspect;
    const ov = this.cameraOverride;
    const viewHeight = ov?.viewHeight ?? this.camState.viewHeight;
    const zoom = ov?.zoom ?? this.camState.zoom;
    const center = ov ? { x: ov.x, y: ov.y } : this.camState.center;
    const halfY = viewHeight / (2 * zoom);
    const halfX = halfY * this.camState.aspect;
    this.camera.left = -halfX;
    this.camera.right = halfX;
    this.camera.top = halfY;
    this.camera.bottom = -halfY;
    this.camera.position.set(center.x, center.y, 10);
    this.camera.updateProjectionMatrix();
    for (const [id, ent] of this.sprites) {
      if (!ent.animator) continue;
      const fa = ent.animator;
      if (ent.preview) {
        if (ent.preview.playing !== undefined) fa.playing = ent.preview.playing;
        if (ent.preview.speed !== undefined) fa.speed = ent.preview.speed;
        if (ent.preview.params) {
          for (const [k, v] of Object.entries(ent.preview.params)) {
            try { fa.setParam(k, v); } catch { /* param absent */ }
          }
        }
        if (ent.preview.forceState && ent.preview.forceState !== fa.state) {
          try { fa.play(ent.preview.forceState, 0); } catch { /* unknown state */ }
        }
      }
      const tick = fa.update(dt);
      ent.frame = tick.frame;
      ent.state = tick.state;
      void id;
    }
  }

  /** Re-apply UVs after animation advanced (call after update). */
  refreshFrames(scene: SceneData): void {
    for (const entity of Object.values(scene.entities)) {
      const ent = this.sprites.get(entity.id);
      if (ent && entity.components['SpriteRenderer']) this.applyFrameUv(entity, ent);
    }
  }

  info(entityId: string): TwoDEntityInfo | null {
    const s = this.sprites.get(entityId);
    if (s) {
      return {
        entityId, kind: 'sprite', frame: s.frame,
        animation: s.animator ? s.animator.state : '',
        state: s.state,
        renderOrder: s.mesh.renderOrder,
        textureOk: s.assetId === '' || s.material.map !== null,
        errors: [...s.errors],
      };
    }
    const t = this.tilemaps.get(entityId);
    if (t) {
      return {
        entityId, kind: 'tilemap', frame: 0, animation: '', state: null,
        renderOrder: t.meshes[0]?.renderOrder ?? 0,
        textureOk: !t.errors.some((m) => /texture|unresolved/.test(m)),
        errors: [...t.errors],
      };
    }
    return null;
  }

  stats(): TwoDStats {
    const errors: { entityId: string; message: string }[] = [];
    for (const [id, s] of this.sprites) for (const m of s.errors) errors.push({ entityId: id, message: m });
    for (const [id, t] of this.tilemaps) for (const m of t.errors) errors.push({ entityId: id, message: m });
    return {
      active: this.active,
      sprites: this.sprites.size,
      tilemaps: this.tilemaps.size,
      tileQuads: [...this.tilemaps.values()].reduce((sum, t) => sum + t.quadCount, 0),
      textures: this.textures.size,
      errors,
    };
  }

  dispose(): void {
    for (const ent of this.sprites.values()) {
      ent.geometry.dispose();
      ent.material.dispose();
    }
    for (const ent of this.tilemaps.values()) {
      for (const m of ent.meshes) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    }
    this.sprites.clear();
    this.tilemaps.clear();
    this.active = false;
  }
}
