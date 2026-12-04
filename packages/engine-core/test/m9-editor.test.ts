import { describe, it, expect } from 'vitest';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence, ERR,
  type CommandEnvelope, type SubmitResult, type TransactionEnvelope,
} from '../src/index.js';

function makeExecutor(grants: Record<string, string[]> = { owner: ['scene.edit', 'scene.force-undo'], player: [] }) {
  const scene = emptyScene('scene-m9', 'M9 Scene');
  const persistence = new MemoryPersistence(scene);
  const ex = new CommandExecutor({ initialScene: scene, registry: builtinRegistry(), persistence, initialGrants: grants });
  return { ex, persistence };
}

let seq = 0;
function cmdAt(ex: CommandExecutor, partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope {
  return { commandId: `m9-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, params: {}, ...partial };
}
async function create(ex: CommandExecutor, id: string, params: Record<string, unknown> = {}): Promise<SubmitResult> {
  return ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: id, name: id, ...params } }));
}
async function tx(ex: CommandExecutor, commands: { type: string; params: Record<string, unknown> }[]): Promise<SubmitResult> {
  const t: TransactionEnvelope = {
    transactionId: `m9tx-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision,
    commands: commands.map((c) => ({ type: c.type, params: c.params })),
  };
  return ex.submitTransaction(t);
}

describe('M9 unit 3: entity flags + lock guard', () => {
  it('M9-T01: setFlags sets visible/locked/layer and undo restores', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    const r = await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'e1', visible: false, layer: 'Props' } }));
    expect(r.status).toBe('committed');
    expect(ex.getState().entities['e1']!.visible).toBe(false);
    expect(ex.getState().entities['e1']!.layer).toBe('Props');
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['e1']!.visible).toBeUndefined();
    expect(ex.getState().entities['e1']!.layer).toBeUndefined();
  });

  it('M9-T02: locked entity rejects edits but setFlags can unlock; undo of pre-lock edit still works', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: 5, y: 0, z: 0 } } } }));
    await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'e1', locked: true } }));
    const r1 = await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: 9, y: 0, z: 0 } } } }));
    expect(r1).toMatchObject({ status: 'rejected', code: ERR.VALIDATION });
    const r2 = await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'nope' } }));
    expect(r2.status).toBe('rejected');
    const r3 = await ex.submit(cmdAt(ex, { type: 'entity.delete', params: { entityId: 'e1' } }));
    expect(r3.status).toBe('rejected');
    // Undo stack: last committed is the lock itself; undo it, then undo the move.
    const u1 = await ex.undo('owner');
    expect(u1.status).toBe('committed');
    expect(ex.getState().entities['e1']!.locked).toBeUndefined();
    const u2 = await ex.undo('owner');
    expect(u2.status).toBe('committed');
    const pos = ex.getState().entities['e1']!.components['Transform']!['position'] as { x: number };
    expect(pos.x).toBe(0);
  });

  it('M9-T03: setFlags validation rejects empty/invalid flags', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    const r1 = await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'e1' } }));
    expect(r1).toMatchObject({ status: 'rejected', code: ERR.VALIDATION });
    const r2 = await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'e1', layer: '' } }));
    expect(r2.status).toBe('rejected');
    const r3 = await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'ghost', visible: true } }));
    expect(r3.status).toBe('rejected');
  });

  it('M9-T04: group transaction (create group + reparent children) is atomic and undoable', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a');
    await create(ex, 'b');
    const before = ex.currentRevision;
    const r = await tx(ex, [
      { type: 'entity.create', params: { entityId: 'g1', name: 'Group', tags: ['group'] } },
      { type: 'entity.setParent', params: { entityId: 'a', parentId: 'g1' } },
      { type: 'entity.setParent', params: { entityId: 'b', parentId: 'g1' } },
    ]);
    expect(r.status).toBe('committed');
    expect(ex.currentRevision).toBe(before + 1);
    expect(ex.getState().entities['a']!.parentId).toBe('g1');
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['g1']).toBeUndefined();
    expect(ex.getState().entities['a']!.parentId).toBeNull();
  });

  it('M9-T05: transaction with one invalid command rolls back fully (no partial group)', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a');
    const hashBefore = JSON.stringify(ex.getState().entities);
    const r = await tx(ex, [
      { type: 'entity.create', params: { entityId: 'g1', name: 'Group' } },
      { type: 'entity.setParent', params: { entityId: 'a', parentId: 'g1' } },
      { type: 'entity.setParent', params: { entityId: 'a', parentId: 'ghost' } },
    ]);
    expect(r.status).toBe('rejected');
    expect(JSON.stringify(ex.getState().entities)).toBe(hashBefore);
  });

  it('M9-T06: player actor (no scene.edit grant) cannot reach edit commands', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    const r1 = await ex.submit(cmdAt(ex, { type: 'entity.create', actor: 'player', params: { entityId: 'p1', name: 'p1' } }));
    expect(r1).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_DENIED });
    const r2 = await ex.submit(cmdAt(ex, { type: 'entity.setFlags', actor: 'player', params: { entityId: 'e1', visible: false } }));
    expect(r2).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_DENIED });
    const r3 = await ex.submit(cmdAt(ex, { type: 'component.set', actor: 'player', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: 1, y: 0, z: 0 } } } }));
    expect(r3).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_DENIED });
  });
});

