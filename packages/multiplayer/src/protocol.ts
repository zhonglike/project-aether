// M34 multiplayer wire protocol (v1).
//
// Authoritative model: clients submit INTENTS; the server validates and
// applies them (scene changes only as M0 commands through the authority
// adapter). Clients never write authoritative state directly.
//
// Every client message after `hello` carries a per-session sequence
// number and an idempotency key. The server enforces: session auth
// (connection-bound token), sequence order with a bounded reorder
// buffer, idempotent outcomes, anti-replay (old seq / reused key never
// re-applies), per-session rate limiting, and strict payload validation
// (malformed messages change zero state).
import type { SceneData, Vec3 } from '@aether/engine-core';
import type { Delta } from '@aether/engine-core';

export const MP_PROTOCOL_VERSION = 1;
export const MP_MAX_MESSAGE_BYTES = 64 * 1024;

export type MpRole = 'host' | 'player' | 'spectator';
export type IntentKind = 'move' | 'interact' | 'edit' | 'rpc';

export const MP_ERR = {
  MALFORMED: 'MP_MALFORMED',
  UNAUTHENTICATED: 'MP_UNAUTHENTICATED',
  BAD_TOKEN: 'MP_BAD_TOKEN',
  SEQ_GAP: 'MP_SEQ_GAP',
  SEQ_REPLAY: 'MP_SEQ_REPLAY',
  RATE_LIMITED: 'MP_RATE_LIMITED',
  PERMISSION_DENIED: 'MP_PERMISSION_DENIED',
  PERMISSION_REVOKED: 'MP_PERMISSION_REVOKED',
  VALIDATION: 'MP_VALIDATION',
  OUT_OF_RANGE: 'MP_OUT_OF_RANGE',
  NOT_FOUND: 'MP_NOT_FOUND',
  SESSION_FULL: 'MP_SESSION_FULL',
  VERSION: 'MP_VERSION',
  INTERNAL: 'MP_INTERNAL',
} as const;

// ---- client -> server -------------------------------------------------------

export interface HelloMessage {
  type: 'hello';
  v: number;
  name: string;
  /** Resume an existing session (server-issued, hashed at rest). */
  resumeToken?: string;
  /** Requested role; server may downgrade (spectator always honored). */
  role?: MpRole;
  /**
   * True when this connection starts a fresh client sequence space
   * (new client instance resuming a session). The server resets the
   * expected seq to 1; idempotency outcomes are retained.
   */
  freshSeq?: boolean;
}

export interface MovePayload { dirX: number; dirZ: number; sprint?: boolean; yaw?: number }
export interface InteractPayload { entityId: string }
export interface EditPayload { commandType: string; params: Record<string, unknown> }
export interface RpcPayload { name: string; args?: Record<string, unknown> }

export type IntentPayload = MovePayload | InteractPayload | EditPayload | RpcPayload;

export interface IntentMessage {
  type: 'intent';
  seq: number;
  idemKey: string;
  kind: IntentKind;
  payload: IntentPayload;
  /** Client clock at send time (G13 expiry check; server clock stays authoritative). */
  clientTimeMs?: number;
}

export interface PingMessage { type: 'ping'; t: number }
export interface ResyncMessage { type: 'resync'; haveRevision: number }
export interface LeaveMessage { type: 'leave' }

export type ClientMessage = HelloMessage | IntentMessage | PingMessage | ResyncMessage | LeaveMessage;

// ---- server -> client -------------------------------------------------------

export interface PlayerInfo {
  sessionId: string;
  playerId: string;
  name: string;
  role: MpRole;
  connected: boolean;
}

export interface AvatarState {
  playerId: string;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
}

export interface NpcState { entityId: string; pos: Vec3; yaw: number }

export interface QuestProgress {
  questId: string;
  title: string;
  progress: number;
  count: number;
  complete: boolean;
}

export interface SessionSnapshot {
  tick: number;
  avatars: AvatarState[];
  npcs: NpcState[];
  inventory: Record<string, number>;
  quests: QuestProgress[];
  win: boolean;
  players: PlayerInfo[];
}

