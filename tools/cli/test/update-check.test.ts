// update-check unit tests: injected fetch (newer / equal / offline / malformed).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkForUpdate, compareVersions, renderUpdateStatus, writeUpdateStatus, type FetchImpl,
} from '../src/update-check.js';

function projectDir(version: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'aether-uc-'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'project-aether', version }));
  return dir;
}

function fetchReturning(routes: Record<string, { ok: boolean; status: number; body: unknown }>): FetchImpl {
  return async (url) => {
    for (const [needle, r] of Object.entries(routes)) {
      if (url.includes(needle)) return { ok: r.ok, status: r.status, json: async () => r.body };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

const NOW = () => new Date('2026-12-05T00:00:00.000Z');

describe('compareVersions', () => {
  it('orders numeric versions and prereleases', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.1.0-p4')).toBeGreaterThan(0);
    expect(compareVersions('v1.0.0', '0.9.9')).toBeGreaterThan(0);
  });
});

describe('checkForUpdate', () => {
  it('reports a newer release as update available', async () => {
    const s = await checkForUpdate({
      projectDir: projectDir('0.1.0'),
      now: NOW,
      gitInfo: { head: 'aaa', headDate: '2026-12-01T00:00:00Z' },
      fetchImpl: fetchReturning({
        '/releases/latest': { ok: true, status: 200, body: { tag_name: 'v0.2.0', html_url: 'https://github.com/zhonglike/project-aether/releases/tag/v0.2.0' } },
        '/commits/main': { ok: true, status: 200, body: { sha: 'bbb', commit: { committer: { date: '2026-12-01T00:00:00Z' } } } },
      }),
    });
    expect(s.updateAvailable).toBe(true);
    expect(s.source).toBe('release');
    expect(s.latest).toBe('0.2.0');
    expect(s.url).toContain('v0.2.0');
    expect(renderUpdateStatus(s)).toContain('有新版本可用');
    expect(renderUpdateStatus(s)).toContain('Update available');
  });

  it('reports equal release and same commit as up to date', async () => {
    const s = await checkForUpdate({
      projectDir: projectDir('0.1.0'),
      now: NOW,
      gitInfo: { head: 'bbb', headDate: '2026-12-01T00:00:00Z' },
      fetchImpl: fetchReturning({
        '/releases/latest': { ok: true, status: 200, body: { tag_name: 'v0.1.0', html_url: 'https://example.invalid/r' } },
        '/commits/main': { ok: true, status: 200, body: { sha: 'bbb', commit: { committer: { date: '2026-12-01T00:00:00Z' } } } },
      }),
    });
    expect(s.updateAvailable).toBe(false);
    expect(renderUpdateStatus(s)).toContain('已是最新版本');
  });

  it('flags newer main commits even when the release is not newer', async () => {
    const s = await checkForUpdate({
      projectDir: projectDir('0.1.0'),
      now: NOW,
      gitInfo: { head: 'aaa', headDate: '2026-12-01T00:00:00Z' },
      fetchImpl: fetchReturning({
        '/releases/latest': { ok: true, status: 200, body: { tag_name: 'v0.1.0-p4', html_url: 'https://example.invalid/r' } },
        '/commits/main': { ok: true, status: 200, body: { sha: 'ccc', commit: { committer: { date: '2026-12-04T00:00:00Z' } } } },
      }),
    });
    expect(s.updateAvailable).toBe(true);
    expect(s.source).toBe('commit');
    expect(s.latestCommit).toBe('ccc');
  });

  it('skips gracefully when offline (fetch throws)', async () => {
    const s = await checkForUpdate({
      projectDir: projectDir('0.1.0'),
      now: NOW,
      gitInfo: { head: null, headDate: null },
      fetchImpl: async () => { throw new Error('network unreachable'); },
    });
    expect(s.source).toBe('skipped');
    expect(s.updateAvailable).toBe(false);
    expect(renderUpdateStatus(s)).toContain('更新检查已跳过');
    expect(renderUpdateStatus(s)).toContain('Update check skipped');
  });

  it('skips gracefully on malformed responses', async () => {
    const s = await checkForUpdate({
      projectDir: projectDir('0.1.0'),
      now: NOW,
      gitInfo: { head: null, headDate: null },
      fetchImpl: fetchReturning({
        '/releases/latest': { ok: true, status: 200, body: { unexpected: true } },
        '/commits/main': { ok: false, status: 500, body: null },
      }),
    });
    expect(s.source).toBe('skipped');
    expect(s.updateAvailable).toBe(false);
  });

  it('falls back to commit info when no release exists', async () => {
    const s = await checkForUpdate({
      projectDir: projectDir('0.1.0'),
      now: NOW,
      gitInfo: { head: 'aaa', headDate: '2026-12-01T00:00:00Z' },
      fetchImpl: fetchReturning({
        '/releases/latest': { ok: false, status: 404, body: { message: 'Not Found' } },
        '/commits/main': { ok: true, status: 200, body: { sha: 'ddd1234567', commit: { committer: { date: '2026-12-03T00:00:00Z' } } } },
      }),
    });
    expect(s.updateAvailable).toBe(true);
    expect(s.latest).toBe('ddd1234');
    expect(s.url).toContain('/commits/main');
  });

  it('writes update-status.json atomically', async () => {
    const dir = projectDir('0.1.0');
    const s = await checkForUpdate({
      projectDir: dir,
      now: NOW,
      gitInfo: { head: null, headDate: null },
      fetchImpl: async () => { throw new Error('offline'); },
    });
    const dataDir = path.join(dir, 'data');
    const file = writeUpdateStatus(dataDir, s);
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(parsed['current']).toBe('0.1.0');
    expect(parsed['checkedAt']).toBe('2026-12-05T00:00:00.000Z');
    expect(parsed['source']).toBe('skipped');
  });
});
