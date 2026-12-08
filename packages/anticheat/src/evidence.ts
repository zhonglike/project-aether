// G13 evidence chain: append-only, hash-linked, server-side only.
// Records bind rule version+hash, input range, authoritative state hash
// and metrics so an appeal can independently replay the conclusion (AC-12).
import { sha256Hex } from '@aether/engine-core';
import { canonicalJson, ruleSetHash, type RuleSet } from './rules.js';
import { validateMovement, validateShot, PositionHistory, type ShotClaim, type Vec3 } from './authority-check.js';

export interface EvidenceRecord {
  id: string;
  atMs: number;
  sessionId: string;
  playerId: string;
  actor: string;
  kind: string;
  ruleSetVersion: string;
  ruleSetHash: string;
  inputSeqRange: [number, number] | null;
  authoritativeStateHash: string;
  metrics: Record<string, number | string>;
  verdict: string;
  dispositionId?: string;
  /** Replay payload sufficient to recompute the verdict (minimized). */
  replay?: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface EvidencePackage {
  exportedAtMs: number;
  playerId: string;
  records: EvidenceRecord[];
  ruleSets: Record<string, RuleSet>;
  chainHead: string;
}

const GENESIS = 'g13-evidence-genesis';

export class EvidenceChain {
  private records: EvidenceRecord[] = [];
  private counter = 0;
  private ruleSets = new Map<string, RuleSet>();

  constructor(private opts: { now?: () => number; persistLine?: (line: string) => void } = {}) {}

  registerRuleSet(rs: RuleSet): string {
    const h = ruleSetHash(rs);
    this.ruleSets.set(h, rs);
    return h;
  }

  append(input: Omit<EvidenceRecord, 'id' | 'atMs' | 'prevHash' | 'hash' | 'ruleSetHash' | 'ruleSetVersion'> & { ruleSet: RuleSet }): EvidenceRecord {
    const hash = this.registerRuleSet(input.ruleSet);
    const prevHash = this.records.length > 0 ? this.records[this.records.length - 1]!.hash : GENESIS;
    const base: Omit<EvidenceRecord, 'hash'> = {
      id: `ev-${++this.counter}`,
      atMs: this.opts.now ? this.opts.now() : Date.now(),
      sessionId: input.sessionId,
      playerId: input.playerId,
      actor: input.actor,
      kind: input.kind,
      ruleSetVersion: input.ruleSet.version,
      ruleSetHash: hash,
      inputSeqRange: input.inputSeqRange,
      authoritativeStateHash: input.authoritativeStateHash,
      metrics: input.metrics,
      verdict: input.verdict,
      prevHash,
      ...(input.dispositionId !== undefined ? { dispositionId: input.dispositionId } : {}),
      ...(input.replay !== undefined ? { replay: input.replay } : {}),
    };
    const record: EvidenceRecord = { ...base, hash: sha256Hex(prevHash + canonicalJson(base)) };
    this.records.push(record);
    if (this.opts.persistLine) this.opts.persistLine(JSON.stringify(record));
    return record;
  }

  /** Recompute every link. Any tamper/delete/reorder breaks the chain. */
  verify(records: readonly EvidenceRecord[] = this.records): { ok: boolean; brokenAt?: string } {
    let prev = GENESIS;
    for (const r of records) {
      if (r.prevHash !== prev) return { ok: false, brokenAt: r.id };
      const { hash, ...base } = r;
      if (sha256Hex(r.prevHash + canonicalJson(base)) !== hash) return { ok: false, brokenAt: r.id };
      prev = r.hash;
    }
    return { ok: true };
  }

  /** Restore from persisted JSONL lines (server-side file). Throws on chain break. */
  static fromLines(lines: readonly string[], opts: { now?: () => number; persistLine?: (line: string) => void; ruleSets?: Record<string, RuleSet> } = {}): EvidenceChain {
    const chain = new EvidenceChain(opts);
    const parsed: EvidenceRecord[] = [];
    for (const line of lines) {
      if (line.trim().length === 0) continue;
      parsed.push(JSON.parse(line) as EvidenceRecord);
    }
    const v = chain.verify(parsed);
    if (!v.ok) throw new Error(`AC_EVIDENCE_CHAIN_BROKEN:${v.brokenAt ?? 'unknown'}`);
    chain.records = parsed;
    chain.counter = parsed.length;
    for (const rs of Object.values(opts.ruleSets ?? {})) chain.registerRuleSet(rs);
    return chain;
  }

