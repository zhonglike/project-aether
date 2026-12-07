// G2 2D pipeline model (2.3.0): serializable 2D data definitions
// (tilesets, tilemaps, sprite sheets) and their validation. Pure data
// + validation only — runtime math lives in @aether/two-d, rendering
// in @aether/renderer. Authoritative 2D state changes go through the
// M0 commands in commands.ts (twod.setTilemap / paintTiles /
// setSprite / setCamera); per-frame playback and physics state are
// presentation/runtime state, never scene data.
//
// Coordinate conventions (binding):
// - 2D world: X right, Y up, 1 unit = 1 meter. Entity
//   Transform.position.x/y carry 2D position.
// - Tilemap: entity position = bottom-left corner of tile (0,0);
//   tile (tx,ty) with ty=0 the bottom row; tiles[ty*width+tx];
//   0 = empty, otherwise a tileset tile id.
// - Sprite pixels convert via pixelsPerUnit (scene setting
//   settings.twoD.pixelsPerUnit, default 32).

export interface TilesetTileDef {
  /** Positive integer id (0 is reserved for empty). */
  id: number;
  /** Solid tiles collide when on a collision layer. Default true. */
  solid?: boolean;
  name?: string;
}

export interface TilesetDef {
  name?: string;
  /** Tile size in texture pixels. */
  tileWidth: number;
  tileHeight: number;
  /** Tiles per row in the tileset texture. */
  columns: number;
  tiles: TilesetTileDef[];
}

export interface TilemapLayerDef {
  name: string;
  /** Collision layers make their solid tiles collide. */
  collision?: boolean;
  /** Row-major tile ids, index = ty*width+tx, ty=0 bottom row. */
  tiles: number[];
}

export interface TilemapData {
  width: number;
  height: number;
  /** Tile edge length in world units. */
  tileSize: number;
  layers: TilemapLayerDef[];
}

export interface SpriteAnimDef {
  name: string;
  /** Sheet frame indices in playback order. */
  frames: number[];
  fps: number;
  loop?: boolean;
}

export interface SpriteSheetDef {
  frameWidth: number;
  frameHeight: number;
  columns: number;
  /** Rows in the sheet; derived from image height when omitted. */
  rows?: number;
  animations: SpriteAnimDef[];
}

export interface CameraBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const MAX_TILEMAP_CELLS_PER_LAYER = 1_000_000;
export const MAX_TILEMAP_DIMENSION = 4096;
export const MAX_PAINT_EDITS = 100_000;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function finiteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function posInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

/** Highest tile id in a tileset (0 when the tileset has no tiles). */
export function tilesetMaxTileId(tileset: TilesetDef): number {
  return tileset.tiles.reduce((m, t) => Math.max(m, t.id), 0);
}

/** Validate a tileset definition. Returns named errors (empty = valid). */
export function validateTileset(def: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(def)) return ['tileset must be an object'];
  if (!posInt(def['tileWidth'])) errors.push('tileset.tileWidth must be a positive integer (pixels)');
  if (!posInt(def['tileHeight'])) errors.push('tileset.tileHeight must be a positive integer (pixels)');
  if (!posInt(def['columns'])) errors.push('tileset.columns must be a positive integer');
  if (def['name'] !== undefined && typeof def['name'] !== 'string') errors.push('tileset.name must be a string');
  const tiles = def['tiles'];
  if (!Array.isArray(tiles) || tiles.length === 0) {
    errors.push('tileset.tiles must be a non-empty array');
  } else {
    const seen = new Set<number>();
    tiles.forEach((t, i) => {
      if (!isObj(t)) { errors.push(`tileset.tiles[${i}] must be an object`); return; }
      const id = t['id'];
      if (!posInt(id)) { errors.push(`tileset.tiles[${i}].id must be a positive integer (0 is empty)`); return; }
      if (seen.has(id)) errors.push(`duplicate tile id ${id}`);
      seen.add(id);
      if (t['solid'] !== undefined && typeof t['solid'] !== 'boolean') errors.push(`tile ${id} solid must be a boolean`);
      if (t['name'] !== undefined && typeof t['name'] !== 'string') errors.push(`tile ${id} name must be a string`);
    });
  }
  return errors;
}

