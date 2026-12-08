// G15-A A4 LOAD GAP: machine-readable load-validation matrix generator.
//
// Extracts every load-path validation item from the TS sources
// (serialize.ts structure/migration checks + the six deep-validation
// domains RPG/Cards/Racing/RTS/Voxel/Rhythm), records its TS
// rejection code (scene-level code + embedded domain code when the
// message carries one), and locates the Rust counterpart by matching
// the normalized message template against the Rust string literals in
// aether-scene. Items without a Rust match are recorded as MISSING.
//
// Usage:
//   ./node_modules/.bin/tsx native/tools/gen-validation-matrix.mts
//     (writes native/validation-matrix.json)
// Drift enforcement lives in check-validation-matrix.mts (CI).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TS_DIR = join(ROOT, 'packages/engine-core/src');
const RUST_FILES = [
  'native/crates/aether-scene/src/lib.rs',
  'native/crates/aether-scene/src/deep.rs',
  'native/crates/aether-scene/src/deep/rpg.rs',
  'native/crates/aether-scene/src/deep/cards.rs',
  'native/crates/aether-scene/src/deep/racing.rs',
  'native/crates/aether-scene/src/deep/rts.rs',
  'native/crates/aether-scene/src/deep/voxel.rs',
  'native/crates/aether-scene/src/deep/rhythm.rs',
];

export interface MatrixItem {
  id: string;
  domain: string;
  check: string;
  tsCode: string;
  domainCode: string | null;
  message: string;
  tsLocation: string;
  rustLocation: string;
}

const DOMAIN_FILES: Record<string, { file: string; functions: string[] }> = {
  structure: {
    file: 'serialize.ts',
    functions: ['deserializeScene', 'validateSceneData', 'migrateToCurrent'],
  },
  rpg: {
    file: 'rpg.ts',
    functions: [
      'validateStatsShape', 'validateMods', 'validateRpgDatabase',
      'validateInstanceLocation', 'validateRpgWorld', 'validateRpgActor',
      'validateRpgBattle', 'validateRpgNpc', 'validateRpgEnemy',
    ],
  },
  cards: {
    file: 'cards.ts',
    functions: ['validateCardsDatabase', 'validateCardsMatch', 'validateCardsWorld', 'validateCardsSeat'],
  },
  racing: {
    file: 'racing.ts',
    functions: [
      'validateVehicleTuning', 'validateTrackDef', 'validateRacingDatabase',
      'validateRacingEntry', 'validateRaceState', 'validateRacingWorld',
    ],
  },
  rts: {
    file: 'rts.ts',
    functions: [
      'checkFinite', 'checkIntRange', 'checkPositive', 'validateCellList',
      'validateRtsDatabase', 'validateRtsMatchState', 'validateRtsMatchComponent',
    ],
  },
  voxel: {
    file: 'voxel.ts',
    functions: [
      'checkBoundedInt', 'validateVoxelDatabase', 'decodeChunk',
      'validateChunkRecord', 'validateVoxelWorld', 'validateVoxelWorldComponent',
    ],
  },
  rhythm: {
    file: 'rhythm.ts',
    functions: ['validateRhythmChart', 'validateRhythmRules', 'validateRhythmDatabase', 'validateRhythmWorld'],
  },
};

// serialize.ts domain segments belong to their deep domains.
const SEGMENT_DOMAINS: Array<{ marker: string; domain: string }> = [
  { marker: 'invalid RPG state', domain: 'rpg' },
  { marker: 'invalid cards state', domain: 'cards' },
  { marker: 'invalid racing state', domain: 'racing' },
  { marker: 'invalid rts state', domain: 'rts' },
  { marker: 'invalid voxel state', domain: 'voxel' },
  { marker: 'invalid rhythm state', domain: 'rhythm' },
  { marker: 'RtsMatch components', domain: 'rts' },
  { marker: 'VoxelWorld components', domain: 'voxel' },
  { marker: 'CardsSeat deck', domain: 'cards' },
  { marker: 'RacingEntry vehicle', domain: 'racing' },
];

