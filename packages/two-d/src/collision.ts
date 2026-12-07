// G2 2D collision (2.3.0): swept movement against tilemaps and
// dynamic AABB solids. Movement is axis-separated and swept: the
// mover can never tunnel through a solid tile regardless of speed,
// because each axis move is clamped at the first solid boundary in
// its path (analytic clamp, not substep sampling). Circles sweep via
// bounded substeps with closest-point resolution; the substep bound
// (radius/2) makes tunneling through a tile impossible for any
// speed, and the final position is pushed out of penetration.
//
// Contact semantics: resting contact (edges exactly touching) is
// NOT overlap. A mover standing on a floor reports hitDown with its
// bottom exactly at the floor top.
import type { Vec2 } from './coords.js';
import type { TilemapRuntime } from './tilemap.js';

export interface Aabb {
  /** Center. */
  cx: number;
  cy: number;
  /** Half extents. */
  hx: number;
  hy: number;
}

export interface Circle {
  cx: number;
  cy: number;
  r: number;
}

export interface SolidBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Moving-platform velocity (world units/sec); zero for statics. */
  vx?: number;
  vy?: number;
  id?: string;
}

export interface MoveResult {
  /** New center after the move. */
  x: number;
  y: number;
  hitLeft: boolean;
  hitRight: boolean;
  hitUp: boolean;
  hitDown: boolean;
  /** Solid box landed on (hitDown against a dynamic solid), if any. */
  groundBox: SolidBox | null;
  /** True when a tile provided the ground contact. */
  groundTile: boolean;
}

export function aabbRect(b: Aabb): { minX: number; minY: number; maxX: number; maxY: number } {
  return { minX: b.cx - b.hx, minY: b.cy - b.hy, maxX: b.cx + b.hx, maxY: b.cy + b.hy };
}

export function rectsOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

export function aabbOverlaps(a: Aabb, b: Aabb): boolean {
  return Math.abs(a.cx - b.cx) < a.hx + b.hx && Math.abs(a.cy - b.cy) < a.hy + b.hy;
}

export function circleOverlapsAabb(c: Circle, b: Aabb): boolean {
  const nx = Math.max(b.cx - b.hx, Math.min(c.cx, b.cx + b.hx));
  const ny = Math.max(b.cy - b.hy, Math.min(c.cy, b.cy + b.hy));
  const dx = c.cx - nx;
  const dy = c.cy - ny;
  return dx * dx + dy * dy < c.r * c.r;
}

export function circlesOverlap(a: Circle, b: Circle): boolean {
  const dx = a.cx - b.cx;
  const dy = a.cy - b.cy;
  const r = a.r + b.r;
  return dx * dx + dy * dy < r * r;
}

const EPS = 1e-9;

interface SweepWorld {
  tilemaps: TilemapRuntime[];
  solids: SolidBox[];
}

export type TilemapInput = TilemapRuntime | TilemapRuntime[] | null;

function asTilemaps(input: TilemapInput): TilemapRuntime[] {
  if (!input) return [];
  return Array.isArray(input) ? input : [input];
}

/**
 * Sweep an AABB along X by dx (analytic clamp). Returns the allowed
 * displacement and whether a wall was hit.
 */