describe('M9 unit 5: transform ops + TD-013 fix transaction', () => {
  it('M9-T07: TD-013 fix transaction rolls back on rebuild failure (original road intact)', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'terrain.generate', params: { seed: 5, preset: 'hills', width: 65, depth: 65, cellSize: 2, amplitude: 10, originX: -64, originZ: -64, waterLevel: 1 } }));
    const pts = [{ x: -40, z: -20 }, { x: 0, z: 0 }, { x: 40, z: 20 }];
    await ex.submit(cmdAt(ex, { type: 'world.buildRoad', params: { entityId: 'road1', points: pts, width: 5 } }));
    const roadBefore = JSON.stringify(ex.getState().entities['road1']);
    const terrainBefore = JSON.stringify(ex.getState().terrain);
    // Fix attempt with an invalid rebuild (single point road) must fail atomically.
    const bad = await tx(ex, [
      { type: 'entity.delete', params: { entityId: 'road1' } },
      { type: 'world.buildRoad', params: { entityId: 'road1', points: [{ x: 0, z: 0 }], width: 5 } },
    ]);
    expect(bad.status).toBe('rejected');
    expect(JSON.stringify(ex.getState().entities['road1'])).toBe(roadBefore);
    expect(JSON.stringify(ex.getState().terrain)).toBe(terrainBefore);
  });

  it('M9-T08: TD-013 valid fix transaction commits once; Undo restores pre-fix state', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'terrain.generate', params: { seed: 5, preset: 'hills', width: 65, depth: 65, cellSize: 2, amplitude: 10, originX: -64, originZ: -64, waterLevel: 1 } }));
    const pts = [{ x: -40, z: -20 }, { x: 0, z: 0 }, { x: 40, z: 20 }];
    await ex.submit(cmdAt(ex, { type: 'world.buildRoad', params: { entityId: 'road1', points: pts, width: 5 } }));
    const stateBefore = JSON.stringify(ex.getState());
    const revBefore = ex.currentRevision;
    const fix = await tx(ex, [
      { type: 'entity.delete', params: { entityId: 'road1' } },
      { type: 'world.buildRoad', params: { entityId: 'road1', points: pts, width: 7 } },
    ]);
    expect(fix.status).toBe('committed');
    expect(ex.currentRevision).toBe(revBefore + 1);
    expect(ex.getState().entities['road1']!.components['Road']!['width']).toBe(7);
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(JSON.stringify(ex.getState())).toBe(stateBefore);
  });

  it('M9-T09: batch transform transaction with one invalid member rolls back all', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a');
    await create(ex, 'b');
    const hashBefore = JSON.stringify(ex.getState().entities);
    const r = await tx(ex, [
      { type: 'component.set', params: { entityId: 'a', componentType: 'Transform', fields: { position: { x: 3, y: 0, z: 0 } } } },
      { type: 'component.set', params: { entityId: 'b', componentType: 'Transform', fields: { position: { x: 'bad', y: 0, z: 0 } } } },
    ]);
    expect(r.status).toBe('rejected');
    expect(JSON.stringify(ex.getState().entities)).toBe(hashBefore);
  });
});

