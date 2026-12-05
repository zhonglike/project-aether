// M35 formatting: {name} placeholders with validation, ICU-style plural
// categories via Intl.PluralRules, locale number/date formatting.
// Formatting never throws: bad input degrades to a visible string plus a
// diagnostic (games must not crash on a translation typo).

import { isPluralEntry, type LocaleId, type LocalizationDiagnostic, type StringEntry, type StringTableSet } from './tables.js';

export type FormatArgs = Record<string, string | number | undefined>;

const PLACEHOLDER_RE = /\{([A-Za-z0-9_]+)\}/g;

export function placeholdersOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PLACEHOLDER_RE)) out.push(m[1]!);
  return [...new Set(out)];
}

export interface FormatResult {
  text: string;
  diagnostics: LocalizationDiagnostic[];
}

export function formatText(
  locale: LocaleId,
  key: string,
  template: string,
  args: FormatArgs = {},
): FormatResult {
  const diagnostics: LocalizationDiagnostic[] = [];
  const needed = placeholdersOf(template);
  for (const name of needed) {
    if (!(name in args)) {
      diagnostics.push({ kind: 'placeholder-missing-arg', key, locale, detail: `placeholder {${name}} has no argument for key '${key}'` });
    }
  }
  for (const name of Object.keys(args)) {
    if (!needed.includes(name)) {
      diagnostics.push({ kind: 'placeholder-extra-arg', key, locale, detail: `argument '${name}' not used by key '${key}'` });
    }
  }
  const text = template.replace(PLACEHOLDER_RE, (_m, name: string) => {
    if (!(name in args)) return `{${name}}`;
    const v = args[name];
    if (v === undefined) return '';
    return typeof v === 'number' ? formatNumber(locale, v) : v;
  });
  return { text, diagnostics };
}

export function pluralCategory(locale: LocaleId, count: number): string {
  try {
    return new Intl.PluralRules(locale).select(count);
  } catch {
    return count === 1 ? 'one' : 'other';
  }
}

export function formatEntry(
  locale: LocaleId,
  key: string,
  entry: StringEntry,
  args: FormatArgs = {},
): FormatResult {
  if (!isPluralEntry(entry)) return formatText(locale, key, entry, args);
  const count = typeof args['count'] === 'number' ? (args['count'] as number) : 0;
  const cat = pluralCategory(locale, count);
  const diagnostics: LocalizationDiagnostic[] = [];
  let template = (entry as unknown as Record<string, string | undefined>)[cat];
  if (template === undefined) {
    template = entry.other;
    if (cat !== 'other') {
      diagnostics.push({ kind: 'plural-missing-category', key, locale, detail: `plural category '${cat}' missing for key '${key}' in '${locale}'; fell back to 'other'` });
    }
  }
  const r = formatText(locale, key, template, args);
  return { text: r.text, diagnostics: [...diagnostics, ...r.diagnostics] };
}

/** Convenience: resolve + format through a table set. */
export function translate(
  set: StringTableSet,
  locale: LocaleId,
  key: string,
  args: FormatArgs = {},
): string {
  const { entry } = set.resolveEntry(locale, key);
  if (entry === undefined) return set.resolve(locale, key).text;
  const r = formatEntry(locale, key, entry, args);
  for (const d of r.diagnostics) set.note(d);
  return r.text;
}

export function formatNumber(locale: LocaleId, value: number, opts?: Intl.NumberFormatOptions): string {
  try {
    return new Intl.NumberFormat(locale, opts).format(value);
  } catch {
    return String(value);
  }
}

export function formatDate(locale: LocaleId, date: Date, opts?: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat(locale, opts ?? { dateStyle: 'medium' }).format(date);
  } catch {
    return date.toISOString();
  }
}

/** Placeholder parity check between a base entry and a translation. */
export function placeholderMismatch(base: StringEntry, translated: StringEntry): string[] {
  const problems: string[] = [];
  const baseTexts = isPluralEntry(base) ? Object.values(base) : [base];
  const trTexts = isPluralEntry(translated) ? Object.values(translated) : [translated];
  const basePh = new Set(baseTexts.flatMap((t) => placeholdersOf(t)));
  const trPh = new Set(trTexts.flatMap((t) => placeholdersOf(t)));
  for (const p of basePh) if (!trPh.has(p)) problems.push(`missing placeholder {${p}}`);
  for (const p of trPh) if (!basePh.has(p)) problems.push(`unknown placeholder {${p}}`);
  return problems;
}
