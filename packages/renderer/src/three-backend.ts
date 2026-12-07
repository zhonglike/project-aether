// Three.js WebGL2 backend. WebGPU/ray-tracing/upscaling are reported honestly
// as unsupported on this backend (native/WebGPU backends are separate slots).
import * as THREE from 'three';
import { SkeletalAnimator, type SkeletalEntityInfo, type AnimationPreviewOverride } from './skeletal-animation.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { EntityData, SceneData } from '@aether/engine-core';
import type { AssetResolver, BackendCapabilities, IRenderBackend, QualitySettings, RenderStats } from './backend.js';
import { makeMaterial } from './materials.js';
import { buildMaterial, captureShaderDiagnostics, resolveMaterialDef, sceneMaterials, type BuiltMaterial } from './material-def.js';
import type { ShaderDiagnostic } from './shader-graph.js';
import { TerrainRenderer } from './terrain-mesh.js';
import { WorldRenderer } from './world-mesh.js';
import { VoxelRenderer, type VoxelRenderStats } from './voxel-renderer.js';
import { TwoDRenderer, type SpritePreviewOverride, type TwoDCameraOverride, type TwoDEntityInfo, type TwoDStats } from './two-d.js';

interface Vec3 { x: number; y: number; z: number }

/**
 * Frame timer replacing the deprecated Three.js Clock class
 * windows-fix 8). Semantics preserved: getDelta() returns seconds
 * since the previous call (first call returns 0) and accumulates
 * into elapsedTime, which render() reads after getDelta().
 */
export class FrameClock {
  elapsedTime = 0;
  private lastMs: number | null = null;

  getDelta(nowMs: number = performance.now()): number {
    if (this.lastMs === null) {
      this.lastMs = nowMs;
      return 0;
    }
    const dt = Math.max(0, (nowMs - this.lastMs) / 1000);
    this.lastMs = nowMs;
    this.elapsedTime += dt;
    return dt;
  }
}

/** Built-in primitive meshes (M1 scatter / M3 placement without assets). */
export function buildPrimitive(kind: string | undefined, material: THREE.Material): THREE.Object3D {
  switch (kind) {
    case 'sphere': return new THREE.Mesh(new THREE.SphereGeometry(0.5, 20, 14), material);
    case 'cone': return new THREE.Mesh(new THREE.ConeGeometry(0.5, 1, 16), material);
    case 'cylinder': return new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 16), material);
    case 'rock': {
      const geo = new THREE.IcosahedronGeometry(0.6, 1);
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const n = 1 + 0.22 * Math.sin(x * 12.9 + y * 7.7 + z * 5.3);
        pos.setXYZ(i, x * n, y * n * 0.8, z * n);
      }
      geo.computeVertexNormals();
      return new THREE.Mesh(geo, material);
    }
    case 'tree': {
      const g = new THREE.Group();
      const trunkMat = new THREE.MeshStandardMaterial({ color: '#5a4030', roughness: 0.95 });
      const leafMat = new THREE.MeshStandardMaterial({ color: '#2f6b2f', roughness: 0.9 });
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 1.1, 8), trunkMat);
      trunk.position.y = 0.55;
      const cone1 = new THREE.Mesh(new THREE.ConeGeometry(0.85, 1.7, 10), leafMat);
      cone1.position.y = 1.7;
      const cone2 = new THREE.Mesh(new THREE.ConeGeometry(0.6, 1.3, 10), leafMat);
      cone2.position.y = 2.6;
      g.add(trunk, cone1, cone2);
      g.userData['keepMaterial'] = true;
      return g;
    }
    case 'bush': {
      const g = new THREE.Group();
      const leafMat = new THREE.MeshStandardMaterial({ color: '#3d7a35', roughness: 0.9 });
      const s1 = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 9), leafMat);
      s1.position.y = 0.35;
      const s2 = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 9), leafMat);
      s2.position.set(0.3, 0.5, 0.15);
      g.add(s1, s2);
      g.userData['keepMaterial'] = true;
      return g;
    }
    case 'capsule': {
      // M6 avatar: capsule body + head sphere (procedural character stand-in;
      // skeletal GLTF animation is M31/M16 territory, state machine in runtime).
      const g = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({ color: '#2e5f8a', roughness: 0.75 });
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.85, 6, 14), bodyMat);
      body.position.y = 0.05;
      const headMat = new THREE.MeshStandardMaterial({ color: '#e8c39e', roughness: 0.7 });
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 12), headMat);
      head.position.y = 0.82;
      g.add(body, head);
      g.userData['keepMaterial'] = true;
      return g;
    }
    case 'crystal': {
      const geo = new THREE.OctahedronGeometry(0.4, 0);
      geo.scale(0.7, 1.5, 0.7);
      const mat = new THREE.MeshStandardMaterial({
        color: '#7fd4ff', roughness: 0.15, metalness: 0.1,
        emissive: '#1c5f86', emissiveIntensity: 0.7, transparent: true, opacity: 0.92,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData['keepMaterial'] = true;
      return mesh;
    }
    default: return new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  }
}