describe('M9 unit 6: prefab lifecycle', () => {
  async function makePrefabScene() {
    const { ex } = makeExecutor();
    await create(ex, 'house');
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'house', componentType: 'MeshRenderer', fields: { primitive: 'box', material: 'stone' } } }));
    await create(ex, 'door', { parentId: 'house' });
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'door', componentType: 'Transform', fields: { position: { x: 0, y: 1, z: 2 } } } }));
    const d = await ex.submit(cmdAt(ex, { type: 'prefab.define', params: { prefabId: 'house-pf', name: 'House', sourceEntityId: 'house' } }));
    expect(d.status).toBe('committed');
    return ex;
  }

  it('M9-T10: instantiate creates deterministic members with template values', async () => {
    const ex = await makePrefabScene();
    const r = await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst1', position: { x: 10, y: 0, z: 0 } } }));
    expect(r.status).toBe('committed');
    const s = ex.getState();
    expect(s.entities['inst1']!.components['MeshRenderer']!['material']).toBe('stone');
    expect(s.entities['inst1:door']).toBeDefined();
    expect(s.entities['inst1:door']!.parentId).toBe('inst1');
    const pos = s.entities['inst1']!.components['Transform']!['position'] as { x: number };
    expect(pos.x).toBe(10);
    const pi = s.entities['inst1']!.components['PrefabInstance']!;
    expect(pi['version']).toBe(1);
    expect((pi['members'] as Record<string, string>)['door']).toBe('inst1:door');
  });

  it('M9-T11: override applies + records; revert restores template value', async () => {
    const ex = await makePrefabScene();
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst1' } }));
    const o = await ex.submit(cmdAt(ex, { type: 'prefab.setOverride', params: { instanceId: 'inst1', localId: 'house', componentType: 'MeshRenderer', field: 'material', value: 'wood' } }));
    expect(o.status).toBe('committed');
    expect(ex.getState().entities['inst1']!.components['MeshRenderer']!['material']).toBe('wood');
    const pi = ex.getState().entities['inst1']!.components['PrefabInstance']!;
    expect(((pi['overrides'] as Record<string, Record<string, Record<string, unknown>>>)['house']!['MeshRenderer']!['material'])).toBe('wood');
    const rv = await ex.submit(cmdAt(ex, { type: 'prefab.revertOverride', params: { instanceId: 'inst1', localId: 'house', componentType: 'MeshRenderer', field: 'material' } }));
    expect(rv.status).toBe('committed');
    expect(ex.getState().entities['inst1']!.components['MeshRenderer']!['material']).toBe('stone');
  });

  it('M9-T12: prefab.update propagates template changes, preserves overrides, bumps version', async () => {
    const ex = await makePrefabScene();
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst1' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst2' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.setOverride', params: { instanceId: 'inst1', localId: 'door', componentType: 'Transform', field: 'position', value: { x: 9, y: 9, z: 9 } } }));
    // Change source: material stone->brick, door moves, add window child.
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'house', componentType: 'MeshRenderer', fields: { material: 'brick' } } }));
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'door', componentType: 'Transform', fields: { position: { x: 1, y: 1, z: 1 } } } }));
    await create(ex, 'window', { parentId: 'house' });
    const revBefore = ex.currentRevision;
    const u = await ex.submit(cmdAt(ex, { type: 'prefab.update', params: { prefabId: 'house-pf', sourceEntityId: 'house' } }));
    expect(u.status).toBe('committed');
    expect(ex.currentRevision).toBe(revBefore + 1);
    const s = ex.getState();
    expect(s.entities['inst1']!.components['MeshRenderer']!['material']).toBe('brick');
    expect(s.entities['inst2']!.components['MeshRenderer']!['material']).toBe('brick');
    const p1 = s.entities['inst1:door']!.components['Transform']!['position'] as { x: number };
    expect(p1.x).toBe(9); // override preserved
    const p2 = s.entities['inst2:door']!.components['Transform']!['position'] as { x: number };
    expect(p2.x).toBe(1); // template propagated
    expect(s.entities['inst1:window']).toBeDefined(); // new member created
    expect(s.entities['inst1']!.components['PrefabInstance']!['version']).toBe(2);
    // Undo restores pre-update propagation state.
    const un = await ex.undo('owner');
    expect(un.status).toBe('committed');
    expect(ex.getState().entities['inst1']!.components['MeshRenderer']!['material']).toBe('stone');
    expect(ex.getState().entities['inst1:window']).toBeUndefined();
  });

  it('M9-T13: prefab.update refused when a member is locked (atomic)', async () => {
    const ex = await makePrefabScene();
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst1' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'inst1:door', locked: true } }));
    const before = JSON.stringify(ex.getState());
    const u = await ex.submit(cmdAt(ex, { type: 'prefab.update', params: { prefabId: 'house-pf', sourceEntityId: 'house' } }));
    expect(u.status).toBe('rejected');
    expect(JSON.stringify(ex.getState())).toBe(before);
  });

  it('M9-T14: prefab.delete detaches instances (entities stay, linkage removed)', async () => {
    const ex = await makePrefabScene();
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst1' } }));
    const d = await ex.submit(cmdAt(ex, { type: 'prefab.delete', params: { prefabId: 'house-pf' } }));
    expect(d.status).toBe('committed');
    const s = ex.getState();
    expect(s.entities['inst1']).toBeDefined();
    expect(s.entities['inst1']!.components['PrefabInstance']).toBeUndefined();
    expect(s.entities['inst1:door']!.components['PrefabMember']).toBeUndefined();
    expect((s.settings['prefabs'] as Record<string, unknown>)['house-pf']).toBeUndefined();
  });

  it('M9-T15: instantiate with colliding member ids is rejected', async () => {
    const ex = await makePrefabScene();
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst1' } }));
    const r = await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'house-pf', instanceId: 'inst1' } }));
    expect(r.status).toBe('rejected');
  });
});

describe('M9 unit 7: presets', () => {
  it('M9-T16: preset save/apply restores settings + transforms; undo returns', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'scene.setSetting', params: { key: 'runtime', value: { walkSpeed: 6 } } }));
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: 3, y: 0, z: 0 } } } }));
    await ex.submit(cmdAt(ex, { type: 'preset.save', params: { presetId: 'p1', name: 'Fast' } }));
    await ex.submit(cmdAt(ex, { type: 'scene.setSetting', params: { key: 'runtime', value: { walkSpeed: 1 } } }));
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: 0, y: 0, z: 0 } } } }));
    const a = await ex.submit(cmdAt(ex, { type: 'preset.apply', params: { presetId: 'p1' } }));
    expect(a.status).toBe('committed');
    expect((ex.getState().settings['runtime'] as { walkSpeed: number }).walkSpeed).toBe(6);
    expect((ex.getState().entities['e1']!.components['Transform']!['position'] as { x: number }).x).toBe(3);
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect((ex.getState().settings['runtime'] as { walkSpeed: number }).walkSpeed).toBe(1);
  });

  it('M9-T17: preset.apply refused when a target entity is locked', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'preset.save', params: { presetId: 'p1', name: 'P' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'e1', locked: true } }));
    const before = JSON.stringify(ex.getState());
    const a = await ex.submit(cmdAt(ex, { type: 'preset.apply', params: { presetId: 'p1' } }));
    expect(a.status).toBe('rejected');
    expect(JSON.stringify(ex.getState())).toBe(before);
  });

  it('M9-T18: preset snapshot excludes prefabs/presets/mods definitions', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'prefab.define', params: { prefabId: 'pf1', name: 'PF', sourceEntityId: 'e1' } }));
    await ex.submit(cmdAt(ex, { type: 'preset.save', params: { presetId: 'p1', name: 'P' } }));
    const preset = (ex.getState().settings['presets'] as Record<string, { settings: Record<string, unknown> }>)['p1']!;
    expect(preset.settings['prefabs']).toBeUndefined();
    expect(preset.settings['presets']).toBeUndefined();
  });
});

