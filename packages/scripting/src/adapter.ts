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

export class CommandAdapter {
  private seenKeys = new Map<string, SinkResult>();
  private group: CommandIntent[] | null = null;

  constructor(
    private readonly sink: CommandSink,
    private readonly grants: ReadonlySet<string>,
  ) {}

  async execute(intent: CommandIntent): Promise<AdapterResult> {
    if (!this.grants.has(intent.capability)) {
      return { ok: false, code: 'PERMISSION_DENIED', message: `capability "${intent.capability}" not granted to ${intent.actor}` };
    }
    const prior = this.seenKeys.get(intent.idempotencyKey);
    if (prior) return { ...prior, deduped: true };
    if (this.group) {
      this.group.push(intent);
      return { ok: true, outputs: {} };
    }
    const result = await this.sink.execute(intent);
    if (result.ok) this.remember(intent.idempotencyKey, result);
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
    const fresh = intents.filter((i) => !this.seenKeys.has(i.idempotencyKey));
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
      for (const i of fresh) this.remember(i.idempotencyKey, { ok: true });
    }
    return result;
  }

  discardGroup(): void {
    this.group = null;
  }

  get inGroup(): boolean { return this.group !== null; }

  private remember(key: string, result: SinkResult): void {
    if (this.seenKeys.size >= MAX_SEEN_KEYS) {
      const first = this.seenKeys.keys().next().value;
      if (first !== undefined) this.seenKeys.delete(first);
    }
    this.seenKeys.set(key, result);
  }
}
