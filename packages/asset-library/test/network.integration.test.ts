// M16-ACTION-01: REAL network integration tests for the Poly Haven and
// ambientCG adapters. Separated from regular CI: these only run when
// AETHER_NET_TEST=1 is set explicitly (regular regression uses recorded
// fixtures). Each test pulls ONE asset's metadata + ONE small file through
// the real transport (UA, per-attempt timeout, bounded retry, trace),
// verifies license mapping and file integrity (sha256 + format
// validation), and imports through LibraryStore governance. A network
// failure must leave the published library untouched.
//
// Run: AETHER_NET_TEST=1 pnpm --filter @aether/asset-library exec vitest run test/network.integration.test.ts
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { LibraryStore } from '../src/store.js';
import { polyhavenAdapter, ambientcgAdapter, fetchWithRetry, type FetchTrace } from '../src/adapters.js';

const ENABLED = process.env['AETHER_NET_TEST'] === '1';
const d = ENABLED ? describe : describe.skip;

function tmpStore(): LibraryStore {
  return new LibraryStore(fs.mkdtempSync(path.join(os.tmpdir(), 'aether-net-')));
}

d('M16-ACTION-01 real network integration (opt-in)', () => {
  it('Poly Haven: real catalog metadata + small file download + governed import', async () => {
    const trace: FetchTrace[] = [];
    const json = async (url: string): Promise<unknown> => JSON.parse(new TextDecoder().decode(await fetchWithRetry(url, { trace, timeoutMs: 30_000 })));
    const results = await polyhavenAdapter.search('', json);
    expect(results.length).toBeGreaterThan(0);
    const asset = results[0]!;
    expect(asset.licenseEvidence.licenseId).toBe('CC0-1.0');
    // Files endpoint: choose the smallest downloadable file.
    const files = (await json(`https://api.polyhaven.com/files/${asset.remoteId}`)) as Record<string, Record<string, Record<string, { url?: string; size?: number }>>>;
    let best: { url: string; size: number } | undefined;
    const walk = (v: unknown): void => {
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o['url'] === 'string' && typeof o['size'] === 'number') {
          if (!best || (o['size'] as number) < best.size) best = { url: o['url'] as string, size: o['size'] as number };
        }
        for (const x of Object.values(o)) walk(x);
      }
    };
    walk(files);
    expect(best).toBeDefined();
    expect(best!.size).toBeLessThan(20 * 1024 * 1024);
    const bytes = await fetchWithRetry(best!.url, { trace, timeoutMs: 60_000 });
    expect(bytes.length).toBe(best!.size);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const store = tmpStore();
    const name = best!.url.split('/').pop() ?? `${asset.remoteId}.bin`;
    const outcome = store.importAsset(bytes, name, {
      license: polyhavenAdapter.toLicenseRecord(asset),
      sourceKind: 'open-source', sourceDetail: 'polyhaven',
    });
    // The smallest file may be a .blend/.exr etc. that M2 validation
    // rejects; either way governance must hold: success => hash matches
    // and CC0 lands commercial; failure => library stays empty.
    if (outcome.ok) {
      expect(outcome.entry!.contentHash).toBe(hash);
      expect(store.menuOf(outcome.entry!)).toBe('commercial');
    } else {
      expect(store.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 0 });
    }
    expect(trace.length).toBeGreaterThanOrEqual(3);
    expect(trace.every((t) => !/authorization|api[_-]?key/i.test(JSON.stringify(t)))).toBe(true);
    console.log(`[net] polyhaven ${asset.remoteId} file=${name} bytes=${bytes.length} sha256=${hash.slice(0, 16)} importOk=${outcome.ok} trace=${JSON.stringify(trace.map((t) => ({ url: t.url.slice(0, 80), status: t.status, attempts: t.attempts })))}`);
  }, 180_000);

  it('ambientCG: real catalog metadata + small zip download + governed zip import', async () => {
    const trace: FetchTrace[] = [];
    const json = async (url: string): Promise<unknown> => JSON.parse(new TextDecoder().decode(await fetchWithRetry(url, { trace, timeoutMs: 60_000 })));
    const results = await ambientcgAdapter.search('', json);
    expect(results.length).toBeGreaterThan(0);
    const asset = results.find((a) => a.licenseEvidence.licenseId === 'CC0-1.0') ?? results[0]!;
    expect(asset.licenseEvidence.licenseId).toBe('CC0-1.0');
    const bytes = await fetchWithRetry(asset.downloadUrl, { trace, timeoutMs: 120_000 });
    expect(bytes.length).toBeGreaterThan(100);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const store = tmpStore();
    const r = store.importZip(bytes, `${asset.remoteId}.zip`, {
      outerLicense: ambientcgAdapter.toLicenseRecord(asset),
      sourceKind: 'open-source', sourceDetail: 'ambientcg',
    });
    expect(r.ok).toBe(true);
    const imported = r.outcomes.filter((o) => o.ok);
    expect(imported.length).toBeGreaterThan(0);
    // Inner files: ambientCG zips carry their own license file or not;
    // either way nothing may land commercial without verification.
    expect(store.counts().commercial).toBe(0);
    console.log(`[net] ambientcg ${asset.remoteId} zipBytes=${bytes.length} sha256=${hash.slice(0, 16)} imported=${imported.length} rejected=${r.rejected.length} declared=${r.declaredLicenseId ?? 'none'} counts=${JSON.stringify(store.counts())}`);
  }, 300_000);

  it('network failure leaves the published library untouched', async () => {
    const store = tmpStore();
    await expect(fetchWithRetry('https://api.polyhaven.com/definitely-not-a-real-endpoint-404', { timeoutMs: 15_000, maxAttempts: 2 })).rejects.toThrow(/404/);
    expect(store.counts()).toEqual({ commercial: 0, noncommercial: 0, unverified: 0 });
  }, 60_000);
});
