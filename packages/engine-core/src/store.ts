// SceneStore: WAL + checkpoint generations + recovery orchestration.
// Implements the executor's PersistenceAdapter against real files.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AetherError, ERR } from './errors.js';
import { stateHash } from './serialize.js';
import type { SceneData } from './scene.js';
import { applyDeltaInPlace } from './delta.js';
import type { CheckpointExecutorState, PersistenceAdapter, WalRecord } from './executor.js';
import { WalWriter, scanWal, truncateTail, exciseFrames, excisedSegmentBytes, listSegments, segmentName, writeAllSync, type WalHooks, type CorruptionClass, type WalExcision } from './wal.js';
import { WalLock } from './wal-lock.js';
import { CheckpointManager, type CheckpointHooks, type CheckpointManifest } from './checkpoint.js';
import { AssetRegistry, scanSceneAssetRefs } from './assets.js';

export interface LoadResult {
  state: SceneData;
  revision: number;
  records: WalRecord[];
  /** Frame wall-clock stamps aligned with records (F2); null = legacy frame. */
  recordTimestamps?: (number | null)[];
  executorState?: CheckpointExecutorState;
  historyFloor?: number;
  corruption?: { class: CorruptionClass; segmentId: number; offset: number; detail: string };
  truncatedTail?: boolean;
  staleEpochTail?: boolean;
  /** Stale-epoch frames excised during recovery (R3 defense). */
  excisedStaleFrames?: number;
  missingAssets?: { assetId: string; code: string }[];
  generationFallback?: boolean;
  manifest: CheckpointManifest;
}

export interface StoreHooks {
  wal?: WalHooks;
  checkpoint?: CheckpointHooks;
}

export class SceneStore implements PersistenceAdapter {
  readonly sceneDir: string;
  readonly assets: AssetRegistry;
  private checkpoints: CheckpointManager;
  private wal: WalWriter | null = null;
  private walLock: WalLock | null = null;
  private hooks: StoreHooks;
  private authorityEpoch: number;
  private fenceCheck: (() => void) | undefined;
  manifest: CheckpointManifest | null = null;

  constructor(sceneDir: string, opts: { hooks?: StoreHooks; authorityEpoch?: number; fenceCheck?: () => void; walCriticalSection?: boolean; epochFile?: string } = {}) {
    this.sceneDir = sceneDir;
    this.hooks = opts.hooks ?? {};
    this.authorityEpoch = opts.authorityEpoch ?? 0;
    this.fenceCheck = opts.fenceCheck;
    fs.mkdirSync(path.join(sceneDir, 'wal'), { recursive: true });
    // WAL append critical section (review #4 R3): enabled by default in
    // authority context (a fenceCheck is wired); tests may force it.
    // The lock holder executes all WAL mutations (review #5); in
    // authority context it also re-checks the authority epoch file.
    const useLock = opts.walCriticalSection ?? (opts.fenceCheck !== undefined);
    if (useLock) {
      this.walLock = WalLock.create(this.walDir(), {
        ...(opts.epochFile ? { epochFile: opts.epochFile } : {}),
      });
    }
    this.checkpoints = new CheckpointManager(sceneDir, this.hooks.checkpoint);
    this.assets = new AssetRegistry(sceneDir);
  }

  /** Critical-section mechanism in force ('none' when disabled). */
  get walLockMechanism(): string { return this.walLock?.mechanism ?? 'none'; }

  /** WAL helper pid (diagnostics/tests; null when no resident helper). */
  get walHelperPid(): number | null { return this.walLock?.helperPid ?? null; }

  /**
   * Set the authority epoch after AuthorityLock.acquire (takeover order:
   * authority flock -> WAL section -> epoch++ -> recovery). Must be
   * called before create()/load() open the writer.
   */
  setAuthorityEpoch(epoch: number): void {
    if (this.wal) throw new AetherError(ERR.VALIDATION, 'authority epoch must be set before the WAL writer opens');
    this.authorityEpoch = epoch;
    // win32 lock-only helper: the takeover section was acquired
    // before epoch++, so rebind its attestation to the new epoch
    // before recovery/writes (no-op on Linux mechanisms).
    this.walLock?.bindEpoch(epoch);
  }

  /**
   * Enter the takeover critical section (review #5): the WAL flock is
   * acquired BEFORE the authority epoch advances, so a predecessor
   * writer already inside its append section finishes (or fails)
   * before epoch++ and recovery. load()/create() run inside the
   * section when it is held; release after recovery verification.
   */
  acquireTakeoverSection(): void {
    this.walLock?.acquire(15000);
  }

  releaseTakeoverSection(): void {
    this.walLock?.release();
  }

