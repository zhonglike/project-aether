import { describe, expect, it } from 'vitest';
import {
  StringTableSet, fallbackChain, loadTableFromText, validateTable,
  formatText, formatEntry, translate, formatNumber, formatDate, placeholderMismatch,
  exportCsv, importCsv, exportJson, importJson,
  ReviewQueue, UnavailableTranslationProvider,
  contrastRatio, auditContrast, normalizeA11y, validateBindings, rebind,
  SubtitleTrack, uncoveredCodepoints, overflowRisk, STATUS_DESCRIPTORS,
  type LocaleTable,
} from '../src/index.js';

const en: LocaleTable = {
  locale: 'en', version: '1.0.0',
  entries: {
    'hud.score': 'Score {score}',
    'quest.collect': { one: 'Collect {count} crystal', other: 'Collect {count} crystals' },
    'greet': 'Hello {name}',
    'plain': 'Plain text',
  },
};
const zhCN: LocaleTable = {
  locale: 'zh-CN', version: '1.0.0',
  entries: {
    'hud.score': '分数 {score}',
    'quest.collect': { other: '收集 {count} 颗水晶' },
    'greet': '你好 {name}',
  },
};

function makeSet(): StringTableSet {
  const s = new StringTableSet('en');
  s.addTable(en);
  s.addTable(zhCN);
  return s;
}

