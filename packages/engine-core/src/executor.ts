// Command executor: the single serialized mutation path (ADR-003/010/012/013/014).
// Implements: canonical footprints, conflict/rebase rules, permission
// linearization, durable idempotency, safe Undo/Redo, atomic transactions,
// write-blocked recovery. Persistence is injected (WAL store or memory).
import { AetherError, ERR } from './errors.js';
import { newUuid } from './ids.js';
import { canonicalStringify, stateHash } from './serialize.js';
import { sha256Hex } from './hash.js';
import type { ComponentRegistry, SceneData } from './scene.js';
import { applyDelta, deepEqual, diffStates, getAtPath, invertDelta, type Delta } from './delta.js';
import {
  footprintOverlaps, isSuperset, scopeToString,
  type Footprint, type OverlapContext, type Scope,
} from './footprints.js';
import {
  checkPrecondition, CommandRegistry,
  type AssetRef, type CommandDef, type Precondition,
} from './commands.js';

export interface CommandEnvelope {
  commandId: string;
  transactionId?: string;
  actor: string;
  baseRevision: number;
  type: string;
  params: Record<string, unknown>;
  declaredReadSet?: Scope[];
  declaredWriteSet?: Scope[];
  preconditions?: Precondition[];
}

export interface TransactionEnvelope {
  transactionId: string;
  actor: string;
  baseRevision: number;
  commands: { commandId: string; type: string; params: Record<string, unknown>; preconditions?: Precondition[] }[];
}

export type SubmitResult =
  | { status: 'committed'; revision: number; commandId: string; rebased?: boolean }
  | { status: 'rejected'; code: string; message: string; commandId: string; details?: Record<string, unknown> };

export interface CommitRecord {
  kind: 'commit';
  commandId: string;
  transactionId?: string;
  actor: string;
  type: string;
  params: Record<string, unknown>;
  baseRevision: number;
  revision: number;
  delta: Delta;
  inverseDelta: Delta;
  footprint: Footprint;
  affectedPaths: string[][];
  permissionEpoch: number;
  resultingStateHash: string;
  assetRefs: AssetRef[];
  fingerprint: string;
  undoOf?: string;
  redoOf?: string;
  forceUndo?: boolean;
  overriddenCommands?: string[];
}

export interface TransactionRecord {
  kind: 'transaction';
  transactionId: string;
  actor: string;
  baseRevision: number;
  revision: number;
  commands: { commandId: string; type: string; params: Record<string, unknown>; fingerprint: string }[];
  delta: Delta;
  inverseDelta: Delta;
  footprint: Footprint;
  affectedPaths: string[][];
  permissionEpoch: number;
  resultingStateHash: string;
  assetRefs: AssetRef[];
  fingerprint: string;
  undoOf?: string;
}

export interface DecisionRecord {
  kind: 'decision';
  commandId: string;
  transactionId?: string;
  actor: string;
  type: string;
  fingerprint: string;
  status: 'rejected';
  code: string;
  message: string;
  baseRevision: number;
  permissionEpoch: number;
}

export interface PermissionRecord {
  kind: 'permission';
  action: 'grant' | 'revoke';
  actor: string;
  capability: string;
  epoch: number;
}

export type WalRecord = CommitRecord | TransactionRecord | DecisionRecord | PermissionRecord;

/** F2 read-only history timeline entry, derived from WAL records. */
export interface TimelineEntry {
  seq: number;
  kind: WalRecord['kind'];
  commandId?: string | undefined;
  transactionId?: string | undefined;
  actor: string;
  type?: string | undefined;
  /** Revision produced (commits/transactions only). */
  revision?: number | undefined;
  baseRevision?: number | undefined;
  status: 'committed' | 'rejected' | 'undone';
  /** Rejection code/message (decisions only). */
  code?: string | undefined;
  message?: string | undefined;
  /** Wall-clock ms at append; null for legacy frames without a stamp. */
  ts: number | null;
  /** True when this entry was rebuilt by recovery replay. */
  replayed: boolean;
  undoOf?: string | undefined;
  redoOf?: string | undefined;
  resultingStateHash?: string | undefined;
  /** Permission action summary (permission records only). */
  permission?: { action: 'grant' | 'revoke'; capability: string; epoch: number } | undefined;
  /** Command types inside a transaction. */
  commandTypes?: string[] | undefined;
}

export interface CheckpointExecutorState {
  idempotency: { commandId: string; fingerprint: string; result: SubmitResult }[];
  txIdempotency: { transactionId: string; fingerprint: string; result: SubmitResult }[];
  undo: Record<string, SerializedUndoEntry[]>;
  redo: Record<string, (SerializedUndoEntry & { invalidatedBy?: string })[]>;
  /**
   * Permission state at checkpoint time (M28). Optional for backward
   * compatibility with executor-state files written before M28;
   * absent = rebuild from initial grants + retained WAL records.
   */
  permissions?: { epoch: number; grants: Record<string, string[]>; everGranted: Record<string, string[]> };
}

export interface SerializedUndoEntry {
  commandId: string;
  revision: number;
  delta: Delta;
  inverseDelta: Delta;
  affectedPaths: string[][];
  footprint: Footprint;
  resultingValues: [string, unknown][];
  originalValues: [string, unknown][];
}

export interface LoadOutcome {
  state: SceneData;
  revision: number;
  records: WalRecord[];
  /** Frame wall-clock stamps aligned with records (F2); null = legacy frame. */
  recordTimestamps?: (number | null)[];
  corruption?: { class: string; detail: string };
  truncatedTail?: boolean;
  staleEpochTail?: boolean;
  missingAssets?: { assetId: string; code: string }[];
  generationFallback?: boolean;
  executorState?: CheckpointExecutorState;
  historyFloor?: number;
}

export interface PersistenceAdapter {
  /** Durably append a record (fsync). Throws on failure: nothing may be applied. */
  append(record: WalRecord): Promise<void>;
  /** Load durable state for recovery. Returns null when no durable state exists. */
  load(): Promise<LoadOutcome | null>;
}

export interface AssetValidator {
  validateRef(ref: AssetRef): { ok: true } | { ok: false; code: string; message: string };
}

export interface FaultHooks {
  beforeAppend?: (record: WalRecord) => void;
  afterAppendBeforeApply?: (record: WalRecord) => void;
  duringApply?: () => void;
  /** After fence #3 passes, before terminal record / ACK (LOCK-T18). */
  afterFence3BeforeTerminal?: (record: WalRecord) => void;
}

export interface ExecutorOptions {
  initialScene: SceneData;
  registry: ComponentRegistry;
  commands?: CommandRegistry;
  persistence: PersistenceAdapter;
  assets?: AssetValidator;
  hooks?: FaultHooks;
  initialGrants?: Record<string, string[]>;
  onAudit?: (event: Record<string, unknown>) => void;
  /**
   * Authority fence re-verified after in-memory apply and before the
   * terminal result is recorded / ACKed (fence #3, P2-R1). Throws
   * AUTHORITY_LOCK_LOST when this host no longer holds authority; the
   * WAL frame stays durable and recovery rebuilds the terminal result,
   * so a same-commandId retry converges to exactly one commit.
   */
  fenceCheck?: () => void;
}

interface HistoryEntry { revision: number; write: Scope[]; read: Scope[]; commandId: string; actor: string }

interface UndoEntry {
  commandId: string;
  revision: number;
  inverseDelta: Delta;
  delta: Delta;
  affectedPaths: string[][];
  footprint: Footprint;
  resultingValues: Map<string, unknown>; // pathKey -> value after
  originalValues: Map<string, unknown>;  // pathKey -> value before
}

interface RedoEntry extends UndoEntry { invalidatedBy?: string }

const pathKey = (p: string[]) => p.join('\u0001');

export class PermissionState {
  epoch = 0;
  private grants = new Map<string, Set<string>>();
  private everGranted = new Map<string, Set<string>>();