  /** Run fn inside the WAL section (no-op nesting when already held). */
  private withWalSection<T>(fn: () => T): T {
    if (!this.walLock || this.walLock.isHeld) return fn();
    this.walLock.acquire(15000);
    try {
      return fn();
    } finally {
      this.walLock.release();
    }
  }

  private walGuard(): { lock?: WalLock; epochCheck?: () => void } {
    return {
      ...(this.walLock ? { lock: this.walLock } : {}),
      ...(this.fenceCheck ? { epochCheck: this.fenceCheck } : {}),
    };
  }

  private walDir(): string { return path.join(this.sceneDir, 'wal'); }

  /** Create a brand-new scene store with genesis checkpoint. */
  create(scene: SceneData): void {
    if (this.checkpoints.readManifest()) {
      throw new AetherError(ERR.VALIDATION, 'scene store already initialized');
    }
    this.withWalSection(() => {
      this.manifest = this.checkpoints.publishGenesis(scene);
      this.wal = new WalWriter(this.walDir(), { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: this.manifest.hashChainAnchor, epoch: this.authorityEpoch }, this.hooks.wal, undefined, this.walGuard());
    });
  }

  exists(): boolean {
    return this.checkpoints.readManifest() !== null;
  }

  async append(record: WalRecord): Promise<void> {
    if (!this.wal) throw new AetherError(ERR.PERSISTENCE_FAULT, 'store not opened (call load() or create() first)');
    // Fencing at the durable layer (RC-P1-01): the authoritative epoch
    // check (fence #1) runs INSIDE the WAL flock critical section via
    // the WalWriter guard (review #4 R3) — serialized with the write
    // itself, so a superseded writer aborts with zero bytes. The
    // post-check (fence #2) closes the remaining window: if authority was
    // lost while the frame was being written, the frame is RETAINED
    // durably and the commit is refused with WAL_EXTERNAL_CHANGE (clean
    // authority restart, exit 4). The frame is never rolled back: a
    // successor may already have recovered it and rebuilt its terminal
    // result, so truncating it could delete an ACKed commit (P2-R3
    // analysis, DEVELOPMENT_LOG 2026-12-04). Recovery replays the frame
    // exactly once via the rebuilt terminal table; a short-written
    // incomplete frame is truncated by recovery as INCOMPLETE_TAIL.
    this.wal.append(record);
    try {
      this.fenceCheck?.();
    } catch {
      throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, 'authority lost during WAL append (fence #2); frame retained durably, recovery required');
    }
  }

  walPosition(): { segmentId: number; offset: number; logSeq: number; lastHash: string } {
    if (!this.wal) throw new AetherError(ERR.PERSISTENCE_FAULT, 'store not opened');
    return { segmentId: this.wal.segmentId, offset: this.wal.offset, logSeq: this.wal.lastLogSeq, lastHash: this.wal.lastHash };
  }

  checkpoint(state: SceneData, revision: number, permissionEpoch: number, executorState?: CheckpointExecutorState): CheckpointManifest {
    this.fenceCheck?.();
    // Checkpoint reads the WAL position and retires segments: run it
    // inside the wal critical section so a zombie append cannot
    // interleave with segment retirement (review #4 R3). Segment
    // retirement unlinks go through the lock holder (review #5).
    return this.withWalSection(() => this.checkpointLocked(state, revision, permissionEpoch, executorState));
  }

  private checkpointLocked(state: SceneData, revision: number, permissionEpoch: number, executorState?: CheckpointExecutorState): CheckpointManifest {
    const pos = this.walPosition();
    if (executorState) {
      // Persist idempotency/undo summaries before manifest publication;
      // summaries are monotonic supersets, safe across generation fallback.
      // Re-fence before the rename: a superseded host must never overwrite
      // the successor's executor-state (its terminals cover retired WAL).
      const tmp = path.join(this.sceneDir, '.tmp-executor-state.json');
      const fd = fs.openSync(tmp, 'w');
      try { writeAllSync(fd, JSON.stringify(executorState)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      this.fenceCheck?.();
      fs.renameSync(tmp, path.join(this.sceneDir, 'executor-state.json'));
    }
    this.manifest = this.checkpoints.publish({
      state, revision,
      walSegmentId: pos.segmentId, segmentOffset: pos.offset,
      logSeq: pos.logSeq, hashChainAnchor: pos.lastHash,
      authorityEpoch: this.authorityEpoch, permissionEpoch,
      fenceCheck: () => this.fenceCheck?.(),
      retireSegmentsBefore: (segId) => {
        for (const id of listSegments(this.walDir())) {
          if (id < segId) {
            const segPath = path.join(this.walDir(), segmentName(id));
            // Holder == writer (review #5): retirement unlinks execute
            // in the lock holder when a critical section is in force.
            if (this.walLock) { try { this.walLock.unlinkSegment(segPath); } catch { /* best effort */ } }
            else { try { fs.unlinkSync(segPath); } catch { /* best effort */ } }
          }
        }
      },
    });
    return this.manifest;
  }

  /**
   * Recover durable state. Snapshot generation fallback, WAL scan with
   * corruption classification, delta replay, hash verification, asset
   * reference validation. INCOMPLETE_TAIL is truncated; other corruption is
   * reported (caller enters write-blocked state) with all valid records kept.
   */
  async load(): Promise<LoadResult | null> {
    const primary = this.checkpoints.readManifest();
    if (!primary) return null;
    // Recovery runs inside the wal critical section (review #4 R3): the
    // scan, any truncation/excision, and the writer opening are atomic
    // with respect to zombie appends. In takeover (review #5) the
    // section is already held since before epoch++ (see
    // acquireTakeoverSection); withWalSection then runs inline. A
    // zombie append queued behind recovery acquires the flock only
    // after the writer is open, then fails its in-section epoch check
    // with zero bytes written. The post-scan size/hash-tail recheck
    // below verifies the file state still matches the recovery result
    // before commands are accepted.
    return this.withWalSection(() => this.loadLocked(primary));
  }

  private loadLocked(primary: CheckpointManifest): LoadResult | null {
    const prev = this.checkpoints.readPrevManifest();
    const candidates = [primary, ...(prev && prev.snapshotId !== primary.snapshotId ? [prev] : [])];
    let lastError: Error | null = null;
    for (let i = 0; i < candidates.length; i++) {
      const manifest = candidates[i]!;
      try {
        const result = this.loadFromGeneration(manifest, i > 0);
        this.manifest = manifest;
        // Recheck under the lock: the segment's physical size and the
        // hash-chain tail must still match the recovery result (physical
        // size may exceed the valid-prefix offset when write-blocked
        // corruption frames remain untruncated).
        const endSegPath = path.join(this.walDir(), segmentName(result.walEnd.segmentId));
        const sizeNow = fs.existsSync(endSegPath) ? fs.statSync(endSegPath).size : 0;
        const rescan = scanWal(this.walDir(), {
          segmentId: manifest.walSegmentId, offset: manifest.segmentOffset,
          nextLogSeq: manifest.logSeq + 1, prevHash: manifest.hashChainAnchor,
          epochFloor: manifest.authorityEpoch,
        });
        if (sizeNow !== result.walEnd.physicalSize || rescan.lastHash !== result.walEnd.lastHash || rescan.endOffset !== result.walEnd.offset) {
          throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, `WAL changed during recovery (size ${sizeNow} != scanned ${result.walEnd.physicalSize}, tail ${rescan.lastHash} != ${result.walEnd.lastHash})`);
        }
        // Open writer at the recovered WAL end position.
        const pos = result.walEnd;
        this.wal?.close();
        this.wal = new WalWriter(this.walDir(), { segmentId: pos.segmentId, offset: pos.offset, lastLogSeq: pos.lastLogSeq, lastHash: pos.lastHash, epoch: this.authorityEpoch }, this.hooks.wal, undefined, this.walGuard());
        return result.load;
      } catch (e) {
        lastError = e as Error;
        if ((e as AetherError).code !== ERR.CORRUPTION) throw e;
        // snapshot-level corruption: try previous generation
      }
    }
    throw lastError ?? new AetherError(ERR.CORRUPTION, 'no recoverable checkpoint generation');
  }

  private loadFromGeneration(manifest: CheckpointManifest, isFallback: boolean): { load: LoadResult; walEnd: { segmentId: number; offset: number; lastLogSeq: number; lastHash: string; physicalSize: number } } {
    const snapshot = this.checkpoints.loadSnapshot(manifest); // throws CORRUPTION on hash mismatch
    const anchor = {
      segmentId: manifest.walSegmentId,
      offset: manifest.segmentOffset,
      nextLogSeq: manifest.logSeq + 1,
      prevHash: manifest.hashChainAnchor,
      epochFloor: manifest.authorityEpoch,
    };
    let scan = scanWal(this.walDir(), anchor);
    // Excision defense (review #4 R3): physically remove bypassed
    // stale-epoch frames, then rescan so offsets/hash tail are exact.
    // The rewrite executes in the lock holder (review #5).
    let excisedStaleFrames = 0;
    for (let round = 0; round < 3 && scan.excisions && scan.excisions.length > 0; round++) {
      excisedStaleFrames += scan.excisions.length;
      this.applyExcisions(scan.excisions);
      scan = scanWal(this.walDir(), anchor);
    }
    let truncatedTail = false;
    let staleEpochTail = false;
    if (scan.corruption?.class === 'INCOMPLETE_TAIL' || scan.corruption?.class === 'STALE_EPOCH_TAIL') {
      this.applyTruncate(scan.corruption.segmentId, scan.corruption.offset);
      truncatedTail = true;
      staleEpochTail = scan.corruption.class === 'STALE_EPOCH_TAIL';
    }
    let state = snapshot;
    let revision = manifest.revision;
    const records: WalRecord[] = [];
    const recordTimestamps: (number | null)[] = [];
    let lastCommitHash: string | null = null;
    for (const frame of scan.frames) {
      records.push(frame.record);
      recordTimestamps.push(typeof frame.ts === 'number' ? frame.ts : null);
      if (frame.record.kind === 'commit' || frame.record.kind === 'transaction') {
        applyDeltaInPlace(state as unknown as Record<string, unknown>, frame.record.delta);
        revision = frame.record.revision;
        lastCommitHash = frame.record.resultingStateHash;
      }
    }
    // Hash verification: replayed state must match the last commit's hash.
    let corruption = scan.corruption && scan.corruption.class !== 'INCOMPLETE_TAIL' && scan.corruption.class !== 'STALE_EPOCH_TAIL' ? scan.corruption : undefined;
    if (!corruption && lastCommitHash !== null && stateHash(state) !== lastCommitHash) {
      corruption = { class: 'CORRUPTED_RECORD', segmentId: scan.endSegmentId, offset: scan.endOffset, detail: 'replayed state hash does not match last commit resultingStateHash' };
    }
    // Asset reference validation (scene scan + record refs).
    const refs = new Map<string, { assetId: string; contentHash?: string | undefined }>();
    for (const r of scanSceneAssetRefs(state)) refs.set(r.assetId, r);
    for (const rec of records) {
      if (rec.kind === 'commit' || rec.kind === 'transaction') {
        for (const r of rec.assetRefs) refs.set(r.assetId, r);
      }
    }
    const missingAssets: { assetId: string; code: string }[] = [];
    for (const ref of refs.values()) {
      const v = this.assets.validateRef(ref);
      if (!v.ok) missingAssets.push({ assetId: ref.assetId, code: v.code });
      else if (!this.assets.verifyContent(ref.assetId)) missingAssets.push({ assetId: ref.assetId, code: ERR.ASSET_HASH_MISMATCH });
    }
    let executorState: CheckpointExecutorState | undefined;
    try {
      executorState = JSON.parse(fs.readFileSync(path.join(this.sceneDir, 'executor-state.json'), 'utf8')) as CheckpointExecutorState;
    } catch { /* no checkpoint state yet */ }
    return {
      load: {
        state, revision, records, recordTimestamps, manifest,
        historyFloor: manifest.revision,
        ...(executorState ? { executorState } : {}),
        ...(corruption ? { corruption } : {}),
        ...(truncatedTail ? { truncatedTail: true } : {}),
        ...(staleEpochTail ? { staleEpochTail: true } : {}),
        ...(excisedStaleFrames > 0 ? { excisedStaleFrames } : {}),
        ...(missingAssets.length > 0 ? { missingAssets } : {}),
        ...(isFallback ? { generationFallback: true } : {}),
      },
      walEnd: {
        segmentId: scan.endSegmentId, offset: scan.endOffset, lastLogSeq: scan.lastLogSeq, lastHash: scan.lastHash,
        physicalSize: (() => { const p = path.join(this.walDir(), segmentName(scan.endSegmentId)); return fs.existsSync(p) ? fs.statSync(p).size : 0; })(),
      },
    };
  }

  /** Excision rewrite via the lock holder when a section is in force. */
  private applyExcisions(excisions: WalExcision[]): void {
    if (!this.walLock) {
      exciseFrames(this.walDir(), excisions);
      return;
    }
    const bySegment = new Map<number, WalExcision[]>();
    for (const e of excisions) {
      const list = bySegment.get(e.segmentId) ?? [];
      list.push(e);
      bySegment.set(e.segmentId, list);
    }
    for (const [segId, ranges] of bySegment) {
      const bytes = excisedSegmentBytes(this.walDir(), segId, ranges);
      this.walLock.rewriteSegment(path.join(this.walDir(), segmentName(segId)), bytes);
    }
  }

  /** Tail truncation via the lock holder when a section is in force. */
  private applyTruncate(segmentId: number, offset: number): void {
    if (!this.walLock) {
      truncateTail(this.walDir(), segmentId, offset);
      return;
    }
    this.walLock.truncateSegment(path.join(this.walDir(), segmentName(segmentId)), offset);
  }

  close(): void {
    this.wal?.close();
    this.wal = null;
    this.walLock?.close();
    this.walLock = null;
  }
}
