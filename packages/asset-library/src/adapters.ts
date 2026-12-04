// M16 open-source asset adapters (Poly Haven / ambientCG / Kenney /
// Quaternius). Each adapter maps source metadata to a LicenseRecord from
// the source's own per-asset license evidence — never from the site name
// alone. Metadata mapping is pure and fixture-tested; the network transport
// is injectable (tests run offline on recorded samples, labeled as such).
// Downloads always land through LibraryStore.importAsset (staging flow).
import { layerFromCatalog, unverifiedRecord, type LicenseRecord } from '@aether/engine-core';

export interface RemoteAsset {
  provider: string;
  remoteId: string;
  name: string;
  author: string;
  pageUrl: string;
  downloadUrl: string;
  format: string;
  category: string;
  tags: string[];
  /** License evidence as reported by the source for THIS asset. */
  licenseEvidence: {
    licenseId?: string;
    licenseUrl?: string;
    /** Raw license text/name string from the source, when present. */
    raw?: string;
  };
  byteLength?: number;
}

export type Transport = (url: string) => Promise<Uint8Array>;
export type JsonTransport = (url: string) => Promise<unknown>;

export const AETHER_USER_AGENT = 'Aether/0.1 (Project Aether asset library; +https://github.com/zhonglike/project-aether)';

export interface FetchTrace {
  url: string;
  attempts: number;
  status?: number;
  bytes?: number;
  durationMs: number;
  error?: string;
}

/**
 * M16-ACTION-01: traceable fetch with bounded retries. Retries only
 * transient failures (network error, timeout, HTTP 5xx/429); 4xx fails
 * immediately. Every attempt carries the Aether UA and its own timeout.
 * The trace records URL/attempts/status/bytes — never credentials (these
 * public sources need none, and headers are never logged).
 */
export async function fetchWithRetry(
  url: string,
  opts: { timeoutMs?: number; maxAttempts?: number; backoffMs?: number; trace?: FetchTrace[] } = {},
): Promise<Uint8Array> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxAttempts = opts.maxAttempts ?? 3;
  const backoffMs = opts.backoffMs ?? 500;
  const t0 = Date.now();
  let lastError = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': AETHER_USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        opts.trace?.push({ url, attempts: attempt, status: res.status, bytes: bytes.length, durationMs: Date.now() - t0 });
        return bytes;
      }
      lastError = `HTTP ${res.status}`;
      opts.trace?.push({ url, attempts: attempt, status: res.status, durationMs: Date.now() - t0, error: lastError });
      if (res.status < 500 && res.status !== 429) break; // permanent
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      opts.trace?.push({ url, attempts: attempt, durationMs: Date.now() - t0, error: lastError });
    }
    if (attempt < maxAttempts) await new Promise((r) => setTimeout(r, backoffMs * attempt));
  }
  throw new Error(`download failed for ${url}: ${lastError} (attempts ${maxAttempts})`);
}

export const defaultTransport: Transport = async (url) => fetchWithRetry(url);

export const defaultJsonTransport: JsonTransport = async (url) => {
  const bytes = await fetchWithRetry(url);
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
};

export interface SourceAdapter {
  id: string;
  displayName: string;
  homepage: string;
  /** Map one raw source metadata object to a RemoteAsset (pure). */
  mapAsset(raw: Record<string, unknown>): RemoteAsset;
  /** Build the license record from the asset's own license evidence (pure). */
  toLicenseRecord(asset: RemoteAsset): LicenseRecord;
  /** Search the source catalog (network via injected transport). */
  search(query: string, json: JsonTransport): Promise<RemoteAsset[]>;
}

