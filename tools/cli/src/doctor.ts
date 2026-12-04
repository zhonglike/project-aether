// F10 aether doctor: read-only project health check.
//
// Doctor NEVER writes files and NEVER executes fixes; it prints
// itemized findings with fix suggestions for a human to run. Checks
// cover environment versions, project structure, dependency linkage,
// config validity, asset references + license governance state, and
// the runnable test inventory.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { judgeLicense, validateLicenseRecord, type LicenseRecord } from '@aether/engine-core';

export type Severity = 'error' | 'warning' | 'info';

export interface DoctorFinding {
  checkId: string;
  severity: Severity;
  message: string;
  /** Suggested fix for a human to run (never auto-executed). */
  suggestion?: string;
}

export interface DoctorCheck {
  id: string;
  title: string;
  findings: DoctorFinding[];
  /** Short factual summary line (versions, counts). */
  detail?: string;
}

export interface DoctorReport {
  projectDir: string;
  checkedAt: string;
  checks: DoctorCheck[];
  errorCount: number;
  warningCount: number;
  /** 0 healthy, 1 errors found (or warnings under strict), 2 doctor failure. */
  exitCode: 0 | 1 | 2;
  licenseSummary?: { commercial: number; noncommercial: number; unverified: number; total: number };
  testInventory?: { unit: number; e2e: number; python: number; total: number };
}

export interface DoctorOptions {
  projectDir: string;
  strict?: boolean;
  /** Injectable version probe for tests; returns version string or null. */
  runVersion?: (cmd: string, args: string[]) => string | null;
}

function defaultRunVersion(cmd: string, args: string[]): string | null {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000 });
    if (r.error || r.status !== 0) return null;
    return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  } catch {
    return null;
  }
}

function parseVersion(v: string | null): [number, number, number] | null {
  if (!v) return null;
  const m = v.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

function versionAtLeast(v: [number, number, number], min: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (v[i]! > min[i]!) return true;
    if (v[i]! < min[i]!) return false;
  }
  return true;
}

/** JSONC-tolerant parse (comments + trailing commas) for tsconfig files. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const n = text[i + 1] ?? '';
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  return JSON.parse(out.replace(/,\s*([}\]])/g, '$1'));
}

function readJson(file: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.venv', 'coverage']);

function walkFiles(root: string, maxDepth: number, pred: (rel: string) => boolean, out: string[] = [], depth = 0): string[] {
  if (depth > maxDepth) return out;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walkFiles(path.join(root, e.name), maxDepth, pred, out, depth + 1);
    } else if (e.isFile()) {
      const full = path.join(root, e.name);
      if (pred(full)) out.push(full);
    }
  }
  return out;
}

interface PkgInfo { dir: string; name: string; deps: Record<string, string>; }

function workspaceGlobs(projectDir: string): string[] {
  const wsFile = path.join(projectDir, 'pnpm-workspace.yaml');
  if (!fs.existsSync(wsFile)) return [];
  const text = fs.readFileSync(wsFile, 'utf8');
  const globs: string[] = [];
  let inPackages = false;
  for (const line of text.split('\n')) {
    if (/^packages\s*:/.test(line)) { inPackages = true; continue; }
    if (inPackages) {
      const m = line.match(/^\s*-\s*['"]?([^'"#]+)['"]?\s*$/);
      if (m) globs.push(m[1]!.trim());
      else if (/^\S/.test(line)) inPackages = false;
    }
  }
  return globs;
}

function expandWorkspacePackages(projectDir: string, globs: string[]): { pkgs: PkgInfo[]; missingDirs: string[]; badPackages: { file: string; error: string }[] } {
  const pkgs: PkgInfo[] = [];
  const missingDirs: string[] = [];
  const badPackages: { file: string; error: string }[] = [];
  for (const glob of globs) {
    const star = glob.endsWith('/*');
    const base = star ? glob.slice(0, -2) : glob;
    const baseAbs = path.join(projectDir, base);
    if (!fs.existsSync(baseAbs)) { missingDirs.push(base); continue; }
    const dirs = star
      ? fs.readdirSync(baseAbs, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(baseAbs, e.name))
      : [baseAbs];
    for (const dir of dirs) {
      const pkgFile = path.join(dir, 'package.json');
      if (!fs.existsSync(pkgFile)) continue;
      const parsed = readJson(pkgFile);
      if (!parsed.ok) { badPackages.push({ file: pkgFile, error: parsed.error }); continue; }
      const v = parsed.value as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      pkgs.push({ dir, name: v.name ?? path.basename(dir), deps: { ...(v.dependencies ?? {}), ...(v.devDependencies ?? {}) } });
    }
  }
  return { pkgs, missingDirs, badPackages };
}

/** Collect assetRef references {assetId, contentHash?} from parsed JSON. */
export function collectAssetRefs(node: unknown, out: { assetId: string; contentHash?: string | undefined }[] = []): { assetId: string; contentHash?: string | undefined }[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const v of node) collectAssetRefs(v, out); return out; }
  const o = node as Record<string, unknown>;
  if (typeof o.assetId === 'string' && o.assetId.length > 0 && ('contentHash' in o || Object.keys(o).length <= 3)) {
    out.push({ assetId: o.assetId, contentHash: typeof o.contentHash === 'string' ? o.contentHash : undefined });
  }
  for (const v of Object.values(o)) collectAssetRefs(v, out);
  return out;
}