  constructor(initial: Record<string, string[]> = {}) {
    for (const [actor, caps] of Object.entries(initial)) {
      this.grants.set(actor, new Set(caps));
      this.everGranted.set(actor, new Set(caps));
    }
  }
  has(actor: string, capability: string): boolean {
    return this.grants.get(actor)?.has(capability) ?? false;
  }
  wasRevoked(actor: string, capability: string): boolean {
    return (this.everGranted.get(actor)?.has(capability) ?? false) && !this.has(actor, capability);
  }
  grant(actor: string, capability: string): number {
    if (!this.grants.has(actor)) this.grants.set(actor, new Set());
    if (!this.everGranted.has(actor)) this.everGranted.set(actor, new Set());
    this.grants.get(actor)!.add(capability);
    this.everGranted.get(actor)!.add(capability);
    return ++this.epoch;
  }
  revoke(actor: string, capability: string): number {
    this.grants.get(actor)?.delete(capability);
    return ++this.epoch;
  }
  applyRecord(rec: PermissionRecord): void {
    if (rec.action === 'grant') {
      if (!this.grants.has(rec.actor)) this.grants.set(rec.actor, new Set());
      if (!this.everGranted.has(rec.actor)) this.everGranted.set(rec.actor, new Set());
      this.grants.get(rec.actor)!.add(rec.capability);
      this.everGranted.get(rec.actor)!.add(rec.capability);
    } else {
      this.grants.get(rec.actor)?.delete(rec.capability);
    }
    this.epoch = Math.max(this.epoch, rec.epoch);
  }
  snapshot(): { epoch: number; grants: Record<string, string[]> } {
    const grants: Record<string, string[]> = {};
    for (const [a, caps] of this.grants) grants[a] = [...caps];
    return { epoch: this.epoch, grants };
  }
  /**
   * Full permission state for checkpoint persistence (M28): WAL
   * permission records before a checkpoint anchor are not replayed on
   * recovery, so the checkpoint must carry the permission state itself
   * or grants would silently vanish across checkpoint+restart.
   */
  exportState(): { epoch: number; grants: Record<string, string[]>; everGranted: Record<string, string[]> } {
    const grants: Record<string, string[]> = {};
    for (const [a, caps] of this.grants) grants[a] = [...caps];
    const everGranted: Record<string, string[]> = {};
    for (const [a, caps] of this.everGranted) everGranted[a] = [...caps];
    return { epoch: this.epoch, grants, everGranted };
  }
  /** Seed from a checkpoint snapshot before replaying newer records. */
  restoreState(s: { epoch: number; grants: Record<string, string[]>; everGranted: Record<string, string[]> }): void {
    this.grants = new Map(Object.entries(s.grants).map(([a, caps]) => [a, new Set(caps)]));
    this.everGranted = new Map(Object.entries(s.everGranted).map(([a, caps]) => [a, new Set(caps)]));
    this.epoch = Math.max(this.epoch, s.epoch);
  }
}

export function commandFingerprint(actor: string, type: string, params: Record<string, unknown>, preconditions?: Precondition[]): string {
  return sha256Hex(canonicalStringify({ actor, type, params, preconditions: preconditions ?? [] }));
}

export function transactionFingerprint(actor: string, commands: { commandId: string; type: string; params: Record<string, unknown> }[]): string {
  return sha256Hex(canonicalStringify({
    actor,
    commands: commands.map((c) => ({ type: c.type, params: c.params, fp: commandFingerprint(actor, c.type, c.params) })),
  }));
}

export class CommandExecutor {
  private state: SceneData;
  private revision = 0;
  private registry: ComponentRegistry;
  private commands: CommandRegistry;
  private persistence: PersistenceAdapter;
  private assets?: AssetValidator;
  private hooks: FaultHooks;
  private onAudit?: (event: Record<string, unknown>) => void;
  private fenceCheck?: () => void;
  readonly permissions: PermissionState;

  private queue: Promise<unknown> = Promise.resolve();
  private terminal = new Map<string, { fingerprint: string; result: SubmitResult }>();
  private txTerminal = new Map<string, { fingerprint: string; result: SubmitResult }>();
  private inflight = new Map<string, { fingerprint: string; promise: Promise<SubmitResult> }>();
  private history: HistoryEntry[] = []; // index revision-1
  private historyFloor = 0; // revisions <= floor not retained for mirror catch-up
  private undoStacks = new Map<string, UndoEntry[]>();
  private redoStacks = new Map<string, RedoEntry[]>();
  private timeline: TimelineEntry[] = [];
  writeBlocked = false;
  writeBlockedReason = '';

  constructor(opts: ExecutorOptions) {
    this.state = structuredClone(opts.initialScene);
    this.registry = opts.registry;
    this.commands = opts.commands ?? new CommandRegistry();
    this.persistence = opts.persistence;
    if (opts.assets) this.assets = opts.assets;
    this.hooks = opts.hooks ?? {};
    if (opts.onAudit) this.onAudit = opts.onAudit;
    if (opts.fenceCheck) this.fenceCheck = opts.fenceCheck;
    this.permissions = new PermissionState(opts.initialGrants ?? { owner: ['scene.edit', 'scene.force-undo', 'scene.admin'] });
  }

  get currentRevision(): number { return this.revision; }
  getState(): SceneData { return structuredClone(this.state); }
  getStateHash(): string { return stateHash(this.state); }

  private pushTimeline(rec: WalRecord, replayed: boolean, ts: number | null = replayed ? null : Date.now()): void {
    const seq = this.timeline.length;
    if (rec.kind === 'commit') {
      this.timeline.push({
        seq, kind: 'commit', commandId: rec.commandId, transactionId: rec.transactionId,
        actor: rec.actor, type: rec.type, revision: rec.revision, baseRevision: rec.baseRevision,
        status: 'committed', ts, replayed,
        undoOf: rec.undoOf, redoOf: rec.redoOf, resultingStateHash: rec.resultingStateHash,
      });
    } else if (rec.kind === 'transaction') {
      this.timeline.push({
        seq, kind: 'transaction', transactionId: rec.transactionId,
        actor: rec.actor, revision: rec.revision, baseRevision: rec.baseRevision,
        status: 'committed', ts, replayed,
        undoOf: rec.undoOf, resultingStateHash: rec.resultingStateHash,
        commandTypes: rec.commands.map((c) => c.type),
      });
    } else if (rec.kind === 'decision') {
      this.timeline.push({
        seq, kind: 'decision', commandId: rec.commandId, transactionId: rec.transactionId,
        actor: rec.actor, type: rec.type, baseRevision: rec.baseRevision,
        status: 'rejected', code: rec.code, message: rec.message, ts, replayed,
      });
    } else {
      this.timeline.push({
        seq, kind: 'permission', actor: rec.actor, status: 'committed', ts, replayed,
        permission: { action: rec.action, capability: rec.capability, epoch: rec.epoch },
      });
    }
  }

  /**
   * F2: read-only audit timeline over persisted command records.
   * Pure read — never mutates revision, state, undo stacks or WAL.
   * Effective status: a committed entry targeted by a later undo is
   * 'undone' unless a still-later redo re-applied it.
   */
  historyTimeline(limit = 200): { entries: TimelineEntry[]; total: number; revision: number } {
    const effective = new Map<string, 'committed' | 'undone'>();
    for (const e of this.timeline) {
      if (e.undoOf) effective.set(e.undoOf, 'undone');
      if (e.redoOf) effective.set(e.redoOf, 'committed');
    }
    const all = this.timeline.map((e) => {
      const key = e.commandId ?? e.transactionId;
      const status = e.kind === 'decision' ? 'rejected' : (key ? effective.get(key) ?? e.status : e.status);
      return { ...e, status };
    });
    const entries = limit > 0 ? all.slice(-limit) : all;
    return { entries, total: all.length, revision: this.revision };
  }

