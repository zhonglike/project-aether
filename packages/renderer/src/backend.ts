// Render backend abstraction (ADR-004). engine-core never imports this;
// backends consume SceneData and report honest capability levels.
import type { SceneData } from '@aether/engine-core';

export interface RenderStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  entities: number;
  /** M26: live renderer.info counters (0 when no GL context yet). */
  textures: number;
  geometries: number;
  programs: number;
  /** M26: estimated GPU texture memory in bytes (from texture image
   * dimensions + shadow map); estimate, labeled as such. */
  textureMemoryBytes: number;
  pixelRatio: number;
  shadowMapSize: number;
  shadowsEnabled: boolean;
  qualityPreset: string;
}

/** M26 quality settings (mirrors @aether/perf-lab QualitySettings;
 * duplicated here so renderer stays dependency-light). */
export interface QualitySettings {
  pixelRatio: number;
  shadows: boolean;
  shadowType: 'basic' | 'pcf' | 'pcf-soft';
  shadowMapSize: number;
  terrainLodDistanceScale: number;
  anisotropy: number;
  toneExposure: number;
}

export interface BackendCapabilities {
  backend: string;
  api: 'WebGL2' | 'WebGPU' | 'native';
  shadows: boolean;
  pbr: boolean;
  hdrTonemapping: boolean;
  /** Honest labels: 'verified' only after a real render on this device class. */
  rayTracing: 'unsupported' | 'partial' | 'verified';
  upscaling: 'unsupported' | 'partial' | 'verified';
  notes: string[];
}

export type AssetResolver = (assetId: string) => Promise<Uint8Array | null>;

export interface IRenderBackend {
  init(canvas: HTMLCanvasElement): Promise<void>;
  /** Sync the render scene to authoritative SceneData (diff-friendly). */
  syncScene(scene: SceneData, resolveAsset: AssetResolver): Promise<void>;
  render(): void;
  resize(width: number, height: number): void;
  /** Raycast pick: returns entityId or null. NDC coords in [-1,1]. */
  pick(ndcX: number, ndcY: number): string | null;
  /** Raycast pick with hit point (terrain brush / placement). */
  pickPoint(ndcX: number, ndcY: number): { entityId: string | null; point: { x: number; y: number; z: number }; terrain: boolean } | null;
  /** PNG data URL of the current frame. */
  screenshot(): string;
  stats(): RenderStats;
  /** M26: apply quality settings (pixel ratio, shadows, terrain LOD,
   * anisotropy, exposure). Returns the settings actually applied. */
  applyQuality(settings: QualitySettings, presetId?: string): QualitySettings;
  capabilities(): BackendCapabilities;
  dispose(): void;
  // ---- G3 skeletal animation -------------------------------------------
  /** Animation state for one entity (null when it has no animated model). */
  animationInfo(entityId: string): import('./skeletal-animation.js').SkeletalEntityInfo | null;
  /** Editor-local playback override (never authoritative). */
  setAnimationPreview(entityId: string, preview: import('./skeletal-animation.js').AnimationPreviewOverride | null): void;
  /** Feed gameplay parameters into an entity's animator (presentation). */
  setAnimationParams(entityId: string, params: Record<string, number | boolean>): void;
  triggerAnimation(entityId: string, name: string): void;
  animationStats(): { animatedEntities: number; mixers: number; loadedAssets: number };
  // ---- G2 2D pipeline ---------------------------------------------------
  /** 2D render state for one entity (null when it has no 2D content). */
  twoDInfo(entityId: string): import('./two-d.js').TwoDEntityInfo | null;
  /** Editor-local sprite playback override (never authoritative). */
  setSpritePreview(entityId: string, preview: import('./two-d.js').SpritePreviewOverride | null): void;
  twoDStats(): import('./two-d.js').TwoDStats;
  /** Editor 2D camera override (pan/zoom); null = authored/runtime camera. */
  setTwoDCameraOverride(override: import('./two-d.js').TwoDCameraOverride | null): void;
  twoDActive(): boolean;
}
