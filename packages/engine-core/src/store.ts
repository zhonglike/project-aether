// SceneStore: WAL + checkpoint generations + recovery orchestration.
// Implements the executor's PersistenceAdapter against real files.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AetherError, ERR } from './errors.js';
import { stateHash } from './serialize.js';
import type { SceneData } from './scene.js';
import { applyDeltaInPlace } from './delta.js';
import type { CheckpointExecutorState, PersistenceAdapter, WalRecord } from './executor.js';
import { WalWriter, scanWal, truncateTail, listSegments, segmentName, writeAllSync, type WalHooks, type CorruptionClass } from './wal.js';
import { CheckpointManager, type CheckpointHooks, type CheckpointManifest } from './checkpoint.js';
import { AssetRegistry, scanSceneAssetRefs } from './assets.js';

export interface LoadResult {
  state: SceneData;
  revision: number;
  records: WalRecord[];
  executorState?: CheckpointExecutorState;
  historyFloor?: number;
  corruption?: { class: CorruptionClass; segmentId: number; offset: number; detail: string };
  truncatedTail?: boolean;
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
  private hooks: StoreHooks;
  private authorityEpoch: number;
  private fenceCheck: (() => void) | undefined;
  manifest: CheckpointManifest | null = null;

  constructor(sceneDir: string, opts: { hooks?: StoreHooks; authorityEpoch?: number; fenceCheck?: () => void } = {}) {
    this.sceneDir = sceneDir;
    this.hooks = opts.hooks ?? {};
    this.authorityEpoch = opts.authorityEpoch ?? 0;
    this.fenceCheck = opts.fenceCheck;
    fs.mkdirSync(path.join(sceneDir, 'wal'), { recursive: true });
    this.checkpoints = new CheckpointManager(sceneDir, this.hooks.checkpoint);
    this.assets = new AssetRegistry(sceneDir);
  }

  private walDir(): string { return path.join(this.sceneDir, 'wal'); }

  /** Create a brand-new scene store with genesis checkpoint. */
  create(scene: SceneData): void {
    if (this.checkpoints.readManifest()) {
      throw new AetherError(ERR.VALIDATION, 'scene store already initialized');
    }
    this.manifest = this.checkpoints.publishGenesis(scene);
    this.wal = new WalWriter(this.walDir(), { segmentId: 1, offset: 0, lastLogSeq: 0, lastHash: this.manifest.hashChainAnchor }, this.hooks.wal);
  }

  exists(): boolean {
    return this.checkpoints.readManifest() !== null;
  }

  async append(record: WalRecord): Promise<void> {
    if (!this.wal) throw new AetherError(ERR.PERSISTENCE_FAULT, 'store not opened (call load() or create() first)');
    // Fencing at the durable layer (RC-P1-01): check before AND after the
    // append. The pre-check keeps a superseded authority out; the
    // post-check closes the TOCTOU window — if authority was lost while
    // the frame was being written, roll the frame back (when no foreign
    // append has landed after it) and refuse the commit without ACK.
    // If a foreign append already landed, WAL_EXTERNAL_CHANGE forces a
    // clean authority restart; recovery replays the valid prefix.
    this.fenceCheck?.();
    const pre = { offset: this.wal.offset, logSeq: this.wal.lastLogSeq, hash: this.wal.lastHash };
    this.wal.append(record);
    try {
      this.fenceCheck?.();
    } catch (e) {
      const rolled = this.wal.rollbackLastFrame(pre.offset, pre.logSeq, pre.hash);
      if (!rolled) {
        throw new AetherError(ERR.WAL_EXTERNAL_CHANGE, 'authority lost during WAL append and a foreign append followed; recovery required');
      }
      throw e;
    }
  }

  walPosition(): { segmentId: number; offset: number; logSeq: number; lastHash: string } {
    if (!this.wal) throw new AetherError(ERR.PERSISTENCE_FAULT, 'store not opened');
    return { segmentId: this.wal.segmentId, offset: this.wal.offset, logSeq: this.wal.lastLogSeq, lastHash: this.wal.lastHash };
  }