  /** Recover from durable storage (WAL replay). Returns true if state was loaded. */
  async recover(): Promise<boolean> {
    const loaded = await this.persistence.load();
    if (!loaded) return false;
    this.restoreFromRecords(loaded.state, loaded.revision, loaded.records, loaded.executorState, loaded.recordTimestamps);
    if (loaded.historyFloor !== undefined) this.setHistoryFloor(loaded.historyFloor);
    if (loaded.corruption) {
      this.enterWriteBlocked(`WAL corruption (${loaded.corruption.class}): ${loaded.corruption.detail}`);
    } else if (loaded.missingAssets && loaded.missingAssets.length > 0) {
      this.enterWriteBlocked(`missing/corrupt referenced assets: ${loaded.missingAssets.map((a) => a.assetId).join(', ')}`);
    }
    if (loaded.truncatedTail) this.onAudit?.({ event: 'wal-tail-truncated', revision: this.revision });
    if (loaded.staleEpochTail) this.onAudit?.({ event: 'wal-stale-epoch-tail-truncated', revision: this.revision });
    if (loaded.generationFallback) this.onAudit?.({ event: 'checkpoint-generation-fallback', revision: this.revision });
    return true;
  }

  restoreFromRecords(state: SceneData, revision: number, records: WalRecord[], checkpointState?: CheckpointExecutorState, recordTimestamps?: (number | null)[]): void {
    this.state = structuredClone(state);
    this.revision = revision;
    this.terminal.clear();
    this.txTerminal.clear();
    this.history = [];
    this.undoStacks.clear();
    this.redoStacks.clear();
    this.timeline = [];
    if (checkpointState) {
      if (checkpointState.permissions) this.permissions.restoreState(checkpointState.permissions);
      for (const e of checkpointState.idempotency) this.terminal.set(e.commandId, { fingerprint: e.fingerprint, result: e.result });
      for (const e of checkpointState.txIdempotency) this.txTerminal.set(e.transactionId, { fingerprint: e.fingerprint, result: e.result });
      for (const [actor, entries] of Object.entries(checkpointState.undo)) {
        this.undoStacks.set(actor, entries.filter((e) => e.revision <= revision).map(deserializeUndoEntry));
      }
      for (const [actor, entries] of Object.entries(checkpointState.redo)) {
        this.redoStacks.set(actor, entries.filter((e) => e.revision <= revision).map((e) => ({ ...deserializeUndoEntry(e), ...(e.invalidatedBy ? { invalidatedBy: e.invalidatedBy } : {}) })));
      }
    }
    // Rebuild derived indexes by replaying record semantics over a scratch state
    // for undo value snapshots.
    let scratch: SceneData | null = null;
    records.forEach((rec, i) => {
      this.pushTimeline(rec, true, recordTimestamps?.[i] ?? null);
      if (rec.kind === 'permission') {
        this.permissions.applyRecord(rec);
      } else if (rec.kind === 'decision') {
        this.terminal.set(rec.commandId, {
          fingerprint: rec.fingerprint,
          result: { status: 'rejected', code: rec.code, message: rec.message, commandId: rec.commandId },
        });
      } else if (rec.kind === 'commit') {
        this.terminal.set(rec.commandId, {
          fingerprint: rec.fingerprint,
          result: { status: 'committed', revision: rec.revision, commandId: rec.commandId },
        });
        this.history[rec.revision - 1] = { revision: rec.revision, write: rec.footprint.write, read: rec.footprint.read, commandId: rec.commandId, actor: rec.actor };
        this.indexDelta(rec.revision, rec.delta);
        if (scratch === null) scratch = this.reconstructBase(state, records, rec.revision);
        this.rebuildUndoForCommit(rec, scratch);
        scratch = applyDelta(scratch, rec.delta);
      } else if (rec.kind === 'transaction') {
        const result: SubmitResult = { status: 'committed', revision: rec.revision, commandId: rec.transactionId };
        this.txTerminal.set(rec.transactionId, { fingerprint: rec.fingerprint, result });
        for (const c of rec.commands) this.terminal.set(c.commandId, { fingerprint: c.fingerprint, result: { status: 'committed', revision: rec.revision, commandId: c.commandId } });
        this.history[rec.revision - 1] = { revision: rec.revision, write: rec.footprint.write, read: rec.footprint.read, commandId: rec.transactionId, actor: rec.actor };
        this.indexDelta(rec.revision, rec.delta);
        if (scratch === null) scratch = this.reconstructBase(state, records, rec.revision);
        this.pushUndo(rec.actor, this.makeUndoEntry(rec.transactionId, rec.revision, rec.delta, rec.inverseDelta, rec.affectedPaths, rec.footprint, scratch));
        scratch = applyDelta(scratch, rec.delta);
      }
    });
    this.writeBlocked = false;
    this.writeBlockedReason = '';
  }

  /** Reconstruct the state just before `revision` by inverting later deltas. */
  private reconstructBase(finalState: SceneData, records: WalRecord[], beforeRevision: number): SceneData {
    let s = structuredClone(finalState);
    const later = records
      .filter((r): r is CommitRecord | TransactionRecord => (r.kind === 'commit' || r.kind === 'transaction') && r.revision >= beforeRevision)
      .sort((a, b) => b.revision - a.revision);
    for (const r of later) s = applyDelta(s, r.inverseDelta);
    return s;
  }

  private makeUndoEntry(commandId: string, revision: number, delta: Delta, inverseDelta: Delta, affectedPaths: string[][], footprint: Footprint, stateBefore: SceneData, stateAfterKnown?: SceneData): UndoEntry {
    // Commit paths already hold the post-commit draft (delta was
    // diffed from it), so reconstructing it via applyDelta would
    // only re-clone the whole state; restore paths omit it and
    // pay the reconstruction. Values read from either form are
    // identical (applyDelta(stateBefore, diff(stateBefore, draft))
    // deep-equals draft).
    const stateAfter = stateAfterKnown ?? applyDelta(stateBefore, delta);
    const resultingValues = new Map<string, unknown>();
    const originalValues = new Map<string, unknown>();
    for (const p of affectedPaths) {
      resultingValues.set(pathKey(p), structuredClone(getAtPath(stateAfter, p)));
      originalValues.set(pathKey(p), structuredClone(getAtPath(stateBefore, p)));
    }
    return { commandId, revision, delta, inverseDelta, affectedPaths, footprint, resultingValues, originalValues };
  }

  private rebuildUndoForCommit(rec: CommitRecord, stateBefore: SceneData): void {
    if (rec.undoOf) {
      const stack = this.undoStacks.get(rec.actor) ?? [];
      const idx = stack.map((e) => e.commandId).lastIndexOf(rec.undoOf);
      if (idx >= 0) {
        const [entry] = stack.splice(idx, 1);
        this.pushRedo(rec.actor, entry!);
      }
      return;
    }
    if (rec.redoOf) {
      const stack = this.redoStacks.get(rec.actor) ?? [];
      const idx = stack.map((e) => e.commandId).lastIndexOf(rec.redoOf);
      if (idx >= 0) stack.splice(idx, 1);
    }
    this.pushUndo(rec.actor, this.makeUndoEntry(rec.commandId, rec.revision, rec.delta, rec.inverseDelta, rec.affectedPaths, rec.footprint, stateBefore));
  }