function licenseFromEvidence(asset: RemoteAsset, verifiedBy: string): LicenseRecord {
  const ev = asset.licenseEvidence;
  if (ev.licenseId) {
    const layer = layerFromCatalog(ev.licenseId, 'verified');
    if (ev.licenseUrl) layer.licenseUrl = ev.licenseUrl;
    return {
      asset: layer,
      author: asset.author,
      sourceUrl: asset.pageUrl,
      ...(asset.author ? { attributionText: `${asset.name} by ${asset.author} (${asset.provider})` } : {}),
      acquiredAt: new Date().toISOString(),
      verifiedBy,
      modificationHistory: [],
    };
  }
  return unverifiedRecord({
    author: asset.author,
    sourceUrl: asset.pageUrl,
    asset: {
      licenseId: 'unknown',
      licenseName: ev.raw ?? 'Unknown license',
      terms: { commercialUse: 'unknown', attributionRequired: false, shareAlike: false, modificationsAllowed: 'unknown', redistributionAllowed: 'unknown', embedInCommercialGame: 'unknown', restrictions: [] },
      verification: 'unverified',
      verificationNote: ev.raw ? `source reports "${ev.raw}" but no catalog license id could be confirmed` : 'source provided no per-asset license evidence',
    } as LicenseRecord['asset'],
  });
}

// ---------------------------------------------------------------- Poly Haven
// API: GET https://api.polyhaven.com/assets?t=models|hdris|textures
// Poly Haven publishes all assets under CC0 (their license page); the API
// response carries no per-asset license field, so verification rests on the
// site license statement recorded per asset with its URL.
export const polyhavenAdapter: SourceAdapter = {
  id: 'polyhaven',
  displayName: 'Poly Haven',
  homepage: 'https://polyhaven.com',
  mapAsset(raw) {
    const id = String(raw['id'] ?? '');
    const type = Number(raw['type'] ?? 2);
    // Real API type codes (verified 2026-12-04): 0=HDRIs, 1=Textures, 2=Models.
    const kind = type === 0 ? 'hdri' : type === 1 ? 'texture' : 'model';
    // Real API authors is an object {name: role}; fixtures may use an array.
    const authorsRaw = raw['authors'];
    const author = Array.isArray(authorsRaw)
      ? (authorsRaw as string[]).join(', ')
      : authorsRaw && typeof authorsRaw === 'object'
        ? Object.keys(authorsRaw as Record<string, unknown>).join(', ')
        : '';
    return {
      provider: 'polyhaven',
      remoteId: id,
      name: String(raw['name'] ?? id),
      author,
      pageUrl: `https://polyhaven.com/a/${id}`,
      downloadUrl: `https://api.polyhaven.com/files/${id}`,
      format: kind === 'model' ? 'glb' : 'hdr',
      category: kind,
      tags: Array.isArray(raw['tags']) ? (raw['tags'] as string[]) : [],
      licenseEvidence: { licenseId: 'CC0-1.0', licenseUrl: 'https://polyhaven.com/license', raw: 'CC0 (site license statement)' },
    };
  },
  toLicenseRecord(asset) {
    return licenseFromEvidence(asset, 'adapter:polyhaven');
  },
  async search(query, json) {
    const data = (await json('https://api.polyhaven.com/assets?t=models')) as Record<string, Record<string, unknown>>;
    const q = query.toLowerCase();
    return Object.entries(data)
      .map(([id, v]) => this.mapAsset({ ...v, id }))
      .filter((a) => !q || a.name.toLowerCase().includes(q) || a.tags.some((t) => t.toLowerCase().includes(q)));
  },
};

