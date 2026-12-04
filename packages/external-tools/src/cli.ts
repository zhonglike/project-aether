// M38 CLI transport: argv-array subprocess execution inside a sandbox.
//
// Security boundary: shell:false with an argv array (no shell interpolation,
// metacharacters in parameters stay inert), sandbox working directory,
// allowlisted environment, timeout with process-group kill, capped logs,
// outputs collected only from the sandbox output directory.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  buildToolEnv, capText, collectOutputs, extractSuggestedCommands, redactLog, resolveInside, sha256Hex,
} from './security.js';
import type { ScriptRegistry } from './scripts.js';
import {
  TOOL_ERR, ToolError, type ProbeResult, type SecurityLimits, type ToolDefinition,
  type ToolTransport, type TransportContext, type TransportResult,
} from './types.js';

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  spawnError?: string;
}

export function resolveExecutable(executable: string, pathEnv = process.env.PATH ?? ''): string | null {
  if (executable.includes('/') || executable.includes('\\')) {
    try {
      fs.accessSync(executable, fs.constants.X_OK);
      return executable;
    } catch { return null; }
  }
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, executable);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* keep searching */ }
  }
  return null;
}

export function runProcess(
  executable: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string>; timeoutMs: number; maxLogBytes: number; signal?: AbortSignal },
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: false,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const cap = opts.maxLogBytes * 4;
    const killGroup = () => {
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    };
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, opts.timeoutMs);
    const onAbort = () => { aborted = true; killGroup(); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => { if (stdout.length < cap) stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { if (stderr.length < cap) stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code: null, stdout, stderr, timedOut, aborted, spawnError: err.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, timedOut, aborted });
    });
  });
}

export function parseVersion(text: string, pattern?: string): string | undefined {
  if (pattern) {
    const m = text.match(new RegExp(pattern));
    if (m) return m[1] ?? m[0];
  }
  const m = text.match(/(\d+\.\d+(?:\.\d+)?)/);
  return m?.[1];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function versionStatus(def: ToolDefinition, version?: string): { ok: boolean; detail: string } {
  if (!version) return { ok: true, detail: 'version not reported by probe' };
  if (def.minVersion && compareVersions(version, def.minVersion) < 0) {
    return { ok: false, detail: `version ${version} below minimum ${def.minVersion}` };
  }
  if (def.maxVersion && compareVersions(version, def.maxVersion) > 0) {
    return { ok: false, detail: `version ${version} above maximum ${def.maxVersion}` };
  }
  return { ok: true, detail: `version ${version}` };
}

function substituteArg(
  arg: string, ctx: TransportContext, assetsDir: string, outputFile: string,
  scripts?: ScriptRegistry, usedScripts?: { scriptId: string; version: number; sha256: string }[],
): string {
  return arg.replace(/\{([^}]+)\}/g, (_whole, key: string) => {
    if (key === 'input') {
      const first = ctx.inputFiles[0];
      if (!first) throw new ToolError(TOOL_ERR.INPUT_MISSING, 'operation requires an input file');
      return first.path;
    }
    if (key.startsWith('input:')) {
      const role = key.slice('input:'.length);
      const found = ctx.inputFiles.find((f) => f.role === role);
      if (!found) throw new ToolError(TOOL_ERR.INPUT_MISSING, `no input with role ${role}`);
      return found.path;
    }
    if (key === 'output') return outputFile;
    if (key === 'outputDir') return ctx.outputDir;
    if (key === 'workDir') return ctx.workDir;
    if (key.startsWith('param:')) {
      const name = key.slice('param:'.length);
      const value = ctx.task.params[name];
      if (value === undefined) throw new ToolError(TOOL_ERR.VALIDATION, `missing task param ${name}`);
      const text = String(value);
      if (/[\0\r\n]/.test(text)) throw new ToolError(TOOL_ERR.VALIDATION, `task param ${name} contains control characters`);
      return text;
    }
    if (key.startsWith('script:')) {
      const name = key.slice('script:'.length);
      if (!/^[\w][\w.-]*$/.test(name)) throw new ToolError(TOOL_ERR.VALIDATION, `invalid script name ${name}`);
      // Review #15: script execution requires hash registration. When a
      // registry is wired, the hash is re-verified here and unauthorized or
      // changed scripts are refused before any process starts. A matching
      // hash does not relax the sandbox below.
      if (scripts) {
        try {
          const verified = scripts.verifyForExecution(name);
          usedScripts?.push({ scriptId: name, version: verified.registration.version, sha256: verified.registration.sha256 });
          return verified.path;
        } catch (err) {
          const latest = scripts.listScripts().filter((r) => r.scriptId === name).sort((a, b) => b.version - a.version)[0];
          scripts.logExecution({
            scriptId: name,
            version: latest?.version ?? 0,
            scriptSha256: latest?.sha256 ?? '',
            taskId: ctx.task.taskId,
            inputHashes: ctx.inputFiles.map((f) => sha256Hex(fs.readFileSync(f.path))),
            outputHashes: [],
            result: 'refused',
            detail: err instanceof Error ? err.message : String(err),
          });
          throw err;
        }
      }
      return resolveInside(assetsDir, name);
    }
    throw new ToolError(TOOL_ERR.VALIDATION, `unknown argv placeholder {${key}}`);
  });
}

