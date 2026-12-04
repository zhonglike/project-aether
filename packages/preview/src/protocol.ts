// @aether/preview — M15 Live Preview & Hot Reload.
//
// Isolation model (real boundary, no try/catch pseudo-isolation):
// the preview GameRuntime runs ONLY inside a Worker (Web Worker in the
// editor, worker_threads in Node tests). The editor main thread holds a
// PreviewClient that exchanges versioned structured messages with the
// Worker-hosted PreviewHostCore. The host receives scene snapshots BY
// VALUE and has no channel back into Core Host authoritative state:
// preview mutations live in the Worker sandbox copy and preview saves go
// to a Worker-local MemorySaveStorage, never to formal save slots.

import type { SceneData } from '@aether/engine-core';
import type { ScriptSwapReport } from '@aether/runtime';
import type { GraphDiagnostic, ScriptEvent } from '@aether/scripting';

export const PREVIEW_PROTOCOL_VERSION = 2;

/** Serializable input frame (Sets become arrays on the wire). */
export interface PreviewInput {
  held: string[];
  pressed: string[];
  lookYaw: number;
  lookPitch: number;
}

export const EMPTY_PREVIEW_INPUT: PreviewInput = { held: [], pressed: [], lookYaw: 0, lookPitch: 0 };

export type PreviewCrashMode = 'startup' | 'execution' | 'preCommit' | 'postRecord' | 'postCommit';

/** Crash injection points inside a hot reload (M15-T50 adds postRecord). */
export type PreviewSwapCrashPoint = 'preCommit' | 'postRecord' | 'postCommit';

export type PreviewClientMessage =
  | { kind: 'init'; protocol: number; scene: SceneData }
  | { kind: 'step'; dt: number; input: PreviewInput }
  | { kind: 'scenePatch'; scene: SceneData; changedIds: string[]; removedIds: string[] }
  | { kind: 'hotReload'; requestId: number; graphs: Record<string, unknown>; crashAt?: PreviewSwapCrashPoint }
  /** Client confirms the swap commit record is persisted (M15-T50). */
  | { kind: 'commitRecordAck'; swapId: number; accepted: boolean }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'stepOnce'; input: PreviewInput }
  | { kind: 'restart' }
  | { kind: 'dispatchEvent'; event: ScriptEvent }
  | { kind: 'checkpointRequest' }
  | { kind: 'restoreCheckpoint'; saveJson: string }
  | { kind: 'injectCrash'; mode: PreviewCrashMode }
  | { kind: 'stop' };

export interface PreviewEntityFrame {
  id: string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
  visible: boolean;
}

export interface PreviewScriptReportSummary {
  graphId: string;
  eventId: string;
  eventType: string;
  status: string;
  errors: { code: string; message: string; nodeId?: string }[];
  effects: number;
  traceNodes: { nodeId: string; status: string }[];
}

export interface PreviewFrame {
  tick: number;
  planVersion: number;
  phase: string;
  /** M26/TD-020 incremental frames: when full=false, `entities` carries
   * only entities whose transform/visibility changed since the previous
   * frame and `removedEntityIds` lists deletions. The client merges
   * deltas into a complete entity set before handing frames to
   * consumers, so consumer-visible frames are always complete. */
  full: boolean;
  removedEntityIds: string[];
  player: { position: { x: number; y: number; z: number }; yaw: number; pitch: number; cameraMode: string } | null;
  camera: { position: { x: number; y: number; z: number }; rotationDeg: { x: number; y: number; z: number } } | null;
  entities: PreviewEntityFrame[];
  objective: string;
  inventory: Record<string, number>;
  flags: Record<string, boolean>;
  quests: Record<string, { status: string; progress: number }>;
  /** Runtime events since the previous frame (GameEvent union, wire form). */
  events: ({ type: string } & Record<string, unknown>)[];
  /** Script reports since the previous frame (error nodeIds included). */
  scriptReports: PreviewScriptReportSummary[];
  pendingSceneSwitch: string | null;
}

export type PreviewHostMessage =
  | {
      kind: 'ready';
      protocol: number;
      planVersion: number;
      planHashes: Record<string, string>;
      scriptDiagnostics: { graphId: string; diagnostics: GraphDiagnostic[] }[];
      frame: PreviewFrame;
    }
  | { kind: 'frame'; frame: PreviewFrame }
  | { kind: 'patchApplied'; applied: string[]; removed: string[]; fullReload: boolean; terrainPatched: boolean; frame: PreviewFrame }
  | { kind: 'hotReloadResult'; requestId: number; report: ScriptSwapReport; frame: PreviewFrame }
  /**
   * Swap commit record (M15-T50): sent after quiesce, BEFORE the atomic
   * replace. The client persists it and acks; only then does the host
   * execute the swap. After a crash, recovery judges the committed
   * generation by this record — never by whether the result ACK arrived.
   * pendingEvents are the swap-window events queued at quiesce time;
   * recovery replays them (eventId dedup keeps effects exactly-once).
   */
  | {
      kind: 'swapCommitRecord';
      swapId: number;
      requestId: number;
      generation: number;
      planHashes: Record<string, string>;
      graphsHash: string;
      pendingEvents: ScriptEvent[];
    }
  | { kind: 'checkpoint'; saveJson: string; stepCount: number; planVersion: number }
  | { kind: 'error'; code: string; message: string; nodeId?: string };

/** Deterministic scene asset hash (FNV-1a over canonical JSON). */
export function sceneAssetHash(scene: SceneData): string {
  return fnv1a(canonicalJson(scene));
}

/** Deterministic hash of a graph set (commit-record integrity check). */
export function graphsHash(graphs: Record<string, unknown>): string {
  return fnv1a(canonicalJson(graphs));
}

function fnv1a(json: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    h ^= json.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

/** Entity-level diff between two scene snapshots. */
export function diffScenes(prev: SceneData, next: SceneData): { changedIds: string[]; removedIds: string[] } {
  const changedIds: string[] = [];
  const removedIds: string[] = [];
  for (const [id, e] of Object.entries(next.entities)) {
    const old = prev.entities[id];
    if (!old || canonicalJson(old) !== canonicalJson(e)) changedIds.push(id);
  }
  for (const id of Object.keys(prev.entities)) {
    if (!next.entities[id]) removedIds.push(id);
  }
  return { changedIds, removedIds };
}
