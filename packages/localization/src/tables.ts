// M35 Localization core: string tables with stable keys, fallback chain,
// missing-key diagnostics. Text resources live outside code; code refers
// to keys only. Resolution never throws: a missing key renders a visible
// dev marker and records a diagnostic instead of crashing the game.

export type LocaleId = string; // BCP-47-ish: 'zh-CN', 'en', 'de', ...

/** A pluralized entry: category -> text. 'other' is required. */
export interface PluralEntry {
  one?: string;
  other: string;
  zero?: string;
  two?: string;
  few?: string;
  many?: string;
}

export type StringEntry = string | PluralEntry;

export interface LocaleTable {
  locale: LocaleId;
  /** Resource version (semver-ish string); bumped on approved edits. */
  version: string;
  entries: Record<string, StringEntry>;
}

export interface LocalizationDiagnostic {
  kind:
    | 'missing-key'
    | 'fallback-used'
    | 'placeholder-missing-arg'
    | 'placeholder-extra-arg'
    | 'plural-missing-category'
    | 'corrupt-resource'
    | 'unknown-key-import'
    | 'placeholder-mismatch-import'
    | 'duplicate-key-import'
    | 'malformed-row-import'
    | 'encoding-import';
  key?: string;
  locale?: LocaleId;
  detail: string;
}

/** Fallback chain for a locale: zh-CN -> zh -> en (base). */
export function fallbackChain(locale: LocaleId, baseLocale: LocaleId = 'en'): LocaleId[] {
  const chain: LocaleId[] = [];
  let cur = locale;
  while (cur) {
    chain.push(cur);
    const idx = cur.lastIndexOf('-');
    if (idx < 0) break;
    cur = cur.slice(0, idx);
  }
  if (!chain.includes(baseLocale)) chain.push(baseLocale);
  return chain;
}

export function isPluralEntry(e: StringEntry): e is PluralEntry {
  return typeof e === 'object' && e !== null && typeof (e as PluralEntry).other === 'string';
}

export interface ResolveResult {
  text: string;
  /** Locale that actually supplied the entry (undefined = missing). */
  sourceLocale?: LocaleId | undefined;
  missing: boolean;
}

export class StringTableSet {
  private tables = new Map<LocaleId, LocaleTable>();
  private diagnostics: LocalizationDiagnostic[] = [];
  private missingSeen = new Set<string>();

  constructor(readonly baseLocale: LocaleId = 'en') {}

  addTable(table: LocaleTable): void {
    this.tables.set(table.locale, table);
  }

  getTable(locale: LocaleId): LocaleTable | undefined {
    return this.tables.get(locale);
  }

  locales(): LocaleId[] {
    return [...this.tables.keys()].sort();
  }

  /** All keys known in any table (union), sorted. */
  allKeys(): string[] {
    const keys = new Set<string>();
    for (const t of this.tables.values()) for (const k of Object.keys(t.entries)) keys.add(k);
    return [...keys].sort();
  }

  hasKey(locale: LocaleId, key: string): boolean {
    return this.tables.get(locale)?.entries[key] !== undefined;
  }

  /** Keys present in the base locale but missing from `locale`. */
  missingKeys(locale: LocaleId): string[] {
    const base = this.tables.get(this.baseLocale);
    if (!base) return [];
    const target = this.tables.get(locale);
    return Object.keys(base.entries).filter((k) => target?.entries[k] === undefined).sort();
  }

  resolveEntry(locale: LocaleId, key: string): { entry?: StringEntry; sourceLocale?: LocaleId } {
    for (const loc of fallbackChain(locale, this.baseLocale)) {
      const entry = this.tables.get(loc)?.entries[key];
      if (entry !== undefined) {
        if (loc !== locale) {
          this.note({ kind: 'fallback-used', key, locale, detail: `key '${key}' resolved from '${loc}' for locale '${locale}'` });
        }
        return { entry, sourceLocale: loc };
      }
    }
    return {};
  }