describe('M9 unit 8: JSON config import/export + MOD interface', () => {
  it('M9-T19: importConfig merges settings + entities, preserves unknown fields', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'keep');
    const r = await ex.submit(cmdAt(ex, {
      type: 'scene.importConfig',
      params: {
        config: {
          settings: { runtime: { walkSpeed: 7 }, customUnknown: { nested: [1, 2, 3] } },
          entities: [
            { id: 'imported', name: 'Imported', parentId: null, tags: ['x'], futureField: 'kept', components: { Transform: { position: { x: 2, y: 0, z: 0 }, futureCompField: 42 } } },
          ],
        },
      },
    }));
    expect(r.status).toBe('committed');
    const s = ex.getState();
    expect((s.settings['runtime'] as { walkSpeed: number }).walkSpeed).toBe(7);
    expect(s.settings['customUnknown']).toEqual({ nested: [1, 2, 3] });
    expect(s.entities['imported']!['futureField']).toBe('kept');
    expect(s.entities['imported']!.components['Transform']!['futureCompField']).toBe(42);
    expect(s.entities['keep']).toBeDefined();
  });

  it('M9-T20: export->import round-trip into a fresh scene reproduces settings+entities', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a');
    await create(ex, 'b', { parentId: 'a' });
    await ex.submit(cmdAt(ex, { type: 'scene.setSetting', params: { key: 'runtime', value: { walkSpeed: 5 } } }));
    const src = ex.getState();
    const exported = {
      settings: structuredClone(src.settings),
      entities: Object.values(src.entities).map((e) => structuredClone(e)),
    };
    const { ex: ex2 } = makeExecutor();
    const r = await ex2.submit(cmdAt(ex2, { type: 'scene.importConfig', params: { config: exported } }));
    expect(r.status).toBe('committed');
    const dst = ex2.getState();
    expect(dst.settings).toEqual(src.settings);
    expect(Object.keys(dst.entities).sort()).toEqual(Object.keys(src.entities).sort());
    expect(dst.entities['b']!.parentId).toBe('a');
    expect(JSON.stringify(dst.entities['a']!.components)).toBe(JSON.stringify(src.entities['a']!.components));
  });

  it('M9-T21: importConfig rejects invalid component data and locked targets atomically', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'e1', locked: true } }));
    const before = JSON.stringify(ex.getState());
    const r1 = await ex.submit(cmdAt(ex, { type: 'scene.importConfig', params: { config: { entities: [{ id: 'e1', name: 'Hacked' }] } } }));
    expect(r1.status).toBe('rejected');
    const r2 = await ex.submit(cmdAt(ex, { type: 'scene.importConfig', params: { config: { entities: [{ id: 'n1', components: { Camera: { fov: 999 } } }] } } }));
    expect(r2.status).toBe('rejected');
    expect(JSON.stringify(ex.getState())).toBe(before);
  });

  it('M9-T22: MOD install/setSetting/template/uninstall lifecycle + validation', async () => {
    const { ex } = makeExecutor();
    const bad = await ex.submit(cmdAt(ex, { type: 'mod.install', params: { manifest: { id: 'Bad ID!', name: 'X', version: '1.0.0' } } }));
    expect(bad.status).toBe('rejected');
    const ok = await ex.submit(cmdAt(ex, {
      type: 'mod.install',
      params: {
        manifest: {
          id: 'speed-mod', name: 'Speed Mod', version: '1.0.0',
          settings: { runtime: { walkSpeed: 12 } },
          templates: [{ name: 'Turret', components: { MeshRenderer: { primitive: 'cylinder', material: 'stone' }, Collider: { shape: 'cylinder' } } }],
        },
      },
    }));
    expect(ok.status).toBe('committed');
    const dup = await ex.submit(cmdAt(ex, { type: 'mod.install', params: { manifest: { id: 'speed-mod', name: 'Again', version: '1.0.1' } } }));
    expect(dup.status).toBe('rejected');
    const inst = await ex.submit(cmdAt(ex, { type: 'mod.instantiateTemplate', params: { modId: 'speed-mod', templateName: 'Turret', entityId: 'turret1', position: { x: 3, y: 0, z: 0 } } }));
    expect(inst.status).toBe('committed');
    expect(ex.getState().entities['turret1']!.components['MeshRenderer']!['primitive']).toBe('cylinder');
    await ex.submit(cmdAt(ex, { type: 'mod.setEnabled', params: { modId: 'speed-mod', enabled: false } }));
    const inst2 = await ex.submit(cmdAt(ex, { type: 'mod.instantiateTemplate', params: { modId: 'speed-mod', templateName: 'Turret', entityId: 'turret2' } }));
    expect(inst2.status).toBe('rejected');
    await ex.submit(cmdAt(ex, { type: 'mod.setSetting', params: { modId: 'speed-mod', key: 'difficulty', value: 'hard' } }));
    const mods = ex.getState().settings['mods'] as Record<string, { settings: Record<string, unknown> }>;
    expect(mods['speed-mod']!.settings['difficulty']).toBe('hard');
    const un = await ex.submit(cmdAt(ex, { type: 'mod.uninstall', params: { modId: 'speed-mod' } }));
    expect(un.status).toBe('committed');
    expect((ex.getState().settings['mods'] as Record<string, unknown>)['speed-mod']).toBeUndefined();
    expect(ex.getState().entities['turret1']).toBeDefined(); // instantiated entities remain
  });
});

