// G15-A R-11 drift check: TS protocol surface vs Rust authority crate.
//
// Compares, and exits 1 with a printed diff list on any drift:
//  1. Error codes: TS ERR (errors.ts) + RACING_ERR (racing.ts, reachable
//     through the ported racing.* subset) must appear as string literals
//     in native/crates/aether-authority/src. Domain codes of fully
//     unported families (rpg/cards/rts/voxel/rhythm) are excused via the
//     command matrix: Rust answers UNKNOWN_COMMAND before reaching them.
//  2. Command types: capability-manifest set == command-matrix set, and
//     every ported type string appears in the Rust authority sources.
//  3. WAL hash constants: GENESIS_HASH (64 zeros), segment name format
//     wal-%06d.log, computeRecordHash formulas (legacy + epoch forms),
//     extracted from packages/engine-core/src/wal.ts and searched in Rust.
//  4. Canonical float spec document exists with its key rules
//     (docs/g15a/CANONICAL_FLOAT_SPEC.md).
//
// While the Rust authority is still a skeleton this reports the missing
// surface as drift (exit 1) — that is the expected A2 starting state;
// the check turns green as the Rust port lands.
//
// Usage: ./node_modules/.bin/tsx native/tools/drift-check.mts
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ERR, RACING_ERR, RPG_ERR, CARDS_ERR, RTS_ERR, VOX_ERR, RHY_ERR,
} from '../../packages/engine-core/src/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MANIFEST_PATH = join(ROOT, 'docs/ai-authoring/capability-manifest.json');
const MATRIX_PATH = join(ROOT, 'native/command-matrix.json');
const RUST_AUTHORITY_SRC = join(ROOT, 'native/crates/aether-authority/src');
const RUST_IPC_SRC = join(ROOT, 'native/crates/aether-ipc/src');
const WAL_TS = join(ROOT, 'packages/engine-core/src/wal.ts');
const FLOAT_SPEC = join(ROOT, 'docs/g15a/CANONICAL_FLOAT_SPEC.md');

function readRustSources(dir: string): { files: string[]; text: string } {
  const files: string[] = [];
  let text = '';
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.rs') || name.endsWith('.json')) {
        files.push(p);
        text += readFileSync(p, 'utf8') + '\n';
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { files, text };
}

/** SCREAMING_SNAKE string literals in Rust sources (candidate protocol codes). */
function rustCodeLiterals(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/"([A-Z][A-Z0-9_]{2,})"/g)) out.add(m[1]!);
  return out;
}

