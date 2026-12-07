// G2 2D pipeline M0 tests: tilemap/sprite/camera commands, deep
// validation (named defects, atomic paint batches), permission gate,
// undo, and save/load round-trip alignment.
import { describe, expect, it } from 'vitest';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  serializeScene, deserializeScene, stateHash,
  validateTilemapData, validateSpriteSheet, validatePaintEdits,
  type CommandEnvelope, type TilesetDef,
} from '../src/index.js';

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'owner'): CommandEnvelope {
  return { commandId: `g2-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}

function makeExecutor() {
  const scene = emptyScene('scene-g2', 'G2');
  const persistence = new MemoryPersistence(scene);
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'], viewer: [] },
  });
  return { ex, persistence };
}

const TILESET: TilesetDef = {
  name: 'test', tileWidth: 32, tileHeight: 32, columns: 4,
  tiles: [{ id: 1, solid: true }, { id: 2, solid: true }, { id: 3, solid: false }],
};

function tilemapParams() {
  return {
    tileset: structuredClone(TILESET),
    width: 4, height: 3, tileSize: 1,
    layers: [
      { name: 'ground', collision: true, tiles: [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0] },
      { name: 'decor', collision: false, tiles: [0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0] },
    ],
  };
}

async function mapEntity(ex: CommandExecutor): Promise<void> {
  const r = await ex.submit(cmd(ex, 'entity.create', { entityId: 'map', name: 'Map' }));
  expect(r.status).toBe('committed');
  const r2 = await ex.submit(cmd(ex, 'twod.setTilemap', { entityId: 'map', ...tilemapParams() }));
  expect(r2.status).toBe('committed');
}

describe('G2 tilemap validation', () => {
  it('names layer size mismatch and out-of-tileset ids with coordinates', () => {
    const badSize = validateTilemapData(
      { width: 2, height: 2, tileSize: 1, layers: [{ name: 'g', tiles: [1, 1, 1] }] },
      TILESET,
    );
    expect(badSize.join(' ')).toMatch(/layer 'g' has 3 tiles, expected 4/);
    const badId = validateTilemapData(
      { width: 2, height: 2, tileSize: 1, layers: [{ name: 'g', tiles: [1, 0, 0, 9] }] },
      TILESET,
    );
    expect(badId.join(' ')).toMatch(/tile \(1,1\) id 9 is not in the tileset/);
    const badVal = validateTilemapData(
      { width: 2, height: 1, tileSize: 1, layers: [{ name: 'g', tiles: [1.5, -1] }] },
      TILESET,
    );
    expect(badVal.join(' ')).toMatch(/non-negative integer/);
    const dup = validateTilemapData(
      { width: 1, height: 1, tileSize: 1, layers: [{ name: 'g', tiles: [0] }, { name: 'g', tiles: [0] }] },
      TILESET,
    );
    expect(dup.join(' ')).toMatch(/duplicate layer name/);
  });

  it('sprite sheet validation names defects', () => {
    expect(validateSpriteSheet({ frameWidth: 0, frameHeight: 32, columns: 4, animations: [] }).join(' '))
      .toMatch(/frameWidth/);
    expect(validateSpriteSheet({
      frameWidth: 32, frameHeight: 32, columns: 4,
      animations: [{ name: 'run', frames: [], fps: 8 }],
    }).join(' ')).toMatch(/frames must be a non-empty array/);
    expect(validateSpriteSheet({
      frameWidth: 32, frameHeight: 32, columns: 4,
      animations: [{ name: 'run', frames: [0], fps: -1 }],
    }).join(' ')).toMatch(/fps must be a number > 0/);
  });

  it('paint edit validation names the offending edit', () => {
    const tm = { width: 4, height: 3, tileSize: 1, layers: [{ name: 'ground', tiles: new Array(12).fill(0) }] };
    expect(validatePaintEdits([{ layer: 'nope', x: 0, y: 0, tile: 1 }], tm, TILESET).join(' '))
      .toMatch(/layer 'nope' does not exist/);
    expect(validatePaintEdits([{ layer: 'ground', x: 4, y: 0, tile: 1 }], tm, TILESET).join(' '))
      .toMatch(/x=4 out of bounds/);
    expect(validatePaintEdits([{ layer: 'ground', x: 0, y: 0, tile: 7 }], tm, TILESET).join(' '))
      .toMatch(/tile id 7 is not in the tileset/);
  });
});

describe('G2 twod M0 commands', () => {
  it('setTilemap installs the component; paintTiles edits atomically', async () => {
    const { ex } = makeExecutor();
    await mapEntity(ex);
    const tm = ex.getState().entities['map']!.components['Tilemap']!;
    expect(tm['width']).toBe(4);
    expect((tm['layers'] as { tiles: number[] }[])[0]!.tiles[0]).toBe(1);

    const r = await ex.submit(cmd(ex, 'twod.paintTiles', {
      entityId: 'map',
      edits: [
        { layer: 'ground', x: 1, y: 1, tile: 2 },
        { layer: 'ground', x: 2, y: 1, tile: 2 },
        { layer: 'decor', x: 0, y: 2, tile: 3 },
      ],
    }));
    expect(r.status).toBe('committed');
    const layers = ex.getState().entities['map']!.components['Tilemap']!['layers'] as { name: string; tiles: number[] }[];
    expect(layers[0]!.tiles[1 * 4 + 1]).toBe(2);
    expect(layers[0]!.tiles[1 * 4 + 2]).toBe(2);
    expect(layers[1]!.tiles[2 * 4 + 0]).toBe(3);
  });

  it('a paint batch with one bad edit applies nothing', async () => {
    const { ex } = makeExecutor();
    await mapEntity(ex);
    const before = stateHash(ex.getState());
    const r = await ex.submit(cmd(ex, 'twod.paintTiles', {
      entityId: 'map',
      edits: [
        { layer: 'ground', x: 0, y: 1, tile: 2 },
        { layer: 'ground', x: 99, y: 1, tile: 2 },
      ],
    }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/x=99 out of bounds/);
    expect(stateHash(ex.getState())).toBe(before);
  });

  it('setTilemap rejects invalid data with named defects', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmd(ex, 'entity.create', { entityId: 'map', name: 'Map' }));
    const bad = tilemapParams();
    bad.layers[0]!.tiles = [1, 1, 1];
    const r = await ex.submit(cmd(ex, 'twod.setTilemap', { entityId: 'map', ...bad }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/has 3 tiles, expected 12/);
    expect(ex.getState().entities['map']!.components['Tilemap']).toBeUndefined();
  });

  it('paintTiles requires a Tilemap component and a tileset', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmd(ex, 'entity.create', { entityId: 'bare', name: 'Bare' }));
    const r = await ex.submit(cmd(ex, 'twod.paintTiles', {
      entityId: 'bare', edits: [{ layer: 'ground', x: 0, y: 0, tile: 1 }],
    }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/no Tilemap component/);
  });

  it('setSprite validates sheet + animation references', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmd(ex, 'entity.create', { entityId: 'hero', name: 'Hero' }));
    const sheet = {
      frameWidth: 32, frameHeight: 32, columns: 4,
      animations: [{ name: 'run', frames: [0, 1], fps: 8 }],
    };
    let r = await ex.submit(cmd(ex, 'twod.setSprite', {
      entityId: 'hero', texture: { assetId: 'hero-sheet' }, sheet, animation: 'run', flipX: true,
    }));
    expect(r.status).toBe('committed');
    const sr = ex.getState().entities['hero']!.components['SpriteRenderer']!;
    expect(sr['animation']).toBe('run');
    expect(sr['flipX']).toBe(true);
    r = await ex.submit(cmd(ex, 'twod.setSprite', { entityId: 'hero', animation: 'swim' }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/'swim' is not an animation/);
    r = await ex.submit(cmd(ex, 'twod.setSprite', { entityId: 'hero', pivotX: 1.5 }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/pivotX must be within/);
  });

  it('setCamera validates bounds and follow target existence', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmd(ex, 'entity.create', { entityId: 'cam', name: 'Cam' }));
    let r = await ex.submit(cmd(ex, 'twod.setCamera', {
      entityId: 'cam', zoom: 2, bounds: { minX: 0, minY: 0, maxX: 40, maxY: 15 }, followEntityId: '__player',
    }));
    expect(r.status).toBe('committed');
    r = await ex.submit(cmd(ex, 'twod.setCamera', { entityId: 'cam', bounds: { minX: 10, minY: 0, maxX: 5, maxY: 5 } }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/minX must be <= maxX/);
    r = await ex.submit(cmd(ex, 'twod.setCamera', { entityId: 'cam', followEntityId: 'ghost' }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/does not exist/);
  });

  it('component.set cannot bypass deep 2D validation', async () => {
    const { ex } = makeExecutor();
    await mapEntity(ex);
    const r = await ex.submit(cmd(ex, 'component.set', {
      entityId: 'map', componentType: 'Tilemap',
      fields: { layers: [{ name: 'ground', tiles: [1, 2] }] },
    }));
    expect(r.status).toBe('rejected');
    expect(r.message).toMatch(/expected 12/);
    const r2 = await ex.submit(cmd(ex, 'component.set', {
      entityId: 'map', componentType: 'Collider2D', fields: { shape: 'hexagon' },
    }));
    expect(r2.status).toBe('rejected');
    expect(r2.message).toMatch(/shape must be/);
  });

  it('permission gate: viewer cannot paint; undo restores tiles', async () => {
    const { ex } = makeExecutor();
    await mapEntity(ex);
    const denied = await ex.submit(cmd(ex, 'twod.paintTiles', {
      entityId: 'map', edits: [{ layer: 'ground', x: 0, y: 1, tile: 2 }],
    }, 'viewer'));
    expect(denied.status).toBe('rejected');
    const before = stateHash(ex.getState());
    const r = await ex.submit(cmd(ex, 'twod.paintTiles', {
      entityId: 'map', edits: [{ layer: 'ground', x: 0, y: 1, tile: 2 }],
    }));
    expect(r.status).toBe('committed');
    expect(stateHash(ex.getState())).not.toBe(before);
    const undo = await ex.undo('owner');
    expect(undo.status).toBe('committed');
    expect(stateHash(ex.getState())).toBe(before);
  });

  it('tilemap survives serialize/deserialize byte-identical (no misalignment)', async () => {
    const { ex } = makeExecutor();
    await mapEntity(ex);
    await ex.submit(cmd(ex, 'twod.paintTiles', {
      entityId: 'map',
      edits: [
        { layer: 'ground', x: 3, y: 2, tile: 2 },
        { layer: 'decor', x: 0, y: 0, tile: 3 },
      ],
    }));
    const state = ex.getState();
    const restored = deserializeScene(serializeScene(state), builtinRegistry());
    expect(stateHash(restored)).toBe(stateHash(state));
    const layers = restored.entities['map']!.components['Tilemap']!['layers'] as { tiles: number[] }[];
    expect(layers[0]!.tiles[2 * 4 + 3]).toBe(2);
    expect(layers[1]!.tiles[0]).toBe(3);
  });
});