function sweepX(box: Aabb, dx: number, world: SweepWorld): { dx: number; hit: boolean } {
  if (dx === 0) return { dx: 0, hit: false };
  const dir = dx > 0 ? 1 : -1;
  let allowed = Math.abs(dx);
  let hit = false;
  const minY = box.cy - box.hy;
  const maxY = box.cy + box.hy;
  // Tiles: scan columns in the swept span, rows overlapped by the box.
  // The perpendicular range is EPS-shrunk: a mover resting exactly on
  // a floor (bottom edge on a tile boundary, possibly with float
  // dust) must not treat the floor row as a wall.
  for (const tm of world.tilemaps) {
    const ts = tm.tileSize;
    const rows = tm.tileRangeForRect({ minX: box.cx - box.hx, minY: minY + EPS, maxX: box.cx + box.hx, maxY: maxY - EPS });
    const leadX = dir > 0 ? box.cx + box.hx : box.cx - box.hx;
    const startCol = Math.floor((leadX - tm.origin.x) / ts);
    const endCol = Math.floor((leadX + dx - tm.origin.x) / ts);
    const lo = Math.min(startCol, endCol);
    const hi = Math.max(startCol, endCol);
    for (let tx = lo; tx <= hi; tx++) {
      for (let ty = rows.ty0; ty <= rows.ty1; ty++) {
        if (!tm.isSolid(tx, ty)) continue;
        const tileMinX = tm.origin.x + tx * ts;
        const tileMaxX = tileMinX + ts;
        const gap = dir > 0 ? tileMinX - leadX : leadX - tileMaxX;
        if (gap < -EPS) continue; // already past/overlapping this tile in X (Y resolution owns it)
        if (gap <= allowed) { allowed = Math.max(0, gap); hit = true; }
      }
    }
  }
  for (const s of world.solids) {
    if (maxY <= s.minY + EPS || minY >= s.maxY - EPS) continue; // no Y overlap
    const gap = dir > 0 ? s.minX - (box.cx + box.hx) : (box.cx - box.hx) - s.maxX;
    if (gap < -EPS) continue;
    if (gap <= allowed) { allowed = Math.max(0, gap); hit = true; }
  }
  return { dx: dir * allowed, hit };
}

/**
 * Sweep an AABB along Y by dy (analytic clamp). Reports the ground
 * contact source when moving down.
 */
function sweepY(box: Aabb, dy: number, world: SweepWorld): { dy: number; hit: boolean; groundBox: SolidBox | null; groundTile: boolean } {
  if (dy === 0) return { dy: 0, hit: false, groundBox: null, groundTile: false };
  const dir = dy > 0 ? 1 : -1;
  let allowed = Math.abs(dy);
  let hit = false;
  let groundBox: SolidBox | null = null;
  let groundTile = false;
  const minX = box.cx - box.hx;
  const maxX = box.cx + box.hx;
  for (const tm of world.tilemaps) {
    const ts = tm.tileSize;
    const cols = tm.tileRangeForRect({ minX: minX + EPS, minY: box.cy - box.hy, maxX: maxX - EPS, maxY: box.cy + box.hy });
    const leadY = dir > 0 ? box.cy + box.hy : box.cy - box.hy;
    const startRow = Math.floor((leadY - tm.origin.y) / ts);
    const endRow = Math.floor((leadY + dy - tm.origin.y) / ts);
    const lo = Math.min(startRow, endRow);
    const hi = Math.max(startRow, endRow);
    for (let ty = lo; ty <= hi; ty++) {
      for (let tx = cols.tx0; tx <= cols.tx1; tx++) {
        if (!tm.isSolid(tx, ty)) continue;
        const tileMinY = tm.origin.y + ty * ts;
        const tileMaxY = tileMinY + ts;
        const gap = dir > 0 ? tileMinY - leadY : leadY - tileMaxY;
        if (gap < -EPS) continue;
        if (gap <= allowed) {
          allowed = Math.max(0, gap);
          hit = true;
          if (dir < 0) { groundTile = true; groundBox = null; }
        }
      }
    }
  }
  for (const s of world.solids) {
    if (maxX <= s.minX + EPS || minX >= s.maxX - EPS) continue;
    const gap = dir > 0 ? s.minY - (box.cy + box.hy) : (box.cy - box.hy) - s.maxY;
    if (gap < -EPS) continue;
    if (gap <= allowed) {
      allowed = Math.max(0, gap);
      hit = true;
      if (dir < 0) { groundBox = s; groundTile = false; }
    }
  }
  return { dy: dir * allowed, hit, groundBox, groundTile };
}

/**
 * Move an AABB by (dx, dy) with swept collision (X first, then Y —
 * the standard platformer order: horizontal walls resolve before
 * vertical landing). If the mover starts penetrating a tile or a
 * dynamic solid it is pushed out along the smaller penetration
 * axis first, so a corner-penetrating mover always recovers
 * instead of sticking inside geometry.
 */
