// PreviewClient: editor/test side of the preview channel. Owns the Worker
// lifecycle, last-good (scene + graphs + plan version) bookkeeping, crash
// detection and checkpoint recovery. The client never executes scripts
// itself and never writes to Core Host: it only forwards snapshots.

import type { SceneData } from '@aether/engine-core';
import type { ScriptSwapReport } from '@aether/runtime';
import type { ScriptEvent } from '@aether/scripting';
import {
  PREVIEW_PROTOCOL_VERSION, diffScenes, graphsHash, sceneAssetHash,
  type PreviewClientMessage, type PreviewCrashMode, type PreviewFrame,
  type PreviewHostMessage, type PreviewInput, type PreviewSwapCrashPoint,
} from './protocol.js';

export interface PreviewTransport {
  post(msg: PreviewClientMessage): void;
  /** Subscribe to host messages; returns unsubscribe. */
  onMessage(cb: (msg: PreviewHostMessage) => void): () => void;
  /** Subscribe to transport exit/error (crash signal); returns unsubscribe. */
  onExit(cb: (info: { code?: number; message?: string }) => void): () => void;
  terminate(): void;
}

export type PreviewClientState = 'idle' | 'starting' | 'running' | 'paused' | 'crashed' | 'stopped';

export interface PreviewStatus {
  state: PreviewClientState;
  planVersion: number;
  planHashes: Record<string, string>;
  lastSwap: ScriptSwapReport | null;
  crashInfo: { code?: number; message?: string } | null;
  tick: number;
  /** Generation of a persisted swap commit record not yet acked/replayed (M15-T50). */
  committedGeneration: number | null;
}

/** Persisted swap commit decision (M15-T50): survives Worker death. */
interface CommittedSwapRecord {
  swapId: number;
  generation: number; // host generation at commit time
  graphs: Record<string, unknown>;
  pendingEvents: ScriptEvent[];
}

export class PreviewCrashedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreviewCrashedError';
  }
}

