// G2 2D camera (2.3.0): deterministic follow + bounds + exact
// screen<->world transforms. No wall clock: smoothing is a
// frame-rate-independent exponential approach driven by dt.
import type { CameraBounds } from '@aether/engine-core';
import type { Vec2 } from './coords.js';

export interface Camera2DState {
  /** World-space center of the view. */
  center: Vec2;
  /** World units visible vertically at zoom 1. */
  viewHeight: number;
  zoom: number;
  /** Viewport aspect (width/height). */
  aspect: number;
}

export function cameraHalfExtents(cam: Camera2DState): Vec2 {
  if (!(cam.viewHeight > 0)) throw new Error('viewHeight must be > 0');
  if (!(cam.zoom > 0)) throw new Error('zoom must be > 0');
  if (!(cam.aspect > 0)) throw new Error('aspect must be > 0');
  const halfY = cam.viewHeight / (2 * cam.zoom);
  return { x: halfY * cam.aspect, y: halfY };
}

/** Visible world rect. */
export function cameraViewRect(cam: Camera2DState): { minX: number; minY: number; maxX: number; maxY: number } {
  const h = cameraHalfExtents(cam);
  return {
    minX: cam.center.x - h.x, minY: cam.center.y - h.y,
    maxX: cam.center.x + h.x, maxY: cam.center.y + h.y,
  };
}

/** NDC ([-1,1], y up) -> world. Exact inverse of worldToNdc. */
export function ndcToWorld(cam: Camera2DState, ndc: Vec2): Vec2 {
  const h = cameraHalfExtents(cam);
  return { x: cam.center.x + ndc.x * h.x, y: cam.center.y + ndc.y * h.y };
}

/** World -> NDC ([-1,1], y up). Exact inverse of ndcToWorld. */
export function worldToNdc(cam: Camera2DState, world: Vec2): Vec2 {
  const h = cameraHalfExtents(cam);
  return { x: (world.x - cam.center.x) / h.x, y: (world.y - cam.center.y) / h.y };
}

/** Pixel coordinates (origin top-left, y down) -> world. */
export function screenPixelToWorld(
  cam: Camera2DState,
  px: Vec2,
  viewport: { width: number; height: number },
): Vec2 {
  if (!(viewport.width > 0) || !(viewport.height > 0)) throw new Error('viewport must be > 0');
  return ndcToWorld(cam, {
    x: (px.x / viewport.width) * 2 - 1,
    y: 1 - (px.y / viewport.height) * 2,
  });
}

/** World -> pixel coordinates (origin top-left, y down). */
export function worldToScreenPixel(
  cam: Camera2DState,
  world: Vec2,
  viewport: { width: number; height: number },
): Vec2 {
  if (!(viewport.width > 0) || !(viewport.height > 0)) throw new Error('viewport must be > 0');
  const ndc = worldToNdc(cam, world);
  return {
    x: ((ndc.x + 1) / 2) * viewport.width,
    y: ((1 - ndc.y) / 2) * viewport.height,
  };
}

/**
 * Clamp a camera center so the view stays inside bounds. When the
 * view is larger than the bounds on an axis, the center is pinned to
 * the bounds center on that axis (never jitter, never NaN).
 */
export function clampCenterToBounds(center: Vec2, half: Vec2, bounds: CameraBounds): Vec2 {
  const clampAxis = (c: number, h: number, min: number, max: number): number => {
    if (max - min <= 2 * h) return (min + max) / 2;
    return Math.min(max - h, Math.max(min + h, c));
  };
  return {
    x: clampAxis(center.x, half.x, bounds.minX, bounds.maxX),
    y: clampAxis(center.y, half.y, bounds.minY, bounds.maxY),
  };
}

export interface CameraFollowConfig {
  /** 0 = instant; (0,1) exponential smoothing strength. */
  smoothing: number;
  offset: Vec2;
  bounds: CameraBounds | null;
}

/**
 * One follow step toward a target. Deterministic: same inputs always
 * produce the same center. smoothing=0 snaps exactly.
 */
export function followStep(
  cam: Camera2DState,
  target: Vec2,
  dt: number,
  config: CameraFollowConfig,
): Vec2 {
  if (!Number.isFinite(dt) || dt < 0) throw new Error('dt must be a finite number >= 0');
  const goal = { x: target.x + config.offset.x, y: target.y + config.offset.y };
  let next: Vec2;
  if (config.smoothing <= 0 || dt === 0) {
    next = config.smoothing <= 0 ? goal : { ...cam.center };
  } else {
    // Frame-rate independent: fraction of remaining distance covered.
    const k = 1 - Math.pow(1 - Math.min(1, config.smoothing), dt * 60);
    next = {
      x: cam.center.x + (goal.x - cam.center.x) * k,
      y: cam.center.y + (goal.y - cam.center.y) * k,
    };
  }
  if (config.bounds) next = clampCenterToBounds(next, cameraHalfExtents(cam), config.bounds);
  return next;
}