  /**
   * Resolve a key to display text. Missing keys render `⟦key⟧` in dev
   * (visible marker) and record one diagnostic per (locale,key); the
   * marker makes untranslated UI obvious instead of crashing.
   */
  resolve(locale: LocaleId, key: string, devMarker = true): ResolveResult {
    const { entry, sourceLocale } = this.resolveEntry(locale, key);
    if (entry === undefined) {
      const seenKey = `${locale}:${key}`;
      if (!this.missingSeen.has(seenKey)) {
        this.missingSeen.add(seenKey);
        this.note({ kind: 'missing-key', key, locale, detail: `key '${key}' missing for locale '${locale}' (chain: ${fallbackChain(locale, this.baseLocale).join(' -> ')})` });
      }
      return { text: devMarker ? `⟦${key}⟧` : key, missing: true };
    }
    if (isPluralEntry(entry)) return { text: entry.other, sourceLocale, missing: false };
    return { text: entry, sourceLocale, missing: false };
  }

  note(d: LocalizationDiagnostic): void {
    this.diagnostics.push(d);
  }

  getDiagnostics(): LocalizationDiagnostic[] {
    return [...this.diagnostics];
  }

  clearDiagnostics(): void {
    this.diagnostics = [];
    this.missingSeen.clear();
  }

  /** Diagnostics report: missing keys per locale + runtime diagnostics. */
  report(): { missingByLocale: Record<LocaleId, string[]>; diagnostics: LocalizationDiagnostic[] } {
    const missingByLocale: Record<LocaleId, string[]> = {};
    for (const loc of this.locales()) missingByLocale[loc] = this.missingKeys(loc);
    return { missingByLocale, diagnostics: this.getDiagnostics() };
  }
}

/** Validate a parsed table object; returns problems (empty = valid). */
export function validateTable(raw: unknown): { table?: LocaleTable; problems: string[] } {
  const problems: string[] = [];
  if (typeof raw !== 'object' || raw === null) return { problems: ['resource is not an object'] };
  const r = raw as Record<string, unknown>;
  if (typeof r['locale'] !== 'string' || !r['locale']) problems.push('missing string field: locale');
  if (typeof r['version'] !== 'string' || !r['version']) problems.push('missing string field: version');
  if (typeof r['entries'] !== 'object' || r['entries'] === null) {
    problems.push('missing object field: entries');
    return { problems };
  }
  const entries: Record<string, StringEntry> = {};
  for (const [k, v] of Object.entries(r['entries'] as Record<string, unknown>)) {
    if (typeof v === 'string') entries[k] = v;
    else if (typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>)['other'] === 'string') {
      const p: PluralEntry = { other: (v as Record<string, unknown>)['other'] as string };
      for (const cat of ['zero', 'one', 'two', 'few', 'many'] as const) {
        const cv = (v as Record<string, unknown>)[cat];
        if (cv !== undefined) {
          if (typeof cv !== 'string') problems.push(`entry '${k}': plural category '${cat}' is not a string`);
          else p[cat] = cv;
        }
      }
      entries[k] = p;
    } else {
      problems.push(`entry '${k}': value is neither string nor plural object with 'other'`);
    }
  }
  if (problems.length) return { problems };
  return { table: { locale: r['locale'] as string, version: r['version'] as string, entries }, problems };
}

/**
 * Load a locale resource from text. Corrupt input never throws: it
 * returns an empty table for the locale plus a diagnostic, so game
 * startup continues on the fallback chain (M35 hard rule).
 */
export function loadTableFromText(
  locale: LocaleId,
  text: string,
): { table: LocaleTable; diagnostic?: LocalizationDiagnostic } {
  try {
    const parsed: unknown = JSON.parse(text.replace(/^﻿/, ''));
    const { table, problems } = validateTable(parsed);
    if (!table) {
      return {
        table: { locale, version: '0.0.0-corrupt', entries: {} },
        diagnostic: { kind: 'corrupt-resource', locale, detail: `locale resource '${locale}' invalid: ${problems.join('; ')}` },
      };
    }
    if (table.locale !== locale) {
      return {
        table: { locale, version: '0.0.0-corrupt', entries: {} },
        diagnostic: { kind: 'corrupt-resource', locale, detail: `locale resource declares '${table.locale}' but was loaded as '${locale}'` },
      };
    }
    return { table };
  } catch (err) {
    return {
      table: { locale, version: '0.0.0-corrupt', entries: {} },
      diagnostic: { kind: 'corrupt-resource', locale, detail: `locale resource '${locale}' unparseable: ${err instanceof Error ? err.message : String(err)}` },
    };
  }
}