  private pushUndo(actor: string, entry: UndoEntry): void {
    if (!this.undoStacks.has(actor)) this.undoStacks.set(actor, []);
    this.undoStacks.get(actor)!.push(entry);
  }
  private pushRedo(actor: string, entry: UndoEntry): void {
    if (!this.redoStacks.has(actor)) this.redoStacks.set(actor, []);
    this.redoStacks.get(actor)!.push({ ...entry });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private overlapCtx(state: SceneData): OverlapContext {
    return {
      entityTags: (id) => state.entities[id]?.tags,
      entityPosition: (id) => {
        const p = state.entities[id]?.components['Transform']?.['position'] as { x: number; z: number } | undefined;
        return p ? { x: p.x, z: p.z } : undefined;
      },
    };
  }

  private interveningWrites(baseRevision: number): Scope[] {
    const out: Scope[] = [];
    for (let r = baseRevision + 1; r <= this.revision; r++) {
      const h = this.history[r - 1];
      if (h) out.push(...h.write);
    }
    return out;
  }

  private async recordDecision(cmd: { commandId: string; actor: string; type: string; baseRevision: number; transactionId?: string }, fingerprint: string, code: string, message: string): Promise<SubmitResult> {
    const result: SubmitResult = { status: 'rejected', code, message, commandId: cmd.commandId };
    const rec: DecisionRecord = {
      kind: 'decision', commandId: cmd.commandId, actor: cmd.actor, type: cmd.type,
      fingerprint, status: 'rejected', code, message,
      baseRevision: typeof cmd.baseRevision === 'number' && Number.isFinite(cmd.baseRevision) ? cmd.baseRevision : this.revision,
      permissionEpoch: this.permissions.epoch,
      ...(cmd.transactionId ? { transactionId: cmd.transactionId } : {}),
    };
    try {
      await this.persistence.append(rec);
    } catch {
      this.enterWriteBlocked('decision persistence failed');
      return { status: 'rejected', code: ERR.PERSISTENCE_FAULT, message: 'persistence fault while recording decision', commandId: cmd.commandId };
    }
    this.pushTimeline(rec, false);
    // Fence #3 (P2-R1): a superseded host must not record/ACK even a
    // rejection terminal; the decision frame is durable and recovery
    // rebuilds the same rejection for the retry.
    try {
      this.fenceCheck?.();
    } catch {
      this.enterWriteBlocked('authority lock lost after decision append (fence #3)');
      return { status: 'rejected', code: ERR.LOCK_LOST, message: 'authority lock lost; decision durable, retry after recovery returns the recorded decision', commandId: cmd.commandId };
    }
    this.terminal.set(cmd.commandId, { fingerprint, result });
    return result;
  }

  private enterWriteBlocked(reason: string): void {
    this.writeBlocked = true;
    this.writeBlockedReason = reason;
    this.onAudit?.({ event: 'write-blocked', reason, revision: this.revision });
  }

  /**
   * TD-050(2) entropy fail-closed: ID injection could not mint a
   * cryptographic UUID (newUuid threw PERSISTENCE_FAULT). The rejection is
   * TRANSIENT, mirroring the Rust authority: it is returned directly like
   * RESYNC_REQUIRED — never via recordDecision/rejectTransaction — so it
   * writes no WAL record, does not enter the terminal ledger, does not
   * write-block, and the same commandId/transactionId may be retried once
   * entropy is available. No substitute ID is ever generated. The audit
   * event makes the rejection observable/auditable even though it is
   * (deliberately) not durable in the WAL.
   */
  private entropyRejection(commandId: string, context: string, e: unknown): SubmitResult {
    const err = e as AetherError;
    const code = err.code ?? ERR.PERSISTENCE_FAULT;
    const message = `entropy unavailable for ID injection (${context}): ${err.message}`;
    this.onAudit?.({
      event: 'entropy-unavailable', code, commandId, context,
      revision: this.revision, message,
      ...(err.details ? { details: err.details } : {}),
    });
    return {
      status: 'rejected', code, message, commandId,
      details: { transient: true, retryable: true, context, ...(err.details ?? {}) },
    };
  }

  /** Clear write-blocked after successful recovery verification (store-driven). */
  clearWriteBlocked(): void {
    this.writeBlocked = false;
    this.writeBlockedReason = '';
  }

  submit(cmd: CommandEnvelope): Promise<SubmitResult> {
    const fingerprint = commandFingerprint(cmd.actor, cmd.type, cmd.params, cmd.preconditions);
    const term = this.terminal.get(cmd.commandId);
    if (term) {
      if (term.fingerprint !== fingerprint) {
        return Promise.resolve({ status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE, message: `commandId ${cmd.commandId} reused with different payload`, commandId: cmd.commandId });
      }
      return Promise.resolve(term.result);
    }
    const flying = this.inflight.get(cmd.commandId);
    if (flying) {
      if (flying.fingerprint !== fingerprint) {
        return Promise.resolve({ status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE, message: `commandId ${cmd.commandId} in-flight with different payload`, commandId: cmd.commandId });
      }
      return flying.promise;
    }
    const promise = this.enqueue(() => this.processSubmit(cmd, fingerprint));
    this.inflight.set(cmd.commandId, { fingerprint, promise });
    promise.finally(() => this.inflight.delete(cmd.commandId));
    return promise;
  }

  private async processSubmit(cmd: CommandEnvelope, fingerprint: string): Promise<SubmitResult> {
    if (this.writeBlocked) {
      return { status: 'rejected', code: ERR.WRITE_BLOCKED, message: `scene is write-blocked: ${this.writeBlockedReason}`, commandId: cmd.commandId };
    }
    // Envelope hygiene (G14 fault-injection finding): transports that
    // omit baseRevision (JSON callers) must not leak `undefined` into
    // WAL records — a missing baseRevision means "based on current".
    const baseRevision = typeof cmd.baseRevision === 'number' && Number.isFinite(cmd.baseRevision)
      ? cmd.baseRevision
      : this.revision;
    const def = this.commands.get(cmd.type);
    if (!def) return this.recordDecision(cmd, fingerprint, ERR.UNKNOWN_COMMAND, `unknown command type ${cmd.type}`);
    if (baseRevision > this.revision) {
      return this.recordDecision(cmd, fingerprint, ERR.INVALID_REVISION, `baseRevision ${baseRevision} is in the future (current ${this.revision})`);
    }
    if (baseRevision < this.historyFloor) {
      // Transient: mirror must resync, then retry (same commandId allowed).
      return { status: 'rejected', code: ERR.RESYNC_REQUIRED, message: `baseRevision ${baseRevision} predates retained history floor ${this.historyFloor}; resync required`, commandId: cmd.commandId };
    }
    // Canonicalize params (generated entity IDs become part of canonical params).
    let params = structuredClone(cmd.params);
    if (cmd.type === 'entity.create' && typeof params['entityId'] !== 'string') {
      try {
        params = { ...params, entityId: newUuid() };
      } catch (e) {
        return this.entropyRejection(cmd.commandId, 'entity.create default-ID injection', e);
      }
    }
    if (def.canonicalize) params = def.canonicalize(params, this.state);

    // Canonical footprint (server-derived; client declarations never trusted).
    let footprint: Footprint;
    try {
      footprint = def.footprint(params, this.state);
    } catch (e) {
      const err = e as AetherError;
      return this.recordDecision(cmd, fingerprint, err.code ?? ERR.VALIDATION, err.message);
    }
    if (cmd.declaredReadSet !== undefined && !isSuperset(cmd.declaredReadSet, footprint.read)) {
      return this.recordDecision(cmd, fingerprint, ERR.FOOTPRINT_INCOMPLETE, 'declared readSet omits canonical scopes');
    }
    if (cmd.declaredWriteSet !== undefined && !isSuperset(cmd.declaredWriteSet, footprint.write)) {
      return this.recordDecision(cmd, fingerprint, ERR.FOOTPRINT_INCOMPLETE, 'declared writeSet omits canonical scopes');
    }

    // Conflict detection against intervening revisions.
    let rebased = false;
    if (baseRevision < this.revision) {
      const intervening = this.interveningWrites(baseRevision);
      const ctx = this.overlapCtx(this.state);
      const writeHits = footprintOverlaps(footprint.write, intervening, ctx);
      const readHits = footprintOverlaps(footprint.read, intervening, ctx);
      if (writeHits.length > 0 || readHits.length > 0) {
        // Attempt revalidation: recompute params + footprint, then recheck.
        let resolved = false;
        if (def.revalidate) {
          const newParams = def.revalidate(params, this.state);
          if (newParams) {
            const newFootprint = def.footprint(newParams, this.state);
            const w2 = footprintOverlaps(newFootprint.write, intervening, ctx);
            // Revalidated commands re-derive read-dependent values, so stale
            // reads are cured by recomputation; write conflicts are not.
            if (w2.length === 0) {
              params = newParams;
              footprint = newFootprint;
              rebased = true;
              resolved = true;
            }
          }
        }
        if (!resolved) {
          if (writeHits.length > 0) {
            return this.recordDecision(cmd, fingerprint, ERR.CONFLICT, `write conflict on ${writeHits.map(scopeToString).join(', ')}`);
          }
          return this.recordDecision(cmd, fingerprint, ERR.STALE_READ, `stale read on ${readHits.map(scopeToString).join(', ')}`);
        }
      } else {
        rebased = true;
      }
    }

    // Preconditions at current revision.
    for (const p of cmd.preconditions ?? []) {
      if (!checkPrecondition(p, this.state)) {
        return this.recordDecision(cmd, fingerprint, ERR.PRECONDITION_FAILED, `precondition failed: ${JSON.stringify(p)}`);
      }
    }

    // Permission at commit position (linearized with permission events).
    if (!this.permissions.has(cmd.actor, def.capability)) {
      const code = this.permissions.wasRevoked(cmd.actor, def.capability) ? ERR.PERMISSION_REVOKED : ERR.PERMISSION_DENIED;
      return this.recordDecision(cmd, fingerprint, code, `actor ${cmd.actor} lacks capability ${def.capability} at epoch ${this.permissions.epoch}`);
    }

    // Asset references must be published + hash-valid.
    const assetRefs = def.assetRefs ? def.assetRefs(params) : [];
    if (this.assets) {
      for (const ref of assetRefs) {
        const v = this.assets.validateRef(ref);
        if (!v.ok) return this.recordDecision(cmd, fingerprint, v.code, v.message);
      }
    }

    // Validation + precompute immutable delta.
    try {
      def.validate(params, this.state, { registry: this.registry });
    } catch (e) {
      const err = e as AetherError;
      return this.recordDecision(cmd, fingerprint, err.code ?? ERR.VALIDATION, err.message);
    }
    const draft = structuredClone(this.state);
    def.apply(params, draft, { registry: this.registry });
    const delta = diffStates(this.state, draft);
    const inverseDelta = invertDelta(this.state, delta);
    const affectedPaths = delta.map((op) => op.path);

    const record: CommitRecord = {
      kind: 'commit', commandId: cmd.commandId, actor: cmd.actor, type: cmd.type, params,
      baseRevision, revision: this.revision + 1,
      delta, inverseDelta, footprint, affectedPaths,
      permissionEpoch: this.permissions.epoch,
      resultingStateHash: stateHash(draft),
      assetRefs, fingerprint,
      ...(cmd.transactionId ? { transactionId: cmd.transactionId } : {}),
    };
    return this.commitRecord(record, draft, rebased);
  }

  private async commitRecord(record: CommitRecord, draft: SceneData, rebased: boolean): Promise<SubmitResult> {
    try {
      this.hooks.beforeAppend?.(record);
      await this.persistence.append(record);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === ERR.WAL_EXTERNAL_CHANGE) {
        this.enterWriteBlocked('WAL externally modified (authority race)');
        return { status: 'rejected', code: ERR.WAL_EXTERNAL_CHANGE, message: 'WAL externally modified; authority restart required', commandId: record.commandId };
      }
      if (code === ERR.LOCK_LOST) {
        this.enterWriteBlocked('authority lock lost during commit');
        return { status: 'rejected', code: ERR.LOCK_LOST, message: 'authority lock lost during commit; not committed', commandId: record.commandId };
      }
      this.enterWriteBlocked('WAL append/fsync failed');
      return { status: 'rejected', code: ERR.PERSISTENCE_FAULT, message: 'persistence fault: command not committed', commandId: record.commandId };
    }
    this.pushTimeline(record, false);
    try {
      this.hooks.afterAppendBeforeApply?.(record);
      this.hooks.duringApply?.();
    } catch {
      // WAL is durable but in-memory application failed: discard memory,
      // rebuild from durable state, verify, then resume (R21-05).
      this.enterWriteBlocked('in-memory apply failed after WAL commit');
      const ok = await this.rebuildAfterApplyFailure();
      if (!ok) {
        return { status: 'rejected', code: ERR.AUTHORITY_RECOVERY_REQUIRED, message: 'authority recovery required; command durable in WAL', commandId: record.commandId };
      }
      return { status: 'rejected', code: ERR.AUTHORITY_RECOVERY_REQUIRED, message: 'recovered from WAL; retry returns committed result', commandId: record.commandId };
    }
    // Atomic swap (in-memory apply; no external side effect yet).
    const stateBefore = this.state;
    this.state = draft;
    this.revision = record.revision;
    this.history[record.revision - 1] = { revision: record.revision, write: record.footprint.write, read: record.footprint.read, commandId: record.commandId, actor: record.actor };
    this.indexDelta(record.revision, record.delta);
    this.invalidateRedos(record);
    // Fence #3 (P2-R1): re-verify authority after apply, before recording
    // the terminal result or ACKing. On failure the frame stays durable,
    // no terminal is recorded and no committed ACK is issued; recovery
    // rebuilds the terminal from the WAL so a same-commandId retry
    // returns committed exactly once. The in-memory swap above dies with
    // this process (the host exits for a clean restart).
    try {
      this.fenceCheck?.();
    } catch {
      this.enterWriteBlocked('authority lock lost after WAL commit (fence #3)');
      return { status: 'rejected', code: ERR.LOCK_LOST, message: 'authority lock lost after WAL commit; frame durable, retry after recovery returns committed', commandId: record.commandId };
    }
    // LOCK-T18 injection point: fence #3 has passed; authority may still
    // be lost before the terminal record / ACK. The commit is already
    // linearized (durable frame + fence #2), so an ACK issued from here
    // is truthful and a retry converges via the rebuilt terminal.
    this.hooks.afterFence3BeforeTerminal?.(record);
    const result: SubmitResult = { status: 'committed', revision: record.revision, commandId: record.commandId, ...(rebased ? { rebased: true } : {}) };
    this.terminal.set(record.commandId, { fingerprint: record.fingerprint, result });
    if (record.undoOf) {
      const stack = this.undoStacks.get(record.actor) ?? [];
      const idx = stack.map((e) => e.commandId).lastIndexOf(record.undoOf);
      if (idx >= 0) { const [entry] = stack.splice(idx, 1); this.pushRedo(record.actor, entry!); }
    } else if (record.redoOf) {
      const stack = this.redoStacks.get(record.actor) ?? [];
      const idx = stack.map((e) => e.commandId).lastIndexOf(record.redoOf);
      if (idx >= 0) stack.splice(idx, 1);
      this.pushUndo(record.actor, this.makeUndoEntry(record.commandId, record.revision, record.delta, record.inverseDelta, record.affectedPaths, record.footprint, stateBefore, draft));
    } else {
      this.pushUndo(record.actor, this.makeUndoEntry(record.commandId, record.revision, record.delta, record.inverseDelta, record.affectedPaths, record.footprint, stateBefore, draft));
      this.redoStacks.set(record.actor, []);
    }
    return result;
  }

