// TD-050(2) entropy fail-closed (bridge #51): TS default-ID injection must
// never mint a non-cryptographic substitute ID. When no secure random
// source is available, injection is a named, observable, auditable,
// TRANSIENT PERSISTENCE_FAULT rejection — zero WAL, no terminal-ledger
// entry, no write-block, same commandId retryable — matching the Rust
// authority (td050_uuid_failure_fail_closed_transient and friends).
//
// Coverage map (bridge #51 mandatory list):
//   entropy success / entropy failure / retry / idempotency / replay /
//   concurrency / SIGKILL. TS/Rust verbatim goldens: native/golden/td050
//   entropyFailure steps (generate-td050.mts + aether-golden comparator).
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence, ERR,
  AetherError, newUuid, isUuid,
  type CommandEnvelope, type SubmitResult, type TransactionEnvelope,
} from '../src/index.js';
import { AssetRegistry, SceneStore } from '../src/node.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(HERE, '..', '..', '..', 'node_modules', '.bin', 'tsx');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ---- entropy source control -------------------------------------------------
const realCrypto = globalThis.crypto;
function setCrypto(value: unknown): void {
  Object.defineProperty(globalThis, 'crypto', { value, configurable: true, writable: true });
}
function entropyOutage(): void { setCrypto(undefined); }
function entropyRestore(): void { setCrypto(realCrypto); }
afterEach(() => { entropyRestore(); });

function makeExecutor() {
  const scene = emptyScene('scene-entropy', 'Entropy Test');
  const persistence = new MemoryPersistence(scene);
  const audits: Record<string, unknown>[] = [];
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
    onAudit: (e) => audits.push(e),
  });
  return { ex, persistence, audits };
}

