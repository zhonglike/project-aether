// M14 Runtime Executor: controlled, deterministic execution of compiled
// plans. Guarantees (review #8 gate C/D/E):
// - execution budget: max node executions + optional time budget per dispatch
// - loops bounded by maxIterations (compile-clamped 1..10000)
// - event idempotency (M14-T42 two-tier): progress events (questComplete /
//   pickup, or durability:'durable') and any event that commits a durable
//   effect are recorded in a durable set that is NEVER evicted and persists
//   with the save; transient events use a bounded FIFO cache (10000,
//   insertion-order eviction) and may replay after eviction. Effect
//   intents carry idempotency keys the adapter dedupes (TD-015)
// - node errors halt the instance (never the host runtime) and are reported
//   with node id + stage; flow.atomic blocks roll back and continue
// - diagnostics: per-node trace + reproducible trace hash (same plan, same
//   event sequence, same host answers => same hash)
// - lifecycle: dispose() releases the instance; cancel() stops cooperatively

import { sha256Hex } from '@aether/engine-core';
import type { CompiledNode, ExecutionPlan } from './compiler.js';
import type { CommandAdapter, CommandIntent } from './adapter.js';

export interface ScriptEvent {
  eventId: string;
  type: string;
  payload?: Record<string, unknown>;
  /**
   * Idempotency durability (M14-T42). 'durable' events are never evicted
   * from the seen set and persist with the save. Default: questComplete /
   * pickup are durable; everything else transient (FIFO-bounded), unless
   * the dispatch commits a durable effect, which promotes the event.
   */
  durability?: 'durable' | 'transient';
}

/** Event types that are progress facts by themselves (M14-T42). */
export const DURABLE_EVENT_TYPES: ReadonlySet<string> = new Set(['questComplete', 'pickup']);

/** Serializable executor instance state (save/load + hot-reload migration). */
export interface ScriptInstanceState {
  vars: Record<string, unknown>;
  /** Transient seen-event FIFO cache (bounded, insertion order). */
  seenEvents: string[];
  /** Durable seen events: never evicted (M14-T42). */
  durableSeenEvents: string[];
  /** Adapter durable idempotency keys (M14-T42). */
  durableEffectKeys: string[];
  /** Per-node seeded-RNG state for deterministic continuation. */
  rngStates: Record<string, number>;
  halted: boolean;
}

export interface ScriptHost {
  /** Monotonic clock in ms (virtual clocks allowed for determinism). */
  now(): number;
  query(kind: string, params: Record<string, unknown>): unknown;
}

export interface TraceRecord {
  seq: number;
  nodeId: string;
  type: string;
  kind: string;
  inputs: string;
  outputs: string;
  status: 'ok' | 'error' | 'rolledBack';
}

export interface ExecutionError {
  nodeId: string;
  stage: 'execute' | 'effect' | 'budget' | 'validate-input';
  code: string;
  message: string;
}

export interface EffectRecord {
  nodeId: string;
  capability: string;
  type: string;
  idempotencyKey: string;
  deduped: boolean;
}

export type DispatchStatus =
  | 'completed' | 'no-entry' | 'duplicate' | 'halted' | 'disposed'
  | 'budget-exceeded' | 'timeout' | 'cancelled' | 'error';

export interface ExecutionReport {
  graphId: string;
  eventId: string;
  eventType: string;
  status: DispatchStatus;
  nodeExecutions: number;
  budgetUsed: number;
  budgetMax: number;
  errors: ExecutionError[];
  effects: EffectRecord[];
  logs: string[];
  trace: TraceRecord[];
  traceHash: string;
}

export interface ExecutorOptions {
  maxNodeExecutions?: number;
  maxTimeMs?: number;
  maxCallDepth?: number;
  instanceId?: string;
  /** Called once by dispose() after the disposed flag is set (resource accounting / tests). */
  onDispose?: () => void;
  /**
   * M27 external (plugin) nodes. When present, node types present in
   * `defs` but not implemented by the builtin switch are evaluated by
   * `handler` (which routes to the owning plugin process through the
   * capability gate). Outputs are type-validated against the def; effect
   * intents must carry the def's capability badge and still pass the M14
   * adapter (graph grants + idempotency) before any sink executes them.
   * Without this option, plugin node types fail as UNSUPPORTED_NODE.
   */
  externalNodes?: {
    defs: Map<string, import('./graph.js').NodeDef>;
    handler: (req: ExternalNodeRequest) => Promise<ExternalNodeResult>;
  };
}

export interface ExternalNodeRequest {
  graphId: string;
  nodeId: string;
  type: string;
  kind: 'pure' | 'effect' | 'flow';
  inputs: Record<string, unknown>;
  params: Record<string, unknown>;
  eventId: string;
}

export interface ExternalNodeResult {
  outputs: Record<string, unknown>;
  intents?: { capability: string; type: string; params: Record<string, unknown> }[];
}

class NodeError extends Error {
  constructor(readonly code: string, message: string, readonly stage: ExecutionError['stage'] = 'execute') {
    super(message);
  }
}

interface Frame {
  plan: ExecutionPlan;
  vars: Map<string, unknown>;
  outputs: Map<string, Record<string, unknown>>;
  memo: Map<string, unknown>;
  returnValue: unknown;
  returned: boolean;
}