// ---------------------------------------------------------------- ambientCG
// API: GET https://ambientcg.com/api/v2/full_json?type=Material,HDRi,3DModel&include=downloadData
// Real API (verified 2026-12-04) carries NO per-asset license field;
// ambientCG publishes all assets under CC0 per its license page
// (https://docs.ambientcg.com/license/), recorded per asset with its URL
// like Poly Haven. If a per-asset license field ever appears it wins.
export const ambientcgAdapter: SourceAdapter = {
  id: 'ambientcg',
  displayName: 'ambientCG',
  homepage: 'https://ambientcg.com',
  mapAsset(raw) {
    const id = String(raw['assetId'] ?? '');
    const dataType = String(raw['dataType'] ?? '');
    const lic = (raw['license'] as Record<string, unknown> | undefined) ?? {};
    const licenseName = String(lic['name'] ?? raw['licenseName'] ?? '');
    const licenseId = licenseName ? (/cc0/i.test(licenseName) ? 'CC0-1.0' : undefined) : 'CC0-1.0';
    // Real download data: downloadFolders.default...zip.downloads[] with
    // fullDownloadPath + size; pick the smallest zip.
    let downloadUrl = String(raw['downloadUrl'] ?? '');
    let byteLength: number | undefined;
    const folders = raw['downloadFolders'] as Record<string, unknown> | null | undefined;
    const def = folders?.['default'] as Record<string, unknown> | undefined;
    const cats = def?.['downloadFiletypeCategories'] as Record<string, unknown> | undefined;
    const zipCat = cats?.['zip'] as Record<string, unknown> | undefined;
    const downloads = (zipCat?.['downloads'] as Record<string, unknown>[] | undefined) ?? [];
    for (const dl of downloads) {
      const size = typeof dl['size'] === 'number' ? (dl['size'] as number) : undefined;
      const url = String(dl['fullDownloadPath'] ?? dl['downloadLink'] ?? '');
      if (url && (byteLength === undefined || (size !== undefined && size < byteLength))) {
        downloadUrl = url; byteLength = size;
      }
    }
    if (!downloadUrl) downloadUrl = `https://ambientcg.com/get?file=${id}.zip`;
    return {
      provider: 'ambientcg',
      remoteId: id,
      name: String(raw['displayName'] ?? id),
      author: String(raw['author'] ?? 'ambientCG'),
      pageUrl: `https://ambientcg.com/view?id=${id}`,
      downloadUrl,
      ...(byteLength !== undefined ? { byteLength } : {}),
      format: dataType === 'HDRi' ? 'hdr' : 'zip',
      category: dataType.toLowerCase(),
      tags: Array.isArray(raw['tags']) ? (raw['tags'] as string[]) : [],
      licenseEvidence: {
        ...(licenseId ? { licenseId } : {}),
        raw: licenseName || 'CC0 (site license statement)',
        licenseUrl: 'https://docs.ambientcg.com/license/',
      },
    };
  },
  toLicenseRecord(asset) {
    return licenseFromEvidence(asset, 'adapter:ambientcg');
  },
  async search(query, json) {
    const data = (await json('https://ambientcg.com/api/v2/full_json?type=Material,HDRi,3DModel&include=downloadData')) as { foundAssets?: Record<string, unknown>[] };
    const q = query.toLowerCase();
    return (data.foundAssets ?? [])
      .map((v) => this.mapAsset(v))
      .filter((a) => !q || a.name.toLowerCase().includes(q));
  },
};

// ---------------------------------------------------------------- Kenney
// No public API: kenney.nl lists asset packs, each with its own license
// statement (CC0 for most packs). The adapter maps recorded pack metadata;
// packs without an explicit license statement stay unverified.
export const kenneyAdapter: SourceAdapter = {
  id: 'kenney',
  displayName: 'Kenney',
  homepage: 'https://kenney.nl/assets',
  mapAsset(raw) {
    const slug = String(raw['slug'] ?? '');
    const licenseName = String(raw['license'] ?? '');
    const licenseId = /^cc0/i.test(licenseName) ? 'CC0-1.0' : /cc by/i.test(licenseName) ? 'CC-BY-4.0' : undefined;
    return {
      provider: 'kenney',
      remoteId: slug,
      name: String(raw['name'] ?? slug),
      author: 'Kenney',
      pageUrl: `https://kenney.nl/assets/${slug}`,
      downloadUrl: String(raw['downloadUrl'] ?? ''),
      format: 'zip',
      category: String(raw['category'] ?? 'pack'),
      tags: Array.isArray(raw['tags']) ? (raw['tags'] as string[]) : [],
      licenseEvidence: { ...(licenseId ? { licenseId } : {}), ...(licenseName ? { raw: licenseName } : {}) },
    };
  },
  toLicenseRecord(asset) {
    return licenseFromEvidence(asset, 'adapter:kenney');
  },
  async search(query, _json) {
    // No catalog API: search operates over the recorded pack index only.
    const q = query.toLowerCase();
    return KENNEY_PACK_INDEX.map((p) => this.mapAsset(p)).filter((a) => !q || a.name.toLowerCase().includes(q));
  },
};