interface PendingReload {
  resolve: (r: ScriptSwapReport) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PreviewClient {
  private transport: PreviewTransport | null = null;
  private unsubscribers: (() => void)[] = [];
  private state: PreviewClientState = 'idle';
  private lastGood: { scene: SceneData; graphs: Record<string, unknown>; planVersion: number; planHashes: Record<string, string> } | null = null;
  private checkpoint: { saveJson: string; stepCount: number; planVersion: number } | null = null;
  private assetHash = '';
  private lastSentScene: SceneData | null = null;
  private frame: PreviewFrame | null = null;
  /** M26/TD-020: merged entity set for incremental frames. */
  private mergedEntities = new Map<string, PreviewFrame['entities'][number]>();
  /** M26: wire size (JSON bytes) of the most recent raw frame. */
  lastWireFrameBytes = 0;
  /** M26: cumulative wire bytes of all frames received. */
  totalWireFrameBytes = 0;
  private lastSwap: ScriptSwapReport | null = null;
  private crashInfo: PreviewStatus['crashInfo'] = null;
  private reloadSeq = 0;
  /** Host plan versions restart at 1 per Worker incarnation; the client
   * keeps a monotonic effective version across recoveries via this offset. */
  private planVersionOffset = 0;
  private recovering = false;
  private pendingReloads = new Map<number, PendingReload>();
  /** In-flight hot reload awaiting its commit record (M15-T50). */
  private pendingSwap: { requestId: number; graphs: Record<string, unknown>; graphsHash: string; windowEvents: ScriptEvent[] } | null = null;
  /** Persisted commit record: set on swapCommitRecord, cleared on result ack or recovery replay. */
  private committedRecord: CommittedSwapRecord | null = null;
  private readyWaiters: { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  private frameWaiters: { target: number; resolve: (f: PreviewFrame) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  private framesExpected = 0;
  private framesReceived = 0;
  private frameHandlers = new Set<(f: PreviewFrame) => void>();
  private statusHandlers = new Set<(s: PreviewStatus) => void>();
  /** Lifecycle counters for leak assertions. */
  readonly counters = { workersCreated: 0, workersTerminated: 0, messagesReceived: 0, crashes: 0, restarts: 0 };

  constructor(
    private createTransport: () => PreviewTransport,
    private opts: { readyTimeoutMs?: number; reloadTimeoutMs?: number } = {},
  ) {}

  get status(): PreviewStatus {
    return {
      state: this.state,
      planVersion: this.lastGood?.planVersion ?? 0,
      planHashes: this.lastGood?.planHashes ?? {},
      lastSwap: this.lastSwap,
      crashInfo: this.crashInfo,
      tick: this.frame?.tick ?? 0,
      committedGeneration: this.committedRecord ? this.committedRecord.generation + this.planVersionOffset : null,
    };
  }

  get currentFrame(): PreviewFrame | null { return this.frame; }
  get isRunning(): boolean { return this.state === 'running' || this.state === 'paused'; }

  onFrame(cb: (f: PreviewFrame) => void): () => void {
    this.frameHandlers.add(cb);
    return () => this.frameHandlers.delete(cb);
  }

  onStatus(cb: (s: PreviewStatus) => void): () => void {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  private emitStatus(): void {
    const s = this.status;
    for (const cb of this.statusHandlers) cb(s);
  }

  private setState(state: PreviewClientState): void {
    this.state = state;
    this.emitStatus();
  }

  /** Start a preview Worker for the given scene snapshot. */
  async start(scene: SceneData): Promise<void> {
    this.disposeTransport();
    this.assetHash = sceneAssetHash(scene);
    this.lastGood = {
      scene: structuredClone(scene),
      graphs: structuredClone((scene.settings['graphs'] ?? {}) as Record<string, unknown>),
      planVersion: 0,
      planHashes: {},
    };
    this.checkpoint = null;
    this.lastSwap = null;
    this.crashInfo = null;
    this.planVersionOffset = 0;
    this.recovering = false;
    this.pendingSwap = null;
    this.committedRecord = null;
    this.lastSentScene = structuredClone(scene);
    await this.spawnAndInit(scene, false);
  }

  private async spawnAndInit(scene: SceneData, restore: boolean): Promise<void> {
    this.recovering = restore;
    this.setState('starting');
    const transport = this.createTransport();
    this.counters.workersCreated++;
    this.transport = transport;
    this.unsubscribers = [
      transport.onMessage((m) => this.onHostMessage(m)),
      transport.onExit((info) => this.onTransportExit(info)),
    ];
    const ready = this.waitReady();
    this.framesExpected++; // ready carries a frame
    transport.post({ kind: 'init', protocol: PREVIEW_PROTOCOL_VERSION, scene: structuredClone(scene) });
    await ready;
    if (restore && this.checkpoint) {
      const restored = this.waitFrame();
      transport.post({ kind: 'restoreCheckpoint', saveJson: this.checkpoint.saveJson });
      await restored;
    }
    this.setState(this.state === 'paused' ? 'paused' : 'running');
  }

  private waitReady(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((w) => w.timer !== timer);
        reject(new PreviewCrashedError('preview worker did not become ready in time'));
      }, this.opts.readyTimeoutMs ?? 15000);
      this.readyWaiters.push({ resolve, reject, timer });
    });
  }

