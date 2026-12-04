// Render backend abstraction (ADR-004). engine-core never imports this;
// backends consume SceneData and report honest capability levels.
import type { SceneData } from '@aether/engine-core';

export interface RenderStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  entities: number;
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
  capabilities(): BackendCapabilities;
  dispose(): void;
}
