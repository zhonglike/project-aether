import { describe, it, expect } from 'vitest';
import {
  builtinRegistry, deserializeScene, emptyScene, serializeScene, stateHash,
  sha256Hex, crc32, World, diffStates, applyDelta, invertDelta, migrateToCurrent, CURRENT_FORMAT_VERSION,
} from '../src/index.js';

describe('hash primitives', () => {
  it('sha256 matches known vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('crc32 matches known vector', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('serialization', () => {
  it('round-trips a scene with unknown fields preserved', () => {
    const scene = emptyScene('scene-1', 'Test');
    scene.entities['e1'] = {
      id: 'e1', name: 'Hero', parentId: null, tags: ['player'],
      components: { Transform: { position: { x: 1, y: 2, z: 3 }, customField: 'keep-me' }, FutureComp: { z: 9 } },
      futureEntityField: { nested: true },
    };
    (scene as Record<string, unknown>)['futureSceneField'] = [1, 2, 3];
    const json = serializeScene(scene);
    const back = deserializeScene(json);
    expect(back.entities['e1']!.components['Transform']!['customField']).toBe('keep-me');
    expect(back.entities['e1']!.components['FutureComp']!['z']).toBe(9);
    expect(back.entities['e1']!['futureEntityField']).toEqual({ nested: true });
    expect(back['futureSceneField']).toEqual([1, 2, 3]);
    expect(stateHash(back)).toBe(stateHash(scene));
  });

  it('canonical hash is insertion-order independent', () => {
    const a = emptyScene('s', 'n');
    a.settings = { x: 1, y: 2 };
    const b = emptyScene('s', 'n');
    b.settings = { y: 2, x: 1 };
    expect(stateHash(a)).toBe(stateHash(b));
  });

  it('rejects newer formatVersion', () => {
    const scene = emptyScene('s', 'n');
    scene.formatVersion = 99;
    expect(() => deserializeScene(serializeScene(scene))).toThrow(/newer/);
  });

  it('migrates v0 (array entities) to current format version', () => {
    const v0 = {
      formatVersion: 0, sceneId: 's0', name: 'legacy',
      entities: [{ id: 'e1', name: 'Old', parentId: null, tags: [], components: {} }],
    };
    const migrated = migrateToCurrent(structuredClone(v0) as unknown as Record<string, unknown>);
    expect(migrated['formatVersion']).toBe(CURRENT_FORMAT_VERSION);
    const scene = deserializeScene(JSON.stringify(v0));
    expect(scene.entities['e1']!.name).toBe('Old');
    expect(scene.settings).toEqual({});
    expect(scene.terrain.heights).toEqual({});
  });
});

describe('component registry', () => {
  it('creates defaults and validates types', () => {
    const r = builtinRegistry();
    const t = r.create('Transform');
    expect(t['position']).toEqual({ x: 0, y: 0, z: 0 });
    expect(r.validate('Camera', { fov: 200 })).toHaveLength(1);
    expect(r.validate('Camera', { fov: 60 })).toHaveLength(0);
    expect(r.validate('UnknownComp', { anything: 1 })).toHaveLength(0);
  });
});

describe('delta', () => {
  it('diff/apply/invert round-trips', () => {
    const a = emptyScene('s', 'n');
    const b = structuredClone(a);
    b.entities['e1'] = { id: 'e1', name: 'X', parentId: null, tags: [], components: {} };
    b.settings['k'] = 5;
    const d = diffStates(a, b);
    expect(applyDelta(a, d)).toEqual(b);
    expect(applyDelta(b, invertDelta(a, d))).toEqual(a);
  });
});

describe('ECS world', () => {
  it('builds from scene and queries', () => {
    const scene = emptyScene('s', 'n');
    scene.entities['e1'] = { id: 'e1', name: 'A', parentId: null, tags: ['enemy'], components: { Transform: {}, Rigidbody: {} } };
    scene.entities['e2'] = { id: 'e2', name: 'B', parentId: 'e1', tags: [], components: { Transform: {} } };
    const w = World.fromScene(scene);
    expect(w.entityCount()).toBe(2);
    expect(w.query(['Transform', 'Rigidbody'])).toHaveLength(1);
    expect(w.queryByTag('enemy')).toHaveLength(1);
    const rid1 = w.runtimeId('e1')!;
    expect(w.children(rid1)).toEqual([w.runtimeId('e2')]);
    expect(w.uuid(rid1)).toBe('e1');
  });
});
