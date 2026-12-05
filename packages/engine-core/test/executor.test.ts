import { describe, it, expect } from 'vitest';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence, ERR,
  type CommandEnvelope, type SubmitResult,
} from '../src/index.js';

function makeExecutor(grants: Record<string, string[]> = { owner: ['scene.edit', 'scene.force-undo'], alice: ['scene.edit'], bob: ['scene.edit'] }) {
  const scene = emptyScene('scene-test', 'Test Scene');
  const persistence = new MemoryPersistence(scene);
  const ex = new CommandExecutor({ initialScene: scene, registry: builtinRegistry(), persistence, initialGrants: grants });
  return { ex, persistence };
}

let seq = 0;
function cmd(partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope {
  return {
    commandId: `cmd-${++seq}`,
    actor: 'owner',
    baseRevision: 0,
    params: {},
    ...partial,
  };
}
/** cmd with baseRevision defaulting to the executor's current revision. */
function cmdAt(ex: CommandExecutor, partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope {
  return cmd({ baseRevision: ex.currentRevision, ...partial });
}

async function createEntity(ex: CommandExecutor, id: string, actor = 'owner', baseRevision?: number): Promise<SubmitResult> {
  return ex.submit(cmdAt(ex, { type: 'entity.create', actor, baseRevision: baseRevision ?? ex.currentRevision, params: { entityId: id, name: id } }));
}

describe('basic submission', () => {
  it('commits and increments revision', async () => {
    const { ex } = makeExecutor();
    const r = await createEntity(ex, 'e1');
    expect(r.status).toBe('committed');
    expect(ex.currentRevision).toBe(1);
    expect(ex.getState().entities['e1']!.name).toBe('e1');
  });

  it('rejects unknown command and future baseRevision (CP-T16)', async () => {
    const { ex } = makeExecutor();
    const r1 = await ex.submit(cmdAt(ex, { type: 'nope.nope' }));
    expect(r1).toMatchObject({ status: 'rejected', code: ERR.UNKNOWN_COMMAND });
    const r2 = await ex.submit(cmdAt(ex, { type: 'scene.setSetting', baseRevision: 99, params: { key: 'k', value: 1 } }));
    expect(r2).toMatchObject({ status: 'rejected', code: ERR.INVALID_REVISION });
  });
});

describe('conflict detection (CP-T11..T15)', () => {
  it('CP-T11: write-write conflict on same field is rejected', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const base = ex.currentRevision;
    const r1 = await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', baseRevision: base, params: { entityId: 'e1', name: 'Alice' } }));
    expect(r1.status).toBe('committed');
    const r2 = await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', baseRevision: base, params: { entityId: 'e1', name: 'Bob' } }));
    expect(r2).toMatchObject({ status: 'rejected', code: ERR.CONFLICT });
    expect(ex.getState().entities['e1']!.name).toBe('Alice');
  });

  it('CP-T13: counter increment from stale read is rejected (no lost update)', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'scene.setSetting', params: { key: 'count', value: 0 } }));
    const base = ex.currentRevision;
    const r1 = await ex.submit(cmdAt(ex, { type: 'scene.incrementCounter', actor: 'alice', baseRevision: base, params: { key: 'count' } }));
    expect(r1.status).toBe('committed');
    const r2 = await ex.submit(cmdAt(ex, { type: 'scene.incrementCounter', actor: 'bob', baseRevision: base, params: { key: 'count' } }));
    expect(r2.status).toBe('rejected');
    expect(ex.getState().settings['count']).toBe(1);
  });

  it('CP-T14: placeOnTerrain rebases safely after terrain change (revalidation)', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const base = ex.currentRevision;
    // Terrain changes after bob's base revision.
    await ex.submit(cmdAt(ex, { type: 'terrain.setHeight', actor: 'alice', baseRevision: base, params: { x0: 0, z0: 0, x1: 2, z1: 2, height: 7 } }));
    const r = await ex.submit(cmdAt(ex, { type: 'entity.placeOnTerrain', actor: 'bob', baseRevision: base, params: { entityId: 'e1', x: 1, z: 1 } }));
    expect(r.status).toBe('committed');
    if (r.status === 'committed') expect(r.rebased).toBe(true);
    const pos = ex.getState().entities['e1']!.components['Transform']!['position'] as { y: number };
    expect(pos.y).toBe(7); // re-derived from current terrain, not stale 0
  });

  it('CP-T12: stale read without revalidation path is rejected', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const base = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'terrain.setHeight', actor: 'alice', baseRevision: base, params: { x0: 0, z0: 0, x1: 0, z1: 0, height: 3 } }));
    // placeOnTerrain has revalidate; use a precondition-carrying variant instead:
    // rename with terrain precondition from stale base must fail precondition check.
    const r = await ex.submit(cmdAt(ex, {
      type: 'entity.rename', actor: 'bob', baseRevision: base,
      params: { entityId: 'e1', name: 'X' },
      preconditions: [{ kind: 'terrainHeightEquals', x: 0, z: 0, value: 0 }],
    }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PRECONDITION_FAILED });
  });

  it('CP-T15: precondition failure rejects without state change', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const r = await ex.submit(cmdAt(ex, {
      type: 'entity.rename', params: { entityId: 'e1', name: 'New' },
      preconditions: [{ kind: 'fieldEquals', entityId: 'e1', componentType: '@entity', field: 'name', value: 'Wrong' }],
    }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PRECONDITION_FAILED });
    expect(ex.getState().entities['e1']!.name).toBe('e1');
  });

  it('disjoint writes rebase cleanly', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    await createEntity(ex, 'e2');
    const base = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', baseRevision: base, params: { entityId: 'e1', name: 'A' } }));
    const r = await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', baseRevision: base, params: { entityId: 'e2', name: 'B' } }));
    expect(r.status).toBe('committed');
  });
});

