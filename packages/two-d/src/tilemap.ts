// G2 tilemap runtime (2.3.0): world-space tile queries over the
// serializable TilemapData. A cell is solid when any collision layer
// holds a non-empty tile whose tileset entry is solid (default
// true). Queries outside the map are empty (never solid, never an
// error) so characters can leave the map and respawn logic decides.
import {
  validateTilemapData, validateTileset,
  type TilemapData, type TilesetDef,
} from '@aether/engine-core';
import { tileCenter, tileRect, worldToTile, type Vec2 } from './coords.js';

export class TilemapRuntime {
  readonly data: TilemapData;
  readonly tileset: TilesetDef;
  readonly origin: Vec2;
  private solidById = new Map<number, boolean>();
  private collisionLayers: { tiles: number[] }[] = [];

  constructor(data: TilemapData, tileset: TilesetDef, origin: Vec2 = { x: 0, y: 0 }) {
    const errors = [...validateTileset(tileset), ...validateTilemapData(data, tileset)];
    if (errors.length > 0) throw new Error(`invalid tilemap: ${errors.join('; ')}`);
    this.data = data;
    this.tileset = tileset;
    this.origin = { ...origin };
    for (const t of tileset.tiles) this.solidById.set(t.id, t.solid ?? true);
    this.collisionLayers = data.layers.filter((l) => l.collision);
  }

  get width(): number { return this.data.width; }
  get height(): number { return this.data.height; }
  get tileSize(): number { return this.data.tileSize; }

  /** World-space bounds of the whole map. */
  bounds(): { minX: number; minY: number; maxX: number; maxY: number } {
    return {
      minX: this.origin.x,
      minY: this.origin.y,
      maxX: this.origin.x + this.width * this.tileSize,
      maxY: this.origin.y + this.height * this.tileSize,
    };
  }

  inBounds(tx: number, ty: number): boolean {
    return tx >= 0 && ty >= 0 && tx < this.width && ty < this.height;
  }

  /** Tile id on a layer at (tx,ty); 0 outside the map or empty. */
  tileAt(layerName: string, tx: number, ty: number): number {
    if (!this.inBounds(tx, ty)) return 0;
    const layer = this.data.layers.find((l) => l.name === layerName);
    if (!layer) throw new Error(`unknown tilemap layer '${layerName}'`);
    return layer.tiles[ty * this.width + tx]!;
  }

  isSolid(tx: number, ty: number): boolean {
    if (!this.inBounds(tx, ty)) return false;
    for (const layer of this.collisionLayers) {
      const id = layer.tiles[ty * this.width + tx]!;
      if (id !== 0 && this.solidById.get(id)) return true;
    }
    return false;
  }

  tileAtWorld(p: Vec2): { tx: number; ty: number } {
    return worldToTile(p, this.origin, this.tileSize);
  }

  solidAtWorld(p: Vec2): boolean {
    const { tx, ty } = this.tileAtWorld(p);
    return this.isSolid(tx, ty);
  }

  centerOf(tx: number, ty: number): Vec2 {
    return tileCenter(tx, ty, this.origin, this.tileSize);
  }

  rectOf(tx: number, ty: number): { minX: number; minY: number; maxX: number; maxY: number } {
    return tileRect(tx, ty, this.origin, this.tileSize);
  }

  /**
   * Inclusive tile range overlapped by a world rect. The max edge is
   * exclusive: a rect ending exactly on a tile boundary does not
   * include the next tile.
   */
  tileRangeForRect(rect: { minX: number; minY: number; maxX: number; maxY: number }): { tx0: number; ty0: number; tx1: number; ty1: number } {
    const ts = this.tileSize;
    const eps = 1e-9;
    return {
      tx0: Math.floor((rect.minX - this.origin.x) / ts),
      ty0: Math.floor((rect.minY - this.origin.y) / ts),
      tx1: Math.floor((rect.maxX - eps - this.origin.x) / ts),
      ty1: Math.floor((rect.maxY - eps - this.origin.y) / ts),
    };
  }

  /** True when any solid tile overlaps the rect (touching edges excluded). */
  rectOverlapsSolid(rect: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
    const r = this.tileRangeForRect(rect);
    for (let ty = r.ty0; ty <= r.ty1; ty++) {
      for (let tx = r.tx0; tx <= r.tx1; tx++) {
        if (this.isSolid(tx, ty)) return true;
      }
    }
    return false;
  }
}