export function moveAabb(box: Aabb, dx: number, dy: number, tilemap: TilemapInput, solids: SolidBox[] = []): MoveResult {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('move delta must be finite');
  const world: SweepWorld = { tilemaps: asTilemaps(tilemap), solids };
  let cx = box.cx;
  let cy = box.cy;
  // Depenetrate against tiles: axis-separated sweeps can leave the
  // box corner-penetrating a tile (the X sweep's EPS-shrunk row
  // range and the Y sweep's column range can each miss the corner
  // tile the other axis entered). Exit through the nearest face of
  // the union of overlapped tiles that lands in free space (a
  // per-tile minimal push ping-pongs between adjacent tiles).
  // Resting contact (zero-depth overlap) is not penetration.
  const overlapsAnyTile = (px: number, py: number): boolean => {
    for (const tm of world.tilemaps) {
      const ts = tm.tileSize;
      const range = tm.tileRangeForRect({
        minX: px - box.hx + EPS, minY: py - box.hy + EPS,
        maxX: px + box.hx - EPS, maxY: py + box.hy - EPS,
      });
      for (let ty = range.ty0; ty <= range.ty1; ty++) {
        for (let tx = range.tx0; tx <= range.tx1; tx++) {
          if (!tm.isSolid(tx, ty)) continue;
          const rect = aabbRect({ cx: px, cy: py, hx: box.hx, hy: box.hy });
          const tile = {
            minX: tm.origin.x + tx * ts, minY: tm.origin.y + ty * ts,
            maxX: tm.origin.x + (tx + 1) * ts, maxY: tm.origin.y + (ty + 1) * ts,
          };
          if (rectsOverlap(rect, tile)) return true;
        }
      }
    }
    return false;
  };
  for (let pass = 0; pass < 4; pass++) {
    // Union of overlapped solid tiles.
    let union: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const tm of world.tilemaps) {
      const ts = tm.tileSize;
      const range = tm.tileRangeForRect({
        minX: cx - box.hx + EPS, minY: cy - box.hy + EPS,
        maxX: cx + box.hx - EPS, maxY: cy + box.hy - EPS,
      });
      for (let ty = range.ty0; ty <= range.ty1; ty++) {
        for (let tx = range.tx0; tx <= range.tx1; tx++) {
          if (!tm.isSolid(tx, ty)) continue;
          const rect = aabbRect({ cx, cy, hx: box.hx, hy: box.hy });
          const tile = {
            minX: tm.origin.x + tx * ts, minY: tm.origin.y + ty * ts,
            maxX: tm.origin.x + (tx + 1) * ts, maxY: tm.origin.y + (ty + 1) * ts,
          };
          if (!rectsOverlap(rect, tile)) continue;
          union = union
            ? {
              minX: Math.min(union.minX, tile.minX), minY: Math.min(union.minY, tile.minY),
              maxX: Math.max(union.maxX, tile.maxX), maxY: Math.max(union.maxY, tile.maxY),
            }
            : tile;
        }
      }
    }
    if (!union) break;
    const rect = aabbRect({ cx, cy, hx: box.hx, hy: box.hy });
    const candidates = [
      { push: rect.maxX - union.minX, x: cx - (rect.maxX - union.minX), y: cy },
      { push: union.maxX - rect.minX, x: cx + (union.maxX - rect.minX), y: cy },
      { push: rect.maxY - union.minY, x: cx, y: cy - (rect.maxY - union.minY) },
      { push: union.maxY - rect.minY, x: cx, y: cy + (union.maxY - rect.minY) },
    ].filter((c) => c.push > EPS).sort((a, b) => a.push - b.push);
    if (candidates.length === 0) break;
    const free = candidates.find((c) => !overlapsAnyTile(c.x, c.y));
    const chosen = free ?? candidates[0]!;
    cx = chosen.x;
    cy = chosen.y;
    if (free) break;
  }
  // Depenetrate against dynamic solids (e.g. a platform moved into us).
  for (const s of solids) {
    const rect = aabbRect({ cx, cy, hx: box.hx, hy: box.hy });
    if (!rectsOverlap(rect, s)) continue;
    const pushLeft = rect.maxX - s.minX;
    const pushRight = s.maxX - rect.minX;
    const pushDown = rect.maxY - s.minY;
    const pushUp = s.maxY - rect.minY;
    const min = Math.min(pushLeft, pushRight, pushDown, pushUp);
    if (min === pushUp) cy += pushUp;
    else if (min === pushDown) cy -= pushDown;
    else if (min === pushLeft) cx -= pushLeft;
    else cx += pushRight;
  }
  const sx = sweepX({ cx, cy, hx: box.hx, hy: box.hy }, dx, world);
  cx += sx.dx;
  const sy = sweepY({ cx, cy, hx: box.hx, hy: box.hy }, dy, world);
  cy += sy.dy;
  return {
    x: cx,
    y: cy,
    hitLeft: sx.hit && dx < 0,
    hitRight: sx.hit && dx > 0,
    hitUp: sy.hit && dy > 0,
    hitDown: sy.hit && dy < 0,
    groundBox: sy.groundBox,
    groundTile: sy.groundTile,
  };
}