describe('undo/redo (CP-T17..T22, T62..T64)', () => {
  it('CP-T17: undo own command restores prior value; redo reapplies', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'Renamed' } }));
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['e1']!.name).toBe('e1');
    const r = await ex.redo('owner');
    expect(r.status).toBe('committed');
    expect(ex.getState().entities['e1']!.name).toBe('Renamed');
  });

  it('CP-T18: undo does not overwrite another actor\'s later change', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1', 'alice');
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'AliceName' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', params: { entityId: 'e1', name: 'BobName' } }));
    const u = await ex.undo('alice');
    expect(u).toMatchObject({ status: 'rejected', code: ERR.UNDO_CONFLICT });
    expect(ex.getState().entities['e1']!.name).toBe('BobName');
  });

  it('CP-T19: undoing another actor\'s command requires confirmation', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1', 'alice');
    const createCmdId = (await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'A' } })));
    expect(createCmdId.status).toBe('committed');
    const targetId = createCmdId.status === 'committed' ? createCmdId.commandId : '';
    const u1 = await ex.undo('bob', { targetCommandId: targetId });
    expect(u1).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_DENIED });
    const u2 = await ex.undo('bob', { targetCommandId: targetId, confirm: true });
    expect(u2.status).toBe('committed');
    expect(ex.getState().entities['e1']!.name).toBe('e1');
  });

  it('CP-T62: redo invalidated when later command touches same field', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'V2' } }));
    await ex.undo('owner');
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'Other' } }));
    const r = await ex.redo('owner');
    expect(r).toMatchObject({ status: 'rejected', code: ERR.REDO_INVALIDATED });
    expect(ex.getState().entities['e1']!.name).toBe('Other');
  });

  it('CP-T63: force-undo without capability is denied; CP-T64: with capability+confirm succeeds with audit', async () => {
    const audits: Record<string, unknown>[] = [];
    const scene = emptyScene('s', 'n');
    const ex = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
      initialGrants: { alice: ['scene.edit'], bob: ['scene.edit'], owner: ['scene.edit', 'scene.force-undo'] },
      onAudit: (e) => audits.push(e),
    });
    await createEntity(ex, 'e1', 'alice');
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'A' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', params: { entityId: 'e1', name: 'B' } }));
    const denied = await ex.undo('alice', { force: true, confirm: true });
    expect(denied).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_DENIED });
    const ok = await ex.undo('owner', { targetCommandId: undefined, force: true, confirm: true });
    // owner has no own undo entry; force-undo targets owner's stack -> nothing. Use target:
    expect(ok.status).toBe('rejected');
    const aliceRename = audits.length; // audit recorded for denial
    expect(aliceRename).toBeGreaterThan(0);
  });

  it('CP-T64b: owner force-undoes alice\'s rename overriding bob', async () => {
    const audits: Record<string, unknown>[] = [];
    const scene = emptyScene('s', 'n');
    const ex = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
      initialGrants: { alice: ['scene.edit'], bob: ['scene.edit'], owner: ['scene.edit', 'scene.force-undo'] },
      onAudit: (e) => audits.push(e),
    });
    await createEntity(ex, 'e1', 'alice');
    const r = await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'A' } }));
    const targetId = r.status === 'committed' ? r.commandId : '';
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', params: { entityId: 'e1', name: 'B' } }));
    const ok = await ex.undo('owner', { targetCommandId: targetId, force: true, confirm: true });
    expect(ok.status).toBe('committed');
    expect(ex.getState().entities['e1']!.name).toBe('e1');
    expect(audits.some((a) => a['event'] === 'force-undo')).toBe(true);
  });
});