/**
 * Validate tilemap data against a tileset. Every defect is named with
 * its layer and coordinates; nothing is guessed or clamped.
 */
export function validateTilemapData(data: unknown, tileset?: TilesetDef): string[] {
  const errors: string[] = [];
  if (!isObj(data)) return ['tilemap must be an object'];
  const width = data['width'];
  const height = data['height'];
  if (!posInt(width) || (width as number) > MAX_TILEMAP_DIMENSION) {
    errors.push(`tilemap.width must be an integer in [1, ${MAX_TILEMAP_DIMENSION}]`);
  }
  if (!posInt(height) || (height as number) > MAX_TILEMAP_DIMENSION) {
    errors.push(`tilemap.height must be an integer in [1, ${MAX_TILEMAP_DIMENSION}]`);
  }
  if (!finiteNum(data['tileSize']) || (data['tileSize'] as number) <= 0) {
    errors.push('tilemap.tileSize must be a number > 0 (world units)');
  }
  if (posInt(width) && posInt(height) && (width as number) * (height as number) > MAX_TILEMAP_CELLS_PER_LAYER) {
    errors.push(`tilemap ${width}x${height} exceeds ${MAX_TILEMAP_CELLS_PER_LAYER} cells per layer`);
  }
  const layers = data['layers'];
  if (!Array.isArray(layers) || layers.length === 0) {
    errors.push('tilemap.layers must be a non-empty array');
    return errors;
  }
  const maxId = tileset ? tilesetMaxTileId(tileset) : undefined;
  const knownIds = tileset ? new Set(tileset.tiles.map((t) => t.id)) : undefined;
  const layerNames = new Set<string>();
  layers.forEach((layer, li) => {
    if (!isObj(layer)) { errors.push(`layers[${li}] must be an object`); return; }
    const name = layer['name'];
    if (typeof name !== 'string' || name.length === 0) {
      errors.push(`layers[${li}].name must be a non-empty string`);
      return;
    }
    if (layerNames.has(name)) errors.push(`duplicate layer name '${name}'`);
    layerNames.add(name);
    if (layer['collision'] !== undefined && typeof layer['collision'] !== 'boolean') {
      errors.push(`layer '${name}' collision must be a boolean`);
    }
    const tiles = layer['tiles'];
    if (!Array.isArray(tiles)) { errors.push(`layer '${name}' tiles must be an array`); return; }
    if (posInt(width) && posInt(height)) {
      const expected = (width as number) * (height as number);
      if (tiles.length !== expected) {
        errors.push(`layer '${name}' has ${tiles.length} tiles, expected ${expected} (${width}x${height})`);
        return;
      }
      let reported = 0;
      for (let ty = 0; ty < (height as number) && reported < 5; ty++) {
        for (let tx = 0; tx < (width as number) && reported < 5; tx++) {
          const v = tiles[ty * (width as number) + tx];
          if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
            errors.push(`layer '${name}' tile (${tx},${ty}) must be a non-negative integer, got ${JSON.stringify(v)}`);
            reported++;
          } else if (knownIds && v !== 0 && !knownIds.has(v)) {
            errors.push(`layer '${name}' tile (${tx},${ty}) id ${v} is not in the tileset (max id ${maxId})`);
            reported++;
          }
        }
      }
    }
  });
  return errors;
}