describe('M9 bridge#7 gates: hierarchy semantics', () => {
  it('M9-T23: self-parent and A->B->C->A cycles rejected with zero change', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a'); await create(ex, 'b', { parentId: 'a' }); await create(ex, 'c', { parentId: 'b' });
    const before = JSON.stringify(ex.getState());
    const r1 = await ex.submit(cmdAt(ex, { type: 'entity.setParent', params: { entityId: 'a', parentId: 'a' } }));
    expect(r1.status).toBe('rejected');
    const r2 = await ex.submit(cmdAt(ex, { type: 'entity.setParent', params: { entityId: 'a', parentId: 'c' } }));
    expect(r2.status).toBe('rejected');
    expect(JSON.stringify(ex.getState())).toBe(before);
  });

  it('M9-T24: delete-parent policy = children promoted to grandparent; undo restores links', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'gp'); await create(ex, 'p', { parentId: 'gp' }); await create(ex, 'kid', { parentId: 'p' });
    const r = await ex.submit(cmdAt(ex, { type: 'entity.delete', params: { entityId: 'p' } }));
    expect(r.status).toBe('committed');
    expect(ex.getState().entities['p']).toBeUndefined();
    expect(ex.getState().entities['kid']!.parentId).toBe('gp');
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['p']).toBeDefined();
    expect(ex.getState().entities['kid']!.parentId).toBe('p');
  });

  it('M9-T25: reparent into own descendant rejected; multi cross-parent move is one transaction', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a'); await create(ex, 'b', { parentId: 'a' }); await create(ex, 'c'); await create(ex, 'd');
    const before = JSON.stringify(ex.getState());
    const bad = await ex.submit(cmdAt(ex, { type: 'entity.setParent', params: { entityId: 'a', parentId: 'b' } }));
    expect(bad.status).toBe('rejected');
    expect(JSON.stringify(ex.getState())).toBe(before);
    const rev0 = ex.currentRevision;
    const r = await tx(ex, [
      { type: 'entity.setParent', params: { entityId: 'b', parentId: 'c' } },
      { type: 'entity.setParent', params: { entityId: 'd', parentId: 'c' } },
    ]);
    expect(r.status).toBe('committed');
    expect(ex.currentRevision).toBe(rev0 + 1);
    expect(ex.getState().entities['b']!.parentId).toBe('c');
    expect(ex.getState().entities['d']!.parentId).toBe('c');
    await ex.undo('owner');
    expect(ex.getState().entities['b']!.parentId).toBe('a');
    expect(ex.getState().entities['d']!.parentId).toBeNull();
  });
});

describe('M9 bridge#7 gates: inspector + version conflicts', () => {
  it('M9-T26: stale baseRevision on a conflicting field -> CONFLICT, zero change; non-conflicting rebases', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1'); await create(ex, 'e2');
    const staleBase = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: 5, y: 0, z: 0 } } } }));
    const before = JSON.stringify(ex.getState());
    const conflict = await ex.submit({ commandId: 'm9-conflict', actor: 'owner', baseRevision: staleBase, type: 'component.set', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: 9, y: 0, z: 0 } } } });
    expect(conflict).toMatchObject({ status: 'rejected', code: ERR.CONFLICT });
    expect(JSON.stringify(ex.getState())).toBe(before);
    const ok = await ex.submit({ commandId: 'm9-rebase', actor: 'owner', baseRevision: staleBase, type: 'component.set', params: { entityId: 'e2', componentType: 'Transform', fields: { position: { x: 3, y: 0, z: 0 } } } });
    expect(ok.status).toBe('committed');
  });

  it('M9-T27: component add/set/remove undo-redo restores component data completely', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Camera', fields: { fov: 70 } } }));
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Camera', fields: { fov: 80 } } }));
    await ex.undo('owner');
    expect(ex.getState().entities['e1']!.components['Camera']!['fov']).toBe(70);
    await ex.undo('owner');
    expect(ex.getState().entities['e1']!.components['Camera']).toBeUndefined();
    await ex.redo('owner');
    expect(ex.getState().entities['e1']!.components['Camera']!['fov']).toBe(70);
    await ex.redo('owner');
    expect(ex.getState().entities['e1']!.components['Camera']!['fov']).toBe(80);
    await ex.submit(cmdAt(ex, { type: 'component.remove', params: { entityId: 'e1', componentType: 'Camera' } }));
    expect(ex.getState().entities['e1']!.components['Camera']).toBeUndefined();
    await ex.undo('owner');
    expect(ex.getState().entities['e1']!.components['Camera']!['fov']).toBe(80);
  });

  it('M9-T28: invalid field value rejected with revision and state unchanged', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    const rev = ex.currentRevision;
    const before = JSON.stringify(ex.getState());
    const r = await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Camera', fields: { fov: 999 } } }));
    expect(r.status).toBe('rejected');
    expect(ex.currentRevision).toBe(rev);
    expect(JSON.stringify(ex.getState())).toBe(before);
  });
});