export function createCliTransport(opts: { assetsDir: string; scripts?: ScriptRegistry }): ToolTransport {
  return {
    kind: 'cli',
    async probe(def: ToolDefinition): Promise<ProbeResult> {
      if (!def.executable) return { status: 'unavailable', detail: 'no executable configured', capabilities: [] };
      const exePath = resolveExecutable(def.executable);
      if (!exePath) return { status: 'unavailable', detail: `executable not found: ${def.executable}`, capabilities: [] };
      const result = await runProcess(exePath, def.versionArgs ?? ['--version'], {
        cwd: process.cwd(),
        env: buildToolEnv(def.envAllowlist),
        timeoutMs: 5000,
        maxLogBytes: 8192,
      });
      if (result.spawnError) return { status: 'unavailable', detail: `probe spawn failed: ${result.spawnError}`, capabilities: [], executablePath: exePath };
      if (result.timedOut) return { status: 'degraded', detail: 'version probe timed out', capabilities: [], executablePath: exePath };
      const version = parseVersion(`${result.stdout}\n${result.stderr}`, def.versionPattern);
      const vs = versionStatus(def, version);
      if (!vs.ok) return { status: 'incompatible', ...(version ? { version } : {}), detail: vs.detail, capabilities: def.operations.map((o) => o.id), executablePath: exePath };
      if (result.code !== 0 && !version) {
        return { status: 'degraded', detail: `version probe exited ${result.code}`, capabilities: def.operations.map((o) => o.id), executablePath: exePath };
      }
      return {
        status: 'available',
        ...(version ? { version } : {}),
        detail: vs.detail,
        capabilities: def.operations.map((o) => o.id),
        executablePath: exePath,
      };
    },
    async execute(ctx: TransportContext): Promise<TransportResult> {
      const def = ctx.definition;
      if (!def.executable) throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, 'tool has no executable configured');
      const exePath = resolveExecutable(def.executable);
      if (!exePath) throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, `executable not found: ${def.executable}`);
      if (!ctx.operation.argsTemplate) {
        throw new ToolError(TOOL_ERR.OPERATION_UNSUPPORTED, `operation ${ctx.operation.id} has no CLI argv template`);
      }
      fs.mkdirSync(ctx.outputDir, { recursive: true });
      const tmpDir = resolveInside(ctx.workDir, 'tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const outputName = String(ctx.task.params['outputName'] ?? ctx.operation.defaultOutputName ?? 'output.bin');
      const outputFile = resolveInside(ctx.outputDir, outputName);
      const usedScripts: { scriptId: string; version: number; sha256: string }[] = [];
      const args = ctx.operation.argsTemplate.map((a) => substituteArg(a, ctx, opts.assetsDir, outputFile, opts.scripts, usedScripts));
      const timeoutMs = Number(ctx.task.params['timeoutMs'] ?? ctx.limits.timeoutMs);
      const result = await runProcess(exePath, args, {
        cwd: ctx.workDir,
        env: buildToolEnv(def.envAllowlist, { TMPDIR: tmpDir, AETHER_TOOL_TASK_ID: ctx.task.taskId }),
        timeoutMs,
        maxLogBytes: ctx.limits.maxLogBytes,
        signal: ctx.signal,
      });
      const log = capText(redactLog(`$ ${path.basename(exePath)} ${args.map((a) => JSON.stringify(a)).join(' ')}\n${result.stdout}\n${result.stderr}`), ctx.limits.maxLogBytes);
      const logScripts = (res: 'ok' | 'failed', outputHashes: string[], detail?: string) => {
        if (!opts.scripts) return;
        for (const s of usedScripts) {
          opts.scripts.logExecution({
            scriptId: s.scriptId, version: s.version, scriptSha256: s.sha256,
            taskId: ctx.task.taskId,
            inputHashes: ctx.inputFiles.map((f) => sha256Hex(fs.readFileSync(f.path))),
            outputHashes, result: res, ...(detail ? { detail } : {}),
          });
        }
      };
      if (result.aborted || ctx.signal.aborted) { logScripts('failed', [], 'cancelled'); throw new ToolError(TOOL_ERR.CANCELLED, 'tool task cancelled'); }
      if (result.timedOut) { logScripts('failed', [], `timeout after ${timeoutMs}ms`); throw new ToolError(TOOL_ERR.TIMEOUT, `tool timed out after ${timeoutMs}ms`, true); }
      if (result.spawnError) { logScripts('failed', [], result.spawnError); throw new ToolError(TOOL_ERR.TOOL_UNAVAILABLE, `tool spawn failed: ${result.spawnError}`); }
      if (result.code !== 0) {
        logScripts('failed', [], `exit code ${result.code}`);
        throw new ToolError(TOOL_ERR.TOOL_FAILED, `tool exited with code ${result.code}: ${capText(redactLog(result.stderr), 1024)}`);
      }
      const outputs = collectOutputs(ctx.outputDir, ctx.limits);
      logScripts('ok', outputs.map((o) => o.sha256));
      return { outputs, log, suggestedCommands: extractSuggestedCommands(`${result.stdout}\n${result.stderr}`), ...(usedScripts.length ? { scriptExecutions: usedScripts } : {}) };
    },
  };
}