  ruleSetsSnapshot(): Record<string, RuleSet> {
    return Object.fromEntries(this.ruleSets);
  }

  exportPackage(playerId: string): EvidencePackage {
    const records = this.records.filter((r) => r.playerId === playerId);
    const ruleSets: Record<string, RuleSet> = {};
    for (const r of records) {
      const rs = this.ruleSets.get(r.ruleSetHash);
      if (rs) ruleSets[r.ruleSetHash] = rs;
    }
    return {
      exportedAtMs: this.opts.now ? this.opts.now() : Date.now(),
      playerId,
      records,
      ruleSets,
      chainHead: this.records.length > 0 ? this.records[this.records.length - 1]!.hash : GENESIS,
    };
  }

  all(): readonly EvidenceRecord[] { return this.records; }
  forPlayer(playerId: string): EvidenceRecord[] { return this.records.filter((r) => r.playerId === playerId); }
}

/**
 * Independent appeal replay: recompute each replayable verdict from the
 * packaged inputs and the rule set bound by hash. Returns per-record
 * match results; a package whose rule set is missing cannot conclude.
 */
export function replayEvidencePackage(pkg: EvidencePackage): { ok: boolean; conclusions: { recordId: string; expected: string; recomputed: string; match: boolean }[] } {
  const conclusions: { recordId: string; expected: string; recomputed: string; match: boolean }[] = [];
  let ok = true;
  // Integrity first: every record's self-hash must recompute (the hash
  // covers prevHash + all fields, so tampering any field breaks it even
  // in a per-player filtered package), and record ids must be monotonic.
  let lastSeq = 0;
  for (const r of pkg.records) {
    const { hash, ...base } = r;
    if (sha256Hex(r.prevHash + canonicalJson(base)) !== hash) {
      ok = false;
      conclusions.push({ recordId: r.id, expected: r.verdict, recomputed: 'AC_EVIDENCE_HASH_MISMATCH', match: false });
      continue;
    }
    const seq = Number(r.id.replace(/^ev-/, ''));
    if (!Number.isInteger(seq) || seq <= lastSeq) {
      ok = false;
      conclusions.push({ recordId: r.id, expected: r.verdict, recomputed: 'AC_EVIDENCE_ORDER_BROKEN', match: false });
      continue;
    }
    lastSeq = seq;
  }
  if (!ok) return { ok, conclusions };
  for (const r of pkg.records) {
    const rs = pkg.ruleSets[r.ruleSetHash];
    if (rs === undefined) { ok = false; conclusions.push({ recordId: r.id, expected: r.verdict, recomputed: 'AC_RULESET_MISSING', match: false }); continue; }
    if (ruleSetHash(rs) !== r.ruleSetHash) { ok = false; conclusions.push({ recordId: r.id, expected: r.verdict, recomputed: 'AC_RULESET_HASH_MISMATCH', match: false }); continue; }
    if (r.replay === undefined) { conclusions.push({ recordId: r.id, expected: r.verdict, recomputed: 'not-replayable', match: true }); continue; }
    let recomputed = 'unknown';
    if (r.kind === 'movement') {
      const p = r.replay as { prevPos: Vec3; prevSpeed: number; claimPos: Vec3; dtMs: number };
      const v = validateMovement(p.prevPos, p.prevSpeed, p.claimPos, p.dtMs, rs);
      recomputed = v.verdict === 'accept' ? 'accept' : v.code;
    } else if (r.kind === 'shot') {
      const p = r.replay as { claim: ShotClaim; serverNowMs: number; lastShotAtMs: number | null; history: { atMs: number; positions: Record<string, Vec3> }[] };
      const hist = new PositionHistory(256);
      for (const f of p.history) hist.push(f.atMs, f.positions);
      const v = validateShot(p.claim, p.serverNowMs, p.lastShotAtMs, hist, rs);
      recomputed = v.verdict === 'accept' ? 'accept' : v.code;
    } else {
      recomputed = 'not-replayable';
    }
    const match = recomputed === 'not-replayable' ? true : recomputed === r.verdict;
    if (!match) ok = false;
    conclusions.push({ recordId: r.id, expected: r.verdict, recomputed, match });
  }
  return { ok, conclusions };
}