let seq = 0;
function autoCreate(ex: CommandExecutor, name = 'Auto'): CommandEnvelope {
  return {
    commandId: `entropy-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision,
    type: 'entity.create', params: { name },
  };
}
function expectEntropyRejection(r: SubmitResult, commandId: string): void {
  expect(r.status).toBe('rejected');
  if (r.status !== 'rejected') return;
  expect(r.code).toBe(ERR.PERSISTENCE_FAULT);
  expect(r.commandId).toBe(commandId);
  expect(r.message).toContain('entropy unavailable');
  expect(r.details).toMatchObject({ transient: true, retryable: true });
}

// ---- newUuid three tiers ------------------------------------------------------

describe('newUuid entropy tiers', () => {
  it('success: crypto.randomUUID mints unique v4 UUIDs', () => {
    const ids = new Set(Array.from({ length: 100 }, () => newUuid()));
    expect(ids.size).toBe(100);
    for (const id of ids) { expect(id).toMatch(UUID_V4); expect(isUuid(id)).toBe(true); }
  });

  it('success: getRandomValues-only environment hand-assembles v4 (tier 2)', () => {
    let calls = 0;
    setCrypto({
      getRandomValues: (b: Uint8Array) => { calls++; b.fill(0xab); return b; },
    });
    // 0xab bytes with version/variant bits forced: abababab-abab-4bab-a bab-...
    expect(newUuid()).toBe('abababab-abab-4bab-abab-abababababab');
    expect(calls).toBe(1);
  });

  it('failure: no crypto at all throws named PERSISTENCE_FAULT, Math.random never consulted', () => {
    const origRandom = Math.random;
    let randomCalls = 0;
    Math.random = () => { randomCalls++; return origRandom(); };
    try {
      entropyOutage();
      let err: unknown;
      try { newUuid(); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(AetherError);
      expect((err as AetherError).code).toBe(ERR.PERSISTENCE_FAULT);
      expect((err as AetherError).message).toContain('secure random source unavailable');
      expect((err as AetherError).details?.['entropyFailures']).toEqual([
        'crypto.randomUUID missing', 'crypto.getRandomValues missing',
      ]);
      expect(randomCalls).toBe(0);
    } finally {
      Math.random = origRandom;
    }
  });

  it('failure: throwing randomUUID falls to tier 2; both throwing fails closed with both causes named', () => {
    setCrypto({
      randomUUID: () => { throw new Error('randomUUID boom'); },
      getRandomValues: (b: Uint8Array) => { b.fill(0x11); return b; },
    });
    expect(newUuid()).toBe('11111111-1111-4111-9111-111111111111');

    setCrypto({
      randomUUID: () => { throw new Error('randomUUID boom'); },
      getRandomValues: () => { throw new Error('getRandomValues boom'); },
    });
    let err: unknown;
    try { newUuid(); } catch (e) { err = e; }
    expect((err as AetherError).code).toBe(ERR.PERSISTENCE_FAULT);
    expect((err as AetherError).details?.['entropyFailures']).toEqual([
      'crypto.randomUUID threw: randomUUID boom',
      'crypto.getRandomValues threw: getRandomValues boom',
    ]);
  });

  it('failure: randomUUID returning a non-string is not trusted as an ID', () => {
    setCrypto({ randomUUID: () => 42 });
    expect(() => newUuid()).toThrowError(AetherError);
    try { newUuid(); } catch (e) { expect((e as AetherError).code).toBe(ERR.PERSISTENCE_FAULT); }
  });
});

// ---- executor injection --------------------------------------------------------

describe('entity.create default-ID injection under entropy failure', () => {
  it('success: default ID injected, canonical params in WAL, entity present', async () => {
    const { ex, persistence } = makeExecutor();
    const r = await ex.submit(autoCreate(ex));
    expect(r.status).toBe('committed');
    const entities = Object.keys(ex.getState().entities);
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatch(UUID_V4);
    const rec = persistence.records[0]!;
    expect(rec.kind).toBe('commit');
    if (rec.kind === 'commit') expect(rec.params['entityId']).toBe(entities[0]);
  });

  it('failure + retry: transient named rejection, zero WAL, no write-block, audit event, same commandId commits after restore', async () => {
    const { ex, persistence, audits } = makeExecutor();
    const env = autoCreate(ex);
    const hashBefore = ex.getStateHash();

    entropyOutage();
    const r = await ex.submit(env);
    expectEntropyRejection(r, env.commandId);
    expect(ex.currentRevision).toBe(0);
    expect(ex.getStateHash()).toBe(hashBefore);
    expect(Object.keys(ex.getState().entities)).toHaveLength(0);
    expect(persistence.records).toHaveLength(0); // zero WAL, no decision record
    expect(ex.writeBlocked).toBe(false);
    const audit = audits.find((a) => a['event'] === 'entropy-unavailable');
    expect(audit).toMatchObject({ code: ERR.PERSISTENCE_FAULT, commandId: env.commandId, revision: 0 });

    // Explicit-ID commands are unaffected by the outage (no injection).
    const explicit = await ex.submit({
      commandId: 'entropy-explicit', actor: 'owner', baseRevision: ex.currentRevision,
      type: 'entity.create', params: { entityId: 'explicit-1', name: 'Explicit' },
    });
    expect(explicit.status).toBe('committed');

    // Retry the exact same envelope once entropy returns: commits, one entity.
    entropyRestore();
    const retryEnv = { ...env, baseRevision: ex.currentRevision };
    const r2 = await ex.submit(retryEnv);
    expect(r2.status).toBe('committed');
    const auto = Object.keys(ex.getState().entities).filter((id) => id !== 'explicit-1');
    expect(auto).toHaveLength(1);
    expect(auto[0]).toMatch(UUID_V4);
  });

  it('failure: non-string entityId kinds all fail closed (numeric/null/object), retry injects', async () => {
    const { ex, persistence } = makeExecutor();
    entropyOutage();
    for (const bad of [123, null, { x: 1 }, true]) {
      const env: CommandEnvelope = {
        commandId: `entropy-nonstring-${String(bad)}`, actor: 'owner', baseRevision: 0,
        type: 'entity.create', params: { entityId: bad, name: 'Bad Id' },
      };
      expectEntropyRejection(await ex.submit(env), env.commandId);
    }
    expect(persistence.records).toHaveLength(0);
    expect(ex.currentRevision).toBe(0);
    entropyRestore();
    const r = await ex.submit({
      commandId: 'entropy-nonstring-123', actor: 'owner', baseRevision: 0,
      type: 'entity.create', params: { entityId: 123, name: 'Bad Id' },
    });
    expect(r.status).toBe('committed');
    expect(Object.keys(ex.getState().entities)[0]).toMatch(UUID_V4);
  });

  it('idempotency: transient rejection is not ledgered — same commandId with different payload is not key-reuse', async () => {
    const { ex } = makeExecutor();
    const env = autoCreate(ex, 'First Payload');
    entropyOutage();
    expectEntropyRejection(await ex.submit(env), env.commandId);
    entropyRestore();
    // Different payload, same commandId: processed fresh (Rust parity:
    // the entropy rejection never entered the terminal ledger).
    const r = await ex.submit({
      commandId: env.commandId, actor: 'owner', baseRevision: ex.currentRevision,
      type: 'entity.create', params: { entityId: 'second-payload', name: 'Second Payload' },
    });
    expect(r.status).toBe('committed');
    expect(ex.getState().entities['second-payload']).toBeDefined();
  });

  it('idempotency: committed default-ID create resubmits from ledger even during outage (no re-injection)', async () => {
    const { ex, persistence } = makeExecutor();
    const env = autoCreate(ex);
    const r1 = await ex.submit(env);
    expect(r1.status).toBe('committed');
    const id = Object.keys(ex.getState().entities)[0]!;
    const walLen = persistence.records.length;

    entropyOutage();
    const r2 = await ex.submit(structuredClone(env));
    expect(r2).toEqual(r1);
    expect(ex.currentRevision).toBe(1);
    expect(persistence.records).toHaveLength(walLen);
    expect(Object.keys(ex.getState().entities)).toEqual([id]);
  });

  it('transaction failure + retry: whole tx transiently rejected, zero WAL, no partial apply, same transactionId commits after restore', async () => {
    const { ex, persistence, audits } = makeExecutor();
    const tx: TransactionEnvelope = {
      transactionId: 'entropy-tx-1', actor: 'owner', baseRevision: 0,
      commands: [
        { commandId: 'entropy-tx-1-a', type: 'entity.create', params: { name: 'Tx Auto' } },
        { commandId: 'entropy-tx-1-b', type: 'scene.setSetting', params: { key: 'entropy.tx', value: 1 } },
      ],
    };
    const hashBefore = ex.getStateHash();
    entropyOutage();
    const r = await ex.submitTransaction(tx);
    expectEntropyRejection(r, 'entropy-tx-1');
    expect(ex.currentRevision).toBe(0);
    expect(ex.getStateHash()).toBe(hashBefore);
    expect(ex.getState().settings['entropy.tx']).toBeUndefined();
    expect(persistence.records).toHaveLength(0); // no commit, no per-command decisions
    expect(ex.writeBlocked).toBe(false);
    expect(audits.some((a) => a['event'] === 'entropy-unavailable' && a['commandId'] === 'entropy-tx-1')).toBe(true);

    entropyRestore();
    const r2 = await ex.submitTransaction(structuredClone(tx));
    expect(r2.status).toBe('committed');
    expect(ex.getState().settings['entropy.tx']).toBe(1);
    expect(Object.keys(ex.getState().entities)[0]).toMatch(UUID_V4);
    // Exact tx replay is idempotent.
    const r3 = await ex.submitTransaction(structuredClone(tx));
    expect(r3.status).toBe('committed');
    expect(ex.currentRevision).toBe(1);
  });

  it('undo/redo failure: named transient rejection, state untouched, succeeds after restore', async () => {
    const { ex, persistence } = makeExecutor();
    await ex.submit({
      commandId: 'entropy-undo-seed', actor: 'owner', baseRevision: 0,
      type: 'entity.create', params: { entityId: 'e1', name: 'E1' },
    });
    const walLen = persistence.records.length;
    entropyOutage();
    expectEntropyRejection(await ex.undo('owner'), 'undo');
    expect(ex.currentRevision).toBe(1);
    expect(ex.getState().entities['e1']).toBeDefined();
    expect(persistence.records).toHaveLength(walLen);

    entropyRestore();
    expect((await ex.undo('owner')).status).toBe('committed');
    expect(ex.getState().entities['e1']).toBeUndefined();

    entropyOutage();
    expectEntropyRejection(await ex.redo('owner'), 'redo');
    expect(ex.getState().entities['e1']).toBeUndefined();
    entropyRestore();
    expect((await ex.redo('owner')).status).toBe('committed');
    expect(ex.getState().entities['e1']).toBeDefined();
  });

  it('assets: stage() fails closed by name and writes no staged files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-entropy-assets-'));
    try {
      const registry = new AssetRegistry(dir);
      entropyOutage();
      let err: unknown;
      try { registry.stage(new Uint8Array([1, 2, 3]), 'x.bin'); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(AetherError);
      expect((err as AetherError).code).toBe(ERR.PERSISTENCE_FAULT);
      expect(fs.readdirSync(path.join(dir, 'assets', 'staging'))).toHaveLength(0);
      entropyRestore();
      const meta = registry.stage(new Uint8Array([1, 2, 3]), 'x.bin');
      expect(meta.assetId).toMatch(UUID_V4);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- replay / recovery -----------------------------------------------------------

describe('replay after entropy failure and after commit', () => {
  it('replay: recovered executor returns ledgered result during outage; fresh injection still fails closed, then retries', async () => {
    const { ex, persistence } = makeExecutor();
    const env = autoCreate(ex, 'Replayed Auto');
    expect((await ex.submit(env)).status).toBe('committed');
    const injectedId = Object.keys(ex.getState().entities)[0]!;
    const hash = ex.getStateHash();

    // Fresh executor over the same WAL (crash-recovery shape).
    const scene = emptyScene('scene-entropy', 'Entropy Test');
    const ex2 = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence,
      initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
    });
    expect(await ex2.recover()).toBe(true);
    expect(ex2.currentRevision).toBe(1);
    expect(ex2.getStateHash()).toBe(hash);
    expect(Object.keys(ex2.getState().entities)).toEqual([injectedId]);

    entropyOutage();
    // Resubmit of the committed envelope: ledger hit, entropy never needed.
    const replay = await ex2.submit(structuredClone(env));
    expect(replay.status).toBe('committed');
    expect(ex2.currentRevision).toBe(1);
    // A genuinely new default-ID create still fails closed post-recovery.
    const fresh = autoCreate(ex2, 'Fresh Auto');
    expectEntropyRejection(await ex2.submit(fresh), fresh.commandId);
    expect(ex2.currentRevision).toBe(1);

    entropyRestore();
    expect((await ex2.submit(fresh)).status).toBe('committed');
    expect(Object.keys(ex2.getState().entities)).toHaveLength(2);
  });
});

// ---- concurrency -------------------------------------------------------------------

describe('concurrency under entropy failure', () => {
  it('20 concurrent default-ID creates all fail closed with zero WAL; concurrent retries all commit with distinct IDs', async () => {
    const { ex, persistence } = makeExecutor();
    const envs = Array.from({ length: 20 }, (_, i) => ({
      commandId: `entropy-conc-${i}`, actor: 'owner', baseRevision: 0,
      type: 'entity.create', params: { name: `Conc ${i}` },
    } satisfies CommandEnvelope));

    entropyOutage();
    const rejected = await Promise.all(envs.map((e) => ex.submit(structuredClone(e))));
    for (const [i, r] of rejected.entries()) expectEntropyRejection(r, `entropy-conc-${i}`);
    expect(ex.currentRevision).toBe(0);
    expect(persistence.records).toHaveLength(0);
    expect(ex.writeBlocked).toBe(false);

    entropyRestore();
    // Concurrent retries, same commandIds/payloads. baseRevision advances
    // per submission order (the executor serializes FIFO; a stale-base
    // create would legitimately CONFLICT on footprint overlap, which is
    // pre-existing semantics unrelated to entropy). Fingerprints exclude
    // baseRevision and the transient rejections were never ledgered, so
    // reusing each commandId is legal.
    const committed = await Promise.all(envs.map((e, i) => ex.submit({ ...structuredClone(e), baseRevision: i })));
    for (const r of committed) expect(r.status).toBe('committed');
    expect(ex.currentRevision).toBe(20);
    const ids = Object.keys(ex.getState().entities);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });

  it('concurrent duplicate submissions of one commandId: one transient rejection shape, then exactly one commit', async () => {
    const { ex, persistence } = makeExecutor();
    const env = autoCreate(ex, 'Dup Conc');
    entropyOutage();
    const [a, b] = await Promise.all([ex.submit(structuredClone(env)), ex.submit(structuredClone(env))]);
    expectEntropyRejection(a, env.commandId);
    expectEntropyRejection(b, env.commandId);
    expect(persistence.records).toHaveLength(0);

    entropyRestore();
    const [c, d] = await Promise.all([ex.submit(structuredClone(env)), ex.submit(structuredClone(env))]);
    expect(c.status).toBe('committed');
    expect(d.status).toBe('committed');
    expect(ex.currentRevision).toBe(1);
    expect(Object.keys(ex.getState().entities)).toHaveLength(1);
    expect(persistence.records).toHaveLength(1);
  });
});

// ---- SIGKILL ------------------------------------------------------------------------

describe('SIGKILL during entropy outage', () => {
  it('killed after transient rejection: recovery sees only committed state; same commandId retries and commits', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-entropy-sigkill-'));
    const readyFile = path.join(dir, 'ready.json');
    let child: ChildProcess | undefined;
    try {
      child = spawn(TSX, [path.join(HERE, 'fixtures', 'entropy-sigkill-child.mts'), dir, readyFile], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
      const deadline = Date.now() + 60_000;
      while (!fs.existsSync(readyFile)) {
        if (child.exitCode !== null) throw new Error(`child exited early (${child.exitCode}): ${stderr}`);
        if (Date.now() > deadline) throw new Error(`child ready timeout: ${stderr}`);
        await new Promise((r) => setTimeout(r, 50));
      }
      const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8')) as {
        revision: number; stateHash: string; rejected: SubmitResult;
      };
      expect(ready.revision).toBe(1);
      expectEntropyRejection(ready.rejected, 'sigkill-auto');

      child.kill('SIGKILL');
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('SIGKILL wait timeout')), 30_000);
        child!.once('exit', (_code, signal) => {
          clearTimeout(t);
          try { expect(signal).toBe('SIGKILL'); resolve(); } catch (e) { reject(e as Error); }
        });
      });
      child = undefined;

      // Recovery in a fresh executor over the killed process's WAL.
      const store = new SceneStore(dir);
      const scene = emptyScene('scene-entropy-sigkill', 'Entropy SIGKILL');
      const ex = new CommandExecutor({
        initialScene: scene, registry: builtinRegistry(), persistence: store,
        assets: store.assets,
        initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
      });
      try {
        await ex.recover();
        expect(ex.currentRevision).toBe(1);
        expect(ex.getStateHash()).toBe(ready.stateHash);
        expect(Object.keys(ex.getState().entities)).toEqual(['survivor']);
        expect(ex.writeBlocked).toBe(false);
        // The entropy-rejected commandId was never ledgered: retry commits.
        const retry = await ex.submit({
          commandId: 'sigkill-auto', actor: 'owner', baseRevision: ex.currentRevision,
          type: 'entity.create', params: { name: 'Auto After Kill' },
        });
        expect(retry.status).toBe('committed');
        expect(ex.currentRevision).toBe(2);
        const auto = Object.keys(ex.getState().entities).filter((id) => id !== 'survivor');
        expect(auto).toHaveLength(1);
        expect(auto[0]).toMatch(UUID_V4);
      } finally {
        store.close();
      }
    } finally {
      if (child && child.exitCode === null) child.kill('SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
