// M38 script hash registration (review #15, mandatory).
//
// Every script a tool operation runs through a {script:name} placeholder
// must be registered before execution: registration computes SHA-256 and
// records version, entrypoint, source, dependencies, and declared
// capabilities/permissions. Execution re-verifies the hash:
// - unregistered script        -> SCRIPT_UNREGISTERED (refused)
// - content changed since reg. -> auto-registered as a NEW version that is
//   NOT authorized (SCRIPT_CHANGED); the old version's authorization and
//   verification status never carry over
// - version not authorized     -> SCRIPT_UNAUTHORIZED (refused)
// A matching hash only proves the bytes are the registered bytes; it does
// NOT make the script trusted: execution still runs inside the CLI sandbox
// (argv array, allowlisted env, timeout with process-group kill, outputs
// collected from the sandbox only). Every execution (including refusals)
// appends a log entry with script hash, task id, input/output hashes, and
// the permissions actually granted by the sandbox.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadProtectedJson, resolveInside, saveProtectedJson, sha256Hex } from './security.js';
import { TOOL_ERR, ToolError } from './types.js';

export interface ScriptRegistration {
  scriptId: string;
  version: number;
  sha256: string;
  entrypoint: string;
  source: 'bundled' | 'custom';
  sourceDetail: string;
  dependencies: string[];
  capabilities: string[];
  /** Declared capability permissions, e.g. 'fs:read-input', 'fs:write-output'. */
  permissions: string[];
  authorized: boolean;
  authorizedBy?: string;
  authorizedAt?: string;
  registeredAt: string;
  supersededBy?: number;
}

export interface ScriptExecutionLogEntry {
  at: string;
  scriptId: string;
  version: number;
  scriptSha256: string;
  taskId: string;
  inputHashes: string[];
  outputHashes: string[];
  /** Permissions actually granted by the sandbox for this execution. */
  permissions: string[];
  result: 'ok' | 'failed' | 'refused';
  detail?: string;
}

/** Permissions the CLI sandbox actually grants a script process. */
export const SANDBOX_PERMISSIONS = ['fs:sandbox-read', 'fs:sandbox-write', 'env:allowlist', 'net:none'] as const;

interface ScriptsPayload {
  version: 1;
  registrations: ScriptRegistration[];
  log: ScriptExecutionLogEntry[];
}

export interface RegisterScriptInput {
  name: string;
  content: string;
  sourceDetail?: string;
  dependencies?: string[];
  capabilities?: string[];
  permissions?: string[];
}

const SCRIPT_NAME = /^[\w][\w.-]*$/;

export class ScriptRegistry {
  private registrations: ScriptRegistration[] = [];
  private log: ScriptExecutionLogEntry[] = [];
  private readonly file: string;
  private readonly customDir: string;

  constructor(private opts: { dir: string; assetsDir: string }) {
    fs.mkdirSync(opts.dir, { recursive: true });
    this.customDir = path.join(opts.dir, 'custom');
    fs.mkdirSync(this.customDir, { recursive: true });
    this.file = path.join(opts.dir, 'scripts.json');
    const payload = loadProtectedJson<ScriptsPayload>(this.file);
    if (payload) {
      this.registrations = payload.registrations ?? [];
      this.log = payload.log ?? [];
    }
    this.registerBundled();
  }

  private save(): void {
    saveProtectedJson(this.file, { version: 1, registrations: this.registrations, log: this.log } satisfies ScriptsPayload);
  }

  private latest(scriptId: string): ScriptRegistration | undefined {
    return this.registrations.filter((r) => r.scriptId === scriptId).sort((a, b) => b.version - a.version)[0];
  }

  listScripts(): ScriptRegistration[] {
    return [...this.registrations].sort((a, b) => a.scriptId.localeCompare(b.scriptId) || a.version - b.version);
  }

  listLog(): ScriptExecutionLogEntry[] {
    return [...this.log];
  }

  private scriptPath(reg: ScriptRegistration): string {
    return reg.source === 'bundled'
      ? resolveInside(this.opts.assetsDir, reg.entrypoint)
      : resolveInside(this.customDir, reg.entrypoint);
  }

  private addRegistration(input: {
    scriptId: string; sha256: string; source: 'bundled' | 'custom'; sourceDetail: string;
    dependencies: string[]; capabilities: string[]; permissions: string[]; authorized: boolean; authorizedBy?: string;
  }): ScriptRegistration {
    const prev = this.latest(input.scriptId);
    const version = (prev?.version ?? 0) + 1;
    const now = new Date().toISOString();
    if (prev) prev.supersededBy = version;
    const reg: ScriptRegistration = {
      scriptId: input.scriptId,
      version,
      sha256: input.sha256,
      entrypoint: input.scriptId,
      source: input.source,
      sourceDetail: input.sourceDetail,
      dependencies: input.dependencies,
      capabilities: input.capabilities,
      permissions: input.permissions,
      authorized: input.authorized,
      ...(input.authorized && input.authorizedBy ? { authorizedBy: input.authorizedBy, authorizedAt: now } : {}),
      registeredAt: now,
    };
    this.registrations.push(reg);
    this.save();
    return reg;
  }

