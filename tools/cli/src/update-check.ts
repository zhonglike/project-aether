// aether update-check — startup update check against GitHub.
//
// Owner rule (2026-12-05): every engine startup runs this check and tells
// the human when a newer version exists. Updating is optional; checking is
// mandatory. This command therefore NEVER fails startup: network errors,
// malformed responses and timeouts all exit 0 with a "skipped" status.
//
// Comparison basis: latest GitHub release tag vs local package version;
// additionally, when a local git HEAD is available, the remote main commit
// date is compared with the local HEAD commit date (a checkout can be
// behind main even when no newer release was cut).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

export const UPDATE_REPO = 'zhonglike/project-aether';
export const UPDATE_TIMEOUT_MS = 5000;

export interface UpdateStatus {
  checkedAt: string;
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  url: string | null;
  source: 'release' | 'commit' | 'skipped';
  currentCommit: string | null;
  latestCommit: string | null;
  note: string | null;
}

export type FetchImpl = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface UpdateCheckOptions {
  projectDir: string;
  fetchImpl?: FetchImpl;
  timeoutMs?: number;
  repo?: string;
  now?: () => Date;
  /** Test seam: local git info without spawning git. */
  gitInfo?: { head: string | null; headDate: string | null };
}

function readLocalVersion(projectDir: string): string {
  try {
    const pkg = JSON.parse(readFileSync(path.join(projectDir, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function readGitInfo(projectDir: string): { head: string | null; headDate: string | null } {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectDir, timeout: 3000, encoding: 'utf8' }).trim();
    const headDate = execFileSync('git', ['log', '-1', '--format=%cI'], { cwd: projectDir, timeout: 3000, encoding: 'utf8' }).trim();
    return { head: head || null, headDate: headDate || null };
  } catch {
    return { head: null, headDate: null };
  }
}

/** Numeric semver-ish compare; prerelease suffix sorts before the plain release. Returns >0 if a>b. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string } => {
    const clean = v.replace(/^v/i, '');
    const dash = clean.indexOf('-');
    const main = dash >= 0 ? clean.slice(0, dash) : clean;
    const pre = dash >= 0 ? clean.slice(dash + 1) : '';
    const nums = main.split('.').map((s) => {
      const n = Number.parseInt(s, 10);
      return Number.isFinite(n) ? n : 0;
    });
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const d = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === '') return 1; // plain release > prerelease
  if (pb.pre === '') return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

async function fetchJson(fetchImpl: FetchImpl, url: string, timeoutMs: number): Promise<{ ok: boolean; status: number; body: unknown }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'project-aether-update-check' },
      signal: ctrl.signal,
    });
    let body: unknown = null;
    try { body = await res.json(); } catch { body = null; }
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkForUpdate(opts: UpdateCheckOptions): Promise<UpdateStatus> {
  const repo = opts.repo ?? UPDATE_REPO;
  const timeoutMs = opts.timeoutMs ?? UPDATE_TIMEOUT_MS;
  const fetchImpl: FetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init) as ReturnType<FetchImpl>);
  const now = opts.now ?? (() => new Date());
  const current = readLocalVersion(opts.projectDir);
  const git = opts.gitInfo ?? readGitInfo(opts.projectDir);
  const base: UpdateStatus = {
    checkedAt: now().toISOString(),
    current,
    latest: null,
    updateAvailable: false,
    url: null,
    source: 'skipped',
    currentCommit: git.head,
    latestCommit: null,
    note: null,
  };
  try {
    let releaseNewer = false;
    let commitNewer = false;
    let latest: string | null = null;
    let url: string | null = null;

    const rel = await fetchJson(fetchImpl, `https://api.github.com/repos/${repo}/releases/latest`, timeoutMs);
    if (rel.ok && rel.body && typeof rel.body === 'object') {
      const body = rel.body as Record<string, unknown>;
      const tag = typeof body['tag_name'] === 'string' ? body['tag_name'] : null;
      if (tag) {
        latest = tag.replace(/^v/i, '');
        url = typeof body['html_url'] === 'string' ? body['html_url'] : `https://github.com/${repo}/releases`;
        releaseNewer = compareVersions(latest, current) > 0;
      }
    }

    const com = await fetchJson(fetchImpl, `https://api.github.com/repos/${repo}/commits/main`, timeoutMs);
    if (com.ok && com.body && typeof com.body === 'object') {
      const body = com.body as Record<string, unknown>;
      const sha = typeof body['sha'] === 'string' ? body['sha'] : null;
      const commit = body['commit'] as Record<string, unknown> | undefined;
      const committer = commit?.['committer'] as Record<string, unknown> | undefined;
      const remoteDate = typeof committer?.['date'] === 'string' ? committer['date'] : null;
      if (sha) {
        base.latestCommit = sha;
        if (!latest) {
          latest = sha.slice(0, 7);
          url = `https://github.com/${repo}/commits/main`;
        }
        if (git.head && git.headDate && remoteDate && sha !== git.head) {
          commitNewer = Date.parse(remoteDate) > Date.parse(git.headDate);
        }
      }
    }

    if (latest === null) {
      return { ...base, note: 'no release or commit info returned' };
    }
    const updateAvailable = releaseNewer || commitNewer;
    return {
      ...base,
      latest,
      url,
      updateAvailable,
      source: releaseNewer ? 'release' : commitNewer ? 'commit' : (base.latestCommit && latest === base.latestCommit.slice(0, 7) ? 'commit' : 'release'),
      note: commitNewer && !releaseNewer ? 'main branch has newer commits than this checkout' : null,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ...base, note: `offline or request failed: ${msg}` };
  }
}

export function renderUpdateStatus(s: UpdateStatus): string {
  if (s.source === 'skipped') {
    return [
      `更新检查已跳过（离线或请求失败）：当前版本 ${s.current}，不影响启动。`,
      `Update check skipped (offline): current ${s.current}; startup continues.`,
    ].join('\n');
  }
  if (s.updateAvailable) {
    const basisZh = s.source === 'commit' ? '（main 分支有比当前检出更新的提交）' : '';
    const basisEn = s.source === 'commit' ? ' (main has newer commits than this checkout)' : '';
    return [
      `有新版本可用：当前 ${s.current} → 最新 ${s.latest}${basisZh}。可以不更新，但建议查看：${s.url ?? ''}`,
      `Update available: current ${s.current} -> latest ${s.latest}${basisEn}. Updating is optional; see ${s.url ?? ''}`,
    ].join('\n');
  }
  return [
    `已是最新版本：当前 ${s.current}（最新 ${s.latest ?? s.current}）。`,
    `Up to date: current ${s.current} (latest ${s.latest ?? s.current}).`,
  ].join('\n');
}

export function writeUpdateStatus(dataDir: string, status: UpdateStatus): string {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'update-status.json');
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(status, null, 2) + '\n');
  renameSync(tmp, file);
  return file;
}