describe('M9 bridge#7 gates: global transaction semantics', () => {
  it('M9-T29: duplicate commandId has no duplicate side effect; payload mismatch rejected', async () => {
    const { ex } = makeExecutor();
    const cmd = { commandId: 'm9-dup', actor: 'owner', baseRevision: 0, type: 'entity.create', params: { entityId: 'e1', name: 'e1' } };
    const r1 = await ex.submit(cmd);
    expect(r1.status).toBe('committed');
    const rev = ex.currentRevision;
    const r2 = await ex.submit(cmd);
    expect(r2.status).toBe('committed');
    expect(ex.currentRevision).toBe(rev);
    expect(Object.keys(ex.getState().entities)).toEqual(['e1']);
    const r3 = await ex.submit({ ...cmd, params: { entityId: 'e2', name: 'e2' } });
    expect(r3).toMatchObject({ status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE });
    expect(ex.getState().entities['e2']).toBeUndefined();
  });

  it('M9-T30: long-run 60 edits, undo-all returns to initial state, redo-all to final', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    const initial = JSON.stringify(ex.getState());
    for (let i = 1; i <= 60; i++) {
      const r = await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Transform', fields: { position: { x: i, y: i / 2, z: -i } } } }));
      expect(r.status).toBe('committed');
    }
    const final = JSON.stringify(ex.getState());
    for (let i = 0; i < 60; i++) expect((await ex.undo('owner')).status).toBe('committed');
    expect(JSON.stringify(ex.getState())).toBe(initial);
    for (let i = 0; i < 60; i++) expect((await ex.redo('owner')).status).toBe('committed');
    expect(JSON.stringify(ex.getState())).toBe(final);
  });

  it('M9-T31: undo/redo restores hierarchy links and prefab metadata', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a'); await create(ex, 'b');
    await tx(ex, [
      { type: 'entity.create', params: { entityId: 'g', name: 'G' } },
      { type: 'entity.setParent', params: { entityId: 'a', parentId: 'g' } },
      { type: 'entity.setParent', params: { entityId: 'b', parentId: 'g' } },
    ]);
    await ex.undo('owner');
    expect(ex.getState().entities['g']).toBeUndefined();
    expect(ex.getState().entities['a']!.parentId).toBeNull();
    await ex.redo('owner');
    expect(ex.getState().entities['a']!.parentId).toBe('g');
    await ex.submit(cmdAt(ex, { type: 'prefab.define', params: { prefabId: 'pf', name: 'PF', sourceEntityId: 'a' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'pf', instanceId: 'inst' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.setOverride', params: { instanceId: 'inst', localId: 'a', componentType: 'Transform', field: 'position', value: { x: 7, y: 0, z: 0 } } }));
    await ex.undo('owner'); await ex.undo('owner'); await ex.undo('owner');
    expect(((ex.getState().settings['prefabs'] ?? {}) as Record<string, unknown>)['pf']).toBeUndefined();
    expect(ex.getState().entities['inst']).toBeUndefined();
    await ex.redo('owner'); await ex.redo('owner'); await ex.redo('owner');
    const inst = ex.getState().entities['inst']!;
    const pi = inst.components['PrefabInstance']! as { overrides: Record<string, Record<string, Record<string, unknown>>> };
    expect((pi.overrides['a']!['Transform']!['position'] as { x: number }).x).toBe(7);
  });
});

describe('M9 bridge#7 gates: prefab conflict policy', () => {
  it('M9-T32: template change propagates to non-overridden, override wins; removed component with overrides retained', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'src');
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'src', componentType: 'MeshRenderer', fields: { primitive: 'box', material: 'stone' } } }));
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'src', componentType: 'Collider', fields: { shape: 'box' } } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.define', params: { prefabId: 'pf', name: 'PF', sourceEntityId: 'src' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'pf', instanceId: 'i1' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'pf', instanceId: 'i2' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.setOverride', params: { instanceId: 'i1', localId: 'src', componentType: 'MeshRenderer', field: 'material', value: 'wood' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.setOverride', params: { instanceId: 'i1', localId: 'src', componentType: 'Collider', field: 'shape', value: 'sphere' } }));
    // Template evolves: material stone->metal, Collider removed.
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'src', componentType: 'MeshRenderer', fields: { material: 'metal' } } }));
    await ex.submit(cmdAt(ex, { type: 'component.remove', params: { entityId: 'src', componentType: 'Collider' } }));
    const u = await ex.submit(cmdAt(ex, { type: 'prefab.update', params: { prefabId: 'pf', sourceEntityId: 'src', expectedVersion: 1 } }));
    expect(u.status).toBe('committed');
    const s = ex.getState();
    expect(s.entities['i2']!.components['MeshRenderer']!['material']).toBe('metal');
    expect(s.entities['i2']!.components['Collider']).toBeUndefined();
    expect(s.entities['i1']!.components['MeshRenderer']!['material']).toBe('wood');
    expect(s.entities['i1']!.components['Collider']!['shape']).toBe('sphere'); // retained, not silently dropped
    // Undo restores template version + instance data + overrides.
    await ex.undo('owner');
    const s2 = ex.getState();
    expect(((s2.settings['prefabs'] as Record<string, { version: number }>)['pf']!).version).toBe(1);
    expect(s2.entities['i2']!.components['MeshRenderer']!['material']).toBe('stone');
    expect(s2.entities['i1']!.components['Collider']!['shape']).toBe('sphere');
  });

  it('M9-T33: prefab version conflict and wrong-type override rejected with zero change', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'src');
    await ex.submit(cmdAt(ex, { type: 'prefab.define', params: { prefabId: 'pf', name: 'PF', sourceEntityId: 'src' } }));
    await ex.submit(cmdAt(ex, { type: 'prefab.instantiate', params: { prefabId: 'pf', instanceId: 'i1' } }));
    const before = JSON.stringify(ex.getState());
    const vc = await ex.submit(cmdAt(ex, { type: 'prefab.update', params: { prefabId: 'pf', sourceEntityId: 'src', expectedVersion: 99 } }));
    expect(vc.status).toBe('rejected');
    const wt = await ex.submit(cmdAt(ex, { type: 'prefab.setOverride', params: { instanceId: 'i1', localId: 'src', componentType: 'Transform', field: 'position', value: 'not-a-vec3' } }));
    expect(wt.status).toBe('rejected');
    expect(JSON.stringify(ex.getState())).toBe(before);
  });
});

