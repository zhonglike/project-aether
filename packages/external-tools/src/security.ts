// M38 security boundary primitives: sandbox paths, environment allowlist,
// log redaction, output collection caps, integrity-protected persistence.
//
// Rules enforced here:
// - tool output paths can never escape the sandbox root (traversal + symlink)
// - tool processes never inherit engine credentials (allowlist env, and
//   credential-shaped variable names are refused even when allowlisted)
// - logs are redacted and capped before they are stored or shown
// - persisted registry/task state carries an integrity hash
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TOOL_ERR, ToolError, type SecurityLimits, type StagedOutput } from './types.js';

export const DEFAULT_LIMITS: SecurityLimits = {
  timeoutMs: 120_000,
  maxOutputBytes: 256 * 1024 * 1024,
  maxOutputFiles: 64,
  maxLogBytes: 64 * 1024,
  retryDelayMs: 250,
};

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function realRoot(root: string): string {
  fs.mkdirSync(root, { recursive: true });
  return fs.realpathSync(root);
}

/**
 * Resolve `rel` inside `root`, rejecting absolute paths, `..` escapes, and
 * any symlink component along the existing path. Returns the absolute target
 * (which may not exist yet).
 */
export function resolveInside(root: string, rel: string): string {
  if (!rel || rel.includes('\0')) throw new ToolError(TOOL_ERR.PATH_TRAVERSAL, `invalid output path: ${JSON.stringify(rel)}`);
  if (path.isAbsolute(rel)) throw new ToolError(TOOL_ERR.PATH_TRAVERSAL, `absolute output path rejected: ${rel}`);
  const rootAbs = path.resolve(root);
  realRoot(rootAbs);
  const target = path.resolve(rootAbs, rel);
  if (target !== rootAbs && !target.startsWith(rootAbs + path.sep)) {
    throw new ToolError(TOOL_ERR.PATH_TRAVERSAL, `output path escapes sandbox: ${rel}`);
  }
  const parts = path.relative(rootAbs, target).split(path.sep).filter(Boolean);
  let cur = rootAbs;
  for (const part of parts) {
    cur = path.join(cur, part);
    if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
      throw new ToolError(TOOL_ERR.SYMLINK_REJECTED, `symlink in output path rejected: ${rel}`);
    }
  }
  return target;
}

/** Verify an existing file's real path stays inside the sandbox root. */
export function ensureExistingInside(root: string, file: string): string {
  const rootReal = realRoot(root);
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw new ToolError(TOOL_ERR.SYMLINK_REJECTED, `symlink output rejected: ${file}`);
  const real = fs.realpathSync(file);
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new ToolError(TOOL_ERR.PATH_TRAVERSAL, `output file escapes sandbox: ${file}`);
  }
  return real;
}

/** A safe single-file output name (no separators, no control chars). */
export function safeOutputName(name: string): string {
  if (!name || name.includes('\0') || /[\r\n]/.test(name)) {
    throw new ToolError(TOOL_ERR.PATH_TRAVERSAL, `invalid output name: ${JSON.stringify(name)}`);
  }
  const base = path.basename(name.replace(/\\/g, '/'));
  if (!base || base === '.' || base === '..' || base !== name.replace(/\\/g, '/').split('/').pop()) {
    throw new ToolError(TOOL_ERR.PATH_TRAVERSAL, `output name must be a plain file name: ${name}`);
  }
  return base;
}

const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|PRIVATE|BEARER|SESSION|COOKIE|API[_-]?KEY/i;
const ENV_BASE_ALLOW = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'];

/**
 * Build the environment for a tool process: a small base allowlist plus
 * explicitly allowlisted names. Credential-shaped names are refused even if
 * allowlisted, so engine credentials can never leak into a tool process.
 */
export function buildToolEnv(allowlist: string[] = [], extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...ENV_BASE_ALLOW, ...allowlist]) {
    if (CREDENTIAL_NAME.test(name)) continue;
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  for (const [k, v] of Object.entries(extra)) {
    if (CREDENTIAL_NAME.test(k)) continue;
    env[k] = v;
  }
  return env;
}

export function redactLog(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/g, 'Bearer [REDACTED]')
    .replace(/(authorization|api[_-]?key|access[_-]?token|secret|password|passwd|credential)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g, '[REDACTED]')
    .replace(/([?&](?:key|token|secret|password|api_key)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function capText(text: string, maxBytes: number): string {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxBytes) return text;
  const head = Buffer.from(text, 'utf8').subarray(0, Math.floor(maxBytes / 2)).toString('utf8');
  const tail = Buffer.from(text, 'utf8').subarray(bytes - Math.floor(maxBytes / 2)).toString('utf8');
  return `${head}\n…[log truncated ${bytes} bytes]…\n${tail}`;
}

/**
 * Collect tool outputs from a directory: regular files only, symlinks
 * rejected, file-count and total-size caps enforced, hashes computed.
 */
export function collectOutputs(dir: string, limits: SecurityLimits): StagedOutput[] {
  if (!fs.existsSync(dir)) return [];
  const outputs: StagedOutput[] = [];
  let total = 0;
  const walk = (cur: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) {
        throw new ToolError(TOOL_ERR.SYMLINK_REJECTED, `symlink in tool output rejected: ${entry.name}`);
      }
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.isFile()) continue;
      ensureExistingInside(dir, full);
      const bytes = fs.readFileSync(full);
      total += bytes.length;
      if (total > limits.maxOutputBytes) {
        throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, `tool output exceeds ${limits.maxOutputBytes} bytes`);
      }
      if (outputs.length >= limits.maxOutputFiles) {
        throw new ToolError(TOOL_ERR.OUTPUT_TOO_LARGE, `tool output exceeds ${limits.maxOutputFiles} files`);
      }
      const rel = path.relative(dir, full).split(path.sep).join('/');
      outputs.push({ name: rel, path: full, byteLength: bytes.length, sha256: sha256Hex(bytes) });
    }
  };
  walk(dir);
  outputs.sort((a, b) => a.name.localeCompare(b.name));
  return outputs;
}

/** Write a staged output file inside a directory with traversal checks. */
export function writeStagedOutput(dir: string, name: string, bytes: Uint8Array): StagedOutput {
  const safe = safeOutputName(name);
  const target = resolveInside(dir, safe);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  return { name: safe, path: target, byteLength: bytes.length, sha256: sha256Hex(bytes) };
}

export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function integrityOf(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

/** Load an integrity-protected JSON document; throws INTEGRITY_ERROR on mismatch. */
export function loadProtectedJson<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { payload: T; integrity: string };
  if (!doc || typeof doc.integrity !== 'string' || integrityOf(doc.payload) !== doc.integrity) {
    throw new ToolError(TOOL_ERR.INTEGRITY_ERROR, `integrity check failed for ${path.basename(file)}`);
  }
  return doc.payload;
}

export function saveProtectedJson(file: string, payload: unknown): void {
  writeJsonAtomic(file, { payload, integrity: integrityOf(payload) });
}

/** Extract tool-suggested commands from log text. Never executed automatically. */
export function extractSuggestedCommands(log: string): string[] {
  const out: string[] = [];
  for (const line of log.split(/\r?\n/)) {
    const m = line.match(/AETHER_SUGGEST:\s*(.+)$/);
    if (m) out.push(m[1]!.trim());
  }
  return out;
}