function vec3(v: unknown, fallback: Vec3): Vec3 {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return {
      x: typeof o['x'] === 'number' ? o['x'] : fallback.x,
      y: typeof o['y'] === 'number' ? o['y'] : fallback.y,
      z: typeof o['z'] === 'number' ? o['z'] : fallback.z,
    };
  }
  return fallback;
}

export class ThreeBackend implements IRenderBackend {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private groups = new Map<string, THREE.Group>();
  /** G3: skeletal animation (per-entity clones + mixers + state machines). */
  private skeletal = new SkeletalAnimator();
  /** G2: 2D sprites/tilemaps + orthographic camera path. */
  private twoD = new TwoDRenderer();
  private clock = new FrameClock();
  private lastFrameMs = 0;
  private fpsEma = 60;
  private grid: THREE.GridHelper;
  private raycaster = new THREE.Raycaster();
  /** Editor camera override (orbit). When null, scene Camera component is used. */
  editorCamera: THREE.PerspectiveCamera | null = null;
  showGrid = true;
  onShaderDiagnostics: ((d: ShaderDiagnostic[]) => void) | null = null;
  private builtMaterials: BuiltMaterial[] = [];
  private sceneSettings: Record<string, unknown> = {};
  private terrain = new TerrainRenderer();
  private world = new WorldRenderer();
  /** G6: voxel chunk meshes + procedural atlas (derived data). */
  private voxel = new VoxelRenderer();
  // M9 editor support: local preview transforms (never authoritative),
  // selection highlight boxes, editor-only scene objects (gizmo proxy).
  private previewTransforms = new Map<string, { position: Vec3; rotation: Vec3; scale: Vec3 }>();
  private selectionBoxes = new Map<string, THREE.BoxHelper>();
  private lastScene: SceneData | null = null;
  private hiddenLayers = new Set<string>();
  /** M26: currently applied quality settings + preset id. */
  private quality: QualitySettings = {
    pixelRatio: 1, shadows: true, shadowType: 'pcf', shadowMapSize: 1024,
    terrainLodDistanceScale: 1, anisotropy: 4, toneExposure: 1.1,
  };
  private qualityPresetId = 'medium';
  private viewWidth = 960;
  private viewHeight = 540;