/** Brace-matched span of `function NAME(...)` (export optional). */
function functionSpan(src: string, name: string): { start: number; end: number } | null {
  const re = new RegExp(`function\\s+${name}\\s*\\(`);
  const m = re.exec(src);
  if (!m) return null;
  let i = src.indexOf('{', m.index);
  if (i < 0) return null;
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { start: m.index, end: i + 1 };
    }
  }
  return null;
}

function lineOf(src: string, idx: number): number {
  return src.slice(0, idx).split('\n').length;
}

/**
 * Parse a TS string/template literal starting at idx (quote char).
 * Returns the raw inner text with ${...} interpolations replaced by
 * the placeholder '{}' and the end index (past closing quote).
 */
function parseLiteral(src: string, idx: number): { text: string; end: number } | null {
  const q = src[idx]!;
  if (q !== "'" && q !== '"' && q !== '`') return null;
  let out = '';
  let i = idx + 1;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\') {
      out += src[i + 1] ?? '';
      i += 2;
      continue;
    }
    if (q === '`' && ch === '$' && src[i + 1] === '{') {
      // skip interpolation with brace nesting (strings inside ignored:
      // interpolations in validator messages contain no braces in strings)
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      out += '{}';
      continue;
    }
    if (ch === q) return { text: out, end: i + 1 };
    out += ch;
    i++;
  }
  return null;
}

interface RawItem {
  domain: string;
  check: string;
  tsCode: string;
  domainCode: string | null;
  message: string;
  tsLocation: string;
}

