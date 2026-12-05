import { describe, expect, it } from 'vitest';
import { STATUS_DESCRIPTORS, auditContrast } from '@aether/localization';
import { darkTheme, lightTheme } from '../src/tokens.js';
import { editorContrastPairs, normalizeEditorA11y } from '../src/accessibility.js';
import { getGameLocaleSet, getLocaleSet, isRtlLocale, translate } from '../src/i18n.js';

describe('M35 editor accessibility', () => {
  it('M35-T23: editor theme contrast pairs all pass WCAG AA', () => {
    for (const [name, tokens] of [['dark', darkTheme], ['light', lightTheme]] as const) {
      const results = auditContrast(editorContrastPairs(tokens));
      const failures = results.filter((r) => !r.pass);
      expect(failures, `${name}: ${JSON.stringify(failures)}`).toEqual([]);
      const faint = results.find((r) => r.name === 'textFaint on bg')!;
      expect(faint.ratio).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('M35-T24: status descriptors are icon+text and labels resolve in zh/en', () => {
    const icons = new Set<string>();
    for (const d of Object.values(STATUS_DESCRIPTORS)) {
      expect(d.icon.length).toBeGreaterThan(0);
      icons.add(d.icon);
      for (const locale of ['zh-CN', 'en'] as const) {
        const label = translate(locale, d.labelKey);
        expect(label).not.toContain('⟦');
        expect(label.length).toBeGreaterThan(0);
      }
    }
    expect(icons.size).toBe(Object.keys(STATUS_DESCRIPTORS).length);
  });

  it('M35-T25: editor a11y settings normalize and RTL detection is explicit', () => {
    expect(normalizeEditorA11y({ uiScale: 3, reducedMotion: true })).toEqual({ uiScale: 1.6, reducedMotion: true });
    expect(normalizeEditorA11y({ uiScale: 0.1 })).toEqual({ uiScale: 0.8, reducedMotion: false });
    expect(normalizeEditorA11y(undefined)).toEqual({ uiScale: 1, reducedMotion: false });
    expect(isRtlLocale('ar-EG')).toBe(true);
    expect(isRtlLocale('he')).toBe(true);
    expect(isRtlLocale('zh-CN')).toBe(false);
    expect(isRtlLocale('en')).toBe(false);
  });

  it('M35-T26: bundled editor and game tables have no missing keys', () => {
    const editorReport = getLocaleSet().report();
    for (const [locale, missing] of Object.entries(editorReport.missingByLocale)) {
      expect(missing, `editor ${locale}`).toEqual([]);
    }
    const gameReport = getGameLocaleSet().report();
    for (const [locale, missing] of Object.entries(gameReport.missingByLocale)) {
      expect(missing, `game ${locale}`).toEqual([]);
    }
    expect(getLocaleSet().allKeys().length).toBeGreaterThan(1000);
    expect(getGameLocaleSet().allKeys().length).toBeGreaterThan(70);
  });
});