  constructor() {
    this.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    this.camera.position.set(6, 5, 8);
    this.camera.lookAt(0, 0, 0);
    this.scene.background = new THREE.Color('#101318');
    this.scene.fog = new THREE.Fog('#101318', 40, 140);
    const hemi = new THREE.HemisphereLight('#cfe4ff', '#2a2118', 0.55);
    this.scene.add(hemi);
    this.grid = new THREE.GridHelper(40, 40, 0x3a3f4a, 0x23262e);
    this.scene.add(this.grid);
    this.scene.add(this.terrain.group);
    this.scene.add(this.world.group);
    this.scene.add(this.voxel.group);
  }

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Image-based lighting so metallic PBR surfaces have something to reflect.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    captureShaderDiagnostics(this.renderer, (d) => this.onShaderDiagnostics?.(d));
    this.resize(canvas.clientWidth || 960, canvas.clientHeight || 540);
  }

  async syncScene(scene: SceneData, resolveAsset: AssetResolver): Promise<void> {
    this.lastScene = scene;
    this.sceneSettings = scene.settings ?? {};
    // M26: scene quality setting ({preset, settings} resolved by
    // perf-lab/core-host) drives the live renderer.
    const q = (scene.settings?.['quality'] ?? null) as { preset?: string; settings?: QualitySettings } | null;
    if (q?.settings && JSON.stringify(q.settings) !== JSON.stringify(this.quality)) {
      this.applyQuality(q.settings, q.preset ?? 'custom');
    }
    const cam = this.editorCamera ?? this.camera;
    this.terrain.sync(scene.terrain?.grid ?? null, { x: cam.position.x, z: cam.position.z });
    this.world.sync(scene);
    this.voxel.sync(scene);
    // Scale atmosphere + shadow coverage to terrain extent so large worlds
    // are not fogged out / unshadowed (M1 large-terrain requirement).
    const grid = scene.terrain?.grid;
    if (grid) {
      const extent = Math.max((grid.width - 1) * grid.cellSize, (grid.depth - 1) * grid.cellSize);
      this.scene.fog = new THREE.Fog('#101318', extent * 0.9, extent * 3.2);
      this.scene.traverse((o) => {
        if (o instanceof THREE.DirectionalLight && o.castShadow) {
          const half = extent * 0.75;
          o.shadow.camera.left = -half; o.shadow.camera.right = half;
          o.shadow.camera.top = half; o.shadow.camera.bottom = -half;
          o.shadow.camera.far = extent * 3;
          o.shadow.camera.updateProjectionMatrix();
        }
      });
    } else {
      this.scene.fog = new THREE.Fog('#101318', 40, 140);
    }
    this.grid.visible = this.showGrid && !scene.terrain?.grid;
    const seen = new Set<string>();
    // Pass 1: create/update groups + transforms
    for (const entity of Object.values(scene.entities)) {
      seen.add(entity.id);
      let group = this.groups.get(entity.id);
      if (!group) {
        group = new THREE.Group();
        group.userData['entityId'] = entity.id;
        this.groups.set(entity.id, group);
      }
      this.applyTransform(group, entity);
      this.applyPreview(group, entity.id);
      group.visible = entity.visible !== false && !this.hiddenLayers.has(entity.layer ?? 'Default');
    }
    // Pass 2: hierarchy
    for (const entity of Object.values(scene.entities)) {
      const group = this.groups.get(entity.id)!;
      const parent = entity.parentId ? this.groups.get(entity.parentId) : undefined;
      const target = parent ?? this.scene;
      if (group.parent !== target) target.add(group);
    }
    // Pass 3: content (meshes, lights)
    for (const entity of Object.values(scene.entities)) {
      await this.syncEntityContent(entity, resolveAsset);
    }
    // Pass 3.5 (G3): authored Animator changes re-sync without mesh rebuilds.
    for (const entity of Object.values(scene.entities)) {
      if (entity.components['Animator']) this.skeletal.syncAnimator(entity.id, entity.components['Animator']);
    }
    // Remove stale
    for (const [id, group] of this.groups) {
      if (!seen.has(id)) {
        group.parent?.remove(group);
        this.groups.delete(id);
        this.skeletal.detach(id);
      }
    }
    // G2: 2D content (sprites/tilemaps/camera) syncs into the same groups.
    await this.twoD.sync(scene, resolveAsset, this.groups);
    // Scene camera component (first found) when no editor override
    const camEntity = Object.values(scene.entities).find((e) => e.components['Camera']);
    if (camEntity && !this.editorCamera) {
      const cam = camEntity.components['Camera']!;
      this.camera.fov = typeof cam['fov'] === 'number' ? cam['fov'] : 60;
      this.camera.near = typeof cam['near'] === 'number' ? cam['near'] : 0.1;
      this.camera.far = typeof cam['far'] === 'number' ? cam['far'] : 1000;
      const t = vec3(camEntity.components['Transform']?.['position'], { x: 6, y: 5, z: 8 });
      this.camera.position.set(t.x, t.y, t.z);
      // Game camera (M6): Transform rotation is yaw(Y)/pitch(X) in degrees,
      // YXZ order; yaw 0 faces -Z. Legacy scenes with zero rotation keep the
      // historical lookAt-origin framing.
      const rot = vec3(camEntity.components['Transform']?.['rotation'], { x: 0, y: 0, z: 0 });
      if (rot.x === 0 && rot.y === 0 && rot.z === 0) {
        this.camera.lookAt(0, 0, 0);
      } else {
        this.camera.rotation.order = 'YXZ';
        this.camera.rotation.set(
          THREE.MathUtils.degToRad(rot.x),
          THREE.MathUtils.degToRad(rot.y),
          THREE.MathUtils.degToRad(rot.z),
        );
      }
      this.camera.updateProjectionMatrix();
    }
    this.grid.visible = this.showGrid && !this.twoD.active;
  }

  private applyTransform(group: THREE.Group, entity: EntityData): void {
    const t = entity.components['Transform'];
    const pos = vec3(t?.['position'], { x: 0, y: 0, z: 0 });
    const rot = vec3(t?.['rotation'], { x: 0, y: 0, z: 0 });
    const scale = vec3(t?.['scale'], { x: 1, y: 1, z: 1 });
    group.position.set(pos.x, pos.y, pos.z);
    group.rotation.set(
      THREE.MathUtils.degToRad(rot.x),
      THREE.MathUtils.degToRad(rot.y),
      THREE.MathUtils.degToRad(rot.z),
    );
    group.scale.set(scale.x, scale.y, scale.z);
  }

  private async syncEntityContent(entity: EntityData, resolveAsset: AssetResolver): Promise<void> {
    const group = this.groups.get(entity.id)!;
    const sig = JSON.stringify({
      m: entity.components['MeshRenderer'] ?? null,
      l: entity.components['Light'] ?? null,
      mat: entity.components['MeshRenderer']
        ? resolveMaterialDef(this.sceneSettings, typeof entity.components['MeshRenderer']['material'] === 'string' ? entity.components['MeshRenderer']['material'] : 'default')
        : null,
    });
    if (group.userData['contentSig'] === sig) return;
    group.userData['contentSig'] = sig;
    // Clear previous content (keep child entity groups). G3: animated
    // clones are owned by SkeletalAnimator — detach disposes them.
    for (const child of [...group.children]) {
      if (!child.userData['entityId']) group.remove(child);
    }
    this.skeletal.detach(entity.id);

    const mr = entity.components['MeshRenderer'];
    if (mr) {
      const meshRef = mr['mesh'] as { assetId?: string } | undefined;
      const materialName = typeof mr['material'] === 'string' ? mr['material'] : 'default';
      const castShadow = mr['castShadow'] !== false;
      const receiveShadow = mr['receiveShadow'] !== false;
      const def = resolveMaterialDef(this.sceneSettings, materialName);
      const isSceneMaterial = materialName in sceneMaterials(this.sceneSettings);
      const built = await buildMaterial(def, resolveAsset);
      this.builtMaterials.push(built);
      let object: THREE.Object3D | null = null;
      if (meshRef?.assetId) {
        object = await this.loadAssetObject(meshRef.assetId, resolveAsset, entity);
      }
      if (!object) {
        const primitive = typeof mr['primitive'] === 'string' && mr['primitive'] ? mr['primitive'] : (meshRef as { primitive?: string } | undefined)?.primitive;
        object = buildPrimitive(primitive, built.material);
      }
      object.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = castShadow;
          o.receiveShadow = receiveShadow;
          o.userData['entityId'] = entity.id;
          // Scene-defined materials override GLB-embedded ones; presets keep GLB look.
          if ((!meshRef?.assetId || isSceneMaterial) && !object.userData['keepMaterial']) o.material = built.material;
        }
      });
      group.add(object);
    }

    const light = entity.components['Light'];
    if (light) {
      const kind = typeof light['kind'] === 'string' ? light['kind'] : 'point';
      const color = typeof light['color'] === 'string' ? light['color'] : '#ffffff';
      const intensity = typeof light['intensity'] === 'number' ? light['intensity'] : 1;
      let l: THREE.Light;
      if (kind === 'directional') {
        const d = new THREE.DirectionalLight(color, intensity * 2.2);
        d.castShadow = true;
        d.shadow.mapSize.set(2048, 2048);
        d.shadow.camera.left = -20; d.shadow.camera.right = 20;
        d.shadow.camera.top = 20; d.shadow.camera.bottom = -20;
        d.shadow.camera.far = 80;
        d.shadow.bias = -0.0004;
        l = d;
      } else if (kind === 'spot') {
        const s = new THREE.SpotLight(color, intensity * 30, 40, Math.PI / 5, 0.4);
        s.castShadow = true;
        l = s;
      } else {
        l = new THREE.PointLight(color, intensity * 20, 30, 1.6);
      }
      group.add(l);
    }
  }

  private async loadAssetObject(assetId: string, resolveAsset: AssetResolver, entity: EntityData): Promise<THREE.Object3D | null> {
    // G3: assets load once into SkeletalAnimator; each entity receives
    // its own skeleton-aware clone with its own mixer/state machine.
    if (!this.skeletal.hasAsset(assetId)) {
      const bytes = await resolveAsset(assetId);
      if (!bytes) {
        this.skeletal.attach(entity.id, assetId, entity.components['Animator']);
        return null;
      }
      await this.skeletal.loadAsset(assetId, bytes);
    }
    return this.skeletal.attach(entity.id, assetId, entity.components['Animator']);
  }

  render(): void {
    if (!this.renderer) return;
    const start = performance.now();
    const dt = this.clock.getDelta();
    if (this.twoD.active) {
      this.twoD.update(dt, this.viewWidth / Math.max(1, this.viewHeight));
      if (this.lastScene) this.twoD.refreshFrames(this.lastScene);
      const prevBg = this.scene.background;
      this.scene.background = new THREE.Color(this.twoD.background);
      this.renderer.render(this.scene, this.twoD.camera);
      this.scene.background = prevBg;
      this.lastFrameMs = performance.now() - start;
      if (dt > 0) this.fpsEma = this.fpsEma * 0.92 + (1 / dt) * 0.08;
      return;
    }
    this.skeletal.update(dt);
    for (const built of this.builtMaterials) built.tick(this.clock.elapsedTime);
    const cam = this.editorCamera ?? this.camera;
    this.terrain.update({ x: cam.position.x, z: cam.position.z }, this.clock.elapsedTime);
    this.world.update(this.clock.elapsedTime);
    for (const box of this.selectionBoxes.values()) box.update();
    this.renderer.render(this.scene, this.editorCamera ?? this.camera);
    this.lastFrameMs = performance.now() - start;
    if (dt > 0) this.fpsEma = this.fpsEma * 0.92 + (1 / dt) * 0.08;
  }

  resize(width: number, height: number): void {
    if (!this.renderer || width === 0 || height === 0) return;
    this.viewWidth = width;
    this.viewHeight = height;
    this.renderer.setPixelRatio(this.quality.pixelRatio);
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    if (this.editorCamera) {
      this.editorCamera.aspect = aspect;
      this.editorCamera.updateProjectionMatrix();
    }
  }

  // ---- M9 editor support -------------------------------------------------
  /** The THREE scene (editor gizmo helpers attach here; not authoritative). */
  get threeScene(): THREE.Scene { return this.scene; }

  private applyPreview(group: THREE.Group, entityId: string): void {
    const pv = this.previewTransforms.get(entityId);
    if (!pv) return;
    group.position.set(pv.position.x, pv.position.y, pv.position.z);
    group.rotation.set(
      THREE.MathUtils.degToRad(pv.rotation.x),
      THREE.MathUtils.degToRad(pv.rotation.y),
      THREE.MathUtils.degToRad(pv.rotation.z),
    );
    group.scale.set(pv.scale.x, pv.scale.y, pv.scale.z);
  }

  /** Local-only preview transforms (gizmo drag). Passing null clears. */
  setPreviewTransforms(map: Map<string, { position: Vec3; rotation: Vec3; scale: Vec3 }> | null): void {
    this.previewTransforms = map ?? new Map();
    if (!this.lastScene) return;
    for (const entity of Object.values(this.lastScene.entities)) {
      const group = this.groups.get(entity.id);
      if (!group) continue;
      this.applyTransform(group, entity);
      this.applyPreview(group, entity.id);
    }
  }

  /** Selection highlight boxes (editor only). */
  setSelection(ids: string[]): void {
    const want = new Set(ids);
    for (const [id, box] of this.selectionBoxes) {
      if (!want.has(id)) { this.scene.remove(box); this.selectionBoxes.delete(id); }
    }
    for (const id of ids) {
      const group = this.groups.get(id);
      if (!group || this.selectionBoxes.has(id)) continue;
      const box = new THREE.BoxHelper(group, 0xffb020);
      this.selectionBoxes.set(id, box);
      this.scene.add(box);
    }
  }

  /** Editor layer view filter (local only; scene data unchanged). */
  setHiddenLayers(layers: string[]): void {
    this.hiddenLayers = new Set(layers);
    if (!this.lastScene) return;
    for (const entity of Object.values(this.lastScene.entities)) {
      const group = this.groups.get(entity.id);
      if (group) group.visible = entity.visible !== false && !this.hiddenLayers.has(entity.layer ?? 'Default');
    }
  }

  /** Entity group (editor gizmo math). */
  entityObject(id: string): THREE.Group | null { return this.groups.get(id) ?? null; }

  /** Box select: entity ids whose world origin projects inside the NDC rect. */
  pickRect(x0: number, y0: number, x1: number, y1: number): string[] {
    const cam = this.editorCamera ?? this.camera;
    const [lx, hx] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [ly, hy] = [Math.min(y0, y1), Math.max(y0, y1)];
    const out: string[] = [];
    const v = new THREE.Vector3();
    for (const [id, group] of this.groups) {
      if (!group.visible) continue;
      group.getWorldPosition(v);
      v.project(cam);
      if (v.z < 1 && v.x >= lx && v.x <= hx && v.y >= ly && v.y <= hy) out.push(id);
    }
    return out;
  }

  pick(ndcX: number, ndcY: number): string | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.twoD.active ? this.twoD.camera : (this.editorCamera ?? this.camera));
    const hits = this.raycaster.intersectObjects(this.scene.children, true);
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        const id = obj.userData['entityId'] as string | undefined;
        if (id) return id;
        obj = obj.parent;
      }
    }
    return null;
  }

  pickPoint(ndcX: number, ndcY: number): { entityId: string | null; point: { x: number; y: number; z: number }; terrain: boolean } | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.twoD.active ? this.twoD.camera : (this.editorCamera ?? this.camera));
    const hits = this.raycaster.intersectObjects(this.scene.children, true);
    for (const hit of hits) {
      if (hit.object.userData['water']) continue;
      let obj: THREE.Object3D | null = hit.object;
      let entityId: string | null = null;
      let terrain = false;
      while (obj) {
        const id = obj.userData['entityId'] as string | undefined;
        if (id) entityId = id;
        if (obj.userData['terrain']) terrain = true;
        obj = obj.parent;
      }
      return { entityId, point: { x: hit.point.x, y: hit.point.y, z: hit.point.z }, terrain };
    }
    return null;
  }

  screenshot(): string {
    if (!this.renderer) return '';
    this.render();
    return this.renderer.domElement.toDataURL('image/png');
  }

  /** M26: apply quality settings to the live renderer. Shadow-map size
   * changes dispose the existing shadow maps so the new size takes
   * effect on the next frame; terrain LOD scale forces a chunk rebuild. */
  applyQuality(settings: QualitySettings, presetId = 'custom'): QualitySettings {
    this.quality = { ...settings };
    this.qualityPresetId = presetId;
    this.terrain.lodDistanceScale = settings.terrainLodDistanceScale;
    if (this.renderer) {
      this.renderer.setPixelRatio(settings.pixelRatio);
      this.renderer.setSize(this.viewWidth, this.viewHeight, false);
      this.renderer.shadowMap.enabled = settings.shadows;
      this.renderer.shadowMap.type =
        settings.shadowType === 'basic' ? THREE.BasicShadowMap
        : settings.shadowType === 'pcf' ? THREE.PCFShadowMap
        : THREE.PCFSoftShadowMap;
      this.renderer.toneMappingExposure = settings.toneExposure;
      this.scene.traverse((o) => {
        if (o instanceof THREE.DirectionalLight && o.castShadow) {
          o.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
          if (o.shadow.map) { o.shadow.map.dispose(); o.shadow.map = null; }
        }
        const mesh = o as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const m of mats) {
          const std = m as THREE.MeshStandardMaterial;
          for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap'] as const) {
            const tex = std[key];
            if (tex) { tex.anisotropy = settings.anisotropy; tex.needsUpdate = true; }
          }
          std.needsUpdate = true;
        }
      });
      if (this.lastScene) {
        const cam = this.editorCamera ?? this.camera;
        this.terrain.sync(this.lastScene.terrain?.grid ?? null, { x: cam.position.x, z: cam.position.z });
      }
    }
    return { ...this.quality };
  }

  stats(): RenderStats {
    const info = this.renderer?.info;
    // Texture memory estimate: sum known texture image sizes + shadow map.
    let textureMemoryBytes = this.quality.shadows ? this.quality.shadowMapSize * this.quality.shadowMapSize * 4 : 0;
    if (this.renderer) {
      const seen = new Set<THREE.Texture>();
      this.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const m of mats) {
          const std = m as THREE.MeshStandardMaterial;
          for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'] as const) {
            const tex = std[key];
            if (tex && !seen.has(tex)) {
              seen.add(tex);
              const img = tex.image as { width?: number; height?: number } | undefined;
              if (img?.width && img?.height) textureMemoryBytes += img.width * img.height * 4;
            }
          }
        }
      });
    }
    return {
      fps: Math.round(this.fpsEma),
      frameMs: Math.round(this.lastFrameMs * 100) / 100,
      drawCalls: info?.render.calls ?? 0,
      triangles: info?.render.triangles ?? 0,
      entities: this.groups.size,
      textures: info?.memory.textures ?? 0,
      geometries: info?.memory.geometries ?? 0,
      programs: info?.programs?.length ?? 0,
      textureMemoryBytes,
      pixelRatio: this.renderer?.getPixelRatio() ?? this.quality.pixelRatio,
      shadowMapSize: this.quality.shadowMapSize,
      shadowsEnabled: this.quality.shadows,
      qualityPreset: this.qualityPresetId,
    };
  }

  capabilities(): BackendCapabilities {
    return {
      backend: 'three-webgl2',
      api: 'WebGL2',
      shadows: true,
      pbr: true,
      hdrTonemapping: true,
      rayTracing: 'unsupported',
      upscaling: 'unsupported',
      notes: [
        'WebGL2 baseline: PBR + PCF soft shadows + ACES tone mapping',
        'Hardware ray tracing and DLSS-class upscaling require native/WebGPU backends (not claimed here)',
      ],
    };
  }

  dispose(): void {
    this.skeletal.dispose();
    this.twoD.dispose();
    this.voxel.dispose();
    this.renderer?.dispose();
    this.renderer = null;
  }

  // ---- G2 2D pipeline ---------------------------------------------------
  twoDInfo(entityId: string): TwoDEntityInfo | null {
    return this.twoD.info(entityId);
  }

  setSpritePreview(entityId: string, preview: SpritePreviewOverride | null): void {
    this.twoD.setSpritePreview(entityId, preview);
  }

  /** G6: live voxel chunk mesh counters (derived-data evidence). */
  voxelStats(): VoxelRenderStats {
    return this.voxel.stats();
  }

  twoDStats(): TwoDStats {
    return this.twoD.stats();
  }

  setTwoDCameraOverride(override: TwoDCameraOverride | null): void {
    this.twoD.setCameraOverride(override);
  }

  twoDActive(): boolean {
    return this.twoD.active;
  }

  twoDCameraState(): { x: number; y: number; zoom: number; viewHeight: number } {
    return this.twoD.effectiveCamera();
  }

  // ---- G3 skeletal animation -------------------------------------------
  animationInfo(entityId: string): SkeletalEntityInfo | null {
    return this.skeletal.info(entityId);
  }

  setAnimationPreview(entityId: string, preview: AnimationPreviewOverride | null): void {
    this.skeletal.setPreview(entityId, preview);
  }

  setAnimationParams(entityId: string, params: Record<string, number | boolean>): void {
    this.skeletal.setRuntimeParams(entityId, params);
  }

  triggerAnimation(entityId: string, name: string): void {
    this.skeletal.triggerRuntime(entityId, name);
  }

  animationStats(): { animatedEntities: number; mixers: number; loadedAssets: number } {
    return {
      animatedEntities: this.skeletal.animatedEntityCount,
      mixers: this.skeletal.mixerCount,
      loadedAssets: this.skeletal.loadedAssetCount,
    };
  }

  /** G3: unload an animation asset (entities using it detach first). */
  unloadAnimationAsset(assetId: string): void {
    this.skeletal.unloadAsset(assetId);
  }
}
