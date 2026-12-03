// Checkpoint generations + manifest publication (R22-4).
// Immutable snapshot generations; manifest pointer published atomically;
// at least two independently recoverable generations retained.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AetherError, ERR } from './errors.js';
import { serializeScene, deserializeScene, stateHash } from './serialize.js';
import type { SceneData } from './scene.js';
import { GENESIS_HASH, writeAllSync } from './wal.js';

export interface CheckpointManifest {
  generation: number;
  snapshotId: string;
  revision: number;
  walSegmentId: number;
  segmentOffset: number;
  logSeq: number;
  stateHash: string;
  hashChainAnchor: string;
  authorityEpoch: number;
  permissionEpoch: number;
  createdAt: string;
}

export interface CheckpointHooks {
  duringSnapshotWrite?: (tmpPath: string) => void;
  duringManifestPublish?: () => void;
}

export function snapshotFileName(revision: number, hash: string): string {
  return `snap-${revision}-${hash.slice(0, 8)}.json`;
}

function fsyncDir(dir: string): void {
  // Linux/macOS directory fsync; Windows has no equivalent (adapter note in
  // COMMAND_PIPELINE §10) — best-effort here.
  try {
    const fd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* platform without dir fsync */ }
}

function writeFileDurable(filePath: string, content: string): void {
  const fd = fs.openSync(filePath, 'w');
  try {
    writeAllSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export class CheckpointManager {
  private sceneDir: string;
  private hooks: CheckpointHooks;

  constructor(sceneDir: string, hooks: CheckpointHooks = {}) {
    this.sceneDir = sceneDir;
    this.hooks = hooks;
    fs.mkdirSync(path.join(sceneDir, 'snapshots'), { recursive: true });
  }

  private manifestPath(): string { return path.join(this.sceneDir, 'manifest.json'); }
  private prevManifestPath(): string { return path.join(this.sceneDir, 'manifest.prev.json'); }

  readManifest(): CheckpointManifest | null {
    for (const p of [this.manifestPath(), this.prevManifestPath()]) {
      try {
        const m = JSON.parse(fs.readFileSync(p, 'utf8')) as CheckpointManifest;
        if (typeof m.snapshotId === 'string' && typeof m.revision === 'number') return m;
      } catch { /* try next */ }
    }
    return null;
  }

  readPrevManifest(): CheckpointManifest | null {
    try {
      const m = JSON.parse(fs.readFileSync(this.prevManifestPath(), 'utf8')) as CheckpointManifest;
      if (typeof m.snapshotId === 'string') return m;
    } catch { /* none */ }
    return null;
  }

  loadSnapshot(manifest: CheckpointManifest): SceneData {
    const snapPath = path.join(this.sceneDir, 'snapshots', manifest.snapshotId);
    let scene: SceneData;
    try {
      scene = deserializeScene(fs.readFileSync(snapPath, 'utf8'));
    } catch (e) {
      throw new AetherError(ERR.CORRUPTION, `snapshot ${manifest.snapshotId} unreadable: ${(e as Error).message}`);
    }
    const hash = stateHash(scene);
    if (hash !== manifest.stateHash) {
      throw new AetherError(ERR.CORRUPTION, `snapshot ${manifest.snapshotId} hash mismatch`, { expected: manifest.stateHash, actual: hash });
    }
    return scene;
  }

  /**
   * Publish a new checkpoint generation. Steps: temp snapshot -> flush ->
   * read-back verify -> atomic rename -> manifest temp -> flush -> atomic
   * manifest publish (old becomes .prev) -> retire old WAL segments/snapshots
   * beyond two generations.
   */
  publish(args: {
    state: SceneData;
    revision: number;
    walSegmentId: number;
    segmentOffset: number;
    logSeq: number;
    hashChainAnchor: string;
    authorityEpoch: number;
    permissionEpoch: number;
    /** Re-verified immediately before the manifest rename (P2-R1). */
    fenceCheck?: () => void;
    retireSegmentsBefore: (segmentId: number) => void;
  }): CheckpointManifest {
    const hash = stateHash(args.state);
    const snapshotId = snapshotFileName(args.revision, hash);
    const snapDir = path.join(this.sceneDir, 'snapshots');
    const tmpSnap = path.join(snapDir, `.tmp-${snapshotId}`);
    writeFileDurable(tmpSnap, serializeScene(args.state));
    this.hooks.duringSnapshotWrite?.(tmpSnap);
    // Read-back verification before publication.
    const verify = deserializeScene(fs.readFileSync(tmpSnap, 'utf8'));
    if (stateHash(verify) !== hash) {
      throw new AetherError(ERR.CORRUPTION, 'snapshot read-back verification failed');
    }
    fs.renameSync(tmpSnap, path.join(snapDir, snapshotId));
    fsyncDir(snapDir);

    const prev = this.readManifest();
    const manifest: CheckpointManifest = {
      generation: (prev?.generation ?? 0) + 1,
      snapshotId,
      revision: args.revision,
      walSegmentId: args.walSegmentId,
      segmentOffset: args.segmentOffset,
      logSeq: args.logSeq,
      stateHash: hash,
      hashChainAnchor: args.hashChainAnchor,
      authorityEpoch: args.authorityEpoch,
      permissionEpoch: args.permissionEpoch,
      createdAt: new Date().toISOString(),
    };
    const tmpManifest = path.join(this.sceneDir, '.tmp-manifest.json');
    writeFileDurable(tmpManifest, JSON.stringify(manifest, null, 2));
    this.hooks.duringManifestPublish?.();
    // Final fence before the atomic manifest rename: a host that lost
    // authority during snapshot/manifest preparation must not publish.
    args.fenceCheck?.();
    if (fs.existsSync(this.manifestPath())) fs.renameSync(this.manifestPath(), this.prevManifestPath());
    fs.renameSync(tmpManifest, this.manifestPath());
    fsyncDir(this.sceneDir);

    // Retirement: only after the new generation is independently recoverable.
    // Keep WAL from the previous generation's anchor segment onward.
    const prevAfter = this.readPrevManifest();
    if (prevAfter) args.retireSegmentsBefore(prevAfter.walSegmentId);
    this.retireOldSnapshots(new Set([snapshotId, prevAfter?.snapshotId ?? '']));
    return manifest;
  }

  private retireOldSnapshots(keep: Set<string>): void {
    const snapDir = path.join(this.sceneDir, 'snapshots');
    for (const f of fs.readdirSync(snapDir)) {
      if (f.startsWith('snap-') && !keep.has(f)) {
        try { fs.unlinkSync(path.join(snapDir, f)); } catch { /* best effort */ }
      }
      if (f.startsWith('.tmp-')) {
        try { fs.unlinkSync(path.join(snapDir, f)); } catch { /* best effort */ }
      }
    }
  }

  /** Genesis manifest for a brand-new scene (revision 0). */
  publishGenesis(state: SceneData): CheckpointManifest {
    return this.publish({
      state, revision: 0, walSegmentId: 1, segmentOffset: 0, logSeq: 0,
      hashChainAnchor: GENESIS_HASH, authorityEpoch: 0, permissionEpoch: 0,
      retireSegmentsBefore: () => undefined,
    });
  }
}