  /**
   * Wait for the frame produced by the next frame-bearing request. Host
   * replies exactly one frame per step/pause/patch/reload request, so
   * waiters resolve by ordinal target — stray frames (pause acks, ready)
   * can never satisfy a step waiter early.
   */
  private waitFrame(): Promise<PreviewFrame> {
    const target = ++this.framesExpected;
    return new Promise<PreviewFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.frameWaiters = this.frameWaiters.filter((w) => w.target !== target);
        reject(new PreviewCrashedError('preview frame timeout'));
      }, this.opts.readyTimeoutMs ?? 15000);
      this.frameWaiters.push({ target, resolve, timer });
    });
  }

  private onHostMessage(msg: PreviewHostMessage): void {
    this.counters.messagesReceived++;
    switch (msg.kind) {
      case 'ready': {
        if (this.lastGood) {
          if (this.recovering) {
            // New incarnation restarts host versions at 1; keep the
            // client's effective version monotonic across recovery.
            this.planVersionOffset = this.lastGood.planVersion - msg.planVersion;
          }
          this.lastGood.planVersion = msg.planVersion + this.planVersionOffset;
          this.lastGood.planHashes = msg.planHashes;
        }
        this.recovering = false;
        this.applyFrame(msg.frame);
        for (const w of this.readyWaiters.splice(0)) { clearTimeout(w.timer); w.resolve(); }
        break;
      }
      case 'frame':
        this.applyFrame(msg.frame);
        break;
      case 'patchApplied':
        this.applyFrame(msg.frame);
        break;
      case 'swapCommitRecord': {
        // M15-T50: persist the commit decision BEFORE acking. From this
        // moment the recorded generation is committed; a crash before
        // the result ACK recovers onto it, judged by this record.
        const pending = this.pendingSwap;
        const matches = pending !== null
          && pending.requestId === msg.requestId
          && pending.graphsHash === msg.graphsHash;
        if (matches && this.lastGood) {
          const windowEvents = [...msg.pendingEvents, ...pending.windowEvents];
          this.committedRecord = {
            swapId: msg.swapId, generation: msg.generation,
            graphs: structuredClone(pending.graphs), pendingEvents: windowEvents,
          };
          this.lastGood.graphs = structuredClone(pending.graphs);
          this.lastGood.planVersion = msg.generation + this.planVersionOffset;
          this.lastGood.planHashes = msg.planHashes;
        }
        this.transport?.post({ kind: 'commitRecordAck', swapId: msg.swapId, accepted: matches });
        this.emitStatus();
        break;
      }
      case 'hotReloadResult': {
        this.lastSwap = { ...msg.report, planVersion: msg.report.planVersion + this.planVersionOffset };
        if (msg.report.ok && this.lastGood) {
          // Result ACK consumes the commit record; last-good already
          // advanced at record time (the ACK is only a notification).
          this.lastGood.planVersion = msg.report.planVersion + this.planVersionOffset;
          this.lastGood.planHashes = msg.report.planHashes;
          this.committedRecord = null;
        }
        this.pendingSwap = null;
        this.applyFrame(msg.frame);
        const pending = this.pendingReloads.get(msg.requestId);
        if (pending) {
          this.pendingReloads.delete(msg.requestId);
          clearTimeout(pending.timer);
          pending.resolve(msg.report);
        }
        this.emitStatus();
        break;
      }
      case 'checkpoint':
        this.checkpoint = { saveJson: msg.saveJson, stepCount: msg.stepCount, planVersion: msg.planVersion };
        break;
      case 'error':
        // Host-level error: surface via status; state stays as-is unless
        // the transport exits.
        this.crashInfo = { message: `${msg.code}: ${msg.message}` };
        this.emitStatus();
        break;
    }
  }

  private applyFrame(frame: PreviewFrame): void {
    // Frames carry host-local plan versions (restart at 1 per Worker
    // incarnation); translate to the client's monotonic generation.
    if (this.planVersionOffset !== 0) frame = { ...frame, planVersion: frame.planVersion + this.planVersionOffset };
    // M26/TD-020: merge incremental frames into a complete entity set so
    // consumers always see full frames. Wire size tracked for metrics.
    this.lastWireFrameBytes = JSON.stringify(frame).length;
    this.totalWireFrameBytes += this.lastWireFrameBytes;
    if (frame.full) {
      this.mergedEntities = new Map(frame.entities.map((e) => [e.id, e]));
    } else {
      for (const e of frame.entities) this.mergedEntities.set(e.id, e);
      for (const id of frame.removedEntityIds) this.mergedEntities.delete(id);
      frame = { ...frame, full: true, entities: [...this.mergedEntities.values()], removedEntityIds: [] };
    }
    this.frame = frame;
    this.framesReceived++;
    for (const cb of this.frameHandlers) cb(frame);
    const ready = this.frameWaiters.filter((w) => w.target <= this.framesReceived);
    this.frameWaiters = this.frameWaiters.filter((w) => w.target > this.framesReceived);
    for (const w of ready) { clearTimeout(w.timer); w.resolve(frame); }
  }

  private onTransportExit(info: { code?: number; message?: string }): void {
    if (this.state === 'stopped' || this.state === 'idle') return;
    this.counters.crashes++;
    // Frame expectations from the dead worker can never be met; resync.
    this.framesExpected = this.framesReceived;
    for (const w of this.frameWaiters.splice(0)) {
      clearTimeout(w.timer);
      // Resolve with the last known frame so awaiters unblock and see crashed state.
      if (this.frame) w.resolve(this.frame);
    }
    this.crashInfo = info;
    // In-flight hot reloads: if a commit record was persisted, the swap
    // IS committed (M15-T50) and recovery adopts its generation; without
    // a record the swap never committed and last-good stays authoritative.
    const committed = this.committedRecord;
    for (const [, p] of this.pendingReloads) {
      clearTimeout(p.timer);
      p.reject(new PreviewCrashedError(committed
        ? `preview worker exited (code ${info.code ?? '?'}) after swap commit record persisted; generation ${committed.generation + this.planVersionOffset} is committed and recovery will adopt it`
        : `preview worker exited (code ${info.code ?? '?'}) during hot reload before any commit record; swap not committed`));
    }
    this.pendingReloads.clear();
    this.pendingSwap = null;
    for (const w of this.readyWaiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new PreviewCrashedError('preview worker exited before ready'));
    }
    this.setState('crashed');
  }

  /** Forward one input step to the Worker (fire-and-forget; frames via onFrame). */
  step(input: PreviewInput, dt = 1 / 60): void {
    if (!this.isRunning || !this.transport) return;
    this.framesExpected++; // every step produces exactly one frame
    this.transport.post({ kind: 'step', dt, input });
  }

  /** Step once and await the resulting frame (deterministic tests / step button). */
  async stepAndWait(input: PreviewInput, dt = 1 / 60): Promise<PreviewFrame> {
    if (!this.transport) throw new PreviewCrashedError('preview not running');
    const frameP = this.waitFrame();
    this.transport.post({ kind: 'step', dt, input });
    return frameP;
  }

  async stepOnceAndWait(input: PreviewInput): Promise<PreviewFrame> {
    if (!this.transport) throw new PreviewCrashedError('preview not running');
    const frameP = this.waitFrame();
    this.transport.post({ kind: 'stepOnce', input });
    return frameP;
  }

  /** Push an editor scene change into the preview (entity-level diff). */
  patchScene(scene: SceneData): void {
    if (!this.isRunning || !this.transport || !this.lastSentScene) return;
    const { changedIds, removedIds } = diffScenes(this.lastSentScene, scene);
    const settingsChanged = JSON.stringify(this.lastSentScene.settings) !== JSON.stringify(scene.settings)
      || JSON.stringify(this.lastSentScene.terrain) !== JSON.stringify(scene.terrain);
    if (changedIds.length === 0 && removedIds.length === 0 && !settingsChanged) return;
    this.framesExpected++; // patchApplied carries a frame
    this.transport.post({ kind: 'scenePatch', scene: structuredClone(scene), changedIds, removedIds });
    this.lastSentScene = structuredClone(scene);
    if (this.lastGood) this.lastGood.scene = structuredClone(scene);
  }

  /**
   * Hot reload script graphs into the running preview. Resolves with the
   * swap report. If the Worker dies after the commit record was
   * persisted, rejects with PreviewCrashedError but the swap counts as
   * COMMITTED (M15-T50): recover() adopts the recorded generation and
   * replays the swap-window events exactly once.
   */
  async hotReload(graphs: Record<string, unknown>, opts: { crashAt?: PreviewSwapCrashPoint } = {}): Promise<ScriptSwapReport> {
    if (!this.transport || !this.isRunning) throw new PreviewCrashedError('preview not running');
    const requestId = ++this.reloadSeq;
    this.pendingSwap = { requestId, graphs: structuredClone(graphs), graphsHash: graphsHash(graphs), windowEvents: [] };
    const result = new Promise<ScriptSwapReport>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingReloads.delete(requestId);
        reject(new PreviewCrashedError('hot reload timed out; worker treated as crashed'));
        this.transport?.terminate();
        this.onTransportExit({ message: 'hot reload timeout' });
      }, this.opts.reloadTimeoutMs ?? 15000);
      this.pendingReloads.set(requestId, { resolve, reject, timer });
    });
    this.framesExpected++; // hotReloadResult carries a frame (crash: never arrives)
    this.transport.post(opts.crashAt
      ? { kind: 'hotReload', requestId, graphs: structuredClone(graphs), crashAt: opts.crashAt }
      : { kind: 'hotReload', requestId, graphs: structuredClone(graphs) });
    const report = await result;
    if (report.ok && this.lastGood) this.lastGood.graphs = structuredClone(graphs);
    return { ...report, planVersion: report.planVersion + this.planVersionOffset };
  }

  pause(): void {
    if (!this.transport) return;
    this.framesExpected++;
    this.transport.post({ kind: 'pause' });
    this.setState('paused');
  }

  resume(): void {
    if (!this.transport) return;
    this.framesExpected++;
    this.transport.post({ kind: 'resume' });
    this.setState('running');
  }

  /** Restart the preview from scratch (fresh sandbox, last-good scene+graphs). */
  async restartFresh(): Promise<void> {
    if (!this.lastGood) return;
    this.counters.restarts++;
    this.checkpoint = null;
    // Fresh run: a persisted commit record is consumed without replay
    // (its generation is already the last-good graphs; window events
    // belong to the discarded run).
    this.committedRecord = null;
    this.disposeTransport();
    const scene = structuredClone(this.lastGood.scene);
    scene.settings['graphs'] = structuredClone(this.lastGood.graphs);
    this.lastSentScene = structuredClone(scene);
    await this.spawnAndInit(scene, false);
  }

  /**
   * Recover after a crash: new Worker, last-good scene+graphs, checkpoint
   * restore. If a swap commit record was persisted before the crash
   * (M15-T50), last-good already carries the committed generation; the
   * record's window events replay exactly once (eventId dedup covers
   * both pre- and post-swap checkpoints), then the record is consumed
   * so a repeated recovery never re-commits the same swap.
   */
  async recover(): Promise<void> {
    if (!this.lastGood) return;
    this.counters.restarts++;
    this.disposeTransport();
    const scene = structuredClone(this.lastGood.scene);
    scene.settings['graphs'] = structuredClone(this.lastGood.graphs);
    this.lastSentScene = structuredClone(scene);
    await this.spawnAndInit(scene, true);
    const record = this.committedRecord;
    if (record) {
      this.committedRecord = null;
      for (const ev of record.pendingEvents) this.dispatchEvent(ev);
      if (record.pendingEvents.length > 0) {
        await this.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
        // Make the replay durable: without a fresh checkpoint, a second
        // crash would restore the pre-replay state and lose the effects.
        await this.requestCheckpoint();
      }
      this.emitStatus();
    }
  }

  /** Ask the host for a fresh checkpoint and await it. */
  async requestCheckpoint(): Promise<{ saveJson: string; stepCount: number; planVersion: number }> {
    if (!this.transport) throw new PreviewCrashedError('preview not running');
    const before = this.checkpoint;
    this.transport.post({ kind: 'checkpointRequest' });
    const deadline = Date.now() + (this.opts.readyTimeoutMs ?? 15000);
    while (Date.now() < deadline) {
      if (this.checkpoint && this.checkpoint !== before) return this.checkpoint;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new PreviewCrashedError('checkpoint request timed out');
  }

  /** Test/E2E hook: real crash injection. */
  injectCrash(mode: PreviewCrashMode): void {
    this.transport?.post({ kind: 'injectCrash', mode });
  }

  dispatchEvent(event: ScriptEvent): void {
    if (!this.transport) return;
    // Swap-window tracking (M15-T50): events dispatched while a hot
    // reload is in flight join the commit record's replay set.
    if (this.pendingSwap) this.pendingSwap.windowEvents.push(structuredClone(event));
    this.framesExpected++;
    this.transport.post({ kind: 'dispatchEvent', event });
  }

  /** Assert the editor asset hash has not drifted during preview. */
  assertAssetHash(scene: SceneData): boolean {
    return sceneAssetHash(scene) === this.assetHash;
  }

  get expectedAssetHash(): string { return this.assetHash; }

  stop(): void {
    try { this.transport?.post({ kind: 'stop' }); } catch { /* already dead */ }
    this.disposeTransport();
    this.setState('stopped');
  }

  private disposeTransport(): void {
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
    if (this.transport) {
      this.transport.terminate();
      this.counters.workersTerminated++;
      this.transport = null;
    }
    for (const [, p] of this.pendingReloads) clearTimeout(p.timer);
    this.pendingReloads.clear();
  }
}
