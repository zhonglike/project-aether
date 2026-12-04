// M38 tool task service: idempotency, timeout/cancel, retry with backoff,
// crash recovery, duplicate-callback dedupe, staging, governance import.
//
// Task state is integrity-protected JSON. On restart, tasks left in
// 'running' are requeued while attempts remain, otherwise failed with
// RECOVERED_EXHAUSTED. Tool outputs land in per-attempt staging directories
// and only enter the library through governOutputs.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LibraryStore } from '@aether/asset-library';
import type { QualityWaiver } from '@aether/modeling';
import { governOutputs } from './governance.js';
import type { ToolRegistry } from './registry.js';
import type { RegisterScriptInput, ScriptExecutionLogEntry, ScriptRegistration, ScriptRegistry } from './scripts.js';
import {
  DEFAULT_LIMITS, capText, loadProtectedJson, redactLog, resolveInside, saveProtectedJson, sha256Hex, stableStringify,
} from './security.js';
import {
  TOOL_ERR, ToolError, evidenceClassFor, type SecurityLimits, type ToolTask, type ToolTaskInput,
  type ToolTransport, type TransportKind,
} from './types.js';

interface TasksPayload { version: 1; tasks: ToolTask[] }

export interface CreateTaskInput {
  toolId: string;
  operationId: string;
  params?: Record<string, string | number | boolean>;
  inputs?: ToolTaskInput[];
  idempotencyKey?: string;
  maxAttempts?: number;
}

export class ExternalToolService {
  private tasks = new Map<string, ToolTask>();
  private running = new Map<string, AbortController>();
  private pumping = false;
  private readonly file: string;
  private readonly limits: SecurityLimits;

  constructor(private opts: {
    dir: string;
    registry: ToolRegistry;
    transports: Record<TransportKind, ToolTransport>;
    library: LibraryStore;
    readAssetBytes: (assetId: string) => Uint8Array | undefined;
    limits?: Partial<SecurityLimits>;
    canApproveSuggestions?: (actor: string) => boolean;
    /** Script hash registry (review #15); required for {script:…} execution. */
    scripts?: ScriptRegistry;
    canAuthorizeScripts?: (actor: string) => boolean;
  }) {
    fs.mkdirSync(opts.dir, { recursive: true });
    this.file = path.join(opts.dir, 'tasks.json');
    this.limits = { ...DEFAULT_LIMITS, ...(opts.limits ?? {}) };
    const payload = loadProtectedJson<TasksPayload>(this.file);
    if (payload) for (const task of payload.tasks) this.tasks.set(task.taskId, task);
    this.recover();
  }

  private save(): void {
    saveProtectedJson(this.file, { version: 1, tasks: [...this.tasks.values()] } satisfies TasksPayload);
  }

  private touch(task: ToolTask): void {
    task.updatedAt = new Date().toISOString();
    this.save();
  }

  /** Restart recovery: interrupted running tasks requeue or fail explicitly. */
  recover(): void {
    let changed = false;
    for (const task of this.tasks.values()) {
      if (task.status !== 'running') continue;
      if (task.attempts < task.maxAttempts) {
        task.status = 'queued';
        task.nextAttemptAt = new Date().toISOString();
      } else {
        task.status = 'failed';
        task.errorCode = TOOL_ERR.RECOVERED_EXHAUSTED;
        task.error = 'task was interrupted by a restart with no attempts remaining';
        task.finishedAt = new Date().toISOString();
      }
      changed = true;
    }
    if (changed) this.save();
  }