interface LibraryEntryLite {
  assetId: string;
  contentHash?: string;
  license?: LicenseRecord;
  integrityError?: string;
  missingDependencies?: string[];
  dependencies?: string[];
}

export function runDoctor(opts: DoctorOptions): DoctorReport {
  const projectDir = path.resolve(opts.projectDir);
  const runVersion = opts.runVersion ?? defaultRunVersion;
  const checks: DoctorCheck[] = [];
  const add = (id: string, title: string, findings: DoctorFinding[], detail?: string) => {
    checks.push(detail === undefined ? { id, title, findings } : { id, title, findings, detail });
  };
  const err = (checkId: string, message: string, suggestion?: string): DoctorFinding =>
    suggestion === undefined ? { checkId, severity: 'error', message } : { checkId, severity: 'error', message, suggestion };
  const warn = (checkId: string, message: string, suggestion?: string): DoctorFinding =>
    suggestion === undefined ? { checkId, severity: 'warning', message } : { checkId, severity: 'warning', message, suggestion };
  const info = (checkId: string, message: string): DoctorFinding => ({ checkId, severity: 'info', message });

  if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
    return {
      projectDir, checkedAt: new Date().toISOString(),
      checks: [{ id: 'doctor', title: 'Doctor', findings: [err('doctor', `project directory not found: ${projectDir}`)] }],
      errorCount: 1, warningCount: 0, exitCode: 2,
    };
  }

  // ---- environment ----
  {
    const f: DoctorFinding[] = [];
    const nodeV = parseVersion(process.version);
    if (!nodeV || !versionAtLeast(nodeV, [20, 0, 0])) f.push(err('env.node', `Node ${process.version} is below required >=20`, 'install Node.js 20+'));
    add('env.node', 'Node.js runtime', f, `node ${process.version}`);
  }
  {
    const f: DoctorFinding[] = [];
    const raw = runVersion('pnpm', ['--version']);
    const v = parseVersion(raw);
    if (!v) f.push(err('env.pnpm', 'pnpm not found on PATH', 'npm i -g pnpm'));
    add('env.pnpm', 'pnpm package manager', f, v ? `pnpm ${v.join('.')}` : 'not found');
  }
  {
    const f: DoctorFinding[] = [];
    const hasBackend = fs.existsSync(path.join(projectDir, 'services/backend'));
    const raw = runVersion('python3', ['--version']) ?? runVersion('python', ['--version']);
    const v = parseVersion(raw);
    if (!v) {
      if (hasBackend) f.push(err('env.python', 'Python not found but services/backend exists', 'install Python 3.10+'));
      else f.push(info('env.python', 'Python not found (no backend in this project)'));
    } else if (!versionAtLeast(v, [3, 10, 0])) {
      f.push(err('env.python', `Python ${v.join('.')} is below required >=3.10`, 'upgrade Python to 3.10+'));
    }
    add('env.python', 'Python runtime', f, v ? `python ${v.join('.')}` : 'not found');
  }

  // ---- structure ----
  const rootPkgFile = path.join(projectDir, 'package.json');
  let rootPkg: { name?: string; packageManager?: string } | null = null;
  {
    const f: DoctorFinding[] = [];
    if (!fs.existsSync(rootPkgFile)) f.push(err('structure.root', 'root package.json missing'));
    else {
      const parsed = readJson(rootPkgFile);
      if (!parsed.ok) f.push(err('structure.root', `root package.json does not parse: ${parsed.error}`));
      else rootPkg = parsed.value as { name?: string; packageManager?: string };
    }
    add('structure.root', 'Project root', f, rootPkg?.name ? `package ${rootPkg.name}` : undefined);
  }
  const globs = workspaceGlobs(projectDir);
  const { pkgs, missingDirs, badPackages } = expandWorkspacePackages(projectDir, globs);
  {
    const f: DoctorFinding[] = [];
    if (globs.length === 0) f.push(warn('structure.workspace', 'no pnpm-workspace.yaml packages declared'));
    for (const d of missingDirs) f.push(err('structure.workspace', `workspace directory missing: ${d}`));
    for (const b of badPackages) f.push(err('structure.packages', `package.json does not parse: ${path.relative(projectDir, b.file)} (${b.error})`));
    add('structure.workspace', 'Workspace layout', f, `${pkgs.length} workspace packages`);
  }

  // ---- dependencies ----
  {
    const f: DoctorFinding[] = [];
    if (!fs.existsSync(path.join(projectDir, 'node_modules'))) {
      f.push(err('deps.installed', 'node_modules missing (dependencies not installed)', 'pnpm install'));
    }
    add('deps.installed', 'Dependencies installed', f);
  }
  {
    const f: DoctorFinding[] = [];
    const names = new Set(pkgs.map((p) => p.name));
    for (const p of pkgs) {
      for (const [dep, spec] of Object.entries(p.deps)) {
        if (spec.startsWith('workspace:') && !names.has(dep)) {
          f.push(err('deps.workspace-links', `${p.name} depends on ${dep} (${spec}) but no workspace package provides it`, 'add the missing package or fix the dependency name'));
        }
      }
    }
    add('deps.workspace-links', 'Workspace dependency links', f, `${names.size} packages linked`);
  }

  // ---- config ----
  {
    const f: DoctorFinding[] = [];
    const tsconfigs = walkFiles(projectDir, 3, (p) => path.basename(p).startsWith('tsconfig') && p.endsWith('.json'));
    for (const file of tsconfigs) {
      try { parseJsonc(fs.readFileSync(file, 'utf8')); }
      catch (e) { f.push(err('config.tsconfig', `${path.relative(projectDir, file)} does not parse: ${e instanceof Error ? e.message : String(e)}`)); }
    }
    add('config.tsconfig', 'TypeScript config validity', f, `${tsconfigs.length} tsconfig files`);
  }

  // ---- assets + license ----
  const indexFiles = walkFiles(projectDir, 6, (p) => p.endsWith(path.join('library', 'index.json')));
  const entries: LibraryEntryLite[] = [];
  let licenseSummary: DoctorReport['licenseSummary'];
  {
    const f: DoctorFinding[] = [];
    if (indexFiles.length === 0) {
      f.push(info('assets.library', 'no asset library index found (library/index.json)'));
    }
    for (const file of indexFiles) {
      const parsed = readJson(file);
      if (!parsed.ok) { f.push(err('assets.library', `library index does not parse: ${path.relative(projectDir, file)} (${parsed.error})`)); continue; }
      const list = (parsed.value as { entries?: unknown[] }).entries;
      if (!Array.isArray(list)) { f.push(err('assets.library', `library index has no entries array: ${path.relative(projectDir, file)}`)); continue; }
      for (const raw of list) {
        const e = raw as LibraryEntryLite;
        if (!e || typeof e.assetId !== 'string') { f.push(err('assets.library', `library entry without assetId in ${path.relative(projectDir, file)}`)); continue; }
        entries.push(e);
        if (e.integrityError) f.push(err('assets.library', `asset ${e.assetId}: ${e.integrityError}`, 're-import the asset through the governed pipeline'));
        if (e.missingDependencies && e.missingDependencies.length > 0) {
          f.push(warn('assets.library', `asset ${e.assetId} has missing dependencies: ${e.missingDependencies.join(', ')}`));
        }
      }
    }
    add('assets.library', 'Asset library index', f, `${entries.length} assets`);
  }
  {
    const f: DoctorFinding[] = [];
    const byId = new Map(entries.map((e) => [e.assetId, e]));
    const sceneFiles = walkFiles(projectDir, 6, (p) => (p.endsWith('scene.json') || p.includes(`${path.sep}scenes${path.sep}`)) && p.endsWith('.json'));
    let refCount = 0;
    for (const file of sceneFiles) {
      const parsed = readJson(file);
      if (!parsed.ok) { f.push(err('assets.refs', `scene file does not parse: ${path.relative(projectDir, file)} (${parsed.error})`)); continue; }
      const refs = collectAssetRefs(parsed.value);
      refCount += refs.length;
      for (const ref of refs) {
        const entry = byId.get(ref.assetId);
        if (!entry) {
          f.push(err('assets.refs', `${path.relative(projectDir, file)} references missing asset ${ref.assetId}`, 'import the asset or fix the reference'));
        } else if (ref.contentHash && entry.contentHash && ref.contentHash !== entry.contentHash) {
          f.push(err('assets.refs', `${path.relative(projectDir, file)} references asset ${ref.assetId} with stale contentHash`, 're-link the asset reference to the current library entry'));
        }
      }
    }
    add('assets.refs', 'Scene asset references', f, `${refCount} references in ${sceneFiles.length} scene files`);
  }
  {
    const f: DoctorFinding[] = [];
    let commercial = 0, noncommercial = 0, unverified = 0;
    for (const e of entries) {
      if (!e.license) { unverified++; f.push(warn('assets.license', `asset ${e.assetId} has no license record (quarantined)`, 'complete the license record through M16 governance')); continue; }
      const v = validateLicenseRecord(e.license);
      if (!v.ok) { unverified++; f.push(warn('assets.license', `asset ${e.assetId} license record invalid: ${v.errors.join('; ')} (quarantined)`)); continue; }
      const j = judgeLicense(e.license);
      if (j.menu === 'commercial') commercial++;
      else if (j.menu === 'noncommercial') noncommercial++;
      else { unverified++; f.push(warn('assets.license', `asset ${e.assetId} is license-unverified (quarantined): ${j.reasons.join('; ')}`, 'verify the license layers or keep it out of commercial builds')); }
    }
    licenseSummary = { commercial, noncommercial, unverified, total: entries.length };
    add('assets.license', 'License governance summary', f, `commercial ${commercial} / non-commercial ${noncommercial} / unverified ${unverified} of ${entries.length}`);
  }

  // ---- test inventory ----
  let testInventory: DoctorReport['testInventory'];
  {
    const f: DoctorFinding[] = [];
    const unit = walkFiles(projectDir, 4, (p) => /\.test\.(ts|tsx|mts)$/.test(p)).length;
    const e2e = walkFiles(path.join(projectDir, 'tests'), 1, (p) => p.endsWith('.mts')).length;
    const python = walkFiles(path.join(projectDir, 'services/backend/tests'), 1, (p) => /test_.*\.py$/.test(p)).length;
    const total = unit + e2e + python;
    if (total === 0) f.push(err('tests.inventory', 'no runnable tests found'));
    testInventory = { unit, e2e, python, total };
    add('tests.inventory', 'Runnable test inventory', f, `unit ${unit} / e2e ${e2e} / python ${python}`);
  }

  const errorCount = checks.reduce((a, c) => a + c.findings.filter((x) => x.severity === 'error').length, 0);
  const warningCount = checks.reduce((a, c) => a + c.findings.filter((x) => x.severity === 'warning').length, 0);
  const exitCode: 0 | 1 = errorCount > 0 || (opts.strict && warningCount > 0) ? 1 : 0;
  return { projectDir, checkedAt: new Date().toISOString(), checks, errorCount, warningCount, exitCode, licenseSummary, testInventory };
}

/** Human-readable bilingual rendering. */
export function renderDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push(`aether doctor — 项目健康检查 ${report.projectDir}`);
  for (const check of report.checks) {
    const hasError = check.findings.some((f) => f.severity === 'error');
    const hasWarn = check.findings.some((f) => f.severity === 'warning');
    const mark = hasError ? '✗' : hasWarn ? '!' : '✓';
    lines.push(`${mark} [${check.id}] ${check.title}${check.detail ? ` — ${check.detail}` : ''}`);
    for (const f of check.findings) {
      lines.push(`    ${f.severity}: ${f.message}${f.suggestion ? `（建议：${f.suggestion}）` : ''}`);
    }
  }
  lines.push(report.exitCode === 0
    ? `结果：健康（${report.warningCount} 条警告）`
    : `结果：发现 ${report.errorCount} 个错误、${report.warningCount} 条警告（修复建议仅供参考，doctor 不会自动执行）`);
  return lines.join('\n');
}