interface DispatchCtx {
  event: ScriptEvent;
  report: ExecutionReport;
  executions: number;
  occurrence: Map<string, number>;
  startedAt: number;
  callDepth: number;
  pendingCustom: ScriptEvent[];
  aborted: DispatchStatus | null;
}

const MAX_SEEN_EVENTS = 10000;

function summarize(value: unknown): string {
  let s: string;
  try { s = JSON.stringify(value) ?? 'undefined'; } catch { s = String(value); }
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

function mulberry32Next(state: { a: number }): number {
  state.a = (state.a + 0x6d2b79f5) >>> 0;
  let t = state.a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export class ScriptExecutor {
  private vars = new Map<string, unknown>();
  /** Transient seen-event cache: FIFO-bounded at MAX_SEEN_EVENTS. */
  private seenEvents = new Set<string>();
  /** Durable seen events: never evicted, persisted with the save. */
  private durableSeenEvents = new Set<string>();
  private rngByNode = new Map<string, { a: number }>();
  private haltedFlag = false;
  private disposedFlag = false;
  private cancelFlag = false;
  private readonly maxNodeExecutions: number;
  private readonly maxTimeMs: number;
  private readonly maxCallDepth: number;
  private readonly instanceId: string;
  private readonly onDispose: (() => void) | undefined;
  private readonly externalNodes: ExecutorOptions['externalNodes'];
  private readonly nodeById = new Map<string, CompiledNode>();
  private readonly volatileByPlan = new Map<ExecutionPlan, Set<string>>();

  constructor(
    private readonly plan: ExecutionPlan,
    private readonly adapter: CommandAdapter,
    private readonly host: ScriptHost,
    opts: ExecutorOptions = {},
  ) {
    this.maxNodeExecutions = opts.maxNodeExecutions ?? 1000;
    this.maxTimeMs = opts.maxTimeMs ?? 50;
    this.maxCallDepth = opts.maxCallDepth ?? 8;
    this.instanceId = opts.instanceId ?? plan.graphId;
    this.onDispose = opts.onDispose;
    this.externalNodes = opts.externalNodes;
    for (const n of plan.nodes) this.nodeById.set(n.id, n);
    for (const v of plan.variables) this.vars.set(v.id, structuredClone(v.initial));
  }

  get halted(): boolean { return this.haltedFlag; }
  get disposed(): boolean { return this.disposedFlag; }
  get graphId(): string { return this.plan.graphId; }
  get planHash(): string { return this.plan.planHash; }
  get graphVersion(): number { return this.plan.graphVersion; }
  get executionPlan(): ExecutionPlan { return this.plan; }

  /** Pure nodes whose value can change mid-dispatch are not memoized. */
  private volatileOf(plan: ExecutionPlan): Set<string> {
    const cached = this.volatileByPlan.get(plan);
    if (cached) return cached;
    const byId = new Map(plan.nodes.map((n) => [n.id, n]));
    const volatileTypes = new Set(['var.get', 'math.random', 'scene.getPosition', 'game.getItemCount', 'game.getFlag', 'game.getQuestStatus', 'input.isPressed', 'physics.raycast']);
    let changed = true;
    const volatile = new Set<string>();
    while (changed) {
      changed = false;
      for (const n of plan.nodes) {
        if (n.kind !== 'pure' || volatile.has(n.id)) continue;
        // M27: external (plugin) pure nodes may observe state outside the
        // plan; never memoize them across reads within a dispatch.
        if (volatileTypes.has(n.type) || this.externalNodes?.defs.has(n.type)) { volatile.add(n.id); changed = true; continue; }
        for (const b of Object.values(n.inputs)) {
          if (b.kind === 'edge') {
            const src = byId.get(b.node);
            if (!src || src.kind !== 'pure' || volatile.has(src.id)) { volatile.add(n.id); changed = true; break; }
          }
        }
      }
    }
    this.volatileByPlan.set(plan, volatile);
    return volatile;
  }

  async dispatch(event: ScriptEvent): Promise<ExecutionReport> {
    const report: ExecutionReport = {
      graphId: this.plan.graphId, eventId: event.eventId, eventType: event.type,
      status: 'completed', nodeExecutions: 0, budgetUsed: 0, budgetMax: this.maxNodeExecutions,
      errors: [], effects: [], logs: [], trace: [], traceHash: '',
    };
    const finish = (status: DispatchStatus): ExecutionReport => {
      // M14-T42 promotion: an event that committed a durable effect becomes
      // durable itself, so its replay can never re-grant after transient
      // eviction. Rolled-back atomic effects never reach the adapter's
      // durable set, so they do not promote.
      if (status !== 'duplicate' && status !== 'no-entry' && status !== 'disposed' && status !== 'halted') {
        if (report.effects.some((e) => this.adapter.isDurableCommitted(e.idempotencyKey))) {
          this.durableSeenEvents.add(event.eventId);
          this.seenEvents.delete(event.eventId);
        }
      }
      report.status = status;
      report.budgetUsed = report.nodeExecutions;
      report.traceHash = sha256Hex(canonical(report.trace.map((t) => [t.nodeId, t.inputs, t.outputs, t.status])));
      return report;
    };
    if (this.disposedFlag) return finish('disposed');
    if (this.haltedFlag) return finish('halted');
    if (this.durableSeenEvents.has(event.eventId) || this.seenEvents.has(event.eventId)) return finish('duplicate');
    this.rememberEvent(event);
    this.cancelFlag = false;

    const entries = this.plan.entries.filter((e) => this.entryMatches(e, event));
    if (entries.length === 0) return finish('no-entry');

    const ctx: DispatchCtx = {
      event, report, executions: 0, occurrence: new Map(),
      startedAt: this.host.now(), callDepth: 0, pendingCustom: [], aborted: null,
    };
    const frame: Frame = { plan: this.plan, vars: this.vars, outputs: new Map(), memo: new Map(), returnValue: undefined, returned: false };
    // Seed event-node outputs from the payload.
    for (const entry of entries) {
      frame.outputs.set(entry.nodeId, { ...(event.payload ?? {}) });
    }
    try {
      for (const entry of entries) {
        this.trace(ctx, entry.nodeId, 'event', 'ok', summarize(event.payload ?? {}), '');
        await this.runChain(ctx, frame, this.nodeById.get(entry.nodeId)?.execOut['out'] ?? [], null);
        if (ctx.aborted) break;
      }
    } catch (e) {
      if (e instanceof AbortDispatch) return finish(ctx.aborted ?? 'cancelled');
      if (e instanceof NodeError) {
        ctx.report.errors.push({ nodeId: (e as NodeError & { nodeId?: string }).nodeId ?? '', stage: e.stage, code: e.code, message: e.message });
        this.haltedFlag = true;
        return finish('error');
      }
      throw e;
    }
    if (ctx.aborted) return finish(ctx.aborted);
    // Custom events emitted during this dispatch run after it (bounded).
    let depth = 0;
    while (ctx.pendingCustom.length > 0 && depth < 8) {
      const next = ctx.pendingCustom.shift()!;
      depth++;
      const sub = await this.dispatch(next);
      report.effects.push(...sub.effects);
      report.logs.push(...sub.logs);
      report.errors.push(...sub.errors);
      report.nodeExecutions += sub.nodeExecutions;
      if (sub.status === 'error') return finish('error');
    }
    return finish('completed');
  }

  cancel(): void { this.cancelFlag = true; }

  dispose(): void {
    // Flag first: even if a cleanup hook throws, the instance stays fenced.
    this.disposedFlag = true;
    this.vars.clear();
    this.rngByNode.clear();
    this.onDispose?.();
  }

  /** Serializable instance state for save/load (vars + seen events + RNG). */
  snapshotState(): ScriptInstanceState {
    return {
      vars: Object.fromEntries(this.vars),
      seenEvents: [...this.seenEvents],
      durableSeenEvents: [...this.durableSeenEvents],
      durableEffectKeys: this.adapter.snapshotDurableKeys(),
      rngStates: Object.fromEntries([...this.rngByNode].map(([k, v]) => [k, v.a])),
      halted: this.haltedFlag,
    };
  }

  restoreState(state: {
    vars: Record<string, unknown>; seenEvents: string[]; halted?: boolean;
    durableSeenEvents?: string[]; durableEffectKeys?: string[]; rngStates?: Record<string, number>;
  }): void {
    for (const v of this.plan.variables) {
      if (v.id in state.vars) this.vars.set(v.id, structuredClone(state.vars[v.id]));
    }
    this.seenEvents = new Set(state.seenEvents.slice(-MAX_SEEN_EVENTS));
    // Legacy saves (pre-T42) stored one bounded set; treat it as durable so
    // no previously-seen progress event can re-grant after migration.
    this.durableSeenEvents = new Set(state.durableSeenEvents ?? state.seenEvents);
    this.adapter.restoreDurableKeys(state.durableEffectKeys ?? []);
    this.rngByNode = new Map(Object.entries(state.rngStates ?? {}).map(([k, a]) => [k, { a: a >>> 0 }]));
    this.haltedFlag = state.halted === true;
  }

  /** Fence: this instance must never execute again (hot-reload swap). */
  fence(): void {
    this.disposedFlag = true;
    this.cancelFlag = true;
  }

  get durableSeenCount(): number { return this.durableSeenEvents.size; }
  get transientSeenCount(): number { return this.seenEvents.size; }

  private rememberEvent(event: ScriptEvent): void {
    const durable = event.durability === 'durable'
      || (event.durability !== 'transient' && DURABLE_EVENT_TYPES.has(event.type));
    if (durable) {
      this.durableSeenEvents.add(event.eventId);
      return;
    }
    // Transient FIFO: insertion-order eviction at MAX_SEEN_EVENTS.
    if (this.seenEvents.size >= MAX_SEEN_EVENTS) {
      const first = this.seenEvents.values().next().value;
      if (first !== undefined) this.seenEvents.delete(first);
    }
    this.seenEvents.add(event.eventId);
  }

  private entryMatches(entry: ExecutionPlan['entries'][number], event: ScriptEvent): boolean {
    if (entry.eventType !== event.type) return false;
    const p = event.payload ?? {};
    for (const [k, v] of Object.entries(entry.filter)) {
      if (String(p[k] ?? '') !== v) return false;
    }
    return true;
  }

  private trace(ctx: DispatchCtx, nodeId: string, kind: string, status: TraceRecord['status'], inputs: string, outputs: string): void {
    const node = this.nodeById.get(nodeId);
    ctx.report.trace.push({ seq: ctx.report.trace.length, nodeId, type: node?.type ?? kind, kind, inputs, outputs, status });
  }

  private countExecution(ctx: DispatchCtx, nodeId: string): void {
    ctx.executions++;
    ctx.report.nodeExecutions = ctx.executions;
    if (ctx.executions > this.maxNodeExecutions) {
      ctx.report.errors.push({ nodeId, stage: 'budget', code: 'BUDGET_EXCEEDED', message: `node execution budget ${this.maxNodeExecutions} exceeded` });
      ctx.aborted = 'budget-exceeded';
      throw new AbortDispatch();
    }
    if (this.cancelFlag) { ctx.aborted = 'cancelled'; throw new AbortDispatch(); }
    if (this.host.now() - ctx.startedAt > this.maxTimeMs) {
      ctx.report.errors.push({ nodeId, stage: 'budget', code: 'TIMEOUT', message: `time budget ${this.maxTimeMs}ms exceeded` });
      ctx.aborted = 'timeout';
      throw new AbortDispatch();
    }
  }

  private async runChain(ctx: DispatchCtx, frame: Frame, startIds: string[], stopAtNodeId: string | null): Promise<void> {
    const stack = [...startIds].reverse();
    while (stack.length > 0) {
      if (frame.returned) return;
      const id = stack.pop()!;
      if (id === stopAtNodeId) return;
      const node = frame.plan.nodes.find((n) => n.id === id);
      if (!node) continue;
      const next = await this.executeNode(ctx, frame, node);
      for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]!);
    }
  }

  private async executeNode(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    this.countExecution(ctx, node.id);
    try {
      const next = await this.executeNodeInner(ctx, frame, node);
      return next;
    } catch (e) {
      if (e instanceof AbortDispatch) throw e;
      if (e instanceof NodeError) {
        (e as NodeError & { nodeId?: string }).nodeId = node.id;
        this.trace(ctx, node.id, node.kind, 'error', '', e.message);
      }
      throw e;
    }
  }

  private async executeNodeInner(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    const out = (port: string): string[] => node.execOut[port] ?? [];
    switch (node.type) {
      case 'flow.branch': {
        const cond = await this.evalInput(ctx, frame, node, 'condition');
        this.trace(ctx, node.id, node.kind, 'ok', summarize({ condition: cond }), '');
        return out(cond === true ? 'true' : 'false');
      }
      case 'flow.sequence': {
        this.trace(ctx, node.id, node.kind, 'ok', '', '');
        return [...out('then0'), ...out('then1'), ...out('then2')];
      }
      case 'flow.forLoop': return this.execForLoop(ctx, frame, node);
      case 'flow.whileLoop': return this.execWhileLoop(ctx, frame, node);
      case 'flow.atomic': return this.execAtomic(ctx, frame, node);
      case 'flow.emitCustom': {
        const payload = await this.evalInput(ctx, frame, node, 'payload');
        const name = String(node.params['name'] ?? 'event');
        ctx.pendingCustom.push({ eventId: `${ctx.event.eventId}:custom:${name}:${ctx.pendingCustom.length}`, type: 'custom', payload: { name, payload } });
        this.trace(ctx, node.id, node.kind, 'ok', summarize({ name, payload }), '');
        return out('out');
      }
      case 'func.call': return this.execCall(ctx, frame, node);
      case 'func.return': {
        frame.returnValue = await this.evalInput(ctx, frame, node, 'value');
        frame.returned = true;
        this.trace(ctx, node.id, node.kind, 'ok', summarize({ value: frame.returnValue }), '');
        return [];
      }
      case 'var.set': {
        const value = await this.evalInput(ctx, frame, node, 'value');
        this.setVar(frame, node, value);
        this.trace(ctx, node.id, node.kind, 'ok', summarize({ value }), '');
        return out('out');
      }
      case 'var.increment': {
        const by = await this.evalInput(ctx, frame, node, 'by');
        const vid = String(node.params['variableId']);
        const cur = frame.vars.get(vid);
        if (typeof cur !== 'number') throw new NodeError('TYPE_ERROR', `variable ${vid} is not a number`);
        const next = cur + (typeof by === 'number' ? by : 1);
        this.setVar(frame, node, next);
        frame.outputs.set(node.id, { value: next });
        this.trace(ctx, node.id, node.kind, 'ok', summarize({ by }), summarize({ value: next }));
        return out('out');
      }
      case 'debug.log': {
        const value = await this.evalInput(ctx, frame, node, 'value');
        const msg = `${String(node.params['message'] ?? '')} ${summarize(value)}`.trim();
        ctx.report.logs.push(msg);
        this.trace(ctx, node.id, node.kind, 'ok', summarize({ value }), '');
        return out('out');
      }
      case 'debug.assert': {
        const cond = await this.evalInput(ctx, frame, node, 'condition');
        if (cond !== true) throw new NodeError('ASSERT_FAILED', String(node.params['message'] ?? 'assertion failed'));
        this.trace(ctx, node.id, node.kind, 'ok', summarize({ condition: cond }), '');
        return out('out');
      }
      case 'debug.fail': {
        throw new NodeError('INJECTED_FAILURE', String(node.params['message'] ?? 'injected failure'));
      }
      default: {
        if (this.externalNodes?.defs.has(node.type)) return this.execExternal(ctx, frame, node);
        if (node.kind === 'effect') return this.execEffect(ctx, frame, node);
        // Pure nodes reached via exec (shouldn't happen): evaluate + continue.
        this.trace(ctx, node.id, node.kind, 'ok', '', '');
        return out('out');
      }
    }
  }

  private async execForLoop(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    const start = await this.numInput(ctx, frame, node, 'start', 0);
    const end = await this.numInput(ctx, frame, node, 'end', 0);
    const stepRaw = await this.numInput(ctx, frame, node, 'step', 1);
    const step = stepRaw === 0 ? 1 : stepRaw;
    const maxIter = Math.min(10000, Math.max(1, Math.floor(Number(node.params['maxIterations'] ?? 100))));
    let iterations = 0;
    for (let i = start; step > 0 ? i < end : i > end; i += step) {
      if (iterations >= maxIter) {
        throw new NodeError('LOOP_BUDGET', `for loop exceeded maxIterations ${maxIter}`, 'budget');
      }
      iterations++;
      this.countExecution(ctx, node.id);
      frame.outputs.set(node.id, { index: i });
      this.trace(ctx, node.id, node.kind, 'ok', summarize({ index: i }), '');
      await this.runChain(ctx, frame, node.execOut['body'] ?? [], node.id);
      if (frame.returned) return [];
    }
    frame.outputs.set(node.id, { index: end });
    return node.execOut['completed'] ?? [];
  }

  private async execWhileLoop(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    const maxIter = Math.min(10000, Math.max(1, Math.floor(Number(node.params['maxIterations'] ?? 100))));
    let iterations = 0;
    while ((await this.evalInput(ctx, frame, node, 'condition')) === true) {
      if (iterations >= maxIter) {
        throw new NodeError('LOOP_BUDGET', `while loop exceeded maxIterations ${maxIter}`, 'budget');
      }
      iterations++;
      this.countExecution(ctx, node.id);
      frame.outputs.set(node.id, { iterations });
      this.trace(ctx, node.id, node.kind, 'ok', summarize({ iterations }), '');
      await this.runChain(ctx, frame, node.execOut['body'] ?? [], node.id);
      if (frame.returned) return [];
    }
    frame.outputs.set(node.id, { iterations });
    return node.execOut['completed'] ?? [];
  }

  private async execAtomic(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    try {
      this.adapter.beginGroup();
    } catch {
      throw new NodeError('NESTED_ATOMIC', 'nested atomic blocks are not supported');
    }
    // Custom events queued inside the body are part of the transaction:
    // rollback truncates them so they never dispatch.
    const pendingBefore = ctx.pendingCustom.length;
    const rollbackPending = (): void => { ctx.pendingCustom.length = pendingBefore; };
    try {
      await this.runChain(ctx, frame, node.execOut['body'] ?? [], node.id);
    } catch (e) {
      this.adapter.discardGroup();
      rollbackPending();
      if (e instanceof AbortDispatch) throw e;
      if (e instanceof NodeError) {
        ctx.report.errors.push({ nodeId: (e as NodeError & { nodeId?: string }).nodeId ?? node.id, stage: e.stage, code: e.code, message: `${e.message} (atomic block rolled back)` });
        this.trace(ctx, node.id, node.kind, 'rolledBack', '', summarize({ code: e.code }));
        return node.execOut['rolledBack'] ?? [];
      }
      throw e;
    }
    const commit = await this.adapter.commitGroup();
    if (!commit.ok) {
      rollbackPending();
      ctx.report.errors.push({ nodeId: node.id, stage: 'effect', code: commit.code ?? 'COMMIT_FAILED', message: commit.message ?? 'atomic commit failed' });
      this.trace(ctx, node.id, node.kind, 'rolledBack', '', summarize({ code: commit.code ?? 'COMMIT_FAILED' }));
      return node.execOut['rolledBack'] ?? [];
    }
    this.trace(ctx, node.id, node.kind, 'ok', '', summarize({ applied: commit.applied ?? 0 }));
    return node.execOut['committed'] ?? [];
  }

  private async execCall(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    const targetId = String(node.params['graphId'] ?? '');
    const subPlan = frame.plan.functions[targetId];
    if (!subPlan) throw new NodeError('UNKNOWN_FUNCTION_GRAPH', `function graph ${targetId} not in plan`);
    if (ctx.callDepth >= this.maxCallDepth) throw new NodeError('CALL_DEPTH', `function call depth ${this.maxCallDepth} exceeded`, 'budget');
    const arg0 = await this.evalInput(ctx, frame, node, 'arg0');
    const arg1 = await this.evalInput(ctx, frame, node, 'arg1');
    const subFrame: Frame = {
      plan: subPlan,
      vars: new Map(subPlan.variables.map((v) => [v.id, structuredClone(v.initial)])),
      outputs: new Map(), memo: new Map(), returnValue: undefined, returned: false,
    };
    const entry = subPlan.entries.find((e) => e.eventType === 'funcEntry');
    if (!entry) throw new NodeError('FUNCTION_NO_ENTRY', `function graph ${targetId} has no entry`);
    subFrame.outputs.set(entry.nodeId, { arg0, arg1 });
    ctx.callDepth++;
    try {
      const entryNode = subPlan.nodes.find((n) => n.id === entry.nodeId);
      await this.runChain(ctx, subFrame, entryNode?.execOut['out'] ?? [], null);
    } finally {
      ctx.callDepth--;
    }
    frame.outputs.set(node.id, { result: subFrame.returnValue });
    this.trace(ctx, node.id, node.kind, 'ok', summarize({ arg0, arg1 }), summarize({ result: subFrame.returnValue }));
    return node.execOut['out'] ?? [];
  }

  private async execEffect(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    const intent = await this.buildIntent(ctx, frame, node);
    const result = await this.adapter.execute(intent);
    ctx.report.effects.push({
      nodeId: node.id, capability: intent.capability, type: intent.type,
      idempotencyKey: intent.idempotencyKey, deduped: result.deduped === true,
    });
    if (!result.ok) {
      throw new NodeError(result.code ?? 'EFFECT_FAILED', result.message ?? `effect ${intent.type} failed`, 'effect');
    }
    frame.outputs.set(node.id, result.outputs ?? {});
    this.trace(ctx, node.id, node.kind, 'ok', summarize(intent.params), summarize(result.outputs ?? {}));
    return node.execOut['out'] ?? [];
  }

  /**
   * M27 external (plugin) node execution. Inputs are evaluated through
   * the normal data path; the handler (capability-gated plugin process)
   * returns outputs + optional effect intents. Outputs are validated
   * against the registered def; intents must carry the def's capability
   * badge and pass the M14 adapter before any sink sees them.
   */
  private async callExternal(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<ExternalNodeResult> {
    const ext = this.externalNodes!;
    const def = ext.defs.get(node.type)!;
    const inputs: Record<string, unknown> = {};
    for (const port of def.inputs) {
      if (port.type === 'exec') continue;
      inputs[port.name] = await this.evalInput(ctx, frame, node, port.name);
    }
    let result: ExternalNodeResult;
    try {
      result = await ext.handler({
        graphId: this.plan.graphId, nodeId: node.id, type: node.type,
        kind: def.kind as ExternalNodeRequest['kind'],
        inputs, params: node.params, eventId: ctx.event.eventId,
      });
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'EXTERNAL_NODE_FAILED';
      throw new NodeError(code, `external node ${node.type} failed: ${e instanceof Error ? e.message : String(e)}`, 'execute');
    }
    if (typeof result !== 'object' || result === null || typeof result.outputs !== 'object' || result.outputs === null) {
      throw new NodeError('EXTERNAL_NODE_INVALID', `external node ${node.type} returned an invalid result`, 'validate-input');
    }
    for (const port of def.outputs) {
      if (port.type === 'exec') continue;
      const v = result.outputs[port.name];
      if (v !== undefined && !valueMatchesType(v, port.type)) {
        throw new NodeError('TYPE_ERROR', `external node ${node.type} output ${port.name} expects ${port.type}, got ${summarize(v)}`, 'validate-input');
      }
    }
    return result;
  }

  private async execExternal(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<string[]> {
    const def = this.externalNodes!.defs.get(node.type)!;
    const result = await this.callExternal(ctx, frame, node);
    const intents = result.intents ?? [];
    if (def.kind === 'pure' && intents.length > 0) {
      throw new NodeError('EXTERNAL_NODE_INVALID', `pure external node ${node.type} must not emit intents`, 'validate-input');
    }
    const occ = (ctx.occurrence.get(node.id) ?? 0) + 1;
    ctx.occurrence.set(node.id, occ);
    for (let i = 0; i < intents.length; i++) {
      const raw = intents[i]!;
      if (typeof raw.type !== 'string' || raw.type.length === 0 || typeof raw.params !== 'object' || raw.params === null) {
        throw new NodeError('EXTERNAL_NODE_INVALID', `external node ${node.type} emitted a malformed intent`, 'validate-input');
      }
      if (raw.capability !== def.capability) {
        throw new NodeError('EXTERNAL_NODE_INVALID', `external node ${node.type} intent capability ${raw.capability} does not match badge ${def.capability ?? 'none'}`, 'validate-input');
      }
      const intent: CommandIntent = {
        capability: raw.capability,
        type: raw.type,
        params: raw.params,
        idempotencyKey: `${this.instanceId}:${ctx.event.eventId}:${node.id}:${occ}:${i}`,
        actor: `script:${this.plan.graphId}`,
      };
      const sinkResult = await this.adapter.execute(intent);
      ctx.report.effects.push({
        nodeId: node.id, capability: intent.capability, type: intent.type,
        idempotencyKey: intent.idempotencyKey, deduped: sinkResult.deduped === true,
      });
      if (!sinkResult.ok) {
        throw new NodeError(sinkResult.code ?? 'EFFECT_FAILED', sinkResult.message ?? `effect ${intent.type} failed`, 'effect');
      }
    }
    frame.outputs.set(node.id, result.outputs);
    this.trace(ctx, node.id, node.kind, 'ok', '', summarize(result.outputs));
    return node.execOut['out'] ?? [];
  }

  private async buildIntent(ctx: DispatchCtx, frame: Frame, node: CompiledNode): Promise<CommandIntent> {
    const occ = (ctx.occurrence.get(node.id) ?? 0) + 1;
    ctx.occurrence.set(node.id, occ);
    const p = node.params;
    const inp = async (name: string): Promise<unknown> => this.evalInput(ctx, frame, node, name);
    const base = { idempotencyKey: `${this.instanceId}:${ctx.event.eventId}:${node.id}:${occ}`, actor: `script:${this.plan.graphId}` };
    switch (node.type) {
      case 'scene.setTransform': {
        const params: Record<string, unknown> = { entityId: p['entityId'] };
        for (const k of ['position', 'rotation', 'scale']) {
          const v = await inp(k);
          if (v !== undefined && v !== null) params[k] = v;
        }
        return { ...base, capability: 'scene.transform', type: 'scene.setTransform', params };
      }
      case 'scene.setVisible': return { ...base, capability: 'scene.visibility', type: 'scene.setVisible', params: { entityId: p['entityId'], visible: await inp('visible') === true } };
      case 'scene.setComponentField': return { ...base, capability: 'scene.component', type: 'scene.setComponentField', params: { entityId: p['entityId'], componentType: p['componentType'], field: p['field'], value: await inp('value') } };
      case 'scene.setPersistentField': return { ...base, capability: 'scene.persistent', type: 'scene.setPersistentField', params: { entityId: p['entityId'], componentType: p['componentType'], field: p['field'], value: await inp('value') } };
      case 'game.giveItem': return { ...base, capability: 'game.inventory', type: 'game.giveItem', params: { itemId: p['itemId'], count: await this.numInput(ctx, frame, node, 'count', 1) } };
      case 'game.setFlag': return { ...base, capability: 'game.flags', type: 'game.setFlag', params: { flag: p['flag'], value: await inp('value') === true } };
      case 'game.completeQuest': return { ...base, capability: 'game.quests', type: 'game.completeQuest', params: { questId: p['questId'] } };
      case 'game.switchScene': return { ...base, capability: 'game.sceneSwitch', type: 'game.switchScene', params: { sceneId: p['sceneId'] } };
      case 'physics.applyImpulse': return { ...base, capability: 'physics.apply', type: 'physics.applyImpulse', params: { entityId: p['entityId'], impulse: await inp('impulse') } };
      case 'anim.play': return { ...base, capability: 'anim.control', type: 'anim.play', params: { entityId: p['entityId'], clip: p['clip'] } };
      case 'anim.setSpeed': return { ...base, capability: 'anim.control', type: 'anim.setSpeed', params: { entityId: p['entityId'], speed: await this.numInput(ctx, frame, node, 'speed', 1) } };
      case 'npc.talk': return { ...base, capability: 'npc.control', type: 'npc.talk', params: { entityId: p['entityId'] } };
      case 'npc.setBehavior': return { ...base, capability: 'npc.control', type: 'npc.setBehavior', params: { entityId: p['entityId'], behavior: p['behavior'] } };
      case 'npc.moveTo': return { ...base, capability: 'npc.control', type: 'npc.moveTo', params: { entityId: p['entityId'], target: await inp('target') } };
      case 'ui.showMessage': {
        const text = await inp('text');
        return { ...base, capability: 'ui.message', type: 'ui.showMessage', params: { text: typeof text === 'string' && text.length > 0 ? text : String(p['text'] ?? ''), textKey: String(p['textKey'] ?? '') } };
      }
      case 'ui.setObjective': return { ...base, capability: 'ui.message', type: 'ui.setObjective', params: { text: await inp('text'), textKey: String(p['textKey'] ?? '') } };
      case 'audio.playSfx': return { ...base, capability: 'audio.play', type: 'audio.playSfx', params: { name: p['name'] } };
      case 'net.sendLocal': return { ...base, capability: 'net.local', type: 'net.sendLocal', params: { channel: p['channel'], payload: await inp('payload') } };
      default: throw new NodeError('UNSUPPORTED_NODE', `no effect implementation for ${node.type}`);
    }
  }

  private setVar(frame: Frame, node: CompiledNode, value: unknown): void {
    const vid = String(node.params['variableId']);
    const decl = frame.plan.variables.find((v) => v.id === vid);
    if (!decl) throw new NodeError('UNKNOWN_VARIABLE', `variable ${vid} not declared`, 'validate-input');
    if (!valueMatchesType(value, decl.type)) {
      throw new NodeError('TYPE_ERROR', `variable ${decl.name} expects ${decl.type}, got ${summarize(value)}`, 'validate-input');
    }
    frame.vars.set(vid, structuredClone(value));
  }

  private async numInput(ctx: DispatchCtx, frame: Frame, node: CompiledNode, port: string, fallback: number): Promise<number> {
    const v = await this.evalInput(ctx, frame, node, port);
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }

  private async evalInput(ctx: DispatchCtx, frame: Frame, node: CompiledNode, port: string): Promise<unknown> {
    const binding = node.inputs[port];
    if (!binding) return undefined;
    if (binding.kind === 'const') return binding.value;
    return this.evalData(ctx, frame, binding.node, binding.port);
  }

  private async evalData(ctx: DispatchCtx, frame: Frame, nodeId: string, port: string): Promise<unknown> {
    const node = frame.plan.nodes.find((n) => n.id === nodeId);
    if (!node) throw new NodeError('UNKNOWN_NODE', `data source node ${nodeId} missing`);
    if (node.kind === 'event') {
      const outs = frame.outputs.get(nodeId);
      return outs?.[port];
    }
    if (node.kind !== 'pure') {
      const outs = frame.outputs.get(nodeId);
      if (!outs || !(port in outs)) {
        throw new NodeError('DATA_NOT_READY', `output ${nodeId}.${port} read before node executed`, 'validate-input');
      }
      return outs[port];
    }
    const memoKey = `${nodeId}:${port}`;
    const volatile = this.volatileOf(frame.plan);
    if (!volatile.has(nodeId) && frame.memo.has(memoKey)) return frame.memo.get(memoKey);
    this.countExecution(ctx, nodeId);
    const value = await this.evalPure(ctx, frame, node, port);
    if (!volatile.has(nodeId)) frame.memo.set(memoKey, value);
    return value;
  }

  private async evalPure(ctx: DispatchCtx, frame: Frame, node: CompiledNode, port: string): Promise<unknown> {
    const inp = async (name: string): Promise<unknown> => this.evalInput(ctx, frame, node, name);
    const num = async (name: string): Promise<number> => {
      const v = await inp(name);
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new NodeError('TYPE_ERROR', `input ${name} of ${node.id} must be a number`, 'validate-input');
      return v;
    };
    let outputs: Record<string, unknown>;
    switch (node.type) {
      case 'var.get': {
        const vid = String(node.params['variableId']);
        if (!frame.vars.has(vid)) throw new NodeError('UNKNOWN_VARIABLE', `variable ${vid} not declared`, 'validate-input');
        outputs = { value: frame.vars.get(vid) };
        break;
      }
      case 'math.add': outputs = { value: await num('a') + await num('b') }; break;
      case 'math.subtract': outputs = { value: await num('a') - await num('b') }; break;
      case 'math.multiply': outputs = { value: await num('a') * await num('b') }; break;
      case 'math.divide': {
        const b = await num('b');
        if (b === 0) throw new NodeError('DIVIDE_BY_ZERO', 'division by zero', 'validate-input');
        outputs = { value: await num('a') / b };
        break;
      }
      case 'math.compare': {
        const a = await num('a'); const b = await num('b');
        const op = String(node.params['op'] ?? '==');
        outputs = { result: op === '<' ? a < b : op === '<=' ? a <= b : op === '==' ? a === b : op === '!=' ? a !== b : op === '>=' ? a >= b : a > b };
        break;
      }
      case 'math.clamp': outputs = { value: Math.min(await num('max'), Math.max(await num('min'), await num('value'))) }; break;
      case 'math.random': {
        let rng = this.rngByNode.get(node.id);
        if (!rng) {
          const seed = (Number(node.params['seed'] ?? 1) ^ parseInt(sha256Hex(node.id).slice(0, 8), 16)) >>> 0;
          rng = { a: seed };
          this.rngByNode.set(node.id, rng);
        }
        const min = await num('min'); const max = await num('max');
        outputs = { value: min + mulberry32Next(rng) * (max - min) };
        break;
      }
      case 'logic.and': outputs = { result: await inp('a') === true && await inp('b') === true }; break;
      case 'logic.or': outputs = { result: await inp('a') === true || await inp('b') === true }; break;
      case 'logic.not': outputs = { result: await inp('a') !== true }; break;
      case 'math.vec3': outputs = { value: { x: await num('x'), y: await num('y'), z: await num('z') } }; break;
      case 'math.distance': {
        const a = await inp('a') as { x: number; y: number; z: number };
        const b = await inp('b') as { x: number; y: number; z: number };
        outputs = { value: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) };
        break;
      }
      case 'math.constNumber': outputs = { value: Number(node.params['value'] ?? 0) }; break;
      case 'math.constBool': outputs = { value: node.params['value'] === true }; break;
      case 'math.constString': outputs = { value: String(node.params['value'] ?? '') }; break;
      case 'scene.getPosition': {
        const pos = this.host.query('scene.getPosition', { entityId: node.params['entityId'] });
        if (pos === null || pos === undefined) throw new NodeError('ENTITY_NOT_FOUND', `entity ${String(node.params['entityId'])} not found`, 'validate-input');
        outputs = { position: pos };
        break;
      }
      case 'game.getItemCount': outputs = { count: this.host.query('game.getItemCount', { itemId: node.params['itemId'] }) }; break;
      case 'game.getFlag': outputs = { value: this.host.query('game.getFlag', { flag: node.params['flag'] }) === true }; break;
      case 'game.getQuestStatus': {
        const q = this.host.query('game.getQuestStatus', { questId: node.params['questId'] }) as { status?: string; progress?: number } | null;
        outputs = { status: q?.status ?? 'unknown', progress: q?.progress ?? 0 };
        break;
      }
      case 'input.isPressed': outputs = { pressed: this.host.query('input.isPressed', { action: node.params['action'] }) === true }; break;
      case 'physics.raycast': {
        const r = this.host.query('physics.raycast', { origin: await inp('origin'), direction: await inp('direction'), maxDistance: await num('maxDistance') }) as { hit?: boolean; entity?: string; distance?: number } | null;
        outputs = { hit: r?.hit === true, entity: r?.entity ?? '', distance: r?.distance ?? 0 };
        break;
      }
      default: {
        if (this.externalNodes?.defs.has(node.type)) {
          const result = await this.callExternal(ctx, frame, node);
          if ((result.intents ?? []).length > 0) {
            throw new NodeError('EXTERNAL_NODE_INVALID', `pure external node ${node.type} must not emit intents`, 'validate-input');
          }
          outputs = result.outputs;
          break;
        }
        throw new NodeError('UNSUPPORTED_NODE', `no pure implementation for ${node.type}`);
      }
    }
    frame.outputs.set(node.id, outputs);
    this.trace(ctx, node.id, node.kind, 'ok', '', summarize(outputs));
    return outputs[port];
  }
}

class AbortDispatch extends Error {}

function valueMatchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'any': return true;
    case 'bool': return typeof value === 'boolean';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'string': return typeof value === 'string';
    case 'entity': return typeof value === 'string';
    case 'vec3': {
      const o = value as { x?: unknown; y?: unknown; z?: unknown } | null;
      return !!o && typeof o === 'object' && [o.x, o.y, o.z].every((c) => typeof c === 'number' && Number.isFinite(c));
    }
    default: return true;
  }
}
