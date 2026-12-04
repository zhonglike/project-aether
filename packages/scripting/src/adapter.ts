// M14 M0 Command Adapter: the only path from a script graph to scene/game
// mutation. The executor produces CommandIntents; the adapter checks the
// graph's granted capabilities, dedupes by idempotency key, and forwards to
// a CommandSink (runtime sink in the player, M0 CommandExecutor sink in
// editor/tests). Graphs never receive SceneStore or executor write access.
//
// Transaction semantics: intents are individually atomic and idempotent.
// Inside a flow.atomic block the adapter buffers intents and commits them
// through sink.executeTransaction when available (true atomicity); sinks
// without it get sequential execution with stop-on-first-failure.
//
// Idempotency durability (M14-T42, review #9): intents whose effects are
// progress/economic facts (DURABLE_INTENT_TYPES) record their idempotency
// keys in a durable set that is NEVER evicted and is persisted with the
// save (snapshotDurableKeys/restoreDurableKeys). Transient intents use a
// bounded FIFO result cache (10000, insertion-order eviction); a transient
// key replayed after eviction executes again — that is the documented
// transient semantics, never applied to durable effects.

export interface CommandIntent {
  capability: string;
  type: string;
  params: Record<string, unknown>;
  idempotencyKey: string;
  actor: string;
}

export interface SinkResult {
  ok: boolean;
  code?: string;
  message?: string;
  outputs?: Record<string, unknown>;
  /** Intents actually applied (transaction commits). */
  applied?: number;
}

export interface CommandSink {
  execute(intent: CommandIntent): SinkResult | Promise<SinkResult>;
  /** Atomic multi-intent commit. Optional; see adapter fallback semantics. */
  executeTransaction?(intents: CommandIntent[]): SinkResult | Promise<SinkResult>;
}

export interface AdapterResult extends SinkResult {
  deduped?: boolean;
}

const MAX_SEEN_KEYS = 10000;

/**
 * Intent types whose committed effects are progress/economic facts. Their
 * idempotency keys are durable: never evicted, persisted with the save.
 * Everything else (UI, audio, animation, impulses, temporary component
 * fields) is transient and may replay after FIFO eviction.
 */
export const DURABLE_INTENT_TYPES: ReadonlySet<string> = new Set([
  'game.giveItem', 'game.completeQuest', 'game.setFlag', 'game.switchScene',
  'scene.setTransform', 'scene.setVisible', 'scene.setPersistentField',
  'npc.talk',
]);

export function isDurableIntentType(type: string): boolean {
  return DURABLE_INTENT_TYPES.has(type);
}

/**
 * Intent types with external (non-rollbackable) side effects. Forbidden
 * inside flow.atomic groups (compiler rejects; this is the runtime guard).
 */
export const EXTERNAL_INTENT_TYPES: ReadonlySet<string> = new Set([
  'audio.playSfx', 'net.sendLocal', 'ui.showMessage',
  'physics.applyImpulse', 'npc.talk', 'game.switchScene',
]);

export class CommandAdapter {
  private seenKeys = new Map<string, SinkResult>();
  private durableResults = new Map<string, SinkResult>();
  private group: CommandIntent[] | null = null;

  constructor(
    private readonly sink: CommandSink,
    private readonly grants: ReadonlySet<string>,
  ) {}

  async execute(intent: CommandIntent): Promise<AdapterResult> {
    if (!this.grants.has(intent.capability)) {
      return { ok: false, code: 'PERMISSION_DENIED', message: `capability "${intent.capability}" not granted to ${intent.actor}` };
    }
    const prior = this.seenKeys.get(intent.idempotencyKey) ?? this.durableResults.get(intent.idempotencyKey);
    if (prior) return { ...prior, deduped: true };
    if (this.group) {
      if (EXTERNAL_INTENT_TYPES.has(intent.type)) {
        return {
          ok: false, code: 'EXTERNAL_IN_ATOMIC',
          message: `intent ${intent.type} has an external side effect and cannot run inside an atomic block; place it after the "committed" output`,
        };
      }
      this.group.push(intent);
      return { ok: true, outputs: {} };
    }
    const result = await this.sink.execute(intent);
    if (result.ok) this.remember(intent.idempotencyKey, result, intent.type);
    return result;
  }

  beginGroup(): void {
    if (this.group) throw new Error('nested atomic groups are not supported');
    this.group = [];
  }

  async commitGroup(): Promise<AdapterResult> {
    if (!this.group) return { ok: false, code: 'NO_GROUP', message: 'commitGroup without beginGroup' };
    const intents = this.group;
    this.group = null;
    // Dedupe against previously committed keys before touching the sink.
    const fresh = intents.filter((i) => !this.seenKeys.has(i.idempotencyKey) && !this.durableResults.has(i.idempotencyKey));
    if (fresh.length === 0) return { ok: true, applied: 0, deduped: true };
    let result: SinkResult;
    if (this.sink.executeTransaction) {
      result = await this.sink.executeTransaction(fresh);
    } else {
      let applied = 0;
      result = { ok: true, applied: 0 };
      for (const intent of fresh) {
        const r = await this.sink.execute(intent);
        if (!r.ok) { result = { ...r, applied }; break; }
        applied++;
        result = { ok: true, applied };
      }
    }
    if (result.ok) {
      for (const i of fresh) this.remember(i.idempotencyKey, { ok: true }, i.type);
    }
    return result;
  }

  discardGroup(): void {
    this.group = null;
  }

  get inGroup(): boolean { return this.group !== null; }

  /** True when this key committed a durable effect (never evicted). */
  isDurableCommitted(key: string): boolean {
    return this.durableResults.has(key);
  }

  /** Durable idempotency keys for save persistence (M14-T42). */
  snapshotDurableKeys(): string[] {
    return [...this.durableResults.keys()];
  }

  /**
   * Restore durable keys from a save. Results are re-seeded as ok with no
   * outputs: durable replays are normally stopped at the executor's
   * durable-event layer before any intent is rebuilt.
   */
  restoreDurableKeys(keys: string[]): void {
    for (const k of keys) {
      if (!this.durableResults.has(k)) this.durableResults.set(k, { ok: true, outputs: {} });
    }
  }

  get durableKeyCount(): number { return this.durableResults.size; }
  get transientKeyCount(): number { return this.seenKeys.size; }

  private remember(key: string, result: SinkResult, intentType: string): void {
    if (isDurableIntentType(intentType)) {
      this.durableResults.set(key, result);
      return;
    }
    if (this.seenKeys.size >= MAX_SEEN_KEYS) {
      const first = this.seenKeys.keys().next().value;
      if (first !== undefined) this.seenKeys.delete(first);
    }
    this.seenKeys.set(key, result);
  }
}
