// G2 2D coordinates (2.3.0). Binding conventions:
// - 2D world: X right, Y up, 1 unit = 1 meter.
// - Tilemap: origin = bottom-left corner of tile (0,0); ty=0 bottom.
// - Sprite pixels convert via pixelsPerUnit (default 32).
// All conversions are exact inverses where a round trip exists; the
// tests pin them so a coordinate error cannot ship silently.

export interface Vec2 { x: number; y: number }

export const DEFAULT_PIXELS_PER_UNIT = 32;

export function pixelToWorld(pixels: number, pixelsPerUnit = DEFAULT_PIXELS_PER_UNIT): number {
  if (!(pixelsPerUnit > 0)) throw new Error('pixelsPerUnit must be > 0');
  return pixels / pixelsPerUnit;
}

export function worldToPixel(units: number, pixelsPerUnit = DEFAULT_PIXELS_PER_UNIT): number {
  if (!(pixelsPerUnit > 0)) throw new Error('pixelsPerUnit must be > 0');
  return units * pixelsPerUnit;
}

/** Tile coordinates containing a world point (floor semantics). */
export function worldToTile(p: Vec2, origin: Vec2, tileSize: number): { tx: number; ty: number } {
  if (!(tileSize > 0)) throw new Error('tileSize must be > 0');
  return {
    tx: Math.floor((p.x - origin.x) / tileSize),
    ty: Math.floor((p.y - origin.y) / tileSize),
  };
}

/** World-space center of a tile. */
export function tileCenter(tx: number, ty: number, origin: Vec2, tileSize: number): Vec2 {
  return {
    x: origin.x + (tx + 0.5) * tileSize,
    y: origin.y + (ty + 0.5) * tileSize,
  };
}

/** World-space rect of a tile (min corner + size). */
export function tileRect(tx: number, ty: number, origin: Vec2, tileSize: number): { minX: number; minY: number; maxX: number; maxY: number } {
  const minX = origin.x + tx * tileSize;
  const minY = origin.y + ty * tileSize;
  return { minX, minY, maxX: minX + tileSize, maxY: minY + tileSize };
}

/**
 * UV rect of a sheet frame. Texture space: u right, v up (Three.js
 * convention: v=0 at image bottom). Frame 0 is the top-left frame of
 * the image, row-major.
 */
export function frameUvRect(
  frame: number,
  columns: number,
  rows: number,
): { u0: number; v0: number; u1: number; v1: number } {
  if (!Number.isInteger(frame) || frame < 0) throw new Error('frame must be a non-negative integer');
  if (!(columns > 0) || !(rows > 0)) throw new Error('columns/rows must be > 0');
  const col = frame % columns;
  const rowFromTop = Math.floor(frame / columns);
  const u0 = col / columns;
  const u1 = (col + 1) / columns;
  const v1 = 1 - rowFromTop / rows;
  const v0 = 1 - (rowFromTop + 1) / rows;
  return { u0, v0, u1, v1 };
}

/**
 * UV rect of a tileset tile id. Tile ids start at 1; id-1 is the
 * zero-based cell index in the tileset texture (row-major from
 * top-left).
 */
export function tileUvRect(
  tileId: number,
  columns: number,
  rows: number,
): { u0: number; v0: number; u1: number; v1: number } {
  if (!Number.isInteger(tileId) || tileId < 1) throw new Error('tileId must be a positive integer');
  return frameUvRect(tileId - 1, columns, rows);
}