describe('M9 bridge#7 gates: JSON/MOD hostile inputs', () => {
  it('M9-T34: config version/format/proto/depth/colon-id guards reject with zero change; v0/v1 accepted', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'e1');
    const before = JSON.stringify(ex.getState());
    const badConfigs: Record<string, unknown>[] = [
      { version: 2, settings: {} },
      { format: 'other-format', settings: {} },
      { settings: JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown> },
      { entities: [{ id: 'a:b', name: 'x' }] },
      { settings: { deep: (() => { let o: Record<string, unknown> = {}; let cur = o; for (let i = 0; i < 50; i++) { cur['n'] = {}; cur = cur['n'] as Record<string, unknown>; } return o; })() } },
    ];
    for (const config of badConfigs) {
      const r = await ex.submit(cmdAt(ex, { type: 'scene.importConfig', params: { config } }));
      expect(r.status).toBe('rejected');
    }
    expect(JSON.stringify(ex.getState())).toBe(before);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    const v0 = await ex.submit(cmdAt(ex, { type: 'scene.importConfig', params: { config: { version: 0, settings: { runtime: { walkSpeed: 3 } } } } }));
    expect(v0.status).toBe('committed');
    const v1 = await ex.submit(cmdAt(ex, { type: 'scene.importConfig', params: { config: { format: 'aether-scene-config', version: 1, settings: { runtime: { walkSpeed: 4 } } } } }));
    expect(v1.status).toBe('committed');
  });
});

describe('M9 bridge#7 gates: M3 bridge connectivity audit', () => {
  it('M9-T35: gizmo-style bridge move breaks connectivity in audit; moving back restores', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'terrain.generate', params: { seed: 3, preset: 'hills', width: 65, depth: 65, cellSize: 2, amplitude: 0, originX: -64, originZ: -64, waterLevel: -2 } }));
    await ex.submit(cmdAt(ex, { type: 'world.buildRoad', params: { entityId: 'road-w', points: [{ x: -40, z: 0 }, { x: -8, z: 0 }], width: 4, surface: 'stone' } }));
    await ex.submit(cmdAt(ex, { type: 'world.buildRoad', params: { entityId: 'road-e', points: [{ x: 8, z: 0 }, { x: 40, z: 0 }], width: 4, surface: 'stone' } }));
    await ex.submit(cmdAt(ex, { type: 'world.buildBridge', params: { entityId: 'bridge', from: { x: -8, z: 0 }, to: { x: 8, z: 0 }, width: 4 } }));
    const { auditWorld } = await import('../src/index.js');
    expect(auditWorld(ex.getState()).issues.filter((i) => i.type === 'BRIDGE_DISCONNECTED')).toEqual([]);
    // Gizmo move of a bridge translates its component geometry (store semantics).
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'bridge', componentType: 'Bridge', fields: { from: { x: -8, z: 14 }, to: { x: 8, z: 14 } } } }));
    const flagged = auditWorld(ex.getState()).issues.filter((i) => i.type === 'BRIDGE_DISCONNECTED');
    expect(flagged.length).toBeGreaterThan(0);
    expect(flagged[0]!.objectId).toBe('bridge');
    await ex.undo('owner');
    expect(auditWorld(ex.getState()).issues.filter((i) => i.type === 'BRIDGE_DISCONNECTED')).toEqual([]);
  });
});

