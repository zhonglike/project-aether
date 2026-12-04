// F10 doctor tests: healthy fixture passes; each broken fixture is
// reported itemized; doctor is read-only (tree hash unchanged).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { layerFromCatalog, unverifiedRecord, type LicenseRecord } from '@aether/engine-core';
import { runDoctor, collectAssetRefs, parseJsonc } from '../src/doctor.js';

const ASSET_ID = 'asset-1111-2222-3333-444455556666';
const HASH = 'a'.repeat(64);

function commercialRecord(): LicenseRecord {
  return {
    asset: layerFromCatalog('CC0-1.0'),
    author: 'Fixture Author',
    sourceUrl: 'https://example.org/asset/1',
    acquiredAt: '2026-12-04T00:00:00.000Z',
    modificationHistory: [],
  };
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function buildFixture(root: string, mutate?: (root: string) => void): void {
  write(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', private: true, packageManager: 'pnpm@12.0.0' }));
  write(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
  write(path.join(root, 'tsconfig.base.json'), '{\n  // base config\n  "compilerOptions": { "strict": true, },\n}\n');
  write(path.join(root, 'packages/core/package.json'), JSON.stringify({ name: '@fixture/core', version: '0.1.0' }));
  write(path.join(root, 'packages/core/tsconfig.json'), JSON.stringify({ extends: '../../tsconfig.base.json' }));
  write(path.join(root, 'packages/app/package.json'), JSON.stringify({ name: '@fixture/app', version: '0.1.0', dependencies: { '@fixture/core': 'workspace:*' } }));
  write(path.join(root, 'packages/core/test/core.test.ts'), "import { it, expect } from 'vitest';\nit('x', () => expect(1).toBe(1));\n");
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  write(path.join(root, 'library/index.json'), JSON.stringify({
    version: 1,
    entries: [{ assetId: ASSET_ID, name: 'rock.glb', contentHash: HASH, license: commercialRecord(), dependencies: [], missingDependencies: [] }],
  }));
  write(path.join(root, 'scenes/main.json'), JSON.stringify({
    entities: { e1: { components: { MeshRenderer: { mesh: { assetId: ASSET_ID, contentHash: HASH } } } } },
  }));
  mutate?.(root);
}

function treeHash(root: string): string {
  const h = createHash('sha256');
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else { h.update(path.relative(root, full)); h.update(fs.readFileSync(full)); }
    }
  };
  walk(root);
  return h.digest('hex');
}

const fakeVersions = (cmd: string) => (cmd === 'pnpm' ? '12.26.0' : cmd.startsWith('python') ? 'Python 3.12.3' : null);

let tmp: string;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-doctor-')); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function fixture(name: string, mutate?: (root: string) => void): string {
  const root = path.join(tmp, name);
  buildFixture(root, mutate);
  return root;
}