  listTasks(): ToolTask[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getTask(taskId: string): ToolTask | undefined {
    return this.tasks.get(taskId);
  }

  createTask(input: CreateTaskInput): { task: ToolTask; duplicate: boolean } {
    const record = this.opts.registry.get(input.toolId);
    if (!record) throw new ToolError(TOOL_ERR.TOOL_NOT_FOUND, `tool ${input.toolId} is not registered`);
    if (!record.enabled) throw new ToolError(TOOL_ERR.TOOL_DISABLED, `tool ${input.toolId} is disabled`);
    const operation = record.definition.operations.find((o) => o.id === input.operationId);
    if (!operation) throw new ToolError(TOOL_ERR.OPERATION_UNSUPPORTED, `tool ${input.toolId} has no operation ${input.operationId}`);
    const params = input.params ?? {};
    const inputs = input.inputs ?? [];
    const requestHash = sha256Hex(new TextEncoder().encode(stableStringify({
      toolId: input.toolId, operationId: input.operationId, params, inputs,
    })));
    const idempotencyKey = input.idempotencyKey ?? randomUUID();
    for (const existing of this.tasks.values()) {
      if (existing.idempotencyKey !== idempotencyKey) continue;
      if (existing.requestHash !== requestHash) {
        throw new ToolError(TOOL_ERR.IDEMPOTENCY_CONFLICT, `idempotency key ${idempotencyKey} was used with a different request`);
      }
      return { task: existing, duplicate: true };
    }
    const now = new Date().toISOString();
    const task: ToolTask = {
      taskId: randomUUID(),
      idempotencyKey,
      requestHash,
      toolId: input.toolId,
      operationId: input.operationId,
      params,
      inputs,
      status: 'queued',
      attempts: 0,
      maxAttempts: Math.max(1, input.maxAttempts ?? 3),
      createdAt: now,
      updatedAt: now,
      outputs: [],
      stagedOutputs: [],
      suggestedCommands: [],
      callbackIds: [],
      evidenceClass: evidenceClassFor(record.definition),
    };
    this.tasks.set(task.taskId, task);
    this.save();
    void this.pump();
    return { task, duplicate: false };
  }

  cancel(taskId: string): { ok: boolean; task?: ToolTask } {
    const task = this.tasks.get(taskId);
    if (!task) return { ok: false };
    if (task.status === 'queued') {
      task.status = 'cancelled';
      task.finishedAt = new Date().toISOString();
      this.touch(task);
      return { ok: true, task };
    }
    if (task.status === 'running') {
      this.running.get(taskId)?.abort();
      return { ok: true, task };
    }
    return { ok: false, task };
  }

  retry(taskId: string): { ok: boolean; task?: ToolTask } {
    const task = this.tasks.get(taskId);
    if (!task || (task.status !== 'failed' && task.status !== 'cancelled')) return task ? { ok: false, task } : { ok: false };
    task.status = 'queued';
    task.attempts = 0;
    delete task.error;
    delete task.errorCode;
    delete task.finishedAt;
    task.nextAttemptAt = new Date().toISOString();
    this.touch(task);
    void this.pump();
    return { ok: true, task };
  }

  /** Duplicate-callback dedupe: a callback id is applied at most once. */
  handleCallback(taskId: string, callbackId: string): { applied: boolean; task?: ToolTask } {
    const task = this.tasks.get(taskId);
    if (!task) return { applied: false };
    if (task.callbackIds.includes(callbackId)) return { applied: false, task };
    task.callbackIds.push(callbackId);
    this.touch(task);
    return { applied: true, task };
  }

  // ---- Script hash registration (review #15) -------------------------------

  listScripts(): ScriptRegistration[] {
    return this.opts.scripts?.listScripts() ?? [];
  }

  listScriptLog(): ScriptExecutionLogEntry[] {
    return this.opts.scripts?.listLog() ?? [];
  }

  registerScript(input: RegisterScriptInput): ScriptRegistration {
    if (!this.opts.scripts) throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, 'script registry is not configured');
    return this.opts.scripts.registerCustom(input);
  }