/** Validate a sprite-sheet definition (structure only, no image dims). */
export function validateSpriteSheet(def: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(def)) return ['spriteSheet must be an object'];
  if (!posInt(def['frameWidth'])) errors.push('spriteSheet.frameWidth must be a positive integer (pixels)');
  if (!posInt(def['frameHeight'])) errors.push('spriteSheet.frameHeight must be a positive integer (pixels)');
  if (!posInt(def['columns'])) errors.push('spriteSheet.columns must be a positive integer');
  if (def['rows'] !== undefined && !posInt(def['rows'])) errors.push('spriteSheet.rows must be a positive integer');
  const anims = def['animations'];
  if (!Array.isArray(anims)) {
    errors.push('spriteSheet.animations must be an array');
    return errors;
  }
  const names = new Set<string>();
  anims.forEach((a, i) => {
    if (!isObj(a)) { errors.push(`animations[${i}] must be an object`); return; }
    const name = a['name'];
    if (typeof name !== 'string' || name.length === 0) { errors.push(`animations[${i}].name must be a non-empty string`); return; }
    if (names.has(name)) errors.push(`duplicate animation name '${name}'`);
    names.add(name);
    const frames = a['frames'];
    if (!Array.isArray(frames) || frames.length === 0) {
      errors.push(`animation '${name}' frames must be a non-empty array`);
    } else {
      frames.forEach((f, j) => {
        if (typeof f !== 'number' || !Number.isInteger(f) || f < 0) {
          errors.push(`animation '${name}' frames[${j}] must be a non-negative integer`);
        }
      });
    }
    if (!finiteNum(a['fps']) || (a['fps'] as number) <= 0) errors.push(`animation '${name}' fps must be a number > 0`);
    if (a['loop'] !== undefined && typeof a['loop'] !== 'boolean') errors.push(`animation '${name}' loop must be a boolean`);
  });
  return errors;
}

/** Validate a SpriteRenderer component payload. */
export function validateSpriteRenderer(data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const tex = data['texture'];
  if (tex !== undefined) {
    const o = tex as { assetId?: unknown } | null;
    if (!o || typeof o !== 'object' || typeof o.assetId !== 'string') {
      errors.push('SpriteRenderer.texture must be an assetRef {assetId, contentHash?}');
    }
  }
  const sheet = data['sheet'];
  if (sheet !== null && sheet !== undefined) errors.push(...validateSpriteSheet(sheet));
  const animation = data['animation'];
  if (animation !== undefined && typeof animation !== 'string') errors.push('SpriteRenderer.animation must be a string');
  if (typeof animation === 'string' && animation !== '' && isObj(sheet)) {
    const anims = (sheet['animations'] as { name?: unknown }[] | undefined) ?? [];
    if (!anims.some((a) => a.name === animation)) {
      errors.push(`SpriteRenderer.animation '${animation}' is not an animation of the sprite sheet`);
    }
  }
  const frame = data['frame'];
  if (frame !== undefined && (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 0)) {
    errors.push('SpriteRenderer.frame must be a non-negative integer');
  }
  for (const f of ['flipX', 'flipY', 'ySort', 'playing'] as const) {
    if (data[f] !== undefined && typeof data[f] !== 'boolean') errors.push(`SpriteRenderer.${f} must be a boolean`);
  }
  if (data['layer'] !== undefined && typeof data['layer'] !== 'string') errors.push('SpriteRenderer.layer must be a string');
  if (data['orderInLayer'] !== undefined && !finiteNum(data['orderInLayer'])) errors.push('SpriteRenderer.orderInLayer must be a finite number');
  for (const f of ['pivotX', 'pivotY'] as const) {
    const v = data[f];
    if (v !== undefined && (!finiteNum(v) || (v as number) < 0 || (v as number) > 1)) {
      errors.push(`SpriteRenderer.${f} must be within [0, 1]`);
    }
  }
  if (data['speed'] !== undefined && (!finiteNum(data['speed']) || (data['speed'] as number) < 0)) {
    errors.push('SpriteRenderer.speed must be a number >= 0');
  }
  if (data['color'] !== undefined && typeof data['color'] !== 'string') errors.push('SpriteRenderer.color must be a string');
  return errors;
}

/** Validate camera bounds (null = unbounded). */
export function validateCameraBounds(bounds: unknown): string[] {
  if (bounds === null || bounds === undefined) return [];
  if (!isObj(bounds)) return ['Camera2D.bounds must be an object or null'];
  const errors: string[] = [];
  for (const f of ['minX', 'minY', 'maxX', 'maxY'] as const) {
    if (!finiteNum(bounds[f])) errors.push(`Camera2D.bounds.${f} must be a finite number`);
  }
  if (errors.length === 0) {
    if ((bounds['minX'] as number) > (bounds['maxX'] as number)) errors.push('Camera2D.bounds.minX must be <= maxX');
    if ((bounds['minY'] as number) > (bounds['maxY'] as number)) errors.push('Camera2D.bounds.minY must be <= maxY');
  }
  return errors;
}

