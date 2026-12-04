// M32 QA Lab — failure-record standard.
//
// Every failure is preserved with the command that produced it, its
// exit code, the environment fingerprint, and artifact paths. Records
// are append-only: rerunning a suite appends new records and never
// alters earlier ones (rerun determinism / auditability).
import { sha256Hex } from '@aether/engine-core';
import type { EnvironmentFingerprint } from './fingerprint.js';
import type { QaEvidenceClass } from './evidence.js';

/** Why a run failed — the four-way distinction review #20 requires. */
export type FailureKind =
  | 'correctness' // the code/test assertion is wrong (real defect or bad test)
  | 'performance' // exceeded its budget while environment was VALID
  | 'contamination' // environment load invalidates the measurement
  | 'infra'; // the test infrastructure itself failed (spawn/timeout/harness)

export interface FailureRecord {
  recordId: string;
  suite: string;
  testName: string;
  kind: FailureKind;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  startedAt: string;
  durationMs: number;
  environmentHash: string;
  evidenceClass: QaEvidenceClass;
  artifacts: string[];
  outputTail: string;
  /** Hash over the record content (excluding recordId) for tamper checks. */
  recordHash: string;
}

export interface FailureRecordInput {
  suite: string;
  testName: string;
  kind: FailureKind;
  command: string;
  exitCode: number | null;
  timedOut?: boolean;
  startedAt?: string;
  durationMs: number;
  environment: EnvironmentFingerprint;
  evidenceClass: QaEvidenceClass;
  artifacts?: string[];
  outputTail?: string;
}

let seq = 0;

export function makeFailureRecord(input: FailureRecordInput): FailureRecord {
  const startedAt = input.startedAt ?? new Date().toISOString();
  const content = {
    suite: input.suite,
    testName: input.testName,
    kind: input.kind,
    command: input.command,
    exitCode: input.exitCode,
    timedOut: input.timedOut ?? false,
    startedAt,
    durationMs: input.durationMs,
    environmentHash: input.environment.hash,
    evidenceClass: input.evidenceClass,
    artifacts: input.artifacts ?? [],
    outputTail: (input.outputTail ?? '').slice(-4000),
  };
  const recordHash = sha256Hex(JSON.stringify(content));
  seq++;
  return { recordId: `fr-${recordHash.slice(0, 10)}-${seq}`, ...content, recordHash };
}

/** Completeness validation: a record missing any required field is not evidence. */
export function validateFailureRecord(r: FailureRecord): string[] {
  const problems: string[] = [];
  if (!r.recordId) problems.push('missing recordId');
  if (!r.suite) problems.push('missing suite');
  if (!r.testName) problems.push('missing testName');
  if (!r.command) problems.push('missing command');
  if (r.exitCode === null && !r.timedOut) problems.push('missing exitCode (and not a timeout)');
  if (!r.startedAt) problems.push('missing startedAt');
  if (!(r.durationMs >= 0)) problems.push('invalid durationMs');
  if (!/^[0-9a-f]{64}$/.test(r.environmentHash)) problems.push('invalid environmentHash');
  if (!r.evidenceClass) problems.push('missing evidenceClass');
  const { recordId: _id, recordHash, ...rest } = r;
  if (sha256Hex(JSON.stringify(rest)) !== recordHash) problems.push('recordHash mismatch (record was altered)');
  return problems;
}

export interface FailureStore {
  append(record: FailureRecord): void;
  all(): FailureRecord[];
  /** Hash over all records in append order — changes iff records change. */
  storeHash(): string;
}

/** Append-only in-memory store (JSONL persistence is the caller's job). */
export class MemoryFailureStore implements FailureStore {
  private records: FailureRecord[] = [];
  append(record: FailureRecord): void {
    const problems = validateFailureRecord(record);
    if (problems.length > 0) throw new Error(`incomplete failure record: ${problems.join('; ')}`);
    this.records.push(structuredClone(record));
  }
  all(): FailureRecord[] {
    return structuredClone(this.records);
  }
  storeHash(): string {
    return sha256Hex(this.records.map((r) => r.recordHash).join('\n'));
  }
  toJsonl(): string {
    return this.records.map((r) => JSON.stringify(r)).join('\n') + (this.records.length ? '\n' : '');
  }
}

export function parseFailureJsonl(text: string): FailureRecord[] {
  const out: FailureRecord[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    out.push(JSON.parse(line) as FailureRecord);
  }
  return out;
}
