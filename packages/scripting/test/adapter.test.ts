import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CommandAdapter, type CommandIntent, type CommandSink, type SinkResult } from '../src/adapter.js';

class Sink implements CommandSink {
  applied: CommandIntent[] = [];
  failNext = false;
  execute(intent: CommandIntent): SinkResult {
    if (this.failNext) { this.failNext = false; return { ok: false, code: 'SINK_FAIL', message: 'boom' }; }
    this.applied.push(intent);
    return { ok: true, outputs: {} };
  }
}

function intent(capability: string, key: string): CommandIntent {
  return { capability, type: 'game.setFlag', params: { flag: 'f', value: true }, idempotencyKey: key, actor: 'script:test' };
}

describe('M14 unit 4: M0 command adapter', async () => {
  it('M14-T29: ungranted capability is rejected with zero sink effects', async () => {
    const sink = new Sink();
    const adapter = new CommandAdapter(sink, new Set(['ui.message']));
    const r = await adapter.execute(intent('scene.transform', 'k1'));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('PERMISSION_DENIED');
    expect(sink.applied).toEqual([]);
  });

  it('M14-T30: duplicate idempotency key does not re-execute (TD-015)', async () => {
    const sink = new Sink();
    const adapter = new CommandAdapter(sink, new Set(['game.flags']));
    expect((await adapter.execute(intent('game.flags', 'k1'))).ok).toBe(true);
    const dup = await adapter.execute(intent('game.flags', 'k1'));
    expect(dup.ok).toBe(true);
    expect(dup.deduped).toBe(true);
    expect(sink.applied.length).toBe(1);
  });

  it('M14-T31: group discard applies nothing; group commit applies all', async () => {
    const sink = new Sink();
    const adapter = new CommandAdapter(sink, new Set(['game.flags']));
    adapter.beginGroup();
    await adapter.execute(intent('game.flags', 'g1'));
    await adapter.execute(intent('game.flags', 'g2'));
    adapter.discardGroup();
    expect(sink.applied).toEqual([]);
    adapter.beginGroup();
    await adapter.execute(intent('game.flags', 'g1'));
    await adapter.execute(intent('game.flags', 'g2'));
    const r = await adapter.commitGroup();
    expect(r.ok).toBe(true);
    expect(r.applied).toBe(2);
    expect(sink.applied.length).toBe(2);
  });

  it('M14-T42 (adapter): durable intent keys survive >10000 transient evictions; transient keys replay', async () => {
    const sink = new Sink();
    const adapter = new CommandAdapter(sink, new Set(['game.inventory', 'ui.message']));
    const give: CommandIntent = { capability: 'game.inventory', type: 'game.giveItem', params: { itemId: 'gem', count: 1 }, idempotencyKey: 'durable-1', actor: 'script:test' };
    expect((await adapter.execute(give)).ok).toBe(true);
    const transient: CommandIntent = { capability: 'ui.message', type: 'ui.showMessage', params: { text: 'hi' }, idempotencyKey: 'transient-1', actor: 'script:test' };
    expect((await adapter.execute(transient)).ok).toBe(true);
    // Flood the transient FIFO past its 10000 bound.
    for (let i = 0; i < 10001; i++) {
      await adapter.execute({ ...transient, idempotencyKey: `flood-${i}` });
    }
    expect(adapter.transientKeyCount).toBeLessThanOrEqual(10000);
    expect(adapter.durableKeyCount).toBe(1);
    // Durable key: still deduped, sink never re-executes the grant.
    const dupDurable = await adapter.execute(give);
    expect(dupDurable.deduped).toBe(true);
    expect(sink.applied.filter((i) => i.idempotencyKey === 'durable-1')).toHaveLength(1);
    // Transient key evicted: documented replay semantics.
    const replayed = await adapter.execute(transient);
    expect(replayed.deduped).toBeUndefined();
    expect(sink.applied.filter((i) => i.idempotencyKey === 'transient-1')).toHaveLength(2);
    // Durable keys persist across save/restore into a fresh adapter.
    const restored = new CommandAdapter(sink, new Set(['game.inventory']));
    restored.restoreDurableKeys(adapter.snapshotDurableKeys());
    expect((await restored.execute(give)).deduped).toBe(true);
    expect(sink.applied.filter((i) => i.idempotencyKey === 'durable-1')).toHaveLength(1);
  });

  it('M14-T48: adapter group guard rejects external intents inside atomic groups', async () => {
    const sink = new Sink();
    const adapter = new CommandAdapter(sink, new Set(['audio.play', 'game.flags']));
    adapter.beginGroup();
    const ext = await adapter.execute({ capability: 'audio.play', type: 'audio.playSfx', params: { name: 'x' }, idempotencyKey: 'ext-1', actor: 'script:test' });
    expect(ext.ok).toBe(false);
    expect(ext.code).toBe('EXTERNAL_IN_ATOMIC');
    await adapter.execute(intent('game.flags', 'g1'));
    const commit = await adapter.commitGroup();
    expect(commit.ok).toBe(true);
    expect(sink.applied.map((i) => i.type)).toEqual(['game.setFlag']);
    // Outside a group the same external intent executes (its commit point).
    const direct = await adapter.execute({ capability: 'audio.play', type: 'audio.playSfx', params: { name: 'x' }, idempotencyKey: 'ext-2', actor: 'script:test' });
    expect(direct.ok).toBe(true);
  });

  it('M14-T32: architecture — scripting package has no direct scene-write path', async () => {
    const srcDir = join(__dirname, '..', 'src');
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      // No SceneStore / WAL access anywhere. CommandExecutor may be referenced
      // ONLY by m0-sink.ts, the single sanctioned bridge to the M0 pipeline;
      // the executor/adapter/compiler themselves never write scene state.
      expect(text).not.toMatch(/SceneStore|WalWriter/);
      if (f !== 'm0-sink.ts') expect(text).not.toMatch(/CommandExecutor|submitTransaction/);
      const imports = [...text.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
      for (const imp of imports) {
        if (imp === '@aether/engine-core') {
          // Only hash utilities may be imported from engine-core; m0-sink.ts
          // additionally imports the CommandExecutor TYPE (the bridge).
          const named = text.match(/import (?:type )?\{([^}]*)\} from '@aether\/engine-core'/)?.[1] ?? '';
          expect(named).not.toMatch(/Store|submit/);
          if (f === 'm0-sink.ts') expect(named).toMatch(/CommandExecutor/);
          else expect(named).toMatch(/sha256Hex/);
        }
      }
    }
  });
});
