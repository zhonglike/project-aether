// M4 generation queue: bounded concurrency, per-task timeout, retry with
// backoff, cancellation, idempotency, and restart recovery.
//
// Recovery semantics (定版): tasks persisted as 'running' when the host
// stops are re-queued once on load (attempts preserved); if attempts are
// exhausted they fail with PROVIDER_FAILED/interrupted. Terminal states
// (succeeded/failed/cancelled) never change on recovery. A task whose
// generation finished but whose library import did not commit is simply
// re-run: import is content-hash idempotent, so no duplicate assets.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ERR, GenerationError, type GenerationTask } from './types.js';

export interface QueueOptions {
  concurrency?: number;
  taskTimeoutMs?: number;
  backoffBaseMs?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type TaskRunner = (task: GenerationTask, signal: AbortSignal) => Promise<void>;

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

export class GenerationQueue {
  private tasks = new Map<string, GenerationTask>();
  private byIdempotency = new Map<string, string>();
  private running = new Map<string, AbortController>();
  private runSeq = new Map<string, number>();
  private filePath: string;
  private concurrency: number;
  private taskTimeoutMs: number;
  private backoffBaseMs: number;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private pumping = false;

  constructor(dir: string, private runner: TaskRunner, opts: QueueOptions = {}) {
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, 'generation-tasks.json');
    this.concurrency = opts.concurrency ?? 2;
    this.taskTimeoutMs = opts.taskTimeoutMs ?? 120_000;
    this.backoffBaseMs = opts.backoffBaseMs ?? 250;
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.load();
    void this.pump();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as { tasks?: GenerationTask[] };
      for (const t of parsed.tasks ?? []) {
        if (t.status === 'running') {
          // Restart recovery: re-queue if attempts remain, else fail.
          if (t.attempts < t.maxAttempts) {
            t.status = 'queued';
            t.error = 'recovered after restart (was running)';
          } else {
            t.status = 'failed';
            t.errorCode = ERR.PROVIDER_FAILED;
            t.error = 'interrupted by restart; attempts exhausted';
            t.finishedAt = new Date(this.now()).toISOString();
          }
          t.updatedAt = new Date(this.now()).toISOString();
        }
        this.tasks.set(t.taskId, t);
        this.byIdempotency.set(t.idempotencyKey, t.taskId);
      }
    } catch { /* corrupt queue file: start empty rather than crash the host */ }
  }

  private save(): void {
    const tmp = `${this.filePath}.tmp`;
    const data = JSON.stringify({ version: 1, tasks: [...this.tasks.values()] }, null, 2);
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.filePath);
  }

  /** Enqueue, or return the existing task for a duplicate idempotency key. */
  enqueue(task: GenerationTask): { task: GenerationTask; duplicate: boolean } {
    const existingId = this.byIdempotency.get(task.idempotencyKey);
    if (existingId) {
      const existing = this.tasks.get(existingId);
      if (existing) return { task: existing, duplicate: true };
    }
    this.tasks.set(task.taskId, task);
    this.byIdempotency.set(task.idempotencyKey, task.taskId);
    this.save();
    void this.pump();
    return { task, duplicate: false };
  }

  get(taskId: string): GenerationTask | undefined { return this.tasks.get(taskId); }
  list(): GenerationTask[] {
    return [...this.tasks.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.taskId.localeCompare(b.taskId));
  }

  cancel(taskId: string): { ok: boolean; error?: string } {
    const t = this.tasks.get(taskId);
    if (!t) return { ok: false, error: `task ${taskId} not found` };
    if (TERMINAL.has(t.status)) return { ok: false, error: `task already ${t.status}` };
    const ctl = this.running.get(taskId);
    if (ctl) ctl.abort(new GenerationError(ERR.CANCELLED, 'cancelled by user'));
    t.status = 'cancelled';
    t.errorCode = ERR.CANCELLED;
    t.error = 'cancelled by user';
    t.finishedAt = new Date(this.now()).toISOString();
    t.updatedAt = t.finishedAt;
    this.save();
    return { ok: true };
  }

  retry(taskId: string): { ok: boolean; error?: string } {
    const t = this.tasks.get(taskId);
    if (!t) return { ok: false, error: `task ${taskId} not found` };
    if (t.status !== 'failed' && t.status !== 'cancelled') return { ok: false, error: `only failed/cancelled tasks can retry (status ${t.status})` };
    t.status = 'queued';
    t.attempts = 0;
    delete t.error; delete t.errorCode; delete t.finishedAt;
    t.updatedAt = new Date(this.now()).toISOString();
    this.save();
    void this.pump();
    return { ok: true };
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const next = this.list().find((t) => t.status === 'queued');
        if (!next || this.running.size >= this.concurrency) break;
        void this.runOne(next);
        // Yield so runOne registers in `running` before the next pick.
        await Promise.resolve();
      }
    } finally {
      this.pumping = false;
    }
  }

  private async runOne(task: GenerationTask): Promise<void> {
    const ctl = new AbortController();
    this.running.set(task.taskId, ctl);
    task.status = 'running';
    task.attempts += 1;
    const runAttempt = (this.runSeq.get(task.taskId) ?? 0) + 1;
    this.runSeq.set(task.taskId, runAttempt);
    task.startedAt = new Date(this.now()).toISOString();
    task.updatedAt = task.startedAt;
    this.save();
    const timer = setTimeout(() => ctl.abort(new GenerationError(ERR.PROVIDER_TIMEOUT, `generation timed out after ${this.taskTimeoutMs}ms`)), this.taskTimeoutMs);
    try {
      await this.runner(task, ctl.signal);
      if (this.runSeq.get(task.taskId) === runAttempt && task.status === 'running') {
        task.status = 'succeeded';
        task.finishedAt = new Date(this.now()).toISOString();
      }
    } catch (err) {
      if (this.runSeq.get(task.taskId) !== runAttempt) {
        // Superseded by a retry while this run was unwinding; the newer
        // run owns the task state now.
      } else if ((task.status as string) === 'cancelled') {
        // Cancel already recorded; runner rejection is expected.
      } else {
        const reasonCode = ctl.signal.reason instanceof GenerationError ? ctl.signal.reason.code : undefined;
        const code = reasonCode ?? (err instanceof GenerationError ? err.code : ERR.PROVIDER_FAILED);
        task.errorCode = code;
        task.error = err instanceof Error ? err.message : String(err);
        const retryable = task.errorCode === ERR.PROVIDER_TIMEOUT || task.errorCode === ERR.PROVIDER_FAILED;
        if (retryable && task.attempts < task.maxAttempts) {
          task.status = 'queued';
          task.updatedAt = new Date(this.now()).toISOString();
          this.save();
          await this.sleep(this.backoffBaseMs * task.attempts);
        } else {
          task.status = 'failed';
          task.finishedAt = new Date(this.now()).toISOString();
        }
      }
    } finally {
      clearTimeout(timer);
      if (this.running.get(task.taskId) === ctl) {
        this.running.delete(task.taskId);
        task.updatedAt = new Date(this.now()).toISOString();
        this.save();
      }
      void this.pump();
    }
  }

  /** Test helper: wait until no queued/running tasks remain. */
  async drain(timeoutMs = 30_000): Promise<void> {
    const t0 = Date.now();
    for (;;) {
      const active = this.list().some((t) => t.status === 'queued' || t.status === 'running');
      if (!active) return;
      if (Date.now() - t0 > timeoutMs) throw new Error('generation queue drain timeout');
      await this.sleep(10);
    }
  }
}
