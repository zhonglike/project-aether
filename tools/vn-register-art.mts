// Register the VN sample art through the M16 governed pipeline and prove
// the license gate behavior: agent-generated art has unverified terms, so
// every file must land in quarantine (menu=unverified), commercial export
// must be blocked, non-commercial export must pass with a manifest.
// Run: ./node_modules/.bin/tsx tools/vn-register-art.mts
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { LibraryStore } from '../packages/asset-library/src/index.js';
import { unverifiedRecord, checkExport } from '../packages/engine-core/src/index.js';

const SAMPLE = 'samples/vn-letters-of-the-tide';
const LIB_DIR = '/tmp/aether-vn-library';
mkdirSync(LIB_DIR, { recursive: true });

const store = new LibraryStore(LIB_DIR);
const artFiles = readdirSync(join(SAMPLE, 'art')).filter((f) => f.endsWith('.webp') || f.endsWith('.png')).sort();
const movieFiles = existsSync(join(SAMPLE, 'movie'))
  ? readdirSync(join(SAMPLE, 'movie')).filter((f) => f.endsWith('.webm')).sort().map((f) => `movie/${f}`)
  : [];
const outcomes = [...artFiles.map((f) => `art/${f}`), ...movieFiles].map((rel) => {
  const name = rel;
  const bytes = readFileSync(join(SAMPLE, rel));
  const outcome = store.importAsset(bytes, name, {
    license: unverifiedRecord(rel.startsWith('movie/')
      ? 'locally generated sample movie (ffmpeg lavfi + MiSans title card); font license terms recorded in VN report'
      : 'agent media generation (Muse media pipeline); generation-result terms unverified'),
    sourceKind: 'ai-generated',
    sourceDetail: 'vn-letters-of-the-tide sample art; see samples/vn-art/generation-evidence.json',
    tags: ['visual-novel', 'sample'],
    category: 'vn-art',
  });
  return { name, ok: outcome.ok, duplicate: outcome.duplicate ?? false, error: outcome.error, assetId: outcome.entry?.assetId, menu: outcome.entry ? store.menuOf(outcome.entry) : undefined };
});

const entries = store.list();
const refs = entries.map((e) => ({ assetId: e.assetId, name: e.name, contentHash: e.contentHash, license: e.license }));
const commercial = checkExport(refs, { commercial: true });
const nonCommercial = checkExport(refs, { commercial: false });

const evidence = {
  evidenceClass: 'local-real (M16 LibraryStore governed import)',
  generatedAt: new Date().toISOString(),
  outcomes,
  counts: store.counts(),
  commercialExport: { ok: commercial.ok, blocked: commercial.blocked.map((b) => b.name) },
  nonCommercialExport: { ok: nonCommercial.ok, checkedCount: nonCommercial.checkedCount, licensesManifest: nonCommercial.licensesManifest },
};
mkdirSync('docs/evidence/vn', { recursive: true });
writeFileSync('docs/evidence/vn/art-registration.json', JSON.stringify(evidence, null, 2));

const allQuarantined = outcomes.every((o) => o.ok && o.menu === 'unverified');
console.log(JSON.stringify({ allQuarantined, counts: evidence.counts, commercialOk: commercial.ok, nonCommercialOk: nonCommercial.ok }, null, 2));
if (!allQuarantined) throw new Error('FAIL: sample art not fully quarantined');
if (commercial.ok) throw new Error('FAIL: commercial export must be blocked for unverified art');
if (!nonCommercial.ok) throw new Error('FAIL: non-commercial export must pass');
console.log('VN art registration PASS');
