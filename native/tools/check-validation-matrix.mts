// G15-A A4 LOAD GAP drift check: the committed validation matrix
// (native/validation-matrix.json) must match a fresh extraction from
// the TS sources, and every item must have a Rust counterpart (or an
// explicit load-unreachable record). A TS validator gaining a new
// check without a matrix update + Rust port fails here.
//
// Usage: ./node_modules/.bin/tsx native/tools/check-validation-matrix.mts
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMatrix } from './gen-validation-matrix.mts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MATRIX_PATH = join(ROOT, 'native/validation-matrix.json');

const fresh = buildMatrix();
const committed = JSON.parse(readFileSync(MATRIX_PATH, 'utf8')) as {
  summary: Record<string, number>;
  items: Array<Record<string, unknown>>;
};

const key = (it: Record<string, unknown>): string =>
  `${it['domain']}|${it['check']}|${it['message']}|${it['domainCode'] ?? ''}|${it['tsCode']}|${it['rustLocation']}`;

const freshKeys = new Map(fresh.items.map((it) => [key(it as unknown as Record<string, unknown>), it]));
const committedKeys = new Map(committed.items.map((it) => [key(it), it]));

let fail = 0;
for (const [k, it] of freshKeys) {
  if (!committedKeys.has(k)) {
    console.log(`DRIFT new/changed TS validation item not in matrix: ${it.id} [${it.domainCode ?? it.tsCode}] ${it.message} (${it.tsLocation}) -> ${it.rustLocation}`);
    fail = 1;
  }
}
for (const [k, it] of committedKeys) {
  if (!freshKeys.has(k)) {
    console.log(`DRIFT matrix item no longer extracted from TS: ${String(it['id'])} ${String(it['message'])}`);
    fail = 1;
  }
}
for (const it of fresh.items) {
  if (it.rustLocation === 'MISSING') {
    console.log(`MISSING Rust counterpart: ${it.id} [${it.domainCode ?? it.tsCode}] ${it.message} (${it.tsLocation})`);
    fail = 1;
  }
}
if (fail === 0) {
  console.log(
    `validation-matrix: PASS (${fresh.items.length} items; ` +
      Object.entries(fresh.summary)
        .filter(([k]) => k !== 'total' && k !== 'missing')
        .map(([k, v]) => `${k}=${v}`)
        .join(' ') +
      ')',
  );
} else {
  console.log('validation-matrix: FAIL (regenerate with gen-validation-matrix.mts after porting)');
}
process.exit(fail);