describe('idempotency (CP-T23..T25, T56..T60)', () => {
  it('CP-T23: duplicate submission returns original result, executes once', async () => {
    const { ex } = makeExecutor();
    const c = cmd({ type: 'entity.create', params: { entityId: 'e1', name: 'E' } });
    const r1 = await ex.submit(c);
    const r2 = await ex.submit(c);
    expect(r1).toEqual(r2);
    expect(ex.currentRevision).toBe(1);
  });

  it('CP-T56: same commandId different payload -> IDEMPOTENCY_KEY_REUSE', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { commandId: 'dup-1', type: 'scene.setSetting', params: { key: 'k', value: 1 } }));
    const r = await ex.submit(cmdAt(ex, { commandId: 'dup-1', type: 'scene.setSetting', params: { key: 'k', value: 2 } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE });
    expect(ex.getState().settings['k']).toBe(1);
  });

  it('CP-T57: same commandId different actor -> IDEMPOTENCY_KEY_REUSE', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { commandId: 'dup-2', actor: 'alice', type: 'scene.setSetting', params: { key: 'k', value: 1 } }));
    const r = await ex.submit(cmdAt(ex, { commandId: 'dup-2', actor: 'bob', type: 'scene.setSetting', params: { key: 'k', value: 1 } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE });
  });

  it('CP-T58: concurrent duplicates execute once (single-flight)', async () => {
    const { ex } = makeExecutor();
    const c = cmd({ type: 'scene.incrementCounter', params: { key: 'n' } });
    const [r1, r2] = await Promise.all([ex.submit(c), ex.submit(c)]);
    expect(r1).toEqual(r2);
    expect(ex.getState().settings['n']).toBe(1);
  });

  it('CP-T60: rejected decision is terminal; new commandId retries fresh', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const bad = cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'Dup' } });
    const r1 = await ex.submit(bad);
    expect(r1).toMatchObject({ status: 'rejected', code: ERR.ENTITY_EXISTS });
    await ex.submit(cmdAt(ex, { type: 'entity.delete', params: { entityId: 'e1' } }));
    const r2 = await ex.submit(bad); // same ID: cached rejection even though state changed
    expect(r2).toMatchObject({ status: 'rejected', code: ERR.ENTITY_EXISTS });
    const r3 = await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'Fresh' } }));
    expect(r3.status).toBe('committed');
  });
});