  private async rebuildAfterApplyFailure(): Promise<boolean> {
    try {
      const loaded = await this.persistence.load();
      if (!loaded) return false;
      this.restoreFromRecords(loaded.state, loaded.revision, loaded.records, loaded.executorState, loaded.recordTimestamps);
    if (loaded.historyFloor !== undefined) this.setHistoryFloor(loaded.historyFloor);
      return stateHash(this.state) === stateHash(loaded.state) && this.revision === loaded.revision;
    } catch {
      return false;
    }
  }

  private invalidateRedos(record: CommitRecord | TransactionRecord): void {
    // Value-based: an entry is invalidated only when the post-commit values at
    // its affected paths no longer equal its recorded original values. This
    // keeps chained undo/redo working (redoing an earlier command restores
    // the preconditions of later redo entries instead of invalidating them).
    for (const stack of this.redoStacks.values()) {
      for (const entry of stack) {
        if (record.kind === 'commit' && record.redoOf === entry.commandId) continue;
        let diverged = false;
        for (const p of entry.affectedPaths) {
          if (!deepEqual(entry.originalValues.get(pathKey(p)), getAtPath(this.state, p))) { diverged = true; break; }
        }
        if (diverged) {
          entry.invalidatedBy = record.kind === 'commit' ? record.commandId : record.transactionId;
        } else {
          delete entry.invalidatedBy;
        }
      }
    }
  }

