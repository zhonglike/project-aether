// M18 audit trail (acceptance #2): every version change is recorded in
// an append-only, hash-chained JSONL log — who, when, from which version
// to which, and on what basis (snapshot id / migration ids / M0 command
// id). Each record hashes the previous record's hash, so tampering with
// or deleting history breaks the chain and is detected by verify().
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalStringify, sha256Hex } from '@aether/engine-core';
import type { VersionDomain } from './registry.js';

export type AuditAction =
  | 'snapshot.create'
  | 'snapshot.rollback'
  | 'migration.apply'
  | 'migration.abort'
  | 'compat.reject'
  | 'asset.version'
  | 'project.open'
  | 'audit.verify'
  | 'backup.create'
  | 'backup.restore'
  | 'backup.verify'
  | 'backup.drill'
  | 'backup.prune'
  | 'backup.recover';

export interface AuditRecord {
  seq: number;
  ts: string;
  actor: string;
  action: AuditAction;
  domain: VersionDomain;
  /** Format id or entity the action applies to (scene id, asset id, ...). */
  subject: string;
  fromVersion: string | number | null;
  toVersion: string | number | null;
  /** Evidence the change rests on: snapshot id, migration ids, command id. */
  basis: string;
  detail?: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface AuditAppendInput {
  actor: string;
  action: AuditAction;
  domain: VersionDomain;
  subject: string;
  fromVersion: string | number | null;
  toVersion: string | number | null;
  basis: string;
  detail?: Record<string, unknown>;
  /** Injectable clock for tests. */
  now?: () => Date;
}

const GENESIS = '0'.repeat(64);

function recordHash(r: Omit<AuditRecord, 'hash'>): string {
  return sha256Hex(canonicalStringify(r));
}

export class AuditLog {
  private file: string;
  private records: AuditRecord[] = [];

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'audit.jsonl');
    if (fs.existsSync(this.file)) {
      const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter((l) => l.trim() !== '');
      this.records = lines.map((l) => JSON.parse(l) as AuditRecord);
    }
  }

  append(input: AuditAppendInput): AuditRecord {
    const prev = this.records[this.records.length - 1];
    const base: Omit<AuditRecord, 'hash'> = {
      seq: (prev?.seq ?? 0) + 1,
      ts: (input.now ? input.now() : new Date()).toISOString(),
      actor: input.actor,
      action: input.action,
      domain: input.domain,
      subject: input.subject,
      fromVersion: input.fromVersion,
      toVersion: input.toVersion,
      basis: input.basis,
      ...(input.detail ? { detail: input.detail } : {}),
      prevHash: prev?.hash ?? GENESIS,
    };
    const record: AuditRecord = { ...base, hash: recordHash(base) };
    fs.appendFileSync(this.file, JSON.stringify(record) + '\n');
    this.records.push(record);
    return record;
  }

  list(): AuditRecord[] {
    return structuredClone(this.records);
  }

  /** Recompute the whole chain; returns the first broken seq, if any. */
  verify(): { ok: boolean; brokenAtSeq?: number; reason?: string; count: number } {
    let prevHash = GENESIS;
    for (const r of this.records) {
      if (r.prevHash !== prevHash) {
        return { ok: false, brokenAtSeq: r.seq, reason: 'prevHash does not match previous record hash', count: this.records.length };
      }
      const { hash, ...rest } = r;
      if (recordHash(rest) !== hash) {
        return { ok: false, brokenAtSeq: r.seq, reason: 'record hash mismatch (content tampered)', count: this.records.length };
      }
      prevHash = r.hash;
    }
    return { ok: true, count: this.records.length };
  }
}