export interface SessionEvent {
  kind: 'join' | 'leave' | 'interact' | 'pickup' | 'door' | 'questComplete' | 'win' | 'kick' | 'roleChanged';
  playerId?: string;
  entityId?: string;
  detail?: string;
}

export interface WelcomeMessage {
  type: 'welcome';
  v: number;
  sessionId: string;
  playerId: string;
  role: MpRole;
  /** Per-connection auth token (rotates on resume). */
  token: string;
  /** Long-lived resume token (present on first join; rotate on resume). */
  resumeToken: string;
  sceneId: string;
  revision: number;
  fencingEpoch: number;
  tickRate: number;
  resumed: boolean;
}

export interface SnapshotMessage {
  type: 'snapshot';
  revision: number;
  scene: SceneData;
  session: SessionSnapshot;
}

export interface FrameMessage {
  type: 'frame';
  tick: number;
  serverTimeMs: number;
  revision: number;
  /** Scene deltas since the client's known revision (empty when current). */
  sceneChanges: { revision: number; delta: Delta }[];
  /** True when deltas are unavailable: client must request a snapshot. */
  snapshotRequired?: boolean;
  /** Changed avatars only (full set on snapshot). */
  avatars: AvatarState[];
  npcs: NpcState[];
  inventory?: Record<string, number>;
  quests?: QuestProgress[];
  win?: boolean;
  players?: PlayerInfo[];
  events: SessionEvent[];
  /** Highest applied intent seq per player (move confirmation). */
  ackSeq: Record<string, number>;
}

export interface IntentResultMessage {
  type: 'intentResult';
  seq: number;
  idemKey: string;
  status: 'committed' | 'rejected' | 'duplicate';
  revision?: number;
  code?: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface PongMessage { type: 'pong'; t: number; serverTimeMs: number }
export interface ErrorMessage { type: 'error'; code: string; message: string }
export interface KickedMessage { type: 'kicked'; reason: string }

export type ServerMessage = WelcomeMessage | SnapshotMessage | FrameMessage | IntentResultMessage | PongMessage | ErrorMessage | KickedMessage;

// ---- validation ---------------------------------------------------------------

export type ParseResult<T> = { ok: true; msg: T } | { ok: false; code: string; message: string };

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}
function isFiniteNum(x: unknown): x is number { return typeof x === 'number' && Number.isFinite(x); }
function isBoundedString(x: unknown, max: number): x is string { return typeof x === 'string' && x.length > 0 && x.length <= max; }