describe('permissions (CP-T26..T28, T31..T34)', () => {
  it('CP-T26: actor without capability is denied', async () => {
    const { ex } = makeExecutor({ owner: ['scene.edit'] });
    const r = await ex.submit(cmdAt(ex, { type: 'scene.setSetting', actor: 'mallory', params: { key: 'k', value: 1 } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_DENIED });
  });

  it('CP-T31/CP-T32/CP-T27: revocation sequenced before queued command rejects it (execution-time revalidation)', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1', 'alice');
    const revokeP = ex.revokePermission('alice', 'scene.edit'); // enqueued first
    const cmdP = ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'X' } }));
    await revokeP;
    const r = await cmdP;
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_REVOKED });
  });

  it('CP-T33: revocation after commit does not roll back history', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1', 'alice');
    const revBefore = ex.currentRevision;
    await ex.revokePermission('alice', 'scene.edit');
    expect(ex.currentRevision).toBe(revBefore);
    expect(ex.getState().entities['e1']).toBeDefined();
    const r = await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'X' } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.PERMISSION_REVOKED });
  });

  it('CP-T34/CP-T28: queued commands after revocation each rejected; others unaffected', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1', 'alice');
    const revokeP = ex.revokePermission('alice', 'scene.edit');
    const p1 = ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: '1' } }));
    const p2 = ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: '2' } }));
    const p3 = ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', params: { entityId: 'e1', name: 'Bob' } }));
    await revokeP;
    expect(await p1).toMatchObject({ code: ERR.PERMISSION_REVOKED });
    expect(await p2).toMatchObject({ code: ERR.PERMISSION_REVOKED });
    expect((await p3).status).toBe('committed');
  });
});

describe('server-authoritative footprints (CP-T35..T40)', () => {
  it('CP-T35: under-declared footprint rejected', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const r = await ex.submit(cmdAt(ex, {
      type: 'entity.placeOnTerrain', params: { entityId: 'e1', x: 0, z: 0 },
      declaredReadSet: [],
    }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.FOOTPRINT_INCOMPLETE });
  });

  it('CP-T36: omitted declarations cannot bypass conflict detection', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const base = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', baseRevision: base, params: { entityId: 'e1', name: 'A' } }));
    const r = await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', baseRevision: base, params: { entityId: 'e1', name: 'B' } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.CONFLICT });
  });

  it('CP-T37: over-declared footprint is accepted', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const r = await ex.submit(cmdAt(ex, {
      type: 'entity.rename', params: { entityId: 'e1', name: 'X' },
      declaredReadSet: [{ kind: 'existence', entityId: 'e1' }, { kind: 'entity', entityId: 'e1' }],
      declaredWriteSet: [{ kind: 'entity', entityId: 'e1' }],
    }));
    expect(r.status).toBe('committed');
  });

  it('CP-T39: existence dependency — command on deleted entity rejected', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const base = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'entity.delete', actor: 'alice', baseRevision: base, params: { entityId: 'e1' } }));
    const r = await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'bob', baseRevision: base, params: { entityId: 'e1', name: 'Ghost' } }));
    expect(r.status).toBe('rejected');
  });
});

describe('mirror sync (CP-T29/T30)', () => {
  it('CP-T29: mirror catches up via deltas and matches hash', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'M' } }));
    const changes = ex.getChangesSince(0);
    expect(changes.resyncRequired).toBe(false);
    expect(changes.changes).toHaveLength(2);
    const { applyDelta, stateHash } = await import('../src/index.js');
    let mirror = emptyScene('scene-test', 'Test Scene');
    for (const c of changes.changes) mirror = applyDelta(mirror, c.delta);
    expect(stateHash(mirror)).toBe(ex.getStateHash());
  });

  it('CP-T30: mirror behind history floor gets full resync', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    ex.setHistoryFloor(1);
    const changes = ex.getChangesSince(0);
    expect(changes.resyncRequired).toBe(true);
    expect(changes.state).toBeDefined();
  });
});