describe('F10 doctor', () => {
  it('F10-T01 healthy fixture passes with exit 0 and full inventory', () => {
    const root = fixture('healthy');
    const report = runDoctor({ projectDir: root, runVersion: fakeVersions });
    expect(report.exitCode).toBe(0);
    expect(report.errorCount).toBe(0);
    expect(report.licenseSummary).toEqual({ commercial: 1, noncommercial: 0, unverified: 0, total: 1 });
    expect(report.testInventory!.unit).toBe(1);
    expect(report.checks.find((c) => c.id === 'assets.refs')!.detail).toContain('1 references');
  });

  it('F10-T02 missing workspace dependency is reported', () => {
    const root = fixture('missing-dep', (r) => {
      write(path.join(r, 'packages/app/package.json'), JSON.stringify({ name: '@fixture/app', dependencies: { '@fixture/ghost': 'workspace:*' } }));
    });
    const report = runDoctor({ projectDir: root, runVersion: fakeVersions });
    expect(report.exitCode).toBe(1);
    const check = report.checks.find((c) => c.id === 'deps.workspace-links')!;
    expect(check.findings.some((f) => f.message.includes('@fixture/ghost'))).toBe(true);
  });

  it('F10-T03 bad config (malformed package.json + tsconfig) is reported', () => {
    const root = fixture('bad-config', (r) => {
      write(path.join(r, 'packages/core/package.json'), '{ not json');
      write(path.join(r, 'packages/core/tsconfig.json'), '{ "compilerOptions": ');
    });
    const report = runDoctor({ projectDir: root, runVersion: fakeVersions });
    expect(report.exitCode).toBe(1);
    expect(report.checks.find((c) => c.id === 'structure.workspace')!.findings.length).toBeGreaterThan(0);
    expect(report.checks.find((c) => c.id === 'config.tsconfig')!.findings.length).toBeGreaterThan(0);
  });

  it('F10-T04 dangling asset reference and stale hash are reported', () => {
    const root = fixture('dangling', (r) => {
      write(path.join(r, 'scenes/main.json'), JSON.stringify({
        entities: {
          e1: { components: { MeshRenderer: { mesh: { assetId: 'asset-missing-0000', contentHash: HASH } } } },
          e2: { components: { MeshRenderer: { mesh: { assetId: ASSET_ID, contentHash: 'b'.repeat(64) } } } },
        },
      }));
    });
    const report = runDoctor({ projectDir: root, runVersion: fakeVersions });
    expect(report.exitCode).toBe(1);
    const findings = report.checks.find((c) => c.id === 'assets.refs')!.findings;
    expect(findings.some((f) => f.message.includes('missing asset asset-missing-0000'))).toBe(true);
    expect(findings.some((f) => f.message.includes('stale contentHash'))).toBe(true);
  });

  it('F10-T05 quarantined license is reported; strict mode fails on it', () => {
    const root = fixture('quarantine', (r) => {
      write(path.join(r, 'library/index.json'), JSON.stringify({
        version: 1,
        entries: [{ assetId: ASSET_ID, name: 'mystery.glb', contentHash: HASH, license: unverifiedRecord({ author: '', sourceUrl: '' }), dependencies: [], missingDependencies: [] }],
      }));
    });
    const report = runDoctor({ projectDir: root, runVersion: fakeVersions });
    expect(report.licenseSummary!.unverified).toBe(1);
    const findings = report.checks.find((c) => c.id === 'assets.license')!.findings;
    expect(findings.some((f) => f.message.includes(ASSET_ID) && f.message.includes('quarantined'))).toBe(true);
    expect(report.exitCode).toBe(0); // warning-level by default
    expect(runDoctor({ projectDir: root, runVersion: fakeVersions, strict: true }).exitCode).toBe(1);
  });

  it('F10-T06 doctor is read-only: fixture tree hash unchanged', () => {
    const root = fixture('readonly', (r) => {
      write(path.join(r, 'scenes/main.json'), JSON.stringify({ entities: { e1: { components: { MeshRenderer: { mesh: { assetId: 'gone' } } } } } }));
    });
    const before = treeHash(root);
    runDoctor({ projectDir: root, runVersion: fakeVersions });
    expect(treeHash(root)).toBe(before);
  });

  it('F10-T07 missing project dir -> exit 2; missing pnpm -> error with suggestion', () => {
    expect(runDoctor({ projectDir: path.join(tmp, 'nope') }).exitCode).toBe(2);
    const root = fixture('no-pnpm');
    const report = runDoctor({ projectDir: root, runVersion: () => null });
    const f = report.checks.find((c) => c.id === 'env.pnpm')!.findings[0]!;
    expect(f.severity).toBe('error');
    expect(f.suggestion).toContain('pnpm');
  });

  it('F10-T08 helpers: collectAssetRefs and parseJsonc', () => {
    const refs = collectAssetRefs({ a: [{ assetId: 'x', contentHash: 'h' }, { assetId: '' }, { assetId: 'y' }] });
    expect(refs).toEqual([{ assetId: 'x', contentHash: 'h' }, { assetId: 'y', contentHash: undefined }]);
    expect(parseJsonc('{ // c\n "a": 1, }')).toEqual({ a: 1 });
  });
});
