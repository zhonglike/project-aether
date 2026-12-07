// Append-only, hash-chained MCP audit log (G14).
//
// Every tool call and resource read appends one entry — allowed, denied,
// rejected, errored, and timed-out alike (AI-02, AI-06, AI-14). Each
// entry links to the authoritative record by commandId + revision (the
// WAL commit record carries the same commandId and actor).
//
// One chain file per agent identity (`mcp-audit-<agent>.jsonl`): several
// MCP server processes (one per harness) share the data dir, and a
// single shared file let concurrent processes interleave sequence
// numbers and break the chain (G14 E2E finding G7). Each process owns
// exactly one agent identity, so per-agent files keep every chain
// single-writer. `verifyAuditChain` verifies every agent file.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

export type AuditOutcome = 'committed' | 'ok' | 'rejected' | 'denied' | 'error' | 'timeout-unknown';

export interface AuditEntry {
  seq: number;
  ts: string;
  agentId: string;
  kind: 'tool' | 'resource';
  name: string;
  projectId?: string | undefined;
  sceneId?: string | undefined;
  /** Authorization basis: the grant that admitted the call, or 'none'. */
  grantId: string;
  commandId?: string | undefined;
  outcome: AuditOutcome;
  code?: string | undefined;
  revision?: number | undefined;
  stateHash?: string | undefined;
  detail?: string | undefined;
  prevHash: string;
  hash: string;
}

export type AuditEntryInput = Omit<AuditEntry, 'seq' | 'ts' | 'prevHash' | 'hash'>;

export function auditFileName(agentId: string): string {
  return `mcp-audit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}.jsonl`;
}

function canonical(entry: Omit<AuditEntry, 'hash'>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(entry).sort()) {
    const v = (entry as Record<string, unknown>)[key];
    if (v !== undefined) ordered[key] = v;
  }
  return JSON.stringify(ordered);
}

export function auditEntryHash(entry: Omit<AuditEntry, 'hash'>): string {
  return createHash('sha256').update(entry.prevHash + canonical(entry)).digest('hex');
}

export class AuditLog {
  private seq = 0;
  private lastHash = '0'.repeat(64);
  private readonly filePath: string;

  constructor(dataDir: string, agentId: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, auditFileName(agentId));
    if (fs.existsSync(this.filePath)) {
      const lines = fs.readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean);
      if (lines.length > 0) {
        const last = JSON.parse(lines[lines.length - 1]!) as AuditEntry;
        this.seq = last.seq;
        this.lastHash = last.hash;
      }
    }
  }

  append(input: AuditEntryInput): AuditEntry {
    // Re-read the tail before appending: if another process with the
    // same identity appended since construction (or this process was
    // restarted), the chain continues from disk truth, not memory.
    if (fs.existsSync(this.filePath)) {
      const lines = fs.readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean);
      if (lines.length > 0) {
        const last = JSON.parse(lines[lines.length - 1]!) as AuditEntry;
        if (last.seq > this.seq) {
          this.seq = last.seq;
          this.lastHash = last.hash;
        }
      }
    }
    const entry: Omit<AuditEntry, 'hash'> = {
      ...input,
      seq: this.seq + 1,
      ts: new Date().toISOString(),
      prevHash: this.lastHash,
    };
    const full: AuditEntry = { ...entry, hash: auditEntryHash(entry) };
    fs.appendFileSync(this.filePath, JSON.stringify(full) + '\n');
    this.seq = full.seq;
    this.lastHash = full.hash;
    return full;
  }

  tail(agentId: string, limit: number): AuditEntry[] {
    if (!fs.existsSync(this.filePath)) return [];
    const lines = fs.readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean);
    const mine: AuditEntry[] = [];
    for (const line of lines) {
      const e = JSON.parse(line) as AuditEntry;
      if (e.agentId === agentId) mine.push(e);
    }
    return mine.slice(-Math.max(1, Math.min(limit, 500)));
  }
}

export interface AuditVerifyResult {
  ok: boolean;
  entries: number;
  files?: number | undefined;
  brokenFile?: string | undefined;
  brokenAtSeq?: number | undefined;
  reason?: string | undefined;
}

function verifyAuditFile(filePath: string): AuditVerifyResult {
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
  let prevHash = '0'.repeat(64);
  let expectedSeq = 1;
  for (const line of lines) {
    let entry: AuditEntry;
    try {
      entry = JSON.parse(line) as AuditEntry;
    } catch {
      return { ok: false, entries: expectedSeq - 1, brokenAtSeq: expectedSeq, reason: 'unparseable line' };
    }
    if (entry.seq !== expectedSeq) {
      return { ok: false, entries: expectedSeq - 1, brokenAtSeq: entry.seq, reason: `seq gap: expected ${expectedSeq}` };
    }
    if (entry.prevHash !== prevHash) {
      return { ok: false, entries: expectedSeq - 1, brokenAtSeq: entry.seq, reason: 'prevHash mismatch' };
    }
    const { hash, ...rest } = entry;
    if (auditEntryHash(rest) !== hash) {
      return { ok: false, entries: expectedSeq - 1, brokenAtSeq: entry.seq, reason: 'hash mismatch (tampered entry)' };
    }
    prevHash = hash;
    expectedSeq++;
  }
  return { ok: true, entries: lines.length };
}

export function verifyAuditChain(dataDir: string): AuditVerifyResult {
  if (!fs.existsSync(dataDir)) return { ok: true, entries: 0, files: 0 };
  const files = fs.readdirSync(dataDir).filter((f) => /^mcp-audit-.+\.jsonl$/.test(f)).sort();
  let total = 0;
  for (const file of files) {
    const result = verifyAuditFile(path.join(dataDir, file));
    if (!result.ok) return { ...result, files: files.length, brokenFile: file };
    total += result.entries;
  }
  return { ok: true, entries: total, files: files.length };
}