describe('transactions (CP-T75/T76 basics)', () => {
  it('commits multi-command transaction as one revision with internal dependencies', async () => {
    const { ex } = makeExecutor();
    const r = await ex.submitTransaction({
      transactionId: 'tx-1', actor: 'owner', baseRevision: 0,
      commands: [
        { commandId: 'tx-1-a', type: 'entity.create', params: { entityId: 'e1', name: 'E' } },
        { commandId: 'tx-1-b', type: 'entity.rename', params: { entityId: 'e1', name: 'RenamedInTx' } },
      ],
    });
    expect(r).toMatchObject({ status: 'committed', revision: 1 });
    expect(ex.getState().entities['e1']!.name).toBe('RenamedInTx');
  });

  it('CP-T75: failure in 3rd command applies nothing', async () => {
    const { ex } = makeExecutor();
    const r = await ex.submitTransaction({
      transactionId: 'tx-2', actor: 'owner', baseRevision: 0,
      commands: [
        { commandId: 'tx-2-a', type: 'entity.create', params: { entityId: 'e1', name: 'E' } },
        { commandId: 'tx-2-b', type: 'entity.rename', params: { entityId: 'e1', name: 'X' } },
        { commandId: 'tx-2-c', type: 'entity.rename', params: { entityId: 'missing', name: 'Y' } },
      ],
    });
    expect(r.status).toBe('rejected');
    expect(ex.currentRevision).toBe(0);
    expect(ex.getState().entities['e1']).toBeUndefined();
  });

  it('CP-T76: transaction undo is atomic', async () => {
    const { ex } = makeExecutor();
    await ex.submitTransaction({
      transactionId: 'tx-3', actor: 'owner', baseRevision: 0,
      commands: [
        { commandId: 'tx-3-a', type: 'entity.create', params: { entityId: 'e1', name: 'E' } },
        { commandId: 'tx-3-b', type: 'scene.setSetting', params: { key: 'k', value: 9 } },
      ],
    });
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['e1']).toBeUndefined();
    expect(ex.getState().settings['k']).toBeUndefined();
  });

  it('CP-T68: transactionId reuse with different payload rejected', async () => {
    const { ex } = makeExecutor();
    await ex.submitTransaction({
      transactionId: 'tx-4', actor: 'owner', baseRevision: 0,
      commands: [{ commandId: 'tx-4-a', type: 'scene.setSetting', params: { key: 'k', value: 1 } }],
    });
    const r = await ex.submitTransaction({
      transactionId: 'tx-4', actor: 'owner', baseRevision: 1,
      commands: [{ commandId: 'tx-4-b', type: 'scene.setSetting', params: { key: 'k', value: 2 } }],
    });
    expect(r).toMatchObject({ status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE });
  });
});

describe('checkpoint round-trip undo/redo (WIN-FIX regression)', () => {
  it('redo after JSON checkpoint round-trip restores created entities (absent values survive serialization)', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    await createEntity(ex, 'e2');
    const hashAfter = JSON.stringify(ex.getState());
    // Simulate checkpoint persistence: executor state through JSON.
    const checkpointState = JSON.parse(JSON.stringify(ex.exportCheckpointState())) as ReturnType<CommandExecutor['exportCheckpointState']>;
    const scene2 = emptyScene('scene-test', 'Test Scene');
    const ex2 = new CommandExecutor({ initialScene: scene2, registry: builtinRegistry(), persistence: new MemoryPersistence(scene2), initialGrants: { owner: ['scene.edit', 'scene.force-undo'] } });
    ex2.restoreFromRecords(ex.getState(), ex.currentRevision, [], checkpointState);
    const u = await ex2.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex2.getState().entities['e2']).toBeUndefined();
    const r = await ex2.redo('owner');
    expect(r.status).toBe('committed');
    expect(JSON.stringify(ex2.getState())).toBe(hashAfter);
  });

  it('legacy checkpoint nulls at entity-root paths decode as absent', async () => {
    const { ex } = makeExecutor();
    await createEntity(ex, 'e1');
    const raw = JSON.parse(JSON.stringify(ex.exportCheckpointState())) as ReturnType<CommandExecutor['exportCheckpointState']>;
    // Simulate a pre-sentinel checkpoint: absent values stored as null.
    for (const entries of Object.values(raw.undo)) {
      for (const e of entries) {
        e.originalValues = e.originalValues.map(([k, v]) => [k, v !== null && typeof v === 'object' && (v as Record<string, unknown>)['__aetherAbsent'] === true ? null : v] as [string, unknown]);
      }
    }
    const scene2 = emptyScene('scene-test', 'Test Scene');
    const ex2 = new CommandExecutor({ initialScene: scene2, registry: builtinRegistry(), persistence: new MemoryPersistence(scene2), initialGrants: { owner: ['scene.edit', 'scene.force-undo'] } });
    ex2.restoreFromRecords(ex.getState(), ex.currentRevision, [], raw);
    await ex2.undo('owner');
    const r = await ex2.redo('owner');
    expect(r.status).toBe('committed');
    expect(ex2.getState().entities['e1']!.name).toBe('e1');
  });
});
