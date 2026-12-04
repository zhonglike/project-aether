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