export function parseClientMessage(raw: string): ParseResult<ClientMessage> {
  if (raw.length > MP_MAX_MESSAGE_BYTES) return { ok: false, code: MP_ERR.MALFORMED, message: 'message too large' };
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return { ok: false, code: MP_ERR.MALFORMED, message: 'invalid JSON' }; }
  if (!isRecord(v) || typeof v['type'] !== 'string') return { ok: false, code: MP_ERR.MALFORMED, message: 'message must be an object with a type' };
  switch (v['type']) {
    case 'hello': {
      if (v['v'] !== MP_PROTOCOL_VERSION) return { ok: false, code: MP_ERR.VERSION, message: `protocol version must be ${MP_PROTOCOL_VERSION}` };
      if (!isBoundedString(v['name'], 64)) return { ok: false, code: MP_ERR.MALFORMED, message: 'hello.name must be a 1..64 char string' };
      if (v['resumeToken'] !== undefined && !isBoundedString(v['resumeToken'], 256)) return { ok: false, code: MP_ERR.MALFORMED, message: 'hello.resumeToken invalid' };
      if (v['role'] !== undefined && !['host', 'player', 'spectator'].includes(v['role'] as string)) return { ok: false, code: MP_ERR.MALFORMED, message: 'hello.role invalid' };
      if (v['freshSeq'] !== undefined && typeof v['freshSeq'] !== 'boolean') return { ok: false, code: MP_ERR.MALFORMED, message: 'hello.freshSeq must be boolean' };
      return { ok: true, msg: v as unknown as HelloMessage };
    }
    case 'intent': {
      if (!Number.isInteger(v['seq']) || (v['seq'] as number) < 1) return { ok: false, code: MP_ERR.MALFORMED, message: 'intent.seq must be a positive integer' };
      if (!isBoundedString(v['idemKey'], 128)) return { ok: false, code: MP_ERR.MALFORMED, message: 'intent.idemKey must be a 1..128 char string' };
      if (v['clientTimeMs'] !== undefined && !isFiniteNum(v['clientTimeMs'])) return { ok: false, code: MP_ERR.MALFORMED, message: 'intent.clientTimeMs must be a finite number' };
      const kind = v['kind'];
      if (!['move', 'interact', 'edit', 'rpc'].includes(kind as string)) return { ok: false, code: MP_ERR.MALFORMED, message: 'intent.kind invalid' };
      const p = v['payload'];
      if (!isRecord(p)) return { ok: false, code: MP_ERR.MALFORMED, message: 'intent.payload must be an object' };
      const bad = validateIntentPayload(kind as IntentKind, p);
      if (bad) return { ok: false, code: MP_ERR.MALFORMED, message: bad };
      return { ok: true, msg: v as unknown as IntentMessage };
    }
    case 'ping':
      if (!isFiniteNum(v['t'])) return { ok: false, code: MP_ERR.MALFORMED, message: 'ping.t must be a number' };
      return { ok: true, msg: v as unknown as PingMessage };
    case 'resync':
      if (!Number.isInteger(v['haveRevision']) || (v['haveRevision'] as number) < 0) return { ok: false, code: MP_ERR.MALFORMED, message: 'resync.haveRevision must be a non-negative integer' };
      return { ok: true, msg: v as unknown as ResyncMessage };
    case 'leave':
      return { ok: true, msg: v as unknown as LeaveMessage };
    default:
      return { ok: false, code: MP_ERR.MALFORMED, message: `unknown message type ${String(v['type'])}` };
  }
}

function validateIntentPayload(kind: IntentKind, p: Record<string, unknown>): string | null {
  switch (kind) {
    case 'move': {
      if (!isFiniteNum(p['dirX']) || !isFiniteNum(p['dirZ'])) return 'move.dirX/dirZ must be finite numbers';
      if (Math.abs(p['dirX']) > 1.5 || Math.abs(p['dirZ']) > 1.5) return 'move direction out of range';
      if (p['sprint'] !== undefined && typeof p['sprint'] !== 'boolean') return 'move.sprint must be boolean';
      if (p['yaw'] !== undefined && !isFiniteNum(p['yaw'])) return 'move.yaw must be a finite number';
      return null;
    }
    case 'interact':
      if (!isBoundedString(p['entityId'], 128)) return 'interact.entityId must be a 1..128 char string';
      return null;
    case 'edit': {
      if (!isBoundedString(p['commandType'], 64)) return 'edit.commandType must be a 1..64 char string';
      if (!isRecord(p['params'])) return 'edit.params must be an object';
      if (JSON.stringify(p['params']).length > 16384) return 'edit.params too large';
      return null;
    }
    case 'rpc': {
      if (!isBoundedString(p['name'], 64)) return 'rpc.name must be a 1..64 char string';
      if (p['args'] !== undefined && !isRecord(p['args'])) return 'rpc.args must be an object';
      return null;
    }
  }
}

export function parseServerMessage(raw: string): ParseResult<ServerMessage> {
  if (raw.length > 4 * 1024 * 1024) return { ok: false, code: MP_ERR.MALFORMED, message: 'message too large' };
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return { ok: false, code: MP_ERR.MALFORMED, message: 'invalid JSON' }; }
  if (!isRecord(v) || typeof v['type'] !== 'string') return { ok: false, code: MP_ERR.MALFORMED, message: 'message must be an object with a type' };
  const known = ['welcome', 'snapshot', 'frame', 'intentResult', 'pong', 'error', 'kicked'];
  if (!known.includes(v['type'])) return { ok: false, code: MP_ERR.MALFORMED, message: `unknown server message ${String(v['type'])}` };
  return { ok: true, msg: v as unknown as ServerMessage };
}
