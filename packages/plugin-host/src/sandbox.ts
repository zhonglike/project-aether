// M27 plugin sandbox: one child process per loaded plugin.
//
// Isolation choice (documented in M27_REPORT): child processes over
// worker_threads — separate heap and OS process, so a plugin crash, OOM
// or infinite loop can be SIGKILLed without touching the host or sibling
// plugins, and Node's permission model (`--permission`, fs-read limited
// to the plugin dir + bootstrap assets) applies per process. A module
// guard additionally blocks network/process/vm specifiers at import
// time. Plugin code never executes in the host thread.
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_ERR, PluginError, SDK_VERSION,
  type PluginNodeEvaluationRequest, type PluginNodeEvaluationResult,
} from '@aether/plugin-sdk';

export interface SandboxOptions {
  pluginId: string;
  pluginDir: string;
  entry: string;
  /** Per-call timeout for invoke/nodeEval/lifecycle. Default 5000ms. */
  callTimeoutMs?: number;
  /** Max concurrent host->plugin calls. Default 4. */
  maxConcurrentCalls?: number;
  onRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  onLog?: (level: string, message: string) => void;
  onExit?: (info: { code: number | null; signal: string | null; stderrTail: string }) => void;
}

const MAX_LINE_BYTES = 12 * 1024 * 1024;
const ASSETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');

interface PendingCall {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PluginProcess {
  readonly pluginId: string;
  private child: ChildProcess | null = null;
  private buffer = '';
  private seq = 0;
  private pending = new Map<number, PendingCall>();
  private lifecycleWaiters = new Map<string, PendingCall>();
  private readyWaiter: PendingCall | null = null;
  private stderrTail = '';
  private exited = false;
  exitInfo: { code: number | null; signal: string | null } | null = null;
  private inFlightCalls = 0;

  constructor(private opts: SandboxOptions) {
    this.pluginId = opts.pluginId;
  }