  // ---- Transactions ---------------------------------------------------------

  submitTransaction(tx: TransactionEnvelope): Promise<SubmitResult> {
    const fingerprint = transactionFingerprint(tx.actor, tx.commands);
    const term = this.txTerminal.get(tx.transactionId);
    if (term) {
      if (term.fingerprint !== fingerprint) {
        return Promise.resolve({ status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE, message: `transactionId ${tx.transactionId} reused with different payload`, commandId: tx.transactionId });
      }
      return Promise.resolve(term.result);
    }
    return this.enqueue(() => this.processTransaction(tx, fingerprint));
  }

  private async processTransaction(tx: TransactionEnvelope, fingerprint: string): Promise<SubmitResult> {
    if (this.writeBlocked) {
      return { status: 'rejected', code: ERR.WRITE_BLOCKED, message: `scene is write-blocked: ${this.writeBlockedReason}`, commandId: tx.transactionId };
    }
    // Same envelope hygiene as processSubmit: omitted baseRevision
    // means "based on current"; never persist undefined into the WAL.
    const baseRevision = typeof tx.baseRevision === 'number' && Number.isFinite(tx.baseRevision)
      ? tx.baseRevision
      : this.revision;
    if (baseRevision > this.revision) {
      return { status: 'rejected', code: ERR.INVALID_REVISION, message: 'baseRevision in the future', commandId: tx.transactionId };
    }
    // Precompute against an evolving immutable view.
    let view = structuredClone(this.state);
    const mergedRead: Scope[] = [];
    const mergedWrite: Scope[] = [];
    const assetRefs: AssetRef[] = [];
    const canonicalCommands: { commandId: string; type: string; params: Record<string, unknown>; fingerprint: string }[] = [];
    for (let i = 0; i < tx.commands.length; i++) {
      const c = tx.commands[i]!;
      const def = this.commands.get(c.type);
      if (!def) return this.rejectTransaction(tx, fingerprint, ERR.UNKNOWN_COMMAND, `unknown command type ${c.type} at index ${i}`);
      if (!this.permissions.has(tx.actor, def.capability)) {
        const code = this.permissions.wasRevoked(tx.actor, def.capability) ? ERR.PERMISSION_REVOKED : ERR.PERMISSION_DENIED;
        return this.rejectTransaction(tx, fingerprint, code, `actor lacks ${def.capability} for command index ${i}`);
      }
      let params = structuredClone(c.params);
      if (c.type === 'entity.create' && typeof params['entityId'] !== 'string') {
        try {
          params = { ...params, entityId: newUuid() };
        } catch (e) {
          // Whole transaction transiently rejected: zero WAL, no decision
          // records (rejectTransaction would ledger it and block retry).
          return this.entropyRejection(tx.transactionId, `transaction entity.create default-ID injection at index ${i}`, e);
        }
      }
      if (def.canonicalize) params = def.canonicalize(params, view);
      let fp: Footprint;
      try {
        fp = def.footprint(params, view);
        def.validate(params, view, { registry: this.registry });
      } catch (e) {
        const err = e as AetherError;
        return this.rejectTransaction(tx, fingerprint, err.code ?? ERR.VALIDATION, `command index ${i}: ${err.message}`);
      }
      for (const p of c.preconditions ?? []) {
        if (!checkPrecondition(p, view)) return this.rejectTransaction(tx, fingerprint, ERR.PRECONDITION_FAILED, `command index ${i} precondition failed`);
      }
      if (def.assetRefs && this.assets) {
        for (const ref of def.assetRefs(params)) {
          const v = this.assets.validateRef(ref);
          if (!v.ok) return this.rejectTransaction(tx, fingerprint, v.code, `command index ${i}: ${v.message}`);
          assetRefs.push(ref);
        }
      }
      mergedRead.push(...fp.read);
      mergedWrite.push(...fp.write);
      def.apply(params, view, { registry: this.registry });
      canonicalCommands.push({ commandId: c.commandId, type: c.type, params, fingerprint: commandFingerprint(tx.actor, c.type, c.params, c.preconditions) });
    }
    // External conflict check with merged footprint.
    if (baseRevision < this.revision) {
      const intervening = this.interveningWrites(baseRevision);
      const ctx = this.overlapCtx(this.state);
      const wHits = footprintOverlaps(mergedWrite, intervening, ctx);
      const rHits = footprintOverlaps(mergedRead, intervening, ctx);
      if (wHits.length > 0) return this.rejectTransaction(tx, fingerprint, ERR.CONFLICT, `transaction write conflict on ${wHits.map(scopeToString).join(', ')}`);
      if (rHits.length > 0) return this.rejectTransaction(tx, fingerprint, ERR.STALE_READ, `transaction stale read on ${rHits.map(scopeToString).join(', ')}`);
    }
    const delta = diffStates(this.state, view);
    const record: TransactionRecord = {
      kind: 'transaction', transactionId: tx.transactionId, actor: tx.actor,
      baseRevision, revision: this.revision + 1,
      commands: canonicalCommands, delta, inverseDelta: invertDelta(this.state, delta),
      footprint: { read: mergedRead, write: mergedWrite },
      affectedPaths: delta.map((op) => op.path),
      permissionEpoch: this.permissions.epoch,
      resultingStateHash: stateHash(view), assetRefs, fingerprint,
    };
    try {
      this.hooks.beforeAppend?.(record);
      await this.persistence.append(record);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === ERR.WAL_EXTERNAL_CHANGE) {
        this.enterWriteBlocked('WAL externally modified (authority race, transaction)');
        return { status: 'rejected', code: ERR.WAL_EXTERNAL_CHANGE, message: 'WAL externally modified; authority restart required', commandId: tx.transactionId };
      }
      if (code === ERR.LOCK_LOST) {
        this.enterWriteBlocked('authority lock lost during commit (transaction)');
        return { status: 'rejected', code: ERR.LOCK_LOST, message: 'authority lock lost during commit; not committed', commandId: tx.transactionId };
      }
      this.enterWriteBlocked('WAL append/fsync failed (transaction)');
      return { status: 'rejected', code: ERR.PERSISTENCE_FAULT, message: 'persistence fault: transaction not committed', commandId: tx.transactionId };
    }
    this.pushTimeline(record, false);
    try {
      this.hooks.afterAppendBeforeApply?.(record);
      this.hooks.duringApply?.();
    } catch {
      this.enterWriteBlocked('in-memory apply failed after WAL commit (transaction)');
      await this.rebuildAfterApplyFailure();
      return { status: 'rejected', code: ERR.AUTHORITY_RECOVERY_REQUIRED, message: 'recovered from WAL; retry returns committed result', commandId: tx.transactionId };
    }
    const stateBefore = this.state;
    this.state = view;
    this.revision = record.revision;
    this.history[record.revision - 1] = { revision: record.revision, write: mergedWrite, read: mergedRead, commandId: tx.transactionId, actor: tx.actor };
    this.indexDelta(record.revision, record.delta);
    this.invalidateRedos(record);
    // Fence #3 (P2-R1), same contract as commitRecord.
    try {
      this.fenceCheck?.();
    } catch {
      this.enterWriteBlocked('authority lock lost after WAL commit (fence #3, transaction)');
      return { status: 'rejected', code: ERR.LOCK_LOST, message: 'authority lock lost after WAL commit; frame durable, retry after recovery returns committed', commandId: tx.transactionId };
    }
    this.hooks.afterFence3BeforeTerminal?.(record);
    const result: SubmitResult = { status: 'committed', revision: record.revision, commandId: tx.transactionId };
    this.txTerminal.set(tx.transactionId, { fingerprint, result });
    for (const c of canonicalCommands) this.terminal.set(c.commandId, { fingerprint: c.fingerprint, result: { status: 'committed', revision: record.revision, commandId: c.commandId } });
    this.pushUndo(tx.actor, this.makeUndoEntry(tx.transactionId, record.revision, record.delta, record.inverseDelta, record.affectedPaths, record.footprint, stateBefore, view));
    this.redoStacks.set(tx.actor, []);
    return result;
  }

  private async rejectTransaction(tx: TransactionEnvelope, fingerprint: string, code: string, message: string): Promise<SubmitResult> {
    const result: SubmitResult = { status: 'rejected', code, message, commandId: tx.transactionId };
    // Persist a decision record per command so rejection is durable + deterministic.
    for (const c of tx.commands) {
      await this.recordDecision(
        { commandId: c.commandId, actor: tx.actor, type: c.type, baseRevision: tx.baseRevision, transactionId: tx.transactionId },
        commandFingerprint(tx.actor, c.type, c.params, c.preconditions), code, message,
      );
    }
    this.txTerminal.set(tx.transactionId, { fingerprint, result });
    return result;
  }

  // ---- Undo / Redo ------------------------------------------------------------

  async undo(actor: string, opts: { targetCommandId?: string; force?: boolean; confirm?: boolean } = {}): Promise<SubmitResult> {
    return this.enqueue(async () => {
      if (this.writeBlocked) return { status: 'rejected', code: ERR.WRITE_BLOCKED, message: 'scene is write-blocked', commandId: 'undo' };
      // Find target entry: own latest, or a specific command (any owner needs confirm).
      let owner = actor;
      let entry: UndoEntry | undefined;
      if (opts.targetCommandId) {
        for (const [a, stack] of this.undoStacks) {
          const found = stack.find((e) => e.commandId === opts.targetCommandId);
          if (found) { entry = found; owner = a; break; }
        }
        if (!entry) return { status: 'rejected', code: ERR.VALIDATION, message: `no undoable command ${opts.targetCommandId}`, commandId: 'undo' };
        if (owner !== actor && !opts.confirm) {
          return { status: 'rejected', code: ERR.PERMISSION_DENIED, message: `undoing another actor's command requires explicit confirmation`, commandId: 'undo' };
        }
      } else {
        const stack = this.undoStacks.get(actor) ?? [];
        entry = stack[stack.length - 1];
        if (!entry) return { status: 'rejected', code: ERR.VALIDATION, message: 'nothing to undo', commandId: 'undo' };
      }
      // Inversion preconditions: current values must equal resulting values.
      const conflicts: { path: string[]; expected: unknown; actual: unknown }[] = [];
      for (const p of entry.affectedPaths) {
        const expected = entry.resultingValues.get(pathKey(p));
        const actual = getAtPath(this.state, p);
        if (!deepEqual(expected, actual)) conflicts.push({ path: p, expected, actual });
      }
      let undoCommandId: string;
      try {
        undoCommandId = newUuid();
      } catch (e) {
        return this.entropyRejection('undo', 'undo commandId generation', e);
      }
      if (conflicts.length > 0 && !opts.force) {
        return {
          status: 'rejected', code: ERR.UNDO_CONFLICT,
          message: `undo would overwrite later changes on ${conflicts.map((c) => c.path.join('.')).join(', ')}`,
          commandId: undoCommandId, details: { conflicts: conflicts.map((c) => ({ path: c.path })) },
        };
      }
      if (opts.force) {
        if (!this.permissions.has(actor, 'scene.force-undo')) {
          this.onAudit?.({ event: 'force-undo-denied', actor, target: entry.commandId });
          return { status: 'rejected', code: ERR.PERMISSION_DENIED, message: 'scene.force-undo capability required', commandId: undoCommandId };
        }
        if (!opts.confirm) {
          return { status: 'rejected', code: ERR.PERMISSION_DENIED, message: 'force-undo requires explicit confirmation of overridden fields', commandId: undoCommandId };
        }
      }
      if (!this.permissions.has(actor, 'scene.edit')) {
        const code = this.permissions.wasRevoked(actor, 'scene.edit') ? ERR.PERMISSION_REVOKED : ERR.PERMISSION_DENIED;
        return { status: 'rejected', code, message: 'scene.edit required for undo', commandId: undoCommandId };
      }
      const overridden = conflicts.length > 0
        ? this.history.filter((h) => h.revision > entry!.revision && footprintOverlaps(entry!.footprint.write, h.write, this.overlapCtx(this.state)).length > 0).map((h) => h.commandId)
        : [];
      const draft = applyDelta(this.state, entry.inverseDelta);
      const delta = diffStates(this.state, draft);
      const record: CommitRecord = {
        kind: 'commit', commandId: undoCommandId, actor, type: '__undo',
        params: { undoOf: entry.commandId }, baseRevision: this.revision, revision: this.revision + 1,
        delta, inverseDelta: invertDelta(this.state, delta),
        footprint: { read: entry.footprint.write, write: entry.footprint.write },
        affectedPaths: delta.map((op) => op.path),
        permissionEpoch: this.permissions.epoch, resultingStateHash: stateHash(draft),
        assetRefs: [], fingerprint: commandFingerprint(actor, '__undo', { undoOf: entry.commandId }),
        undoOf: entry.commandId,
        ...(opts.force ? { forceUndo: true, overriddenCommands: overridden } : {}),
      };
      if (opts.force) {
        this.onAudit?.({ event: 'force-undo', actor, target: entry.commandId, overriddenCommands: overridden, fields: entry.affectedPaths.map((p) => p.join('.')) });
      }
      return this.commitRecord(record, draft, false);
    });
  }

  async redo(actor: string): Promise<SubmitResult> {
    return this.enqueue(async () => {
      if (this.writeBlocked) return { status: 'rejected', code: ERR.WRITE_BLOCKED, message: 'scene is write-blocked', commandId: 'redo' };
      const stack = this.redoStacks.get(actor) ?? [];
      const entry = stack[stack.length - 1];
      if (!entry) return { status: 'rejected', code: ERR.VALIDATION, message: 'nothing to redo', commandId: 'redo' };
      let redoCommandId: string;
      try {
        redoCommandId = newUuid();
      } catch (e) {
        return this.entropyRejection('redo', 'redo commandId generation', e);
      }
      if (entry.invalidatedBy) {
        return { status: 'rejected', code: ERR.REDO_INVALIDATED, message: `redo invalidated by command ${entry.invalidatedBy}`, commandId: redoCommandId };
      }
      for (const p of entry.affectedPaths) {
        const expected = entry.originalValues.get(pathKey(p));
        const actual = getAtPath(this.state, p);
        if (!deepEqual(expected, actual)) {
          return { status: 'rejected', code: ERR.REDO_INVALIDATED, message: `redo precondition failed on ${p.join('.')}`, commandId: redoCommandId };
        }
      }
      if (!this.permissions.has(actor, 'scene.edit')) {
        const code = this.permissions.wasRevoked(actor, 'scene.edit') ? ERR.PERMISSION_REVOKED : ERR.PERMISSION_DENIED;
        return { status: 'rejected', code, message: 'scene.edit required for redo', commandId: redoCommandId };
      }
      const draft = applyDelta(this.state, entry.delta);
      const delta = diffStates(this.state, draft);
      const record: CommitRecord = {
        kind: 'commit', commandId: redoCommandId, actor, type: '__redo',
        params: { redoOf: entry.commandId }, baseRevision: this.revision, revision: this.revision + 1,
        delta, inverseDelta: invertDelta(this.state, delta),
        footprint: entry.footprint, affectedPaths: delta.map((op) => op.path),
        permissionEpoch: this.permissions.epoch, resultingStateHash: stateHash(draft),
        assetRefs: [], fingerprint: commandFingerprint(actor, '__redo', { redoOf: entry.commandId }),
        redoOf: entry.commandId,
      };
      return this.commitRecord(record, draft, false);
    });
  }

  // ---- Permissions (sequenced durable events) --------------------------------

  grantPermission(actor: string, capability: string): Promise<{ epoch: number }> {
    return this.enqueue(async () => {
      const rec: PermissionRecord = { kind: 'permission', action: 'grant', actor, capability, epoch: this.permissions.epoch + 1 };
      await this.persistence.append(rec);
      this.pushTimeline(rec, false);
      // Fence #3 (P2-R1): do not apply/ACK a permission change after
      // losing authority; the record is durable and recovery replays it.
      this.fenceCheck?.();
      const epoch = this.permissions.grant(actor, capability);
      this.onAudit?.({ event: 'permission-grant', actor, capability, epoch });
      return { epoch };
    });
  }

  revokePermission(actor: string, capability: string): Promise<{ epoch: number }> {
    return this.enqueue(async () => {
      const rec: PermissionRecord = { kind: 'permission', action: 'revoke', actor, capability, epoch: this.permissions.epoch + 1 };
      await this.persistence.append(rec);
      this.pushTimeline(rec, false);
      this.fenceCheck?.();
      const epoch = this.permissions.revoke(actor, capability);
      this.onAudit?.({ event: 'permission-revoke', actor, capability, epoch });
      return { epoch };
    });
  }

  /**
   * M28 restore support: re-apply revocations that happened after a
   * backup point so restoring older scene files can never resurrect a
   * revoked grant (bridge #27 hard fail: permission resurrection).
   * Tombstone records are appended to the WAL with epochs strictly
   * above `epochFloor` (the pre-restore live epoch), so the permission
   * epoch is monotonic across the restore and every tombstone is a
   * durable, replayable permission record — recovery reproduces the
   * reconciled state exactly. Revoking a capability that is not
   * currently granted still records the tombstone (epoch advances),
   * keeping the operation idempotent under replay.
   */
  applyPermissionTombstones(
    revocations: { actor: string; capability: string }[],
    epochFloor: number,
  ): Promise<{ epoch: number; applied: { actor: string; capability: string; epoch: number }[] }> {
    return this.enqueue(async () => {
      const applied: { actor: string; capability: string; epoch: number }[] = [];
      let nextEpoch = Math.max(this.permissions.epoch, epochFloor);
      for (const r of revocations) {
        nextEpoch += 1;
        const rec: PermissionRecord = { kind: 'permission', action: 'revoke', actor: r.actor, capability: r.capability, epoch: nextEpoch };
        await this.persistence.append(rec);
        this.pushTimeline(rec, false);
        this.fenceCheck?.();
        this.permissions.applyRecord(rec);
        this.onAudit?.({ event: 'permission-revoke-tombstone', actor: r.actor, capability: r.capability, epoch: rec.epoch });
        applied.push({ actor: r.actor, capability: r.capability, epoch: rec.epoch });
      }
      return { epoch: this.permissions.epoch, applied };
    });
  }

  /** Serialize idempotency + undo/redo state for checkpoint persistence (R22-2). */
  exportCheckpointState(): CheckpointExecutorState {
    const undo: Record<string, SerializedUndoEntry[]> = {};
    for (const [actor, stack] of this.undoStacks) undo[actor] = stack.map(serializeUndoEntry);
    const redo: Record<string, (SerializedUndoEntry & { invalidatedBy?: string })[]> = {};
    for (const [actor, stack] of this.redoStacks) {
      redo[actor] = stack.map((e) => ({ ...serializeUndoEntry(e), ...(e.invalidatedBy ? { invalidatedBy: e.invalidatedBy } : {}) }));
    }
    return {
      idempotency: [...this.terminal.entries()].map(([commandId, v]) => ({ commandId, fingerprint: v.fingerprint, result: v.result })),
      txIdempotency: [...this.txTerminal.entries()].map(([transactionId, v]) => ({ transactionId, fingerprint: v.fingerprint, result: v.result })),
      undo, redo,
      permissions: this.permissions.exportState(),
    };
  }

  // ---- Mirror ------------------------------------------------------------------

  getChangesSince(sinceRevision: number): { resyncRequired: boolean; revision: number; changes: { revision: number; delta: Delta }[]; state?: SceneData } {
    if (sinceRevision < this.historyFloor || sinceRevision > this.revision) {
      return { resyncRequired: true, revision: this.revision, changes: [], state: this.getState() };
    }
    // Deltas are recomputed from history records held by persistence layer in
    // the Core Host; the executor serves from its in-memory delta index.
    const changes: { revision: number; delta: Delta }[] = [];
    for (let r = sinceRevision + 1; r <= this.revision; r++) {
      const d = this.deltaIndex.get(r);
      if (!d) return { resyncRequired: true, revision: this.revision, changes: [], state: this.getState() };
      changes.push({ revision: r, delta: d });
    }
    return { resyncRequired: false, revision: this.revision, changes };
  }

  private deltaIndex = new Map<number, Delta>();

  /** Called by commit paths to index deltas for mirror catch-up. */
  indexDelta(revision: number, delta: Delta): void {
    this.deltaIndex.set(revision, delta);
  }

  setHistoryFloor(revision: number): void {
    this.historyFloor = revision;
    for (const r of [...this.deltaIndex.keys()]) if (r <= revision) this.deltaIndex.delete(r);
  }
}


