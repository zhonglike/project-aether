// F2 history timeline tests: statuses over persisted records,
// undo/redo derivation, recovery replay, zero-mutation reads.
import { describe, it, expect } from 'vitest';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  type CommandEnvelope,
} from '../src/index.js';

let seq = 0;
function cmd(ex: CommandExecutor, partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope {
  return {
    commandId: `f2-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, params: {}, ...partial,
  };
}

function makeExecutor(persistence?: MemoryPersistence) {
  const scene = emptyScene('scene-f2', 'F2 Scene');
  const p = persistence ?? new MemoryPersistence(scene);
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence: p,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
  });
  return { ex, persistence: p };
}

describe('F2 history timeline', () => {
  it('F2-T01 committed/rejected/undone/redone statuses derive correctly', async () => {
    const { ex } = makeExecutor();
    const r1 = await ex.submit(cmd(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'One' } }));
    expect(r1.status).toBe('committed');
    const c1 = r1.commandId;
    const r2 = await ex.submit(cmd(ex, { type: 'entity.create', actor: 'mallory', params: { entityId: 'e2', name: 'Two' } }));
    expect(r2.status).toBe('rejected');
    const r3 = await ex.submit(cmd(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'Uno' } }));
    expect(r3.status).toBe('committed');

    let tl = ex.historyTimeline();
    expect(tl.total).toBe(3);
    const byId = new Map(tl.entries.map((e) => [e.commandId, e]));
    expect(byId.get(c1)!.status).toBe('committed');
    expect(byId.get(c1)!.revision).toBe(1);
    expect(byId.get(c1)!.ts).not.toBeNull();
    const rejected = tl.entries.find((e) => e.kind === 'decision')!;
    expect(rejected.status).toBe('rejected');
    expect(rejected.code).toBeTruthy();
    expect(rejected.revision).toBeUndefined();

    const undoR = await ex.undo('owner');
    expect(undoR.status).toBe('committed');
    tl = ex.historyTimeline();
    const renameEntry = tl.entries.find((e) => e.commandId === r3.commandId)!;
    expect(renameEntry.status).toBe('undone');
    const undoEntry = tl.entries.find((e) => e.type === '__undo')!;
    expect(undoEntry.undoOf).toBe(r3.commandId);
    expect(undoEntry.status).toBe('committed');

    const redoR = await ex.redo('owner');
    expect(redoR.status).toBe('committed');
    tl = ex.historyTimeline();
    expect(tl.entries.find((e) => e.commandId === r3.commandId)!.status).toBe('committed');
    expect(tl.entries.find((e) => e.type === '__redo')!.redoOf).toBe(r3.commandId);
  });

  it('F2-T02 transaction entries carry command types; permission entries recorded', async () => {
    const { ex } = makeExecutor();
    const tx = await ex.submitTransaction({
      transactionId: 'f2-tx-1', actor: 'owner', baseRevision: ex.currentRevision,
      commands: [
        { commandId: 'f2-tx-c1', type: 'entity.create', params: { entityId: 'a', name: 'A' } },
        { commandId: 'f2-tx-c2', type: 'entity.create', params: { entityId: 'b', name: 'B' } },
      ],
    });
    expect(tx.status).toBe('committed');
    await ex.grantPermission('alice', 'scene.edit');
    const tl = ex.historyTimeline();
    const txEntry = tl.entries.find((e) => e.kind === 'transaction')!;
    expect(txEntry.transactionId).toBe('f2-tx-1');
    expect(txEntry.commandTypes).toEqual(['entity.create', 'entity.create']);
    expect(txEntry.status).toBe('committed');
    const perm = tl.entries.find((e) => e.kind === 'permission')!;
    expect(perm.permission).toMatchObject({ action: 'grant', capability: 'scene.edit' });
    expect(perm.actor).toBe('alice');
  });

  it('F2-T03 viewing is zero-mutation: hash, revision, undo behavior unchanged', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmd(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'One' } }));
    await ex.submit(cmd(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'Uno' } }));
    const hash0 = ex.getStateHash();
    const rev0 = ex.currentRevision;
    const total0 = ex.historyTimeline().total;
    for (let i = 0; i < 5; i++) ex.historyTimeline(2);
    expect(ex.getStateHash()).toBe(hash0);
    expect(ex.currentRevision).toBe(rev0);
    expect(ex.historyTimeline().total).toBe(total0);
    const limited = ex.historyTimeline(1);
    expect(limited.entries.length).toBe(1);
    expect(limited.total).toBe(total0);
    // Undo stack intact after viewing.
    const undoR = await ex.undo('owner');
    expect(undoR.status).toBe('committed');
    expect(ex.getState().entities['e1']!.name).toBe('One');
  });

  it('F2-T04 recovery replay rebuilds timeline with replayed flags and preserved statuses', async () => {
    const { ex, persistence } = makeExecutor();
    const r1 = await ex.submit(cmd(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'One' } }));
    await ex.submit(cmd(ex, { type: 'entity.create', actor: 'mallory', params: { entityId: 'x', name: 'X' } }));
    await ex.undo('owner');
    const liveTl = ex.historyTimeline();
    expect(liveTl.entries.every((e) => e.replayed === false)).toBe(true);

    const { ex: ex2 } = makeExecutor(persistence);
    const recovered = await ex2.recover();
    expect(recovered).toBe(true);
    const tl = ex2.historyTimeline();
    expect(tl.total).toBe(liveTl.total);
    expect(tl.entries.every((e) => e.replayed === true)).toBe(true);
    expect(tl.entries.find((e) => e.commandId === r1.commandId)!.status).toBe('undone');
    expect(tl.entries.find((e) => e.kind === 'decision')!.status).toBe('rejected');
    expect(tl.entries.find((e) => e.commandId === r1.commandId)!.ts).not.toBeNull();
    expect(ex2.getStateHash()).toBe(ex.getStateHash());
  });
});