  get running(): boolean {
    return this.child !== null && !this.exited;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  async start(timeoutMs = 10000): Promise<void> {
    if (this.child) throw new PluginError(PLUGIN_ERR.INVALID_STATE, `plugin ${this.pluginId} process already started`);
    const bootstrap = path.join(ASSETS_DIR, 'bootstrap.mjs');
    const args = [
      '--permission',
      `--allow-fs-read=${this.opts.pluginDir}`,
      `--allow-fs-read=${ASSETS_DIR}`,
      // module.register() runs hooks on an internal worker thread. The
      // module guard still blocks node:worker_threads for plugin imports.
      '--allow-worker',
      '--max-old-space-size=128',
      bootstrap,
    ];
    const child = spawn(process.execPath, args, {
      cwd: this.opts.pluginDir,
      env: {
        AETHER_PLUGIN_ID: this.opts.pluginId,
        AETHER_PLUGIN_DIR: this.opts.pluginDir,
        AETHER_PLUGIN_ENTRY: this.opts.entry,
        AETHER_BOOTSTRAP_DIR: ASSETS_DIR,
        AETHER_SDK_VERSION: SDK_VERSION,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdin!.on('error', () => { /* EPIPE on dead plugin: exit handler owns recovery */ });
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => this.onStdout(chunk));
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-8192);
    });
    child.on('exit', (code, signal) => this.handleExit(code, signal));
    child.on('error', () => this.handleExit(null, null));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.kill();
        reject(new PluginError(PLUGIN_ERR.TIMEOUT, `plugin ${this.pluginId} did not become ready within ${timeoutMs}ms`, { stderr: this.stderrTail.slice(-1000) }));
      }, timeoutMs);
      this.readyWaiter = {
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: (e) => { clearTimeout(timer); reject(e); },
        timer,
      };
    });
  }

  private handleExit(code: number | null, signal: string | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitInfo = { code, signal };
    const err = new PluginError(PLUGIN_ERR.CRASHED, `plugin ${this.pluginId} process exited (code=${code} signal=${signal})`, { stderr: this.stderrTail.slice(-1000) });
    if (this.readyWaiter) {
      this.readyWaiter.reject(new PluginError(PLUGIN_ERR.CRASHED, `plugin ${this.pluginId} exited during load: ${this.stderrTail.slice(-500)}`));
      this.readyWaiter = null;
    }
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
    for (const p of this.lifecycleWaiters.values()) { clearTimeout(p.timer); p.reject(err); }
    this.lifecycleWaiters.clear();
    this.opts.onExit?.({ code, signal, stderrTail: this.stderrTail });
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE_BYTES) {
      // Runaway output: kill the process; host and siblings are unaffected.
      this.kill();
      return;
    }
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      void this.onMessage(msg);
    }
  }

  private async onMessage(msg: Record<string, unknown>): Promise<void> {
    const kind = msg['kind'];
    if (kind === 'ready') {
      if (msg['pluginId'] !== this.pluginId) {
        this.kill();
        this.readyWaiter?.reject(new PluginError(PLUGIN_ERR.IDENTITY_MISMATCH, `plugin process announced id ${String(msg['pluginId'])}, expected ${this.pluginId}`));
        this.readyWaiter = null;
        return;
      }
      this.readyWaiter?.resolve(undefined);
      this.readyWaiter = null;
      return;
    }
    if (kind === 'log') {
      this.opts.onLog?.(String(msg['level'] ?? 'info'), String(msg['message'] ?? '').slice(0, 2000));
      return;
    }
    if (kind === 'request') {
      const id = msg['id'] as number;
      const method = String(msg['method'] ?? '');
      const params = (msg['params'] ?? {}) as Record<string, unknown>;
      try {
        const result = await this.opts.onRequest(method, params);
        this.write({ kind: 'response', id, ok: true, result: result ?? null });
      } catch (e) {
        const code = e instanceof PluginError ? e.code : 'PLUGIN_ERROR';
        this.write({ kind: 'response', id, ok: false, error: { code, message: e instanceof Error ? e.message : String(e) } });
      }
      return;
    }
    if (kind === 'invokeResult') {
      const p = this.pending.get(msg['id'] as number);
      if (p) {
        this.pending.delete(msg['id'] as number);
        clearTimeout(p.timer);
        if (msg['ok']) p.resolve(msg['result']);
        else {
          const err = msg['error'] as { code?: string; message?: string } | undefined;
          p.reject(new PluginError((err?.code as never) ?? PLUGIN_ERR.CRASHED, err?.message ?? 'plugin call failed'));
        }
      }
      return;
    }
    if (kind === 'lifecycleAck') {
      const p = this.lifecycleWaiters.get(String(msg['event']));
      if (p) {
        this.lifecycleWaiters.delete(String(msg['event']));
        clearTimeout(p.timer);
        if (msg['ok']) p.resolve(undefined);
        else {
          const err = msg['error'] as { code?: string; message?: string } | undefined;
          p.reject(new PluginError((err?.code as never) ?? PLUGIN_ERR.CRASHED, err?.message ?? 'lifecycle failed'));
        }
      }
    }
  }

  private write(msg: Record<string, unknown>): void {
    if (!this.child?.stdin?.writable) return;
    const line = `${JSON.stringify(msg)}\n`;
    if (line.length > MAX_LINE_BYTES) return;
    this.child.stdin.write(line);
  }

  private async call(msg: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    if (!this.running) throw new PluginError(PLUGIN_ERR.CRASHED, `plugin ${this.pluginId} is not running`);
    const maxConcurrent = this.opts.maxConcurrentCalls ?? 4;
    if (this.inFlightCalls >= maxConcurrent) {
      throw new PluginError(PLUGIN_ERR.BUDGET_EXCEEDED, `plugin ${this.pluginId} exceeds ${maxConcurrent} concurrent calls`);
    }
    const id = ++this.seq;
    const timeout = timeoutMs ?? this.opts.callTimeoutMs ?? 5000;
    this.inFlightCalls++;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          // A blocked plugin (infinite loop) cannot answer; kill it so
          // the host and sibling plugins keep working.
          this.kill();
          reject(new PluginError(PLUGIN_ERR.TIMEOUT, `plugin ${this.pluginId} call timed out after ${timeout}ms; process killed`));
        }, timeout);
        this.pending.set(id, { resolve, reject, timer });
        this.write({ ...msg, id });
      });
    } finally {
      this.inFlightCalls--;
    }
  }

  async invokeCommand(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    return this.call({ kind: 'invoke', name, args }, timeoutMs);
  }

  async evaluateNode(request: PluginNodeEvaluationRequest, timeoutMs?: number): Promise<PluginNodeEvaluationResult> {
    const result = await this.call({ kind: 'nodeEval', request }, timeoutMs);
    if (typeof result !== 'object' || result === null) {
      throw new PluginError(PLUGIN_ERR.NODE_INVALID, `plugin ${this.pluginId} node ${request.type} returned a non-object result`);
    }
    const rec = result as Record<string, unknown>;
    const outputs = (typeof rec['outputs'] === 'object' && rec['outputs'] !== null ? rec['outputs'] : {}) as Record<string, unknown>;
    if (Array.isArray(rec['intents'])) {
      return { outputs, intents: rec['intents'] as NonNullable<PluginNodeEvaluationResult['intents']> };
    }
    return { outputs };
  }

  async lifecycle(event: 'activate' | 'deactivate' | 'shutdown', timeoutMs?: number): Promise<void> {
    if (!this.running) {
      if (event === 'shutdown') return;
      throw new PluginError(PLUGIN_ERR.CRASHED, `plugin ${this.pluginId} is not running`);
    }
    const timeout = timeoutMs ?? this.opts.callTimeoutMs ?? 5000;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.lifecycleWaiters.delete(event);
        this.kill();
        reject(new PluginError(PLUGIN_ERR.TIMEOUT, `plugin ${this.pluginId} ${event} timed out after ${timeout}ms; process killed`));
      }, timeout);
      this.lifecycleWaiters.set(event, { resolve: () => resolve(), reject, timer });
      this.write({ kind: 'lifecycle', event });
    });
  }

  kill(): void {
    if (this.child && !this.exited) {
      try { this.child.kill('SIGKILL'); } catch { /* already gone */ }
    }
  }

  async stop(graceMs = 2000): Promise<void> {
    if (!this.child || this.exited) return;
    try {
      await this.lifecycle('shutdown', graceMs);
    } catch {
      this.kill();
    }
    // Ensure the process is really gone before returning (bounded).
    const deadline = Date.now() + 3000;
    while (!this.exited && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!this.exited) this.kill();
  }
}