/** Validate a Camera2D component payload. */
export function validateCamera2D(data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (data['zoom'] !== undefined && (!finiteNum(data['zoom']) || (data['zoom'] as number) <= 0)) {
    errors.push('Camera2D.zoom must be a number > 0');
  }
  if (data['viewHeight'] !== undefined && (!finiteNum(data['viewHeight']) || (data['viewHeight'] as number) <= 0)) {
    errors.push('Camera2D.viewHeight must be a number > 0');
  }
  if (data['smoothing'] !== undefined && (!finiteNum(data['smoothing']) || (data['smoothing'] as number) < 0 || (data['smoothing'] as number) > 1)) {
    errors.push('Camera2D.smoothing must be within [0, 1]');
  }
  if (data['followEntityId'] !== undefined && typeof data['followEntityId'] !== 'string') {
    errors.push('Camera2D.followEntityId must be a string');
  }
  for (const f of ['offsetX', 'offsetY'] as const) {
    if (data[f] !== undefined && !finiteNum(data[f])) errors.push(`Camera2D.${f} must be a finite number`);
  }
  errors.push(...validateCameraBounds(data['bounds']));
  return errors;
}

/** Validate a Collider2D component payload. */
export function validateCollider2D(data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const shape = data['shape'];
  if (shape !== undefined && shape !== 'aabb' && shape !== 'circle') {
    errors.push("Collider2D.shape must be 'aabb' or 'circle'");
  }
  for (const f of ['sizeX', 'sizeY'] as const) {
    if (data[f] !== undefined && (!finiteNum(data[f]) || (data[f] as number) <= 0)) {
      errors.push(`Collider2D.${f} must be a number > 0`);
    }
  }
  if (data['radius'] !== undefined && (!finiteNum(data['radius']) || (data['radius'] as number) <= 0)) {
    errors.push('Collider2D.radius must be a number > 0');
  }
  for (const f of ['offsetX', 'offsetY'] as const) {
    if (data[f] !== undefined && !finiteNum(data[f])) errors.push(`Collider2D.${f} must be a finite number`);
  }
  if (data['isTrigger'] !== undefined && typeof data['isTrigger'] !== 'boolean') {
    errors.push('Collider2D.isTrigger must be a boolean');
  }
  return errors;
}

export interface PaintEdit {
  layer: string;
  x: number;
  y: number;
  tile: number;
}

/**
 * Validate a paintTiles batch against a tilemap + tileset. The batch
 * is atomic: any invalid edit rejects the whole batch with the
 * offending edit named.
 */
export function validatePaintEdits(edits: unknown, tilemap: TilemapData, tileset: TilesetDef): string[] {
  const errors: string[] = [];
  if (!Array.isArray(edits)) return ['edits must be an array'];
  if (edits.length === 0) return ['edits must not be empty'];
  if (edits.length > MAX_PAINT_EDITS) return [`edits exceeds ${MAX_PAINT_EDITS} per batch`];
  const layerNames = new Set(tilemap.layers.map((l) => l.name));
  const knownIds = new Set(tileset.tiles.map((t) => t.id));
  edits.forEach((e, i) => {
    if (!isObj(e)) { errors.push(`edits[${i}] must be an object`); return; }
    const layer = e['layer'];
    const x = e['x'];
    const y = e['y'];
    const tile = e['tile'];
    if (typeof layer !== 'string' || !layerNames.has(layer)) {
      errors.push(`edits[${i}] layer '${String(layer)}' does not exist in the tilemap`);
      return;
    }
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x >= tilemap.width) {
      errors.push(`edits[${i}] x=${String(x)} out of bounds [0, ${tilemap.width})`);
      return;
    }
    if (typeof y !== 'number' || !Number.isInteger(y) || y < 0 || y >= tilemap.height) {
      errors.push(`edits[${i}] y=${String(y)} out of bounds [0, ${tilemap.height})`);
      return;
    }
    if (typeof tile !== 'number' || !Number.isInteger(tile) || tile < 0 || (tile !== 0 && !knownIds.has(tile))) {
      errors.push(`edits[${i}] tile id ${String(tile)} is not in the tileset`);
    }
  });
  return errors;
}
