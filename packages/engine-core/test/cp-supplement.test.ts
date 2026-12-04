import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence, ERR,
  CommandRegistry, BUILTIN_COMMANDS,
  type CommandEnvelope, type CommandDef,
} from '../src/index.js';
import { SceneStore } from '../src/node.js';

let seq = 0;
function cmdAt(ex: CommandExecutor, partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope {
  return { commandId: `s-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, params: {}, ...partial };
}

function makeExecutor(extraDefs: CommandDef[] = []) {
  const scene = emptyScene('scene-supp', 'Supplement');
  const persistence = new MemoryPersistence(scene);
  const commands = new CommandRegistry([...BUILTIN_COMMANDS, ...extraDefs]);
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence, commands,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'], alice: ['scene.edit'], bob: ['scene.edit'] },
  });
  return { ex, persistence };
}

describe('CP-T04/T05 apply-window crashes', () => {
  it('CP-T04: failure during apply -> rebuild from WAL, state consistent', async () => {
    const scene = emptyScene('s', 'n');
    const persistence = new MemoryPersistence(scene);
    let fail = true;
    const ex = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence,
      initialGrants: { owner: ['scene.edit'] },
      hooks: { duringApply: () => { if (fail) { fail = false; throw new Error('apply boom'); } } },
    });
    const r = await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'X' } }));
    expect(r.code).toBe(ERR.AUTHORITY_RECOVERY_REQUIRED);
    expect(ex.getState().entities['e1']).toBeDefined();
    expect(ex.writeBlocked).toBe(false);
  });

  it('CP-T05: crash after apply before ack -> retry dedupes to committed', async () => {
    const { ex, persistence } = makeExecutor();
    const c = cmdAt(ex, { type: 'scene.incrementCounter', params: { key: 'n' } });
    const r1 = await ex.submit(c);
    expect(r1.status).toBe('committed');
    // Simulate process death after commit, ack lost: new executor over same WAL.
    const ex2 = new CommandExecutor({
      initialScene: emptyScene('scene-supp', 'Supplement'), registry: builtinRegistry(), persistence,
      initialGrants: { owner: ['scene.edit'] },
    });
    await ex2.recover();
    const r2 = await ex2.submit(c);
    expect(r2).toMatchObject({ status: 'committed', revision: 1 });
    expect(ex2.getState().settings['n']).toBe(1);
  });
});

describe('CP-T20/T21/T22 undo chains', () => {
  it('CP-T20: multi-step undo/redo chain', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'v0' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'v1' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'v2' } }));
    await ex.undo('owner');
    expect(ex.getState().entities['e1']!.name).toBe('v1');
    await ex.undo('owner');
    expect(ex.getState().entities['e1']!.name).toBe('v0');
    await ex.redo('owner');
    expect(ex.getState().entities['e1']!.name).toBe('v1');
    await ex.redo('owner');
    expect(ex.getState().entities['e1']!.name).toBe('v2');
  });

  it('CP-T21: undo create removes entity; redo restores it', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'X' } }));
    await ex.undo('owner');
    expect(ex.getState().entities['e1']).toBeUndefined();
    await ex.redo('owner');
    expect(ex.getState().entities['e1']!.name).toBe('X');
  });

  it('CP-T22: component field undo restores original value only', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'X' } }));
    await ex.submit(cmdAt(ex, { type: 'component.set', params: { entityId: 'e1', componentType: 'Light', fields: { intensity: 5 } } }));
    await ex.submit(cmdAt(ex, { type: 'entity.rename', actor: 'alice', params: { entityId: 'e1', name: 'AliceName' } }));
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    const e = ex.getState().entities['e1']!;
    expect(e.components['Light']).toBeUndefined();
    expect(e.name).toBe('AliceName'); // unrelated later change untouched
  });
});

describe('CP-T38 phantom conflicts', () => {
  const countEnemies: CommandDef = {
    type: 'test.countEnemies',
    capability: 'scene.edit',
    determinism: 'DETERMINISTIC',
    footprint: () => ({
      read: [{ kind: 'query', predicate: { tag: 'enemy' } }],
      write: [{ kind: 'sceneSetting', key: 'enemyCount' }],
    }),
    validate: () => undefined,
    apply: (_params, state) => {
      state.settings['enemyCount'] = Object.values(state.entities).filter((e) => e.tags.includes('enemy')).length;
    },
  };

  it('CP-T38: creating a matching entity invalidates a stale query-based command', async () => {
    const { ex } = makeExecutor([countEnemies]);
    const base = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'entity.create', actor: 'alice', baseRevision: base, params: { entityId: 'mob1', name: 'Mob', tags: ['enemy'] } }));
    const r = await ex.submit(cmdAt(ex, { type: 'test.countEnemies', actor: 'bob', baseRevision: base, params: {} }));
    expect(r.status).toBe('rejected'); // phantom: negative read broken by create
    const r2 = await ex.submit(cmdAt(ex, { type: 'test.countEnemies', actor: 'bob', params: {} }));
    expect(r2.status).toBe('committed');
    expect(ex.getState().settings['enemyCount']).toBe(1);
  });

  it('CP-T38b: creating a non-matching entity does not block', async () => {
    const { ex } = makeExecutor([countEnemies]);
    const base = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'entity.create', actor: 'alice', baseRevision: base, params: { entityId: 'npc1', name: 'Npc', tags: ['npc'] } }));
    const r = await ex.submit(cmdAt(ex, { type: 'test.countEnemies', actor: 'bob', baseRevision: base, params: {} }));
    expect(r.status).toBe('committed');
  });
});

describe('CP-T40 hierarchy footprints', () => {
  it('CP-T40: concurrent reparenting conflicts via hierarchy scope', async () => {
    const { ex } = makeExecutor();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'p1', name: 'P1' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'p2', name: 'P2' } }));
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'c1', name: 'C', parentId: 'p1' } }));
    const base = ex.currentRevision;
    await ex.submit(cmdAt(ex, { type: 'entity.setParent', actor: 'alice', baseRevision: base, params: { entityId: 'c1', parentId: 'p2' } }));
    const r = await ex.submit(cmdAt(ex, { type: 'entity.setParent', actor: 'bob', baseRevision: base, params: { entityId: 'c1', parentId: null } }));
    expect(r).toMatchObject({ status: 'rejected', code: ERR.CONFLICT });
    expect(ex.getState().entities['c1']!.parentId).toBe('p2');
  });
});

describe('CP-T07/T08/T48 checkpoint interruption leftovers', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-supp-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  async function open() {
    const store = new SceneStore(dir);
    const scene = emptyScene('scene-supp', 'Supplement');
    if (!store.exists()) store.create(scene);
    const ex = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence: store, assets: store.assets,
      initialGrants: { owner: ['scene.edit'] },
    });
    await ex.recover();
    return { store, ex };
  }

  it('CP-T07: corrupted current manifest falls back to previous generation', async () => {
    const { store, ex } = await open();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    await ex.submit(cmdAt(ex, { type: 'entity.rename', params: { entityId: 'e1', name: 'B' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    store.close();
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{broken json');
    const { ex: ex2 } = await open();
    expect(ex2.getState().entities['e1']!.name).toBe('B');
    expect(ex2.currentRevision).toBe(2);
  });

  it('CP-T08/CP-T48: leftover retired segment + tmp files do not break recovery', async () => {
    const { store, ex } = await open();
    await ex.submit(cmdAt(ex, { type: 'entity.create', params: { entityId: 'e1', name: 'A' } }));
    store.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
    store.close();
    // Simulate interrupted retirement: stray tmp manifest + tmp snapshot remain.
    fs.writeFileSync(path.join(dir, '.tmp-manifest.json'), 'partial');
    fs.writeFileSync(path.join(dir, 'snapshots', '.tmp-snap-9-x.json'), 'partial');
    const { ex: ex2 } = await open();
    expect(ex2.getState().entities['e1']!.name).toBe('A');
    expect(ex2.writeBlocked).toBe(false);
  });
});