function extractFromSpan(
  src: string,
  file: string,
  domain: string,
  fnName: string,
  span: { start: number; end: number },
  codeTables: Record<string, Record<string, string>>,
): RawItem[] {
  const items: RawItem[] = [];
  const body = src.slice(span.start, span.end);
  // Patterns that carry a validation message.
  const patterns: Array<{ re: RegExp; kind: string }> = [
    { re: /errors\.push\(/g, kind: 'push' },
    { re: /issues\.push\(/g, kind: 'push' },
    { re: /return\s*\[/g, kind: 'return' },
    { re: /return\s+err\(/g, kind: 'err' },
    { re: /throw\s+new\s+AetherError\(/g, kind: 'throw' },
  ];
  for (const { re, kind } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
      const at = span.start + m.index;
      let p = m.index + m[0].length;
      // Skip whitespace.
      while (p < body.length && /\s/.test(body[p]!)) p++;
      let domainCode: string | null = null;
      let tsCode = 'VALIDATION_ERROR';
      if (kind === 'throw') {
        // AetherError(ERR.X, 'msg') or AetherError(ERR.X, `msg`)
        const codeMatch = /^ERR\.(\w+)\s*,\s*/.exec(body.slice(p, p + 40));
        if (!codeMatch) continue;
        tsCode = codeTables['ERR']?.[codeMatch[1]!] ?? codeMatch[1]!;
        p += codeMatch[0].length;
      } else if (body.startsWith('issue(', p)) {
        const codeMatch = /^issue\(\s*(\w+)\.(\w+)\s*,\s*/.exec(body.slice(p, p + 60));
        if (!codeMatch) continue;
        domainCode = codeTables[codeMatch[1]!]?.[codeMatch[2]!] ?? `(dynamic: ${codeMatch[1]!}.${codeMatch[2]!})`;
        p += codeMatch[0].length;
      } else if (kind === 'err') {
        const codeMatch = /^(\w+)\.(\w+)\s*,\s*/.exec(body.slice(p, p + 60));
        if (!codeMatch) continue;
        domainCode = codeTables[codeMatch[1]!]?.[codeMatch[2]!] ?? codeMatch[2]!;
        p += codeMatch[0].length;
      }
      // A push may wrap: errors.push(...validateX(...)) — not a literal item.
      if (body.startsWith('...', p)) continue;
      // Nested helper calls: errors.push(...validateInstanceLocation(...)) skipped above.
      const lit = parseLiteral(body, p);
      if (!lit) continue;
      let message = lit.text;
      // Embedded domain code prefix: `${RHY_ERR.X}: ...` was normalized
      // to '{}: ...' by parseLiteral; recover the code from raw source.
      const rawPrefix = /^\$\{(\w+)\.(\w+)\}:\s*/.exec(body.slice(p + 1, p + 60));
      if (rawPrefix) {
        domainCode = codeTables[rawPrefix[1]!]?.[rawPrefix[2]!] ?? rawPrefix[2]!;
        message = message.replace(/^\{\}:\s*/, '');
      }
      // Skip non-message literals (e.g. join separators inside args are
      // not at argument start, so they never reach here).
      if (message.length < 3) continue;
      let itemDomain = domain;
      if (domain === 'structure') {
        for (const seg of SEGMENT_DOMAINS) {
          if (message.includes(seg.marker)) {
            itemDomain = seg.domain;
            break;
          }
        }
      }
      items.push({
        domain: itemDomain,
        check: fnName,
        tsCode,
        domainCode,
        message,
        tsLocation: `packages/engine-core/src/${file}:${lineOf(src, at)}`,
      });
    }
  }
  return items;
}

function parseCodeTables(): Record<string, Record<string, string>> {
  const tables: Record<string, Record<string, string>> = {};
  const files: Record<string, string> = {
    ERR: 'errors.ts',
    RPG_ERR: 'rpg.ts',
    CARDS_ERR: 'cards.ts',
    RACING_ERR: 'racing.ts',
    RTS_ERR: 'rts.ts',
    VOX_ERR: 'voxel.ts',
    RHY_ERR: 'rhythm.ts',
  };
  for (const [name, file] of Object.entries(files)) {
    const src = readFileSync(join(TS_DIR, file), 'utf8');
    const table: Record<string, string> = {};
    const re = new RegExp(`${name}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*as const`);
    const m = re.exec(src);
    if (m) {
      for (const entry of m[1]!.matchAll(/(\w+):\s*'([^']+)'/g)) {
        table[entry[1]!] = entry[2]!;
      }
    }
    tables[name] = table;
  }
  return tables;
}

// ---- Rust side ----

interface RustLiteral {
  normalized: string;
  location: string;
}

function normalizeMessage(s: string): string {
  return s
    .replace(/\{\{/g, '{')
    .replace(/\}\}/g, '}')
    .replace(/\$\{[^}]*\}/g, '{}')
    .replace(/\{[^{}]*\}/g, '{}')
    .replace(/\s+/g, ' ')
    .trim()
    // Domain-code prefixes are carried as constants on both sides
    // (TS template prefix / Rust format prefix / issue code field):
    // strip them for message matching; the code itself is recorded
    // in domainCode.
    .replace(/^(?:[A-Z][A-Z_]*|\{\}):\s*/, '');
}

function rustLiterals(): RustLiteral[] {
  const out: RustLiteral[] = [];
  for (const rel of RUST_FILES) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    const lines = src.split('\n');
    // Track nearest enclosing fn name by scanning fn declarations.
    const fnAt: Array<{ line: number; name: string }> = [];
    lines.forEach((line, i) => {
      const m = /^\s*(?:pub\s+)?(?:pub\(crate\)\s+)?fn\s+(\w+)/.exec(line);
      if (m) fnAt.push({ line: i + 1, name: m[1]! });
    });
    const fnNameAt = (lineNo: number): string => {
      let name = '(module)';
      for (const f of fnAt) {
        if (f.line <= lineNo) name = f.name;
        else break;
      }
      return name;
    };
    // Extract string literals (handles \" escapes; raw strings r#"..."# minimal).
    let i = 0;
    while (i < src.length) {
      const ch = src[i]!;
      if (ch === '"') {
        let j = i + 1;
        let text = '';
        while (j < src.length) {
          if (src[j] === '\\') {
            text += src[j + 1] ?? '';
            j += 2;
            continue;
          }
          if (src[j] === '"') break;
          text += src[j]!;
          j++;
        }
        if (text.length >= 3) {
          const lineNo = lineOf(src, i);
          out.push({
            normalized: normalizeMessage(text),
            location: `${rel}:${fnNameAt(lineNo)}`,
          });
        }
        i = j + 1;
      } else {
        i++;
      }
    }
  }
  return out;
}

export function buildMatrix(): { items: MatrixItem[]; summary: Record<string, number> } {
  const codeTables = parseCodeTables();
  const rawItems: RawItem[] = [];
  for (const [domain, spec] of Object.entries(DOMAIN_FILES)) {
    const src = readFileSync(join(TS_DIR, spec.file), 'utf8');
    for (const fnName of spec.functions) {
      const span = functionSpan(src, fnName);
      if (!span) throw new Error(`validator function ${fnName} not found in ${spec.file}`);
      rawItems.push(...extractFromSpan(src, spec.file, domain, fnName, span, codeTables));
    }
  }
  // Dedupe identical (domain, check, message, domainCode) keeping first location.
  const seen = new Set<string>();
  const deduped = rawItems.filter((it) => {
    const key = `${it.domain}|${it.check}|${it.message}|${it.domainCode ?? ''}|${it.tsCode}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const rust = rustLiterals();
  // Load-unreachable TS items: decodeChunk is only called from
  // validateChunkRecord with a constructed {palette, data, bits}
  // object and bits = paletteBits(palette.length), so these two
  // guards cannot fire on the scene-load path (they guard the
  // session/command decode entry). Recorded explicitly, not hidden.
  const LOAD_UNREACHABLE: Record<string, string> = {
    'encoded chunk must be an object':
      'load-unreachable: validateChunkRecord constructs the decode input object; record shape is checked as "chunk record must be an object"',
    'bits {} does not match derived width {} for palette size {}':
      'load-unreachable: validateChunkRecord passes bits = paletteBits(palette.length)',
  };
  const items: MatrixItem[] = deduped.map((it, idx) => {
    const norm = normalizeMessage(it.message);
    // Rust messages embed the domain code as a literal constant, not in
    // the message string; match on message text alone. Some TS items
    // carry the code inside the template (RTS duplicate anchor): strip
    // a leading CODE: prefix for matching.
    const hit = rust.find((r) => r.normalized === norm);
    return {
      id: `${it.domain}.${it.check}#${idx}`,
      domain: it.domain,
      check: it.check,
      tsCode: it.tsCode,
      domainCode: it.domainCode,
      message: it.message,
      tsLocation: it.tsLocation,
      rustLocation: hit
        ? hit.location
        : LOAD_UNREACHABLE[it.message]
          ? `load-unreachable: ${LOAD_UNREACHABLE[it.message]}`
          : 'MISSING',
    };
  });
  const summary: Record<string, number> = {};
  for (const it of items) {
    summary[it.domain] = (summary[it.domain] ?? 0) + 1;
  }
  summary['total'] = items.length;
  summary['missing'] = items.filter((i) => i.rustLocation === 'MISSING').length;
  return { items, summary };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const { items, summary } = buildMatrix();
  const doc = {
    generatedBy: 'native/tools/gen-validation-matrix.mts',
    scope: 'TS load-path validation (serialize.ts + six deep domains) vs Rust aether-scene',
    summary,
    items,
  };
  writeFileSync(join(ROOT, 'native/validation-matrix.json'), JSON.stringify(doc, null, 2) + '\n');
  console.log(`validation-matrix: ${items.length} items, ${summary['missing']} missing`);
  for (const [k, v] of Object.entries(summary)) console.log(`  ${k}: ${v}`);
  const missing = items.filter((i) => i.rustLocation === 'MISSING');
  for (const m of missing.slice(0, 40)) {
    console.log(`  MISSING ${m.id} [${m.domainCode ?? m.tsCode}] ${m.message} (${m.tsLocation})`);
  }
}
