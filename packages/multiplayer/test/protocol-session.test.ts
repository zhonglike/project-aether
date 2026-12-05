// M34 protocol + session security verification.
import { describe, it, expect } from 'vitest';
import {
  parseClientMessage, parseServerMessage, MP_ERR, MP_PROTOCOL_VERSION,
  SessionManager, type IntentMessage,
} from '../src/index.js';

const intent = (seq: number, idemKey = `k${seq}`): IntentMessage => ({
  type: 'intent', seq, idemKey, kind: 'move', payload: { dirX: 1, dirZ: 0 },
});

describe('M34 protocol validation', () => {
  it('MP-T01: valid messages parse; malformed rejected with zero ambiguity', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'hello', v: MP_PROTOCOL_VERSION, name: 'A' })).ok).toBe(true);
    expect(parseClientMessage(JSON.stringify(intent(1))).ok).toBe(true);
    expect(parseClientMessage('not json').ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'hello', v: 99, name: 'A' }))).toMatchObject({ ok: false, code: MP_ERR.VERSION });
    expect(parseClientMessage(JSON.stringify({ type: 'intent', seq: 0, idemKey: 'k', kind: 'move', payload: { dirX: 0, dirZ: 0 } })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'intent', seq: 1, idemKey: 'k', kind: 'move', payload: { dirX: 'x', dirZ: 0 } })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'intent', seq: 1, idemKey: 'k', kind: 'move', payload: { dirX: 99, dirZ: 0 } })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'intent', seq: 1, idemKey: 'k', kind: 'teleport', payload: {} })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'intent', seq: 1, idemKey: 'k', kind: 'edit', payload: { commandType: 'x', params: 'no' } })).ok).toBe(false);
    expect(parseClientMessage('x'.repeat(70_000)).ok).toBe(false);
    expect(parseServerMessage(JSON.stringify({ type: 'pong', t: 1, serverTimeMs: 2 })).ok).toBe(true);
    expect(parseServerMessage(JSON.stringify({ type: 'evil' })).ok).toBe(false);
  });
});