function main(): void {
  const problems: string[] = [];
  const notes: string[] = [];

  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as {
    commands: { type: string }[];
  };
  const manifestTypes = new Set(manifest.commands.map((c) => c.type));

  // --- Matrix vs manifest -------------------------------------------------
  let portedTypes: string[] = [];
  const unportedFamilies = new Set<string>();
  if (!existsSync(MATRIX_PATH)) {
    problems.push('native/command-matrix.json missing (run native/tools/command-matrix.mts)');
  } else {
    const matrix = JSON.parse(readFileSync(MATRIX_PATH, 'utf8')) as {
      commands: { type: string; status: string }[];
    };
    const matrixTypes = new Set(matrix.commands.map((c) => c.type));
    for (const t of manifestTypes) if (!matrixTypes.has(t)) problems.push(`matrix missing command ${t}`);
    for (const t of matrixTypes) if (!manifestTypes.has(t)) problems.push(`matrix has unknown command ${t}`);
    portedTypes = matrix.commands.filter((c) => c.status === 'ported').map((c) => c.type);
    const familyStatus = new Map<string, { ported: number; total: number }>();
    for (const c of matrix.commands) {
      const fam = c.type.split('.')[0]!;
      const e = familyStatus.get(fam) ?? { ported: 0, total: 0 };
      e.total += 1;
      if (c.status === 'ported') e.ported += 1;
      familyStatus.set(fam, e);
    }
    for (const [fam, e] of familyStatus) if (e.ported === 0) unportedFamilies.add(fam);
    notes.push(`matrix: ${matrix.commands.length} commands, ${portedTypes.length} ported, unported families: ${[...unportedFamilies].sort().join(', ')}`);
  }

  // --- Rust sources ---------------------------------------------------------
  const rust = readRustSources(RUST_AUTHORITY_SRC);
  const rustIpc = readRustSources(RUST_IPC_SRC);
  notes.push(`rust authority sources: ${rust.files.length} file(s); ipc sources: ${rustIpc.files.length} file(s)`);
  const rustCodes = rustCodeLiterals(rust.text + '\n' + rustIpc.text);

  // --- Error codes ------------------------------------------------------------
  const coreCodes = Object.values(ERR);
  const racingCodes = Object.values(RACING_ERR);
  const requiredCodes = [...coreCodes, ...racingCodes];
  const missingCodes = requiredCodes.filter((c) => !rustCodes.has(c));
  if (missingCodes.length > 0) {
    problems.push(`error codes missing from Rust authority sources (${missingCodes.length}/${requiredCodes.length}): ${missingCodes.join(', ')}`);
  } else {
    notes.push(`error codes: all ${requiredCodes.length} ERR+RACING_ERR codes present in Rust sources`);
  }
  // Fully-unported domain families: excused via matrix registration.
  const familyCodes: [string, string[]][] = [
    ['rpg', Object.values(RPG_ERR)], ['cards', Object.values(CARDS_ERR)],
    ['rts', Object.values(RTS_ERR)], ['voxel', Object.values(VOX_ERR)],
    ['rhythm', Object.values(RHY_ERR)],
  ];
  for (const [fam, codes] of familyCodes) {
    if (unportedFamilies.has(fam)) {
      notes.push(`${fam}: ${codes.length} domain codes excused (family fully unported; Rust answers UNKNOWN_COMMAND)`);
    } else {
      const missing = codes.filter((c) => !rustCodes.has(c));
      if (missing.length > 0) problems.push(`${fam} domain codes missing from Rust sources: ${missing.join(', ')}`);
    }
  }
  const tsAllCodes = new Set([...requiredCodes, ...familyCodes.flatMap(([, c]) => c)]);
  const rustOnlyCodes = [...rustCodes].filter((c) => !tsAllCodes.has(c));
  if (rustOnlyCodes.length > 0) {
    notes.push(`rust-only SCREAMING literals (not TS protocol codes; review if they become protocol surface): ${rustOnlyCodes.join(', ')}`);
  }

  // --- Ported command type strings ----------------------------------------------
  const missingTypes = portedTypes.filter((t) => !rust.text.includes(`"${t}"`));
  if (missingTypes.length > 0) {
    problems.push(`ported command types missing from Rust authority sources (${missingTypes.length}/${portedTypes.length}): ${missingTypes.join(', ')}`);
  } else if (portedTypes.length > 0) {
    notes.push(`command types: all ${portedTypes.length} ported types present in Rust sources`);
  }

  // --- WAL hash constants ---------------------------------------------------------
  const walTs = readFileSync(WAL_TS, 'utf8');
  const genesisMatch = /GENESIS_HASH\s*=\s*'0'\.repeat\((\d+)\)/.exec(walTs);
  const genesisZeros = genesisMatch ? Number(genesisMatch[1]) : 0;
  if (genesisZeros !== 64) problems.push(`wal.ts GENESIS_HASH repeat count ${genesisZeros} != 64 (TS baseline changed?)`);
  const genesisLiteral = '0'.repeat(64);
  if (!rust.text.includes(genesisLiteral) && !/GENESIS/.test(rust.text)) {
    problems.push('GENESIS_HASH (64 zeros) not found in Rust authority sources');
  }
  if (!/padStart\(6/.test(walTs) || !walTs.includes('wal-')) {
    problems.push('wal.ts segmentName format changed (expected wal- + padStart(6) + .log)');
  }
  if (!rust.text.includes('wal-') || !/(06|padStart|format!.*06)/.test(rust.text)) {
    problems.push('segment name format wal-%06d.log not found in Rust authority sources');
  }
  const legacyFormula = '${prevHash}:${logSeq}:${canonicalStringify(record)}';
  const epochFormula = '${prevHash}:${logSeq}:e${epoch}:${canonicalStringify(record)}';
  if (!walTs.includes(legacyFormula) || !walTs.includes(epochFormula)) {
    problems.push('wal.ts computeRecordHash formulas changed from the A2 baseline');
  }
  // Rust equivalents: a colon-joined prevHash/logSeq/canonical hash input,
  // with the epoch form carrying an 'e<epoch>' segment.
  if (!/(prev_hash|prevHash)/.test(rust.text) || !/(log_seq|logSeq)/.test(rust.text)) {
    problems.push('computeRecordHash inputs (prevHash/logSeq) not found in Rust authority sources');
  }
  if (!/e\{|e%|":e|e\$\{/.test(rust.text)) {
    problems.push('computeRecordHash epoch form (:e<epoch>: segment) not found in Rust authority sources');
  }

  // --- Canonical float spec ---------------------------------------------------------
  if (!existsSync(FLOAT_SPEC)) {
    problems.push('docs/g15a/CANONICAL_FLOAT_SPEC.md missing');
  } else {
    const spec = readFileSync(FLOAT_SPEC, 'utf8');
    for (const token of ['NaN', 'Infinity', '-0', '1e21', '1e-6', 'Number::toString']) {
      if (!spec.includes(token)) problems.push(`CANONICAL_FLOAT_SPEC.md missing required rule token: ${token}`);
    }
    if (!/次正规|subnormal/i.test(spec)) problems.push('CANONICAL_FLOAT_SPEC.md missing subnormal rule');
    if (!/最近偶数|round-to-nearest-even/.test(spec)) problems.push('CANONICAL_FLOAT_SPEC.md missing rounding rule');
  }

  for (const n of notes) console.log(`  note: ${n}`);
  if (problems.length > 0) {
    console.error(`drift-check: FAIL (${problems.length} drift item(s))`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('drift-check: PASS (TS protocol surface == Rust authority surface)');
}

main();
