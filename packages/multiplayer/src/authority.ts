// M34 authority adapter: the ONLY path from multiplayer to scene state.
//
// The multiplayer package never touches the scene store, WAL, or command
// executor directly (architecture assertion in test/architecture.test.ts).
// The Core Host implements this adapter over its M0 executor, so every scene
// mutation is an M0 command: serialized, permission-checked, WAL-durable,
// fenced by the single-writer authority (ADR-010/013/014).
import type { Delta, SceneData } from '@aether/engine-core';

export interface AuthoritySubmitResult {
  status: 'committed' | 'rejected';
  revision?: number;
  code?: string;
  message?: string;
}

export interface AuthorityChanges {
  resyncRequired: boolean;
  revision: number;
  changes: { revision: number; delta: Delta }[];
  state?: SceneData;
}

export interface AuthorityAdapter {
  /**
   * Submit one M0 command as `actor` with a caller-chosen commandId
   * (derived from the intent idempotency key). The executor's durable
   * idempotency makes retries exactly-once, including across restarts.
   */
  submitCommand(actor: string, type: string, params: Record<string, unknown>, commandId: string): Promise<AuthoritySubmitResult>;
  getState(): SceneData;
  getRevision(): number;
  getChangesSince(revision: number): AuthorityChanges;
  grant(actor: string, capability: string): Promise<void>;
  revoke(actor: string, capability: string): Promise<void>;
  fencingEpoch(): number;
  stateHash(): string;
  sceneId(): string;
}

/** M0 actor id for a multiplayer player. */
export function mpActor(playerId: string): string { return `mp:${playerId}`; }

/** Capabilities granted per role (M0 layer; intent whitelist is the fine gate). */
export const ROLE_CAPABILITIES: Record<'host' | 'player' | 'spectator', string[]> = {
  host: ['scene.edit', 'mp.host'],
  player: ['scene.edit'],
  spectator: [],
};