  /**
   * Register the scripts bundled with the engine (packages/external-tools/
   * assets). Bundled scripts ship with the reviewed codebase, so their
   * current content is authorized as-is; any later content change still
   * produces a new unauthorized version at execution time.
   */
  registerBundled(): void {
    if (!fs.existsSync(this.opts.assetsDir)) return;
    for (const name of fs.readdirSync(this.opts.assetsDir).sort()) {
      if (!SCRIPT_NAME.test(name)) continue;
      const file = path.join(this.opts.assetsDir, name);
      if (!fs.statSync(file).isFile()) continue;
      const sha = sha256Hex(fs.readFileSync(file));
      const prev = this.latest(name);
      if (prev && prev.sha256 === sha && prev.source === 'bundled') continue;
      this.addRegistration({
        scriptId: name,
        sha256: sha,
        source: 'bundled',
        sourceDetail: 'bundled with Project Aether (packages/external-tools/assets)',
        dependencies: [],
        capabilities: ['convert', 'inspect'],
        permissions: [...SANDBOX_PERMISSIONS],
        authorized: true,
        authorizedBy: 'aether-bundled',
      });
    }
  }

  /**
   * Register a custom script. Content is stored under the registry's custom
   * directory. New content (or changed content) creates a new version that
   * starts UNAUTHORIZED; identical content returns the existing version.
   */
  registerCustom(input: RegisterScriptInput): ScriptRegistration {
    if (!SCRIPT_NAME.test(input.name)) {
      throw new ToolError(TOOL_ERR.VALIDATION, `invalid script name ${input.name}`);
    }
    const bytes = new TextEncoder().encode(input.content);
    const sha = sha256Hex(bytes);
    const prev = this.latest(input.name);
    if (prev && prev.sha256 === sha && prev.source === 'custom') return prev;
    fs.writeFileSync(resolveInside(this.customDir, input.name), bytes);
    return this.addRegistration({
      scriptId: input.name,
      sha256: sha,
      source: 'custom',
      sourceDetail: input.sourceDetail ?? 'custom script registered by operator',
      dependencies: input.dependencies ?? [],
      capabilities: input.capabilities ?? [],
      permissions: input.permissions ?? [...SANDBOX_PERMISSIONS],
      authorized: false,
    });
  }

  /** Authorize one exact script version. Authorization never transfers. */
  authorize(scriptId: string, version: number, actor: string): ScriptRegistration {
    const reg = this.registrations.find((r) => r.scriptId === scriptId && r.version === version);
    if (!reg) throw new ToolError(TOOL_ERR.SCRIPT_UNREGISTERED, `script ${scriptId} v${version} is not registered`);
    reg.authorized = true;
    reg.authorizedBy = actor;
    reg.authorizedAt = new Date().toISOString();
    this.save();
    return reg;
  }

  /**
   * Verify a script for execution and return its absolute path. Recomputes
   * the file hash; changed content is registered as a new unauthorized
   * version and refused (the caller must re-authorize the new version).
   */
  verifyForExecution(scriptId: string): { path: string; registration: ScriptRegistration } {
    const reg = this.latest(scriptId);
    if (!reg) {
      throw new ToolError(TOOL_ERR.SCRIPT_UNREGISTERED, `script ${scriptId} is not registered; register it before use`);
    }
    const file = this.scriptPath(reg);
    if (!fs.existsSync(file)) {
      throw new ToolError(TOOL_ERR.SCRIPT_UNREGISTERED, `script ${scriptId} file is missing: ${reg.entrypoint}`);
    }
    const sha = sha256Hex(fs.readFileSync(file));
    if (sha !== reg.sha256) {
      const next = this.addRegistration({
        scriptId,
        sha256: sha,
        source: reg.source,
        sourceDetail: reg.sourceDetail,
        dependencies: reg.dependencies,
        capabilities: reg.capabilities,
        permissions: reg.permissions,
        authorized: false,
      });
      throw new ToolError(
        TOOL_ERR.SCRIPT_CHANGED,
        `script ${scriptId} content changed (registered v${reg.version} sha256 ${reg.sha256.slice(0, 12)}…, current ${sha.slice(0, 12)}…); registered as v${next.version}, which requires fresh authorization`,
      );
    }
    if (!reg.authorized) {
      throw new ToolError(TOOL_ERR.SCRIPT_UNAUTHORIZED, `script ${scriptId} v${reg.version} is registered but not authorized for execution`);
    }
    return { path: file, registration: reg };
  }

  logExecution(entry: Omit<ScriptExecutionLogEntry, 'at' | 'permissions'> & { permissions?: string[] }): void {
    this.log.push({
      at: new Date().toISOString(),
      permissions: entry.permissions ?? [...SANDBOX_PERMISSIONS],
      ...entry,
    });
    this.save();
  }
}