/** Recorded Kenney pack index sample (license per pack page statement). */
export const KENNEY_PACK_INDEX: Record<string, unknown>[] = [
  { slug: 'platformer-kit', name: 'Platformer Kit', license: 'CC0', category: '3d', tags: ['platformer', 'low-poly'] },
  { slug: 'tower-defense-kit', name: 'Tower Defense Kit', license: 'CC0', category: '3d', tags: ['tower-defense'] },
  { slug: 'nature-kit', name: 'Nature Kit', license: 'CC0', category: '3d', tags: ['nature', 'trees'] },
  { slug: 'unlicensed-sample-pack', name: 'Sample Pack (license not stated)', category: '3d', tags: [] },
];

// ---------------------------------------------------------------- Quaternius
// quaternius.com packs: licenses vary per pack (CC0 and CC-BY both occur),
// so the per-pack statement is mandatory evidence.
export const quaterniusAdapter: SourceAdapter = {
  id: 'quaternius',
  displayName: 'Quaternius',
  homepage: 'https://quaternius.com',
  mapAsset(raw) {
    const slug = String(raw['slug'] ?? '');
    const licenseName = String(raw['license'] ?? '');
    const licenseId = /^cc0/i.test(licenseName) ? 'CC0-1.0'
      : /cc by-nc/i.test(licenseName) ? 'CC-BY-NC-4.0'
      : /cc by/i.test(licenseName) ? 'CC-BY-4.0'
      : undefined;
    return {
      provider: 'quaternius',
      remoteId: slug,
      name: String(raw['name'] ?? slug),
      author: 'Quaternius',
      pageUrl: `https://quaternius.com/packs/${slug}.html`,
      downloadUrl: String(raw['downloadUrl'] ?? ''),
      format: 'zip',
      category: String(raw['category'] ?? 'pack'),
      tags: Array.isArray(raw['tags']) ? (raw['tags'] as string[]) : [],
      licenseEvidence: { ...(licenseId ? { licenseId } : {}), ...(licenseName ? { raw: licenseName } : {}) },
    };
  },
  toLicenseRecord(asset) {
    return licenseFromEvidence(asset, 'adapter:quaternius');
  },
  async search(query, _json) {
    const q = query.toLowerCase();
    return QUATERNIUS_PACK_INDEX.map((p) => this.mapAsset(p)).filter((a) => !q || a.name.toLowerCase().includes(q));
  },
};

/** Recorded Quaternius pack index sample (license per pack page statement). */
export const QUATERNIUS_PACK_INDEX: Record<string, unknown>[] = [
  { slug: 'ultimate-animated-animals', name: 'Ultimate Animated Animals', license: 'CC0', category: 'animals', tags: ['animated'] },
  { slug: 'medieval-village-pack', name: 'Medieval Village Pack', license: 'CC BY', category: 'buildings', tags: ['medieval'] },
  { slug: 'unverified-sample-pack', name: 'Sample Pack (license not stated)', category: 'props', tags: [] },
];

export const ALL_ADAPTERS: SourceAdapter[] = [polyhavenAdapter, ambientcgAdapter, kenneyAdapter, quaterniusAdapter];

export function adapterById(id: string): SourceAdapter | undefined {
  return ALL_ADAPTERS.find((a) => a.id === id);
}