describe('M34 session security', () => {
  it('MP-T02: join issues tokens; only hashes retained; resume rotates and preserves identity', () => {
    const sm = new SessionManager();
    const j1 = sm.join('Alice', undefined, undefined, 'Alice');
    expect(j1.ok).toBe(true);
    if (!j1.ok) return;
    expect(j1.session.role).toBe('host');
    expect(j1.session.tokenHash).not.toContain(j1.token);
    expect(j1.session.resumeTokenHash).not.toContain(j1.resumeToken);
    const j2 = sm.join('Alice', undefined, j1.resumeToken, 'Alice');
    expect(j2.ok && j2.resumed).toBe(true);
    if (!j2.ok) return;
    expect(j2.session.playerId).toBe(j1.session.playerId);
    expect(j2.resumeToken).not.toBe(j1.resumeToken);
    // Old resume token is dead.
    expect(sm.join('Alice', undefined, j1.resumeToken, 'Alice').ok).toBe(false);
    // Unknown resume token rejected.
    expect(sm.join('Mallory', undefined, 'deadbeef'.repeat(8), undefined)).toMatchObject({ ok: false, code: MP_ERR.BAD_TOKEN });
  });

  it('MP-T03: sequence order, reorder buffer, gap rejection, replay dedupe', () => {
    const sm = new SessionManager({ reorderWindow: 4 });
    const j = sm.join('Bob', undefined, undefined, undefined);
    if (!j.ok) throw new Error('join failed');
    const s = j.session;
    expect(sm.acceptSeq(s, intent(2)).kind).toBe('buffered');
    const applied = sm.acceptSeq(s, intent(1));
    expect(applied.kind).toBe('apply');
    if (applied.kind === 'apply') expect(applied.intents.map((i) => i.seq)).toEqual([1, 2]);
    // Replay of seq 1 -> duplicate.
    expect(sm.acceptSeq(s, intent(1)).kind).toBe('duplicate');
    // Gap beyond window.
    expect(sm.acceptSeq(s, intent(9)).kind).toBe('gap-too-large');
    // Idempotency: recorded outcome wins over seq.
    sm.recordOutcome(s, 'k3', { status: 'committed', revision: 7 });
    const dup = sm.acceptSeq(s, intent(3, 'k3'));
    expect(dup.kind).toBe('duplicate');
    if (dup.kind === 'duplicate') expect(dup.outcome?.revision).toBe(7);
    // Same idemKey with a fresh seq still dedupes (anti-replay).
    expect(sm.acceptSeq(s, intent(4, 'k3')).kind).toBe('duplicate');
  });

  it('MP-T04: rate limiting token bucket + flood detection', () => {
    let nowMs = 0;
    const sm = new SessionManager({ ratePerSec: 10, rateBurst: 5, now: () => nowMs });
    const j = sm.join('Carol', undefined, undefined, undefined);
    if (!j.ok) throw new Error('join failed');
    const s = j.session;
    for (let i = 0; i < 5; i++) expect(sm.allowRate(s)).toBe(true);
    expect(sm.allowRate(s)).toBe(false);
    nowMs += 1000; // 1s -> 10 tokens refilled (capped at burst 5)
    expect(sm.allowRate(s)).toBe(true);
    // Flood: exhaust and keep hammering within the window.
    nowMs += 0;
    for (let i = 0; i < 400; i++) sm.allowRate(s);
    expect(sm.isFlooding(s)).toBe(true);
  });

  it('MP-T05: roles — spectator honored, host by name, others player; revocation blocks resume', () => {
    const sm = new SessionManager();
    const spec = sm.join('Watcher', 'spectator', undefined, 'Host');
    expect(spec.ok && spec.session.role).toBe('spectator');
    const host = sm.join('Host', undefined, undefined, 'Host');
    expect(host.ok && host.session.role).toBe('host');
    const p = sm.join('Player1', 'host', undefined, 'Host'); // cannot self-promote
    expect(p.ok && p.session.role).toBe('player');
    if (!p.ok) return;
    sm.revoke(p.session.sessionId);
    expect(p.session.role).toBe('spectator');
    expect(sm.join('Player1', undefined, p.resumeToken, 'Host')).toMatchObject({ ok: false, code: MP_ERR.PERMISSION_REVOKED });
    expect(SessionManager.roleAllows('spectator', 'move')).toBe(false);
    expect(SessionManager.roleAllows('player', 'edit')).toBe(true);
  });

  it('MP-T06: session cap and persistence round-trip (restore keeps identity, drops connection)', () => {
    const sm = new SessionManager({ maxPlayers: 1 });
    const a = sm.join('A', undefined, undefined, undefined);
    expect(a.ok).toBe(true);
    expect(sm.join('B', undefined, undefined, undefined)).toMatchObject({ ok: false, code: MP_ERR.SESSION_FULL });
    if (!a.ok) return;
    const persisted = sm.persist();
    expect(JSON.stringify(persisted)).not.toContain(a.resumeToken); // hashes only
    const sm2 = new SessionManager();
    sm2.restore(persisted);
    const resumed = sm2.join('A', undefined, a.resumeToken, undefined);
    expect(resumed.ok && resumed.resumed).toBe(true);
    if (resumed.ok) expect(resumed.session.playerId).toBe(a.session.playerId);
  });

  it('MP-T07: M0 commandId derivation is stable per (session, idemKey)', () => {
    expect(SessionManager.commandIdFor('s1', 'k1')).toBe(SessionManager.commandIdFor('s1', 'k1'));
    expect(SessionManager.commandIdFor('s1', 'k1')).not.toBe(SessionManager.commandIdFor('s2', 'k1'));
    expect(SessionManager.commandIdFor('s1', 'k1')).toMatch(/^mp-[0-9a-f]{32}$/);
  });
});