  /**
   * Authorize one exact script version. Authorization is per-version and
   * never transfers to changed content; it sits behind the same permission
   * gate style as suggestion approval.
   */
  authorizeScript(scriptId: string, version: number, actor: string): ScriptRegistration {
    if (!this.opts.scripts) throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, 'script registry is not configured');
    if (!this.opts.canAuthorizeScripts?.(actor)) {
      throw new ToolError(TOOL_ERR.PERMISSION_REQUIRED, `actor ${actor} may not authorize scripts`);
    }
    return this.opts.scripts.authorize(scriptId, version, actor);
  }

  /**
   * Tool-suggested commands are never executed as raw shell. Approval only
   * records intent behind the permission gate; running anything still
   * requires a registered tool operation.
   */
  approveSuggestedCommand(taskId: string, index: number, actor: string): { ok: boolean; error?: string } {
    const task = this.tasks.get(taskId);
    if (!task) return { ok: false, error: 'task not found' };
    const suggestion = task.suggestedCommands[index];
    if (!suggestion) return { ok: false, error: 'suggestion not found' };
    if (!this.opts.canApproveSuggestions?.(actor)) {
      throw new ToolError(TOOL_ERR.PERMISSION_REQUIRED, `actor ${actor} may not approve tool-suggested commands`);
    }
    suggestion.approved = true;
    suggestion.approvedBy = actor;
    this.touch(task);
    return { ok: true, error: 'approved as intent only; suggested commands are never executed as raw shell — register a tool operation to run equivalent work' };
  }

  async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const now = Date.now();
        const next = [...this.tasks.values()]
          .filter((t) => t.status === 'queued' && (!t.nextAttemptAt || Date.parse(t.nextAttemptAt) <= now))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
        if (!next) {
          const future = [...this.tasks.values()]
            .filter((t) => t.status === 'queued' && t.nextAttemptAt)
            .sort((a, b) => (a.nextAttemptAt ?? '').localeCompare(b.nextAttemptAt ?? ''))[0];
          if (future?.nextAttemptAt) {
            const delay = Math.max(0, Date.parse(future.nextAttemptAt) - Date.now());
            const timer = setTimeout(() => void this.pump(), delay);
            timer.unref?.();
          }
          break;
        }
        await this.runTask(next);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async runTask(task: ToolTask): Promise<void> {
    const record = this.opts.registry.get(task.toolId);
    const controller = new AbortController();
    this.running.set(task.taskId, controller);
    task.status = 'running';
    task.attempts += 1;
    task.startedAt = new Date().toISOString();
    delete task.nextAttemptAt;
    this.touch(task);
    try {
      if (!record) throw new ToolError(TOOL_ERR.TOOL_NOT_FOUND, `tool ${task.toolId} is not registered`);
      if (!record.enabled) throw new ToolError(TOOL_ERR.TOOL_DISABLED, `tool ${task.toolId} is disabled`);
      if (record.status === 'unavailable') {
        throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, `tool ${task.toolId} is unavailable: ${record.probeDetail ?? 'probe failed'}`);
      }
      if (record.status === 'incompatible') {
        throw new ToolError(TOOL_ERR.TOOL_INCOMPATIBLE, `tool ${task.toolId} is incompatible: ${record.probeDetail ?? ''}`);
      }
      const operation = record.definition.operations.find((o) => o.id === task.operationId);
      if (!operation) throw new ToolError(TOOL_ERR.OPERATION_UNSUPPORTED, `operation ${task.operationId} not found`);
      const workDir = resolveInside(this.opts.dir, path.join('tasks', task.taskId, `attempt-${task.attempts}`));
      const inputDir = resolveInside(workDir, 'input');
      const outputDir = resolveInside(workDir, 'output');
      fs.mkdirSync(inputDir, { recursive: true });
      fs.mkdirSync(outputDir, { recursive: true });
      const inputFiles = task.inputs.map((input) => {
        if (!input.assetId) throw new ToolError(TOOL_ERR.INPUT_MISSING, `input ${input.name} has no assetId`);
        const bytes = this.opts.readAssetBytes(input.assetId);
        if (!bytes) throw new ToolError(TOOL_ERR.INPUT_MISSING, `input asset ${input.assetId} not found`);
        const target = resolveInside(inputDir, input.name);
        fs.writeFileSync(target, bytes);
        return { name: input.name, path: target, assetId: input.assetId, role: input.role };
      });
      const transport = this.opts.transports[record.definition.transport];
      const result = await transport.execute({
        task,
        definition: record.definition,
        operation,
        workDir,
        outputDir,
        requestHash: task.requestHash,
        inputFiles,
        signal: controller.signal,
        limits: this.limits,
      });
      if (controller.signal.aborted) throw new ToolError(TOOL_ERR.CANCELLED, 'tool task cancelled');
      task.stagedOutputs = result.outputs;
      task.log = capText(redactLog(result.log), this.limits.maxLogBytes);
      task.suggestedCommands = (result.suggestedCommands ?? []).map((text) => ({ text, approved: false }));
      const waivers = Array.isArray(task.params['waivers']) ? (task.params['waivers'] as unknown as QualityWaiver[]) : undefined;
      task.outputs = governOutputs(
        { library: this.opts.library },
        record,
        task,
        result.outputs,
        { normalizeOrigin: task.params['normalizeOrigin'] === true, ...(waivers ? { waivers } : {}) },
      );
      task.status = 'succeeded';
      task.finishedAt = new Date().toISOString();
      delete task.error;
      delete task.errorCode;
      this.touch(task);
    } catch (err) {
      const toolErr = err instanceof ToolError ? err : new ToolError(TOOL_ERR.TOOL_FAILED, (err as Error).message);
      if (toolErr.code === TOOL_ERR.CANCELLED || controller.signal.aborted) {
        task.status = 'cancelled';
        task.finishedAt = new Date().toISOString();
        this.touch(task);
      } else if (toolErr.retryable && task.attempts < task.maxAttempts) {
        task.status = 'queued';
        task.errorCode = toolErr.code;
        task.error = toolErr.message;
        const backoff = Math.min(30_000, this.limits.retryDelayMs * 2 ** (task.attempts - 1));
        task.nextAttemptAt = new Date(Date.now() + backoff).toISOString();
        this.touch(task);
      } else {
        task.status = 'failed';
        task.errorCode = toolErr.code;
        task.error = toolErr.message;
        task.finishedAt = new Date().toISOString();
        this.touch(task);
      }
    } finally {
      this.running.delete(task.taskId);
    }
  }
}
