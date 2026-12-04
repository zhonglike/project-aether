// PreviewHostCore: runs inside the preview Worker (browser) or
// worker_threads (Node). Owns the sandbox GameRuntime. Transport-agnostic:
// entries wire `send` + `onCrashRequest` to their environment.

import type { SceneData } from '@aether/engine-core';
import {
  GameRuntime, MemorySaveStorage,
  type ActionName, type InputFrame,
} from '@aether/runtime';
import {
  PREVIEW_PROTOCOL_VERSION, graphsHash,
  type PreviewClientMessage, type PreviewFrame, type PreviewHostMessage,
  type PreviewInput, type PreviewScriptReportSummary, type PreviewSwapCrashPoint,
} from './protocol.js';

export interface PreviewHostOptions {
  send: (msg: PreviewHostMessage) => void;
  /**
   * Real crash hook: browser entry throws + closes the worker, Node entry
   * calls process.exit. Never a simulated flag.
   */
  onCrashRequest: (mode: string) => void;
  /** Steps between automatic checkpoints (default 300). */
  checkpointEverySteps?: number;
}

const FIXED_DT = 1 / 60;
const PREVIEW_SLOT = 'preview';

export class PreviewHostCore {
  private rt = new GameRuntime();
  private storage = new MemorySaveStorage();
  private scene: SceneData | null = null;
  private graphs: Record<string, unknown> = {};
  private paused = false;
  private tick = 0;
  private stepsSinceCheckpoint = 0;
  private sentEvents = 0;
  private sentReports = 0;
  /** M26/TD-020: last-sent entity states for incremental frame diffing. */
  private lastFrameEntities = new Map<string, PreviewFrame['entities'][number]>();
  private forceFullFrame = true;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  /** Commit-record ack waiters, resolved OUTSIDE the serial queue (M15-T50). */
  private commitAckWaiters = new Map<number, { resolve: (accepted: boolean) => void; timer: ReturnType<typeof setTimeout> }>();
  private swapSeq = 0;
  /** Lifecycle counters for leak assertions (M15 unit 5). */
  readonly counters = { hotReloads: 0, patches: 0, checkpoints: 0, restarts: 0 };

  constructor(private opts: PreviewHostOptions) {}

  get runtime(): GameRuntime { return this.rt; }
  get planVersion(): number { return this.rt.currentScriptPlanVersion; }
  get scriptLifecycle(): { created: number; disposed: number; active: number } { return this.rt.scriptLifecycleCounts; }

  /** Serialize message handling (steps and swaps never interleave). */
  handle(msg: PreviewClientMessage): Promise<void> {
    // Commit-record acks bypass the queue: the hotReload handler awaiting
    // one sits inside the queue, so queueing the ack would deadlock.
    if (msg.kind === 'commitRecordAck') {
      const w = this.commitAckWaiters.get(msg.swapId);
      if (w) {
        this.commitAckWaiters.delete(msg.swapId);
        clearTimeout(w.timer);
        w.resolve(msg.accepted);
      }
      return Promise.resolve();
    }
    this.queue = this.queue.then(() => this.handleNow(msg)).catch((e) => {
      this.opts.send({ kind: 'error', code: 'HOST_ERROR', message: e instanceof Error ? e.message : String(e) });
    });
    return this.queue;
  }