describe('M35 localization core', () => {
  it('M35-T01: fallback chain zh-CN -> zh -> en', () => {
    expect(fallbackChain('zh-CN')).toEqual(['zh-CN', 'zh', 'en']);
    expect(fallbackChain('en')).toEqual(['en']);
    expect(fallbackChain('de-DE')).toEqual(['de-DE', 'de', 'en']);
  });

  it('M35-T02: missing key renders dev marker + diagnostic, never throws', () => {
    const s = makeSet();
    const r = s.resolve('zh-CN', 'no.such.key');
    expect(r.missing).toBe(true);
    expect(r.text).toBe('⟦no.such.key⟧');
    expect(s.getDiagnostics().some((d) => d.kind === 'missing-key')).toBe(true);
    // key missing in zh-CN but present in en falls back
    const r2 = s.resolve('zh-CN', 'plain');
    expect(r2.missing).toBe(false);
    expect(r2.sourceLocale).toBe('en');
  });

  it('M35-T03: missing-key report per locale', () => {
    const s = makeSet();
    expect(s.missingKeys('zh-CN')).toEqual(['plain']);
    expect(s.missingKeys('en')).toEqual([]);
    expect(s.report().missingByLocale['zh-CN']).toEqual(['plain']);
  });

  it('M35-T04: placeholder formatting with validation diagnostics', () => {
    const ok = formatText('en', 'greet', 'Hello {name}', { name: 'Ada' });
    expect(ok.text).toBe('Hello Ada');
    expect(ok.diagnostics).toEqual([]);
    const missing = formatText('en', 'greet', 'Hello {name}', {});
    expect(missing.text).toBe('Hello {name}');
    expect(missing.diagnostics[0]?.kind).toBe('placeholder-missing-arg');
    const extra = formatText('en', 'greet', 'Hello {name}', { name: 'Ada', other: 1 });
    expect(extra.diagnostics.some((d) => d.kind === 'placeholder-extra-arg')).toBe(true);
  });

  it('M35-T05: plural rules en (one/other) and zh (other only)', () => {
    const s = makeSet();
    expect(translate(s, 'en', 'quest.collect', { count: 1 })).toBe('Collect 1 crystal');
    expect(translate(s, 'en', 'quest.collect', { count: 3 })).toBe('Collect 3 crystals');
    expect(translate(s, 'zh-CN', 'quest.collect', { count: 1 })).toBe('收集 1 颗水晶');
    expect(translate(s, 'zh-CN', 'quest.collect', { count: 5 })).toBe('收集 5 颗水晶');
    // missing category falls back to other with diagnostic
    const r = formatEntry('en', 'x', { other: '{count} things' }, { count: 1 });
    expect(r.text).toBe('1 things');
    expect(r.diagnostics.some((d) => d.kind === 'plural-missing-category')).toBe(true);
  });

  it('M35-T06: number/date formatting per locale', () => {
    expect(formatNumber('en', 1234567)).toBe('1,234,567');
    expect(formatNumber('zh-CN', 1234567)).toBe('1,234,567');
    expect(formatNumber('de', 1234567)).toBe('1.234.567');
    const d = new Date('2026-12-05T00:00:00Z');
    expect(formatDate('en', d, { year: 'numeric', timeZone: 'UTC' })).toContain('2026');
    expect(formatDate('zh-CN', d, { year: 'numeric', timeZone: 'UTC' })).toContain('2026');
  });

  it('M35-T07: placeholder parity check', () => {
    expect(placeholderMismatch('Hi {name}', '你好 {name}')).toEqual([]);
    expect(placeholderMismatch('Hi {name}', '你好')).toEqual(['missing placeholder {name}']);
    expect(placeholderMismatch('Hi {name}', '你好 {who}')).toContain('unknown placeholder {who}');
  });

  it('M35-T08: corrupt locale resource -> fallback + diagnostic, no throw', () => {
    const bad = loadTableFromText('zh-CN', '{not json');
    expect(bad.table.entries).toEqual({});
    expect(bad.diagnostic?.kind).toBe('corrupt-resource');
    const s = makeSet();
    s.addTable(bad.table);
    // game still resolves via en fallback
    expect(s.resolve('zh-CN', 'greet').text).toBe('Hello {name}');
    const wrongLocale = loadTableFromText('zh-CN', JSON.stringify(en));
    expect(wrongLocale.diagnostic?.kind).toBe('corrupt-resource');
    const { problems } = validateTable({ locale: 'en' });
    expect(problems.length).toBeGreaterThan(0);
  });

  it('M35-T09: JSON round-trip with import validation', () => {
    const text = exportJson(zhCN);
    const r = importJson(text, en);
    expect(r.importedKeys).toEqual(['greet', 'hud.score', 'quest.collect']);
    expect(r.rejectedKeys).toEqual([]);
    const withUnknown = importJson(JSON.stringify({
      locale: 'zh-CN', version: '2', entries: { greet: '你好 {name}', 'bogus.key': 'x', 'hud.score': '分数' },
    }), en);
    expect(withUnknown.rejectedKeys).toEqual(['bogus.key', 'hud.score']);
    expect(withUnknown.diagnostics.some((d) => d.kind === 'unknown-key-import')).toBe(true);
    expect(withUnknown.diagnostics.some((d) => d.kind === 'placeholder-mismatch-import')).toBe(true);
  });

  it('M35-T10: CSV round-trip incl. commas/quotes/newlines/plurals', () => {
    const tricky: LocaleTable = {
      locale: 'en', version: '1',
      entries: { a: 'Hello, "world"', b: 'line1\nline2', c: { one: '1 item', other: '{count} items' } },
    };
    const csv = exportCsv(tricky);
    const r = importCsv(csv, 'en');
    expect(r.table.entries['a']).toBe('Hello, "world"');
    expect(r.table.entries['b']).toBe('line1\nline2');
    expect(r.table.entries['c']).toEqual({ one: '1 item', other: '{count} items' });
    const dup = importCsv('key,base,value\na,,1\na,,2\n', 'en');
    expect(dup.diagnostics.some((d) => d.kind === 'duplicate-key-import')).toBe(true);
    expect(dup.table.entries['a']).toBe('2');
    const malformed = importCsv('key,base,value\nlonely\n', 'en');
    expect(malformed.diagnostics.some((d) => d.kind === 'malformed-row-import')).toBe(true);
  });

  it('M35-T11: review queue — proposals never overwrite formal resources directly', async () => {
    const q = new ReviewQueue(en);
    const formal: LocaleTable = { locale: 'zh-CN', version: '1.0.0', entries: { greet: '你好 {name}' } };
    const p = q.propose({ key: 'greet', locale: 'zh-CN', proposed: '您好 {name}', source: 'ai', providerId: 'test', current: formal.entries['greet'] });
    expect(formal.entries['greet']).toBe('你好 {name}'); // untouched until approval+apply
    q.decide(p.id, 'approved', 'reviewer');
    const { table, applied } = q.applyApproved(formal, '1.1.0');
    expect(applied).toEqual([p.id]);
    expect(table.entries['greet']).toBe('您好 {name}');
    expect(table.version).toBe('1.1.0');
    expect(formal.entries['greet']).toBe('你好 {name}'); // original not mutated
    // proposal with placeholder problem is skipped on apply
    const bad = q.propose({ key: 'greet', locale: 'zh-CN', proposed: '您好', source: 'manual' });
    expect(bad.problems.length).toBeGreaterThan(0);
    q.decide(bad.id, 'approved', 'reviewer');
    const r2 = q.applyApproved(table, '1.2.0');
    expect(r2.skipped).toContain(bad.id);
  });

  it('M35-T12: AI translation unavailable without credentials (honest, non-blocking)', async () => {
    const q = new ReviewQueue(en);
    const r = await q.requestAiTranslations(new UnavailableTranslationProvider(), 'zh-CN', ['greet']);
    expect(r.status).toBe('unavailable');
    expect(r.created).toEqual([]);
    const failing = {
      id: 'boom', available: () => true,
      translate: async () => { throw new Error('provider down'); },
    };
    const r2 = await q.requestAiTranslations(failing, 'zh-CN', ['greet']);
    expect(r2.status).toBe('partial');
    expect(r2.failures[0]?.error).toContain('provider down');
  });

  it('M35-T13: WCAG contrast math', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 1);
    const audit = auditContrast([
      { name: 'body', fg: '#ececec', bg: '#0a0a0a', usage: 'text' },
      { name: 'faint', fg: '#6b6b6b', bg: '#0a0a0a', usage: 'text' },
    ]);
    expect(audit[0]?.pass).toBe(true);
    expect(audit[1]?.pass).toBe(false);
  });

  it('M35-T14: a11y settings normalization clamps scales', () => {
    const s = normalizeA11y({ uiScale: 5, hudScale: 0.1, reducedMotion: true, subtitles: false });
    expect(s.uiScale).toBe(1.6);
    expect(s.hudScale).toBe(0.8);
    expect(s.reducedMotion).toBe(true);
    expect(s.subtitles).toBe(false);
    expect(normalizeA11y(undefined).subtitles).toBe(true);
  });

  it('M35-T15: key remapping conflict detection + steal reporting', () => {
    const v = validateBindings({ jump: 'Space', interact: 'Space' });
    expect(v.conflicts).toEqual([{ code: 'Space', actions: ['interact', 'jump'] }]);
    const r = rebind({ jump: 'Space', interact: 'KeyE' }, 'interact', 'Space');
    expect(r.stolenFrom).toBe('jump');
    expect(r.bindings['interact']).toBe('Space');
  });

  it('M35-T16: subtitle track expiry + dedupe', () => {
    const track = new SubtitleTrack();
    track.push({ id: 'sfx.pickup', textKey: 'sfx.pickup', kind: 'sfx', durationMs: 2000 }, 1000);
    track.push({ id: 'sfx.pickup', textKey: 'sfx.pickup', kind: 'sfx', durationMs: 2000 }, 1500);
    expect(track.current(1600)).toHaveLength(1);
    expect(track.current(3600)).toHaveLength(0);
  });

  it('M35-T17: tofu coverage + overflow estimation', () => {
    expect(uncoveredCodepoints('Hello 你好 ✓')).toEqual([]);
    expect(uncoveredCodepoints('𐍈')).toEqual([0x10348]); // Gothic letter, outside chain
    expect(overflowRisk('收集水晶', 10).overflow).toBe(false);
    const german = 'Sammle alle Kristalle entlang des Flusses und bringe sie zum Dorfplatz zurück';
    expect(overflowRisk(german, 20).overflow).toBe(true);
  });

  it('M35-T18: status descriptors are never color-only (icon + label key)', () => {
    for (const d of Object.values(STATUS_DESCRIPTORS)) {
      expect(d.icon.length).toBeGreaterThan(0);
      expect(d.labelKey).toMatch(/^status\./);
    }
  });
});
