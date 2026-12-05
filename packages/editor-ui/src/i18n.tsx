// Editor i18n (M35): backed by @aether/localization string tables
// (packages/localization/locales/editor.*.json). Runtime switching
// without restart; missing keys render dev markers and are reported in
// the localization panel. `t` (module-level) reads the current locale
// singleton for non-component code (store, catalogs); components use
// useI18n() to re-render on locale change.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  StringTableSet, translate as coreTranslate, loadTableFromText,
  type FormatArgs, type LocaleTable,
} from '@aether/localization';
import editorZh from '@aether/localization/locales/editor.zh-CN.json';
import editorEn from '@aether/localization/locales/editor.en.json';
import gameZh from '@aether/localization/locales/game.zh-CN.json';
import gameEn from '@aether/localization/locales/game.en.json';
import gameDe from '@aether/localization/locales/game.de.json';

export type Locale = 'zh-CN' | 'en';

const set = new StringTableSet('en');
set.addTable(editorEn as LocaleTable);
set.addTable(editorZh as LocaleTable);

const gameSet = new StringTableSet('en');
gameSet.addTable(gameEn as LocaleTable);
gameSet.addTable(gameZh as LocaleTable);
gameSet.addTable(gameDe as LocaleTable);

/** Bidi-safe basics: RTL locales flip document direction. No RTL locale
 *  ships yet; layout mirroring is PARTIALLY VERIFIED (see M35 report). */
export function isRtlLocale(locale: string): boolean {
  return /^(ar|he|fa|ur|ps|sd|yi)(-|$)/.test(locale);
}

export function localeDir(locale: string): 'rtl' | 'ltr' {
  return isRtlLocale(locale) ? 'rtl' : 'ltr';
}

let currentLocale: Locale = 'zh-CN';
const listeners = new Set<(l: Locale) => void>();

export function getLocaleSet(): StringTableSet {
  return set;
}

/** M35: key index for script textKey validation (game tables are what
 *  the player resolves at runtime). */
export function getGameLocaleSet(): StringTableSet {
  return gameSet;
}

/** Apply an edited/imported game table (localization panel). */
export function applyGameTable(table: LocaleTable): void {
  gameSet.addTable(table);
  for (const fn of listeners) fn(currentLocale);
}

export function getGameLocaleKeyIndex(): { base: string; byLocale: Record<string, ReadonlySet<string>> } {
  const byLocale: Record<string, ReadonlySet<string>> = {};
  for (const locale of gameSet.locales()) {
    byLocale[locale] = new Set(Object.keys(gameSet.getTable(locale)?.entries ?? {}));
  }
  return { base: 'en', byLocale };
}

export function getCurrentLocale(): Locale {
  return currentLocale;
}

/** Apply an edited/imported table at runtime (localization panel). */
export function applyEditorTable(table: LocaleTable): void {
  set.addTable(table);
  for (const fn of listeners) fn(currentLocale);
}

/** Load a table from text with corrupt-resource fallback (never throws). */
export function loadEditorTable(locale: Locale, text: string): { ok: boolean; detail?: string } {
  const { table, diagnostic } = loadTableFromText(locale, text);
  set.addTable(table);
  for (const fn of listeners) fn(currentLocale);
  return diagnostic ? { ok: false, detail: diagnostic.detail } : { ok: true };
}

/** Module-level translate for store/catalog code. */
export function t(key: string, args?: FormatArgs): string {
  return coreTranslate(set, currentLocale, key, args ?? {});
}

export function translate(locale: Locale, key: string, args?: FormatArgs): string {
  return coreTranslate(set, locale, key, args ?? {});
}

interface I18nCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string, args?: FormatArgs) => string;
}

const Ctx = createContext<I18nCtx>({
  locale: 'zh-CN',
  setLocale: () => undefined,
  t: (k, a) => translate('zh-CN', k, a),
});

function readStoredLocale(initial: Locale): Locale {
  try {
    const v = localStorage.getItem('aether-locale');
    if (v === 'en' || v === 'zh-CN') return v;
    if (v === 'zh') return 'zh-CN'; // migrate pre-M35 value
  } catch { /* noop */ }
  return initial;
}

export function I18nProvider({ children, initial = 'zh-CN' }: { children: ReactNode; initial?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(() => readStoredLocale(initial));
  currentLocale = locale;
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = localeDir(locale);
  }, [locale]);
  const setLocale = (l: Locale) => {
    currentLocale = l;
    setLocaleState(l);
    try { localStorage.setItem('aether-locale', l); } catch { /* noop */ }
    for (const fn of listeners) fn(l);
  };
  return (
    <Ctx.Provider value={{ locale, setLocale, t: (k, a) => translate(locale, k, a) }}>
      {children}
    </Ctx.Provider>
  );
}

export function useI18n(): I18nCtx {
  const ctx = useContext(Ctx);
  // Re-render when tables are edited/imported at runtime.
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return ctx;
}