// JSON cannot represent undefined: Map entries with an absent value
// (entity did not exist before the command) would serialize as null
// and break redo preconditions after a checkpoint round-trip
// (REDO_INVALIDATED on entities.*). Encode absent values explicitly.
const ABSENT_VALUE = { __aetherAbsent: true } as const;
function encodeValueMap(m: Map<string, unknown>): [string, unknown][] {
  return [...m.entries()].map(([k, v]) => [k, v === undefined ? ABSENT_VALUE : v] as [string, unknown]);
}
function decodeValueMap(entries: [string, unknown][], affectedPaths: string[][]): Map<string, unknown> {
  const pathByKey = new Map(affectedPaths.map((p) => [pathKey(p), p]));
  return new Map(entries.map(([k, v]) => {
    if (v !== null && typeof v === 'object' && (v as Record<string, unknown>)['__aetherAbsent'] === true) return [k, undefined] as [string, unknown];
    // Legacy checkpoints (pre-sentinel) stored absent as null. A null at
    // an entity-root path (entities.<id>) is never a valid entity value,
    // so map it back to absent; other nulls are legitimate values.
    if (v === null) {
      const p = pathByKey.get(k);
      if (p && p.length === 2 && p[0] === 'entities') return [k, undefined] as [string, unknown];
    }
    return [k, v] as [string, unknown];
  }));
}

function serializeUndoEntry(e: UndoEntry): SerializedUndoEntry {
  return {
    commandId: e.commandId, revision: e.revision, delta: e.delta, inverseDelta: e.inverseDelta,
    affectedPaths: e.affectedPaths, footprint: e.footprint,
    resultingValues: encodeValueMap(e.resultingValues), originalValues: encodeValueMap(e.originalValues),
  };
}

function deserializeUndoEntry(e: SerializedUndoEntry): UndoEntry {
  return {
    commandId: e.commandId, revision: e.revision, delta: e.delta, inverseDelta: e.inverseDelta,
    affectedPaths: e.affectedPaths, footprint: e.footprint,
    resultingValues: decodeValueMap(e.resultingValues, e.affectedPaths), originalValues: decodeValueMap(e.originalValues, e.affectedPaths),
  };
}