/**
 * Move a circle by (dx, dy). Substeps bound each step to r/2 so the
 * circle cannot skip over a tile; each substep resolves penetration
 * by closest-point push-out. Axis order X then Y per substep.
 */
export function moveCircle(circle: Circle, dx: number, dy: number, tilemap: TilemapInput, solids: SolidBox[] = []): MoveResult {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('move delta must be finite');
  const tilemaps = asTilemaps(tilemap);
  const dist = Math.hypot(dx, dy);
  const steps = Math.max(1, Math.ceil(dist / (circle.r / 2)));
  const sx = dx / steps;
  const sy = dy / steps;
  let cx = circle.cx;
  let cy = circle.cy;
  let hitLeft = false;
  let hitRight = false;
  let hitUp = false;
  let hitDown = false;
  let groundBox: SolidBox | null = null;
  let groundTile = false;

  const resolve = (axis: 'x' | 'y'): void => {
    const solidsHere: { rect: { minX: number; minY: number; maxX: number; maxY: number }; box: SolidBox | null }[] = [];
    for (const tm of tilemaps) {
      const r = tm.tileRangeForRect({ minX: cx - circle.r + EPS, minY: cy - circle.r + EPS, maxX: cx + circle.r - EPS, maxY: cy + circle.r - EPS });
      for (let ty = r.ty0; ty <= r.ty1; ty++) {
        for (let tx = r.tx0; tx <= r.tx1; tx++) {
          if (tm.isSolid(tx, ty)) solidsHere.push({ rect: tm.rectOf(tx, ty), box: null });
        }
      }
    }
    for (const s of solids) solidsHere.push({ rect: s, box: s });
    for (const { rect, box } of solidsHere) {
      const nx = Math.max(rect.minX, Math.min(cx, rect.maxX));
      const ny = Math.max(rect.minY, Math.min(cy, rect.maxY));
      const ddx = cx - nx;
      const ddy = cy - ny;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 >= circle.r * circle.r) continue;
      if (d2 > EPS) {
        const d = Math.sqrt(d2);
        const push = circle.r - d;
        cx += (ddx / d) * push;
        cy += (ddy / d) * push;
        if (axis === 'x') { if (ddx > 0) hitLeft = true; else if (ddx < 0) hitRight = true; }
        if (ddy > 0) { hitDown = true; groundBox = box; groundTile = box === null; }
        if (ddy < 0) hitUp = true;
      } else {
        // Center inside the rect: push out along the smaller exit.
        const exits = [
          { d: cx - rect.minX + circle.r, x: -1, y: 0 },
          { d: rect.maxX - cx + circle.r, x: 1, y: 0 },
          { d: cy - rect.minY + circle.r, x: 0, y: -1 },
          { d: rect.maxY - cy + circle.r, x: 0, y: 1 },
        ].sort((a, b) => a.d - b.d);
        const e = exits[0]!;
        cx += e.x * e.d;
        cy += e.y * e.d;
        if (e.y === 1) { hitDown = true; groundBox = box; groundTile = box === null; }
        if (e.y === -1) hitUp = true;
        if (e.x === 1) hitLeft = true;
        if (e.x === -1) hitRight = true;
      }
    }
  };

  for (let i = 0; i < steps; i++) {
    cx += sx;
    resolve('x');
    cy += sy;
    resolve('y');
  }
  return { x: cx, y: cy, hitLeft, hitRight, hitUp, hitDown, groundBox, groundTile };
}

/** True when the AABB rests exactly on solid ground (probe 1mm down). */
export function probeGround(box: Aabb, tilemap: TilemapInput, solids: SolidBox[] = []): boolean {
  const r = moveAabb(box, 0, -0.001, tilemap, solids);
  return r.hitDown;
}

export function vec2(x: number, y: number): Vec2 {
  return { x, y };
}
