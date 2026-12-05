// M35 locale import/export: JSON + CSV round-trip with validation.
// Imports are validated against the base table: unknown keys, placeholder
// mismatches, duplicate keys, malformed rows and encoding problems are
// reported per row; valid rows still import (partial success is explicit,
// never silent).

import { placeholderMismatch } from './format.js';
import {
  isPluralEntry,
  validateTable,
  type LocaleId,
  type LocaleTable,
  type LocalizationDiagnostic,
  type PluralEntry,
  type StringEntry,
} from './tables.js';

export interface ImportResult {
  table: LocaleTable;
  diagnostics: LocalizationDiagnostic[];
  importedKeys: string[];
  rejectedKeys: string[];
}

function entryToCsvCell(entry: StringEntry): string {
  if (!isPluralEntry(entry)) return entry;
  return JSON.stringify(entry);
}

function csvCellToEntry(cell: string): StringEntry | undefined {
  const trimmed = cell.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed['other'] === 'string') {
        const p: PluralEntry = { other: parsed['other'] };
        for (const cat of ['zero', 'one', 'two', 'few', 'many'] as const) {
          if (typeof parsed[cat] === 'string') p[cat] = parsed[cat] as string;
        }
        return p;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
  return cell;
}

function csvEscape(cell: string): string {
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** Minimal RFC-4180-ish CSV parser (quoted cells, embedded newlines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else cell += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += c;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

export function exportCsv(table: LocaleTable, base?: LocaleTable): string {
  const lines = ['key,base,value'];
  for (const key of Object.keys(table.entries).sort()) {
    const baseCell = base?.entries[key] !== undefined ? entryToCsvCell(base.entries[key]!) : '';
    lines.push([csvEscape(key), csvEscape(baseCell), csvEscape(entryToCsvCell(table.entries[key]!))].join(','));
  }
  return lines.join('\n') + '\n';
}

export function exportJson(table: LocaleTable): string {
  const entries: Record<string, StringEntry> = {};
  for (const key of Object.keys(table.entries).sort()) entries[key] = table.entries[key]!;
  return JSON.stringify({ locale: table.locale, version: table.version, entries }, null, 2) + '\n';
}

function validateImported(
  locale: LocaleId,
  entries: Record<string, StringEntry>,
  base: LocaleTable | undefined,
  diagnostics: LocalizationDiagnostic[],
): { accepted: Record<string, StringEntry>; importedKeys: string[]; rejectedKeys: string[] } {
  const accepted: Record<string, StringEntry> = {};
  const importedKeys: string[] = [];
  const rejectedKeys: string[] = [];
  for (const [key, entry] of Object.entries(entries)) {
    if (base && base.entries[key] === undefined) {
      diagnostics.push({ kind: 'unknown-key-import', key, locale, detail: `key '${key}' not in base locale '${base.locale}'` });
      rejectedKeys.push(key);
      continue;
    }
    if (base) {
      const problems = placeholderMismatch(base.entries[key]!, entry);
      if (problems.length) {
        diagnostics.push({ kind: 'placeholder-mismatch-import', key, locale, detail: `key '${key}': ${problems.join('; ')}` });
        rejectedKeys.push(key);
        continue;
      }
    }
    accepted[key] = entry;
    importedKeys.push(key);
  }
  return { accepted, importedKeys: importedKeys.sort(), rejectedKeys: rejectedKeys.sort() };
}

export function importJson(text: string, base?: LocaleTable): ImportResult {
  const diagnostics: LocalizationDiagnostic[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    return {
      table: { locale: base?.locale ?? 'en', version: '0.0.0-import-failed', entries: {} },
      diagnostics: [{ kind: 'corrupt-resource', detail: `JSON import unparseable: ${err instanceof Error ? err.message : String(err)}` }],
      importedKeys: [],
      rejectedKeys: [],
    };
  }
  const { table, problems } = validateTable(parsed);
  if (!table) {
    return {
      table: { locale: base?.locale ?? 'en', version: '0.0.0-import-failed', entries: {} },
      diagnostics: [{ kind: 'corrupt-resource', detail: `JSON import invalid: ${problems.join('; ')}` }],
      importedKeys: [],
      rejectedKeys: [],
    };
  }
  const { accepted, importedKeys, rejectedKeys } = validateImported(table.locale, table.entries, base, diagnostics);
  return { table: { ...table, entries: accepted }, diagnostics, importedKeys, rejectedKeys };
}

export function importCsv(text: string, locale: LocaleId, base?: LocaleTable, version = '1.0.0'): ImportResult {
  const diagnostics: LocalizationDiagnostic[] = [];
  if (text.includes('�')) {
    diagnostics.push({ kind: 'encoding-import', locale, detail: 'CSV contains U+FFFD replacement characters (likely wrong encoding); affected rows still parsed but flagged' });
  }
  const rows = parseCsv(text);
  const entries: Record<string, StringEntry> = {};
  const seen = new Set<string>();
  let startIdx = 0;
  if (rows.length && rows[0]![0]?.trim().toLowerCase() === 'key') startIdx = 1;
  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.length < 2) {
      diagnostics.push({ kind: 'malformed-row-import', locale, detail: `row ${i + 1}: expected at least key,value columns` });
      continue;
    }
    const key = row[0]!.trim();
    const valueCell = row.length >= 3 ? row[2]! : row[1]!;
    if (!key) {
      diagnostics.push({ kind: 'malformed-row-import', locale, detail: `row ${i + 1}: empty key` });
      continue;
    }
    if (seen.has(key)) {
      diagnostics.push({ kind: 'duplicate-key-import', key, locale, detail: `key '${key}' appears more than once (row ${i + 1}); later row wins` });
    }
    seen.add(key);
    const entry = csvCellToEntry(valueCell);
    if (entry === undefined) {
      diagnostics.push({ kind: 'malformed-row-import', key, locale, detail: `row ${i + 1}: value for '${key}' is not a valid string/plural entry` });
      continue;
    }
    entries[key] = entry;
  }
  const { accepted, importedKeys, rejectedKeys } = validateImported(locale, entries, base, diagnostics);
  return { table: { locale, version, entries: accepted }, diagnostics, importedKeys, rejectedKeys };
}