describe('M9-T36: batch delete locked semantics (review #8 action item)', () => {
  it('M9-T36a: transaction with a locked target rejects whole batch, zero change', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a');
    await create(ex, 'b');
    await create(ex, 'c');
    await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'b', locked: true } }));
    const before = JSON.stringify(ex.getState());
    const revBefore = ex.currentRevision;
    // Simulates a target locked after the editor built its plan: the whole
    // transaction must roll back, never delete a/c and report success.
    const r = await tx(ex, [
      { type: 'entity.delete', params: { entityId: 'a' } },
      { type: 'entity.delete', params: { entityId: 'b' } },
      { type: 'entity.delete', params: { entityId: 'c' } },
    ]);
    expect(r.status).toBe('rejected');
    expect(ex.currentRevision).toBe(revBefore);
    expect(JSON.stringify(ex.getState())).toBe(before);
  });

  it('M9-T36b: transaction with a missing target rejects whole batch, zero change', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a');
    await create(ex, 'c');
    const before = JSON.stringify(ex.getState());
    const revBefore = ex.currentRevision;
    const r = await tx(ex, [
      { type: 'entity.delete', params: { entityId: 'a' } },
      { type: 'entity.delete', params: { entityId: 'ghost' } },
      { type: 'entity.delete', params: { entityId: 'c' } },
    ]);
    expect(r.status).toBe('rejected');
    expect(ex.currentRevision).toBe(revBefore);
    expect(JSON.stringify(ex.getState())).toBe(before);
  });

  it('M9-T36c: filtered batch deletes unlocked in one revision; undo restores only deleted, locked byte-identical', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'a');
    await create(ex, 'b');
    await create(ex, 'c');
    await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'b', locked: true } }));
    const lockedBefore = JSON.stringify(ex.getState().entities['b']);
    const revBefore = ex.currentRevision;
    // Editor plan (rule 1) filters b out; remaining [a, c] one transaction.
    const r = await tx(ex, [
      { type: 'entity.delete', params: { entityId: 'a' } },
      { type: 'entity.delete', params: { entityId: 'c' } },
    ]);
    expect(r.status).toBe('committed');
    expect(ex.currentRevision).toBe(revBefore + 1);
    expect(ex.getState().entities['a']).toBeUndefined();
    expect(ex.getState().entities['c']).toBeUndefined();
    expect(JSON.stringify(ex.getState().entities['b'])).toBe(lockedBefore);
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['a']).toBeDefined();
    expect(ex.getState().entities['c']).toBeDefined();
    expect(JSON.stringify(ex.getState().entities['b'])).toBe(lockedBefore);
    const rd = await ex.redo('owner');
    expect(rd.status).toBe('committed');
    expect(ex.getState().entities['a']).toBeUndefined();
    expect(JSON.stringify(ex.getState().entities['b'])).toBe(lockedBefore);
  });

  it('M9-T36d: undo of parent delete restores locked child parentId exactly', async () => {
    const { ex } = makeExecutor();
    await create(ex, 'p');
    await create(ex, 'kid', { parentId: 'p' });
    await ex.submit(cmdAt(ex, { type: 'entity.setFlags', params: { entityId: 'kid', locked: true } }));
    const kidBefore = JSON.stringify(ex.getState().entities['kid']);
    // Core single delete of parent promotes the locked child (M9-T24 policy);
    // the editor batch plan refuses this root (locked-descendant), but the
    // core undo must still restore the child byte-identically.
    const r = await ex.submit(cmdAt(ex, { type: 'entity.delete', params: { entityId: 'p' } }));
    expect(r.status).toBe('committed');
    expect(ex.getState().entities['kid']!.parentId).toBeNull();
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['p']).toBeDefined();
    expect(JSON.stringify(ex.getState().entities['kid'])).toBe(kidBefore);
  });
});

describe('M14: graph.save/graph.delete M0 commands', () => {
  it('M14-T33: graph.save stores versioned graph in settings; undo restores; delete removes', async () => {
    const { ex } = makeExecutor();
    const graph = {
      format: 'aether-graph', formatVersion: 1, graphId: 'g1', name: 'G', version: 1,
      permissions: [], variables: [], nodes: [{ id: 'n1', type: 'event.onStart', x: 0, y: 0, params: {} }], edges: [], groups: [],
      futureField: 'kept',
    };
    const r1 = await ex.submit(cmdAt(ex, { type: 'graph.save', params: { graphId: 'g1', graph } }));
    expect(r1.status).toBe('committed');
    const stored = (ex.getState().settings['graphs'] as Record<string, Record<string, unknown>>)['g1']!;
    expect(stored['version']).toBe(1);
    expect(stored['futureField']).toBe('kept');
    const r2 = await ex.submit(cmdAt(ex, { type: 'graph.save', params: { graphId: 'g1', graph: { ...graph, name: 'G2' } } }));
    expect(r2.status).toBe('committed');
    expect(((ex.getState().settings['graphs'] as Record<string, Record<string, unknown>>)['g1']!)['version']).toBe(2);
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(((ex.getState().settings['graphs'] as Record<string, Record<string, unknown>>)['g1']!)['name']).toBe('G');
    const rd = await ex.submit(cmdAt(ex, { type: 'graph.delete', params: { graphId: 'g1' } }));
    expect(rd.status).toBe('committed');
    expect((ex.getState().settings['graphs'] as Record<string, unknown>)['g1']).toBeUndefined();
    const rd2 = await ex.submit(cmdAt(ex, { type: 'graph.delete', params: { graphId: 'g1' } }));
    expect(rd2.status).toBe('rejected');
  });

  it('M14-T34: graph.save rejects malformed graphs with zero change', async () => {
    const { ex } = makeExecutor();
    const before = JSON.stringify(ex.getState());
    const bads: Record<string, unknown>[] = [
      { graphId: 'g1', graph: { format: 'nope', graphId: 'g1', nodes: [], edges: [], variables: [] } },
      { graphId: 'g1', graph: { format: 'aether-graph', graphId: 'other', nodes: [], edges: [], variables: [] } },
      { graphId: 'g1', graph: { format: 'aether-graph', graphId: 'g1', nodes: [{ id: 'n1', type: 'x' }, { id: 'n1', type: 'y' }], edges: [], variables: [] } },
      { graphId: 'g1', graph: 'not-an-object' },
    ];
    for (const params of bads) {
      const r = await ex.submit(cmdAt(ex, { type: 'graph.save', params }));
      expect(r.status).toBe('rejected');
    }
    expect(JSON.stringify(ex.getState())).toBe(before);
  });
});