  checkpoint(state: SceneData, revision: number, permissionEpoch: number, executorState?: CheckpointExecutorState): CheckpointManifest {
    this.fenceCheck?.();
    const pos = this.walPosition();
    if (executorState) {
      // Persist idempotency/undo summaries before manifest publication;
      // summaries are monotonic supersets, safe across generation fallback.
      const tmp = path.join(this.sceneDir, '.tmp-executor-state.json');
      const fd = fs.openSync(tmp, 'w');
      try { writeAllSync(fd, JSON.stringify(executorState)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, path.join(this.sceneDir, 'executor-state.json'));
    }
    this.manifest = this.checkpoints.publish({
      state, revision,
      walSegmentId: pos.segmentId, segmentOffset: pos.offset,
      logSeq: pos.logSeq, hashChainAnchor: pos.lastHash,
      authorityEpoch: this.authorityEpoch, permissionEpoch,
      retireSegmentsBefore: (segId) => {
        for (const id of listSegments(this.walDir())) {
          if (id < segId) {
            try { fs.unlinkSync(path.join(this.walDir(), segmentName(id))); } catch { /* best effort */ }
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
    const prev = this.checkpoints.readPrevManifest();
    const candidates = [primary, ...(prev && prev.snapshotId !== primary.snapshotId ? [prev] : [])];
    let lastError: Error | null = null;
    for (let i = 0; i < candidates.length; i++) {
      const manifest = candidates[i]!;
      try {
        const result = this.loadFromGeneration(manifest, i > 0);
        this.manifest = manifest;
        // Open writer at the recovered WAL end position.
        const pos = result.walEnd;
        this.wal?.close();
        this.wal = new WalWriter(this.walDir(), { segmentId: pos.segmentId, offset: pos.offset, lastLogSeq: pos.lastLogSeq, lastHash: pos.lastHash }, this.hooks.wal);
        return result.load;
      } catch (e) {
        lastError = e as Error;
        if ((e as AetherError).code !== ERR.CORRUPTION) throw e;
        // snapshot-level corruption: try previous generation
      }
    }
    throw lastError ?? new AetherError(ERR.CORRUPTION, 'no recoverable checkpoint generation');
  }

  private loadFromGeneration(manifest: CheckpointManifest, isFallback: boolean): { load: LoadResult; walEnd: { segmentId: number; offset: number; lastLogSeq: number; lastHash: string } } {
    const snapshot = this.checkpoints.loadSnapshot(manifest); // throws CORRUPTION on hash mismatch
    const scan = scanWal(this.walDir(), {
      segmentId: manifest.walSegmentId,
      offset: manifest.segmentOffset,
      nextLogSeq: manifest.logSeq + 1,
      prevHash: manifest.hashChainAnchor,
    });
    let truncatedTail = false;
    if (scan.corruption?.class === 'INCOMPLETE_TAIL') {
      truncateTail(this.walDir(), scan.corruption.segmentId, scan.corruption.offset);
      truncatedTail = true;
    }
    let state = snapshot;
    let revision = manifest.revision;
    const records: WalRecord[] = [];
    let lastCommitHash: string | null = null;
    for (const frame of scan.frames) {
      records.push(frame.record);
      if (frame.record.kind === 'commit' || frame.record.kind === 'transaction') {
        applyDeltaInPlace(state as unknown as Record<string, unknown>, frame.record.delta);
        revision = frame.record.revision;
        lastCommitHash = frame.record.resultingStateHash;
      }
    }
    // Hash verification: replayed state must match the last commit's hash.
    let corruption = scan.corruption && scan.corruption.class !== 'INCOMPLETE_TAIL' ? scan.corruption : undefined;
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
        state, revision, records, manifest,
        historyFloor: manifest.revision,
        ...(executorState ? { executorState } : {}),
        ...(corruption ? { corruption } : {}),
        ...(truncatedTail ? { truncatedTail: true } : {}),
        ...(missingAssets.length > 0 ? { missingAssets } : {}),
        ...(isFallback ? { generationFallback: true } : {}),
      },
      walEnd: { segmentId: scan.endSegmentId, offset: scan.endOffset, lastLogSeq: scan.lastLogSeq, lastHash: scan.lastHash },
    };
  }

  close(): void {
    this.wal?.close();
    this.wal = null;
  }
}