  /** Wait for the client to persist a swap commit record (bounded). */
  private waitCommitAck(swapId: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.commitAckWaiters.delete(swapId);
        resolve(false); // no confirmation -> abort the swap, old set continues
      }, 10000);
      this.commitAckWaiters.set(swapId, { resolve, timer });
    });
  }

  private async handleNow(msg: PreviewClientMessage): Promise<void> {
    if (this.disposed) return;
    switch (msg.kind) {
      case 'init': return this.init(msg.scene);
      case 'step': return this.step(msg.dt, msg.input, false);
      case 'stepOnce': return this.step(FIXED_DT, msg.input, true);
      case 'scenePatch': return this.scenePatch(msg.scene, msg.changedIds, msg.removedIds);
      case 'hotReload': return this.hotReload(msg.requestId, msg.graphs, msg.crashAt);
      case 'pause': this.paused = true; this.rt.pause(); return this.sendFrame();
      case 'resume': this.paused = false; this.rt.resume(); return this.sendFrame();
      case 'restart': return this.restart();
      case 'dispatchEvent':
        this.rt.dispatchScriptEvent(msg.event);
        await this.rt.flushScripts();
        return this.sendFrame();
      case 'checkpointRequest': return this.sendCheckpoint();
      case 'restoreCheckpoint': return this.restoreCheckpoint(msg.saveJson);
      case 'injectCrash': return this.injectCrash(msg.mode);
      case 'stop':
        this.disposed = true;
        this.rt.dispose();
        return;
    }
  }

  private async init(scene: SceneData): Promise<void> {
    this.scene = structuredClone(scene);
    this.graphs = structuredClone((scene.settings['graphs'] ?? {}) as Record<string, unknown>);
    this.storage = new MemorySaveStorage();
    await this.rt.load(structuredClone(scene));
    await this.rt.flushScripts();
    this.tick = 0;
    this.sentEvents = 0;
    this.sentReports = 0;
    this.forceFullFrame = true;
    this.lastFrameEntities.clear();
    this.opts.send({
      kind: 'ready',
      protocol: PREVIEW_PROTOCOL_VERSION,
      planVersion: this.rt.currentScriptPlanVersion,
      planHashes: this.planHashes(),
      scriptDiagnostics: this.rt.scriptDiagnostics,
      frame: this.buildFrame(),
    });
    this.sendCheckpoint();
  }

  private planHashes(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const s of this.rt.scriptInstanceStates) out[s.graphId] = s.planHash;
    return out;
  }

  private async step(dt: number, input: PreviewInput, force: boolean): Promise<void> {
    if (this.paused && !force) return this.sendFrame();
    const wasPaused = this.rt.phase === 'paused';
    if (force && wasPaused) this.rt.resume();
    this.rt.step(dt, toInputFrame(input));
    await this.rt.flushScripts();
    if (force && wasPaused) this.rt.pause();
    this.tick++;
    this.stepsSinceCheckpoint++;
    this.sendFrame();
    if (this.stepsSinceCheckpoint >= (this.opts.checkpointEverySteps ?? 300)) this.sendCheckpoint();
  }

  private async scenePatch(scene: SceneData, changedIds: string[], removedIds: string[]): Promise<void> {
    this.counters.patches++;
    this.forceFullFrame = true;
    const patchScene = structuredClone(scene);
    patchScene.settings['graphs'] = structuredClone(this.graphs);
    const result = this.rt.patchScene(patchScene, changedIds, removedIds);
    if (result.fullReload) {
      // Terrain changed: state-preserving reload (checkpoint -> load -> restore).
      const save = this.rt.save(this.storage, PREVIEW_SLOT);
      const json = this.storage.read(PREVIEW_SLOT) ?? JSON.stringify(save);
      await this.rt.load(structuredClone(patchScene));
      this.storage.write(PREVIEW_SLOT, json);
      this.rt.loadSave(this.storage, PREVIEW_SLOT);
      await this.rt.flushScripts();
    }
    this.scene = patchScene;
    this.opts.send({ kind: 'patchApplied', applied: result.applied, removed: result.removed, fullReload: result.fullReload, terrainPatched: result.terrainPatched, frame: this.buildFrame() });
  }

  private async hotReload(requestId: number, graphs: Record<string, unknown>, crashAt?: PreviewSwapCrashPoint): Promise<void> {
    this.counters.hotReloads++;
    this.forceFullFrame = true;
    const prepared = this.rt.prepareScriptSwap(structuredClone(graphs));
    if (!prepared.ok) {
      // Prepare failed: old instances untouched (M15-T01).
      this.opts.send({
        kind: 'hotReloadResult', requestId,
        report: {
          ok: false, swapId: 0, planVersion: this.rt.currentScriptPlanVersion,
          diagnostics: prepared.diagnostics, rejected: prepared.rejected,
          migrations: prepared.migrations, disposedGraphIds: [], addedGraphIds: [],
          pendingEventsFlushed: 0, disposeErrors: [], planHashes: prepared.planHashes,
          linearizationPoint: 'instances-map-swap',
        },
        frame: this.buildFrame(),
      });
      return;
    }
    if (crashAt === 'preCommit') {
      // Real crash between prepare and commit record: no record exists,
      // so recovery correctly stays on the old generation.
      this.rt.discardPreparedSwap(prepared);
      this.opts.onCrashRequest('preCommit');
      return;
    }
    // M15-T50: quiesce, then persist the commit decision with the client
    // BEFORE the atomic replace. The record (generation + window events)
    // is the recovery authority; the result ACK is only a notification.
    const quiesced = await this.rt.quiesceScriptSwap(prepared);
    if (!quiesced) {
      this.rt.discardPreparedSwap(prepared);
      this.opts.send({
        kind: 'hotReloadResult', requestId,
        report: {
          ok: false, swapId: 0, planVersion: this.rt.currentScriptPlanVersion,
          diagnostics: [], rejected: [{ graphId: '', code: 'SWAP_IN_PROGRESS', message: 'a script swap is already in progress' }],
          migrations: prepared.migrations, disposedGraphIds: [], addedGraphIds: [],
          pendingEventsFlushed: 0, disposeErrors: [], planHashes: prepared.planHashes,
          linearizationPoint: 'instances-map-swap',
        },
        frame: this.buildFrame(),
      });
      return;
    }
    const swapId = ++this.swapSeq;
    const generation = this.rt.currentScriptPlanVersion + 1;
    // Register the ack waiter BEFORE sending: synchronous transports
    // (loopback) deliver the ack reentrantly inside send().
    const ackP = this.waitCommitAck(swapId);
    this.opts.send({
      kind: 'swapCommitRecord', swapId, requestId, generation,
      planHashes: prepared.planHashes, graphsHash: graphsHash(graphs),
      pendingEvents: quiesced.pendingEvents,
    });
    const accepted = await ackP;
    if (!accepted) {
      // Record not persisted (rejected or timed out): abort, old set runs on.
      await this.rt.abortScriptSwap(prepared);
      this.opts.send({
        kind: 'hotReloadResult', requestId,
        report: {
          ok: false, swapId, planVersion: this.rt.currentScriptPlanVersion,
          diagnostics: [], rejected: [{ graphId: '', code: 'COMMIT_RECORD_REJECTED', message: 'swap commit record was not persisted by the client; swap aborted, old instances continue' }],
          migrations: prepared.migrations, disposedGraphIds: [], addedGraphIds: [],
          pendingEventsFlushed: 0, disposeErrors: [], planHashes: prepared.planHashes,
          linearizationPoint: 'instances-map-swap',
        },
        frame: this.buildFrame(),
      });
      return;
    }
    if (crashAt === 'postRecord') {
      // Crash after the record is persisted but before the replace:
      // recovery must adopt the recorded generation.
      this.opts.onCrashRequest('postRecord');
      return;
    }
    const report = await this.rt.executeScriptSwap(prepared);
    if (crashAt === 'postCommit') {
      // Crash after the linearization point but before checkpoint/ACK:
      // the persisted record decides — recovery adopts this generation.
      this.opts.onCrashRequest('postCommit');
      return;
    }
    if (report.ok) this.graphs = structuredClone(graphs);
    // Checkpoint BEFORE the result: a crash between the two still leaves
    // the client a post-swap checkpoint whose dedup state covers the
    // window events the record will replay.
    if (report.ok) this.sendCheckpoint();
    this.opts.send({ kind: 'hotReloadResult', requestId, report, frame: this.buildFrame() });
  }

  private async restart(): Promise<void> {
    if (!this.scene) return;
    this.counters.restarts++;
    const scene = structuredClone(this.scene);
    scene.settings['graphs'] = structuredClone(this.graphs);
    this.storage = new MemorySaveStorage();
    await this.rt.load(scene);
    await this.rt.flushScripts();
    this.sentEvents = 0;
    this.sentReports = 0;
    this.forceFullFrame = true;
    this.lastFrameEntities.clear();
    this.opts.send({
      kind: 'ready',
      protocol: PREVIEW_PROTOCOL_VERSION,
      planVersion: this.rt.currentScriptPlanVersion,
      planHashes: this.planHashes(),
      scriptDiagnostics: this.rt.scriptDiagnostics,
      frame: this.buildFrame(),
    });
    this.sendCheckpoint();
  }

  private sendCheckpoint(): void {
    try {
      this.rt.save(this.storage, PREVIEW_SLOT);
    } catch {
      return; // no scene loaded yet
    }
    const json = this.storage.read(PREVIEW_SLOT);
    if (!json) return;
    this.stepsSinceCheckpoint = 0;
    this.counters.checkpoints++;
    this.opts.send({ kind: 'checkpoint', saveJson: json, stepCount: this.tick, planVersion: this.rt.currentScriptPlanVersion });
  }

  private async restoreCheckpoint(saveJson: string): Promise<void> {
    this.storage.write(PREVIEW_SLOT, saveJson);
    this.rt.loadSave(this.storage, PREVIEW_SLOT);
    await this.rt.flushScripts();
    this.sendFrame();
    this.sendCheckpoint();
  }

  private injectCrash(mode: string): void {
    if (mode === 'execution') {
      // Crash mid-execution: step once, then die before replying.
      this.rt.step(FIXED_DT, toInputFrame({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 }));
    }
    this.opts.onCrashRequest(mode);
  }

  private sendFrame(): void {
    this.opts.send({ kind: 'frame', frame: this.buildFrame() });
  }

  private buildFrame(): PreviewFrame {
    const rt = this.rt;
    const current: PreviewFrame['entities'] = [];
    if (rt.renderScene) {
      for (const e of Object.values(rt.renderScene.entities)) {
        const t = e.components['Transform'] ?? {};
        current.push({
          id: e.id,
          position: vec(t['position'], { x: 0, y: 0, z: 0 }),
          rotation: vec(t['rotation'], { x: 0, y: 0, z: 0 }),
          scale: vec(t['scale'], { x: 1, y: 1, z: 1 }),
          visible: e.visible !== false,
        });
      }
    }
    // M26/TD-020 incremental diff: exact value comparison (no drift —
    // a changed float always ships; unchanged entities cost 0 bytes).
    const full = this.forceFullFrame;
    let entities: PreviewFrame['entities'];
    let removedEntityIds: string[] = [];
    if (full) {
      entities = current;
    } else {
      entities = current.filter((e) => {
        const prev = this.lastFrameEntities.get(e.id);
        return !prev
          || prev.visible !== e.visible
          || prev.position.x !== e.position.x || prev.position.y !== e.position.y || prev.position.z !== e.position.z
          || prev.rotation.x !== e.rotation.x || prev.rotation.y !== e.rotation.y || prev.rotation.z !== e.rotation.z
          || prev.scale.x !== e.scale.x || prev.scale.y !== e.scale.y || prev.scale.z !== e.scale.z;
      });
      const currentIds = new Set(current.map((e) => e.id));
      removedEntityIds = [...this.lastFrameEntities.keys()].filter((id) => !currentIds.has(id));
    }
    this.lastFrameEntities = new Map(current.map((e) => [e.id, e]));
    this.forceFullFrame = false;
    const events = rt.events.slice(this.sentEvents).map((e) => ({ ...e } as { type: string } & Record<string, unknown>));
    this.sentEvents = rt.events.length;
    const reports = rt.scriptReports.slice(this.sentReports);
    this.sentReports = rt.scriptReports.length;
    const cam = rt.renderScene?.entities['__camera']?.components['Transform'];
    return {
      tick: this.tick,
      planVersion: rt.currentScriptPlanVersion,
      phase: rt.phase,
      full,
      removedEntityIds,
      player: rt.player
        ? { position: { ...rt.player.position }, yaw: rt.player.yaw, pitch: rt.player.pitch, cameraMode: rt.player.cameraMode }
        : null,
      camera: cam
        ? { position: vec(cam['position'], { x: 0, y: 0, z: 0 }), rotationDeg: vec(cam['rotation'], { x: 0, y: 0, z: 0 }) }
        : null,
      entities,
      objective: rt.objective,
      inventory: Object.fromEntries(rt.state.inventory),
      flags: Object.fromEntries(rt.state.flags),
      quests: Object.fromEntries([...rt.state.quests.values()].map((q) => [q.def.questId, { status: q.status, progress: q.progress }])),
      events,
      scriptReports: reports.map(summarizeReport),
      pendingSceneSwitch: rt.pendingSceneSwitch,
    };
  }
}

function vec(v: unknown, dflt: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    return {
      x: typeof o['x'] === 'number' ? o['x'] : dflt.x,
      y: typeof o['y'] === 'number' ? o['y'] : dflt.y,
      z: typeof o['z'] === 'number' ? o['z'] : dflt.z,
    };
  }
  return { ...dflt };
}

function toInputFrame(input: PreviewInput): InputFrame {
  return {
    held: new Set(input.held as ActionName[]),
    pressed: new Set(input.pressed as ActionName[]),
    lookYaw: input.lookYaw,
    lookPitch: input.lookPitch,
  };
}

function summarizeReport(r: { graphId: string; eventId: string; eventType: string; status: string; errors: { code: string; message: string; nodeId?: string }[]; effects: unknown[]; trace: { nodeId: string; status: string }[] }): PreviewScriptReportSummary {
  return {
    graphId: r.graphId,
    eventId: r.eventId,
    eventType: r.eventType,
    status: r.status,
    errors: r.errors.map((e) => (e.nodeId ? { code: e.code, message: e.message, nodeId: e.nodeId } : { code: e.code, message: e.message })),
    effects: r.effects.length,
    traceNodes: r.trace.map((t) => ({ nodeId: t.nodeId, status: t.status })),
  };
}
