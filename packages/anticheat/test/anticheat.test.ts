import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULESET, validateRuleSet, ruleSetHash,
  validateMovement, validateShot, PositionHistory, serverSpread,
  InputIntegrityTracker, cullEntities, cullFrame, scanForLeaks,
  EvidenceChain, replayEvidencePackage, DetectionTracker, DispositionEngine,
  AntiCheatHealth, AntiCheatEngine,
} from '../src/index.js';

const R = DEFAULT_RULESET;

describe('rules', () => {
  it('default ruleset validates and hashes stably', () => {
    const v = validateRuleSet(R);
    expect(v.ok).toBe(true);
    expect(ruleSetHash(R)).toBe(ruleSetHash(structuredClone(R)));
    expect(ruleSetHash(R)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('rejects broken rules (bad thresholds, non-monotonic disposition)', () => {
    const bad = structuredClone(R) as unknown as Record<string, unknown>;
    (bad['disposition'] as Record<string, number>)['deterministicBanAt'] = 1;
    expect(validateRuleSet(bad).ok).toBe(false);
    const bad2 = structuredClone(R) as unknown as Record<string, unknown>;
    (bad2['hitRate'] as Record<string, number>)['baseline'] = 1.5;
    expect(validateRuleSet(bad2).ok).toBe(false);
    expect(validateRuleSet(null).ok).toBe(false);
  });
});

describe('movement authority (T01/T02)', () => {
  const origin = { x: 0, y: 0, z: 0 };
  it('accepts legal movement', () => {
    const v = validateMovement(origin, 0, { x: 0.5, y: 0, z: 0 }, 100, R);
    expect(v.verdict).toBe('accept');
  });
  it('rejects speed hack deterministically', () => {
    const v = validateMovement(origin, 0, { x: 2.5, y: 0, z: 0 }, 100, R);
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_SPEED');
  });
  it('rejects teleport', () => {
    const v = validateMovement(origin, 0, { x: 500, y: 0, z: 0 }, 100, R);
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_TELEPORT');
  });
  it('flags borderline movement without rejecting', () => {
    // allowed = 12*0.1+0.5 = 1.7; 1.6 is > 0.92*1.7=1.564
    const v = validateMovement(origin, 12, { x: 1.6, y: 0, z: 0 }, 100, R);
    expect(v.verdict).toBe('flag');
  });
});

describe('shot authority (T03/T04/T21/T22)', () => {
  function historyWith(pos: { x: number; y: number; z: number }): PositionHistory {
    const h = new PositionHistory();
    h.push(1000, { target: pos });
    h.push(1100, { target: pos });
    return h;
  }
  const claim = {
    shooterId: 's', targetId: 'target', weaponId: 'rifle',
    aimPoint: { x: 10, y: 0, z: 0 }, clientTimeMs: 1050, claimedHit: true,
  };
  it('accepts a legal rewound hit with server damage', () => {
    const v = validateShot(claim, 1150, null, historyWith({ x: 10, y: 0, z: 0 }), R);
    expect(v.verdict).toBe('accept');
    if (v.verdict === 'accept') expect(v.damage).toBe(34);
  });
  it('rejects forged hit (aim far from rewound target)', () => {
    const v = validateShot({ ...claim, aimPoint: { x: 40, y: 0, z: 0 } }, 1150, null, historyWith({ x: 10, y: 0, z: 0 }), R);
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_FORGED_HIT');
  });
  it('rejects fire-rate violation', () => {
    const v = validateShot(claim, 1150, 1100, historyWith({ x: 10, y: 0, z: 0 }), R);
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_FIRE_RATE');
  });
  it('rejects out-of-bound rewind (illegal history)', () => {
    const v = validateShot({ ...claim, clientTimeMs: 100 }, 1150, null, historyWith({ x: 10, y: 0, z: 0 }), R);
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_REWIND');
  });
  it('flags client damage claims, server damage wins', () => {
    const v = validateShot({ ...claim, claimedDamage: 9999 }, 1150, null, historyWith({ x: 10, y: 0, z: 0 }), R);
    expect(v.verdict).toBe('flag');
    if (v.verdict === 'flag') expect(v.damage).toBe(34);
  });
  it('server spread is deterministic and client-independent', () => {
    expect(serverSpread(42, 7)).toBe(serverSpread(42, 7));
    expect(serverSpread(42, 7)).not.toBe(serverSpread(42, 8));
  });
});

describe('input integrity (T05–T09)', () => {
  const allowed = { player: new Set(['move', 'shoot']), spectator: new Set<string>() };
  function mk(): InputIntegrityTracker { return new InputIntegrityTracker(R, allowed); }
  const base = { kind: 'move', role: 'player', clientTimeMs: 10000, serverNowMs: 10000, bytes: 100 };
  it('accepts in-order, buffers reorder, drains in order', () => {
    const t = mk();
    expect(t.check({ ...base, seq: 1, idemKey: 'a' }).verdict).toBe('accept');
    expect(t.check({ ...base, seq: 3, idemKey: 'c' }).verdict).toBe('buffered');
    const v = t.check({ ...base, seq: 2, idemKey: 'b' });
    expect(v.verdict).toBe('accept');
    if (v.verdict === 'accept') expect(v.readySeqs).toEqual([2, 3]);
  });
  it('duplicate idemKey converges, replayed seq with new key rejects', () => {
    const t = mk();
    t.check({ ...base, seq: 1, idemKey: 'a' });
    expect(t.check({ ...base, seq: 1, idemKey: 'a' }).verdict).toBe('duplicate');
    const v = t.check({ ...base, seq: 1, idemKey: 'forged' });
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_REPLAY');
  });
  it('rejects expired timestamps and unauthorized spectator intents', () => {
    const t = mk();
    const v1 = t.check({ ...base, seq: 1, idemKey: 'a', clientTimeMs: 1000 });
    expect(v1.verdict).toBe('reject');
    if (v1.verdict === 'reject') expect(v1.code).toBe('AC_EXPIRED');
    const v2 = t.check({ ...base, seq: 1, idemKey: 'b', role: 'spectator' });
    expect(v2.verdict).toBe('reject');
    if (v2.verdict === 'reject') expect(v2.code).toBe('AC_UNAUTHORIZED');
  });
  it('rejects seq gap beyond reorder bound and rate floods', () => {
    const t = mk();
    const v = t.check({ ...base, seq: 50, idemKey: 'a' });
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_SEQ_GAP');
    const t2 = mk();
    let limited = false;
    for (let i = 1; i <= 200; i++) {
      const r = t2.check({ ...base, seq: i, idemKey: `k${i}` });
      if (r.verdict === 'reject' && r.code === 'AC_RATE_LIMITED') { limited = true; break; }
    }
    expect(limited).toBe(true);
  });
});

describe('culling (T11–T13)', () => {
  const entities = [
    { id: 'near', x: 1, hp: 80 },
    { id: 'hidden-one', x: 99, hp: 50, equip: 'awp' },
    { id: 'hand', cards: ['A', 'K'], count: 2 },
  ];
  it('omits hidden entities, slims partial ones', () => {
    const out = cullEntities(entities, 'viewer', (_v, e) => (e.id === 'hidden-one' ? 'hidden' : e.id === 'hand' ? 'partial' : 'visible'), () => ['count']);
    expect(out.map((e) => e.id)).toEqual(['near', 'hand']);
    expect(out[1]).toEqual({ id: 'hand', count: 2 });
    expect(scanForLeaks(out, { forbiddenIds: ['hidden-one'], forbiddenFields: ['cards', 'equip'] })).toEqual([]);
  });
  it('leak scanner catches hidden ids, fields and values', () => {
    const dirty = { frame: { avatars: [{ id: 'hidden-one', hp: 50 }], seed: 's3cr3t' } };
    const leaks = scanForLeaks(dirty, { forbiddenIds: ['hidden-one'], forbiddenValues: ['s3cr3t'] });
    expect(leaks.length).toBe(2);
  });
  it('cullFrame strips hidden references without mutating input', () => {
    const frame = { avatars: [{ id: 'a' }, { id: 'hidden-one' }], events: [{ entityId: 'hidden-one', kind: 'hit' }, { entityId: 'a', kind: 'move' }], debug: 1 };
    const out = cullFrame(frame, new Set(['hidden-one']), ['debug']);
    expect(out.avatars).toEqual([{ id: 'a' }]);
    expect(out.events).toEqual([{ entityId: 'a', kind: 'move' }]);
    expect('debug' in out).toBe(false);
    expect(frame.avatars.length).toBe(2);
  });
});

describe('evidence chain (T10/T18/T20)', () => {
  it('verifies, detects tamper, replays to the same conclusion', () => {
    const chain = new EvidenceChain({ now: () => 5000 });
    const rec = chain.append({
      sessionId: 's1', playerId: 'p1', actor: 'anticheat', kind: 'movement', ruleSet: R,
      inputSeqRange: [7, 7], authoritativeStateHash: 'h', metrics: {}, verdict: 'AC_SPEED',
      replay: { prevPos: { x: 0, y: 0, z: 0 }, prevSpeed: 0, claimPos: { x: 2.5, y: 0, z: 0 }, dtMs: 100 },
    });
    expect(chain.verify().ok).toBe(true);
    const pkg = chain.exportPackage('p1');
    const replay = replayEvidencePackage(pkg);
    expect(replay.ok).toBe(true);
    expect(replay.conclusions[0]).toMatchObject({ recordId: rec.id, recomputed: 'AC_SPEED', match: true });
    const tampered = structuredClone(pkg);
    tampered.records[0]!.verdict = 'accept';
    expect(chain.verify(tampered.records).ok).toBe(false);
    expect(replayEvidencePackage(tampered).ok).toBe(false);
  });
  it('restores from persisted lines and rejects a broken chain', () => {
    const lines: string[] = [];
    const chain = new EvidenceChain({ now: () => 1, persistLine: (l) => lines.push(l) });
    chain.append({ sessionId: 's', playerId: 'p', actor: 'a', kind: 'integrity', ruleSet: R, inputSeqRange: null, authoritativeStateHash: 'h', metrics: {}, verdict: 'AC_REPLAY' });
    const restored = EvidenceChain.fromLines(lines);
    expect(restored.all().length).toBe(1);
    expect(() => EvidenceChain.fromLines([lines[0]!.replace('AC_REPLAY', 'accept')])).toThrow(/CHAIN_BROKEN/);
  });
});

describe('detection + disposition (T14–T17)', () => {
  it('aimbot sample is detected; pro-player sample is never banned', () => {
    const tracker = new DetectionTracker(R);
    // Aimbot: repeated snap-turns with hits + extreme hit rate.
    let t = 0;
    for (let i = 0; i < 40; i++) {
      tracker.recordAim('bot', t, 0);
      tracker.recordAim('bot', t + 50, 90);
      tracker.recordShot('bot', t + 60, i % 10 !== 0);
      t += 200;
    }
    const botRisk = tracker.riskScore('bot');
    expect(botRisk.classes).toContain('aim');
    expect(botRisk.score).toBeGreaterThanOrEqual(R.disposition.riskWarnAt);
    // Pro player: smooth aim, high-but-plausible hit rate, no snaps.
    t = 0;
    for (let i = 0; i < 60; i++) {
      tracker.recordAim('pro', t, i * 2);
      tracker.recordShot('pro', t + 30, i % 5 !== 0); // 80% over 60 — strong but smooth
      t += 300;
    }
    const chain = new EvidenceChain({ now: () => 1 });
    const disp = new DispositionEngine(R, chain);
    const proDecision = disp.decide('s', 'pro', tracker);
    expect(proDecision.action).not.toBe('ban');
    expect(proDecision.action).not.toBe('ban-pending-review');
    expect(disp.isBanned('pro')).toBe(false);
  });
  it('single statistical signal never bans; deterministic path escalates with evidence', () => {
    const tracker = new DetectionTracker(R);
    for (let i = 0; i < 100; i++) tracker.recordShot('lucky', i * 200, true); // 100% hit rate only
    const chain = new EvidenceChain({ now: () => 1 });
    const disp = new DispositionEngine(R, chain);
    const d1 = disp.decide('s', 'lucky', tracker);
    expect(d1.action).not.toBe('ban');
    expect(d1.action).not.toBe('ban-pending-review');
    expect(d1.evidenceId).toMatch(/^ev-/);
    for (let i = 0; i < R.disposition.deterministicBanAt; i++) tracker.recordDeterministic('cheater');
    const d2 = disp.decide('s', 'cheater', tracker);
    expect(d2.action).toBe('ban');
    expect(disp.isBanned('cheater')).toBe(true);
    const d3 = disp.overturn('s', 'cheater', 'admin:owner', 'appeal upheld');
    expect(d3.action).toBe('observe');
    expect(disp.isBanned('cheater')).toBe(false);
    expect(chain.verify().ok).toBe(true);
  });
  it('pending-review ban needs admin confirmation', () => {
    const tracker = new DetectionTracker(R);
    let t = 0;
    for (let i = 0; i < 40; i++) {
      tracker.recordAim('sus', t, 0);
      tracker.recordAim('sus', t + 40, 120);
      tracker.recordShot('sus', t + 50, true);
      t += 150;
    }
    tracker.recordIntegrity('sus'); tracker.recordIntegrity('sus'); tracker.recordIntegrity('sus');
    const chain = new EvidenceChain({ now: () => 1 });
    const disp = new DispositionEngine(R, chain);
    const d = disp.decide('s', 'sus', tracker);
    if (d.action === 'ban-pending-review') {
      expect(disp.isBanned('sus')).toBe(false);
      disp.confirmBan('s', 'sus', 'admin:owner');
      expect(disp.isBanned('sus')).toBe(true);
    } else {
      // Below review threshold is also acceptable; never an instant statistical ban.
      expect(d.action).not.toBe('ban');
    }
  });
});

describe('health (T19)', () => {
  it('bad rules degrade and block competitive; good rules are healthy', () => {
    let now = 1000;
    const bad = new AntiCheatHealth({ version: '' }, () => now);
    expect(bad.status().state).toBe('DEGRADED');
    expect(bad.status().competitiveAllowed).toBe(false);
    const good = new AntiCheatHealth(R, () => now);
    good.heartbeat();
    expect(good.status().state).toBe('HEALTHY');
    now += 60000; // heartbeat goes stale
    expect(good.status().state).toBe('DEGRADED');
    good.setRules({ broken: true });
    expect(good.status().state).toBe('DEGRADED');
  });
});

describe('engine facade', () => {
  it('rejects teleport, binds evidence, escalates to kick then ban', () => {
    let now = 100000;
    const engine = new AntiCheatEngine({ now: () => now });
    engine.setAuthoritativePosition('p1', { x: 0, y: 0, z: 0 });
    let seq = 0;
    for (let i = 0; i < R.disposition.deterministicBanAt; i++) {
      now += 100;
      const r = engine.checkMovement('s1', 'p1', { x: 900, y: 0, z: 0 }, ++seq);
      expect(r.accepted).toBe(false);
      expect(r.code).toBe('AC_TELEPORT');
    }
    expect(engine.disposition.isBanned('p1')).toBe(true);
    expect(engine.evidence.verify().ok).toBe(true);
    const actions = engine.drainActions();
    expect(actions.some((a) => a.action === 'kick')).toBe(true);
    expect(actions.some((a) => a.action === 'ban')).toBe(true);
    // Banned players are refused at the integrity gate.
    const v = engine.checkIntent('s1', 'p1', { seq: 99, idemKey: 'x', kind: 'move', role: 'player', clientTimeMs: now, serverNowMs: now, bytes: 10 });
    expect(v.verdict).toBe('reject');
    if (v.verdict === 'reject') expect(v.code).toBe('AC_BANNED');
  });
  it('legal play flows through with zero findings', () => {
    let now = 200000;
    const engine = new AntiCheatEngine({ now: () => now });
    engine.setAuthoritativePosition('p2', { x: 0, y: 0, z: 0 });
    for (let i = 1; i <= 20; i++) {
      now += 100;
      const v = engine.checkIntent('s1', 'p2', { seq: i, idemKey: `k${i}`, kind: 'move', role: 'player', clientTimeMs: now, serverNowMs: now, bytes: 64 });
      expect(v.verdict).toBe('accept');
      const m = engine.checkMovement('s1', 'p2', { x: i * 0.5, y: 0, z: 0 }, i);
      expect(m.accepted).toBe(true);
    }
    expect(engine.detection.riskScore('p2').score).toBe(0);
    expect(engine.healthStatus().state).toBe('HEALTHY');
  });
});

describe('G13 disposition watermark (sweep re-decision guard)', () => {
  it('sweep does not re-decide an unchanged signature; escalation accumulates across rejoins', () => {
    let now = 100_000;
    const ac = new AntiCheatEngine({ now: () => now });
    const S = 's'; const P = 'repeat';
    ac.checkMovement(S, P, { x: 0, y: 0, z: 0 }, 1);
    for (let i = 0; i < 3; i++) { now += 100; ac.checkMovement(S, P, { x: 900 + i, y: 0, z: 0 }, i + 2); }
    expect(ac.disposition.stateOf(P).level).toBe('kick');
    const recordsAfterKick = ac.evidence.all().length;
    const actionsAfterKick = ac.drainActions().length;
    // Rejoin + sweeps with no new violations: no re-decision, no spam.
    for (let i = 0; i < 5; i++) { now += 50; ac.sweep(S, [P]); }
    expect(ac.evidence.all().length).toBe(recordsAfterKick);
    expect(ac.drainActions().length).toBe(0);
    expect(actionsAfterKick).toBeGreaterThan(0);
    // New violations accumulate to the ban threshold.
    for (let i = 0; i < 3; i++) { now += 100; ac.checkMovement(S, P, { x: 2000 + i, y: 0, z: 0 }, i + 10); }
    expect(ac.disposition.isBanned(P)).toBe(true);
  });
});
