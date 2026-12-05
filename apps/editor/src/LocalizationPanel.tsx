// M35 Localization & Accessibility panel: key browser, missing-key
// report, locale editor with a review queue (manual + AI proposals never
// overwrite formal tables directly), JSON/CSV import-export, language
// switcher, editor accessibility settings and the WCAG contrast audit.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge, Button, Checkbox, SectionTitle, Select, Slider, StatusBadge, TextInput,
  applyEditorTable, applyGameTable, editorContrastPairs, getGameLocaleSet, getLocaleSet,
  t, useEditorA11y, useI18n, useTheme,
} from '@aether/editor-ui';
import {
  ReviewQueue, UnavailableTranslationProvider, auditContrast, exportCsv, exportJson,
  importCsv, importJson, isPluralEntry, placeholderMismatch,
  type LocaleTable, type LocalizationDiagnostic, type StringEntry, type TranslationProposal,
} from '@aether/localization';

type Scope = 'editor' | 'game';

function entryText(entry: StringEntry | undefined): string {
  if (entry === undefined) return '';
  return isPluralEntry(entry) ? JSON.stringify(entry, null, 2) : entry;
}

function parseDraft(text: string, baseEntry: StringEntry | undefined): { entry?: StringEntry; error?: string } {
  const trimmed = text.trim();
  if ((baseEntry !== undefined && isPluralEntry(baseEntry)) || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed['other'] !== 'string') return { error: 'plural entry requires an "other" string' };
      const entry: Record<string, string> = { other: parsed['other'] };
      for (const cat of ['zero', 'one', 'two', 'few', 'many']) {
        if (typeof parsed[cat] === 'string') entry[cat] = parsed[cat] as string;
      }
      return { entry: entry as unknown as StringEntry };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { entry: text };
}

function bumpVersion(version: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : `${version}.1`;
}

function download(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Inline diff: common prefix/suffix kept plain, changed middle highlighted. */
function DiffText({ current, proposed }: { current: string; proposed: string }) {
  let prefix = 0;
  while (prefix < current.length && prefix < proposed.length && current[prefix] === proposed[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < current.length - prefix && suffix < proposed.length - prefix &&
    current[current.length - 1 - suffix] === proposed[proposed.length - 1 - suffix]
  ) suffix++;
  const curMid = current.slice(prefix, current.length - suffix);
  const propMid = proposed.slice(prefix, proposed.length - suffix);
  const mono = { fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre-wrap' as const, overflowWrap: 'anywhere' as const };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
      <div>
        <div style={{ fontSize: 11, color: 'var(--aether-text-muted)' }}>{t('ed.localization.diffCurrent')}</div>
        <div style={mono}>{current.slice(0, prefix)}<span style={{ background: 'var(--aether-danger-bg)', color: 'var(--aether-danger)' }}>{curMid}</span>{current.slice(current.length - suffix)}</div>
      </div>
      <div>
        <div style={{ fontSize: 11, color: 'var(--aether-text-muted)' }}>{t('ed.localization.diffProposed')}</div>
        <div style={mono}>{proposed.slice(0, prefix)}<span style={{ background: 'var(--aether-bg-active)', color: 'var(--aether-success)' }}>{propMid}</span>{proposed.slice(proposed.length - suffix)}</div>
      </div>
    </div>
  );
}

export function LocalizationPanel() {
  const { locale, setLocale } = useI18n();
  const { tokens, theme } = useTheme();
  const a11y = useEditorA11y();
  const [scope, setScope] = useState<Scope>('editor');
  const [targetLocale, setTargetLocale] = useState<string>('zh-CN');
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [draft, setDraft] = useState('');
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState('');
  const [aiStatus, setAiStatus] = useState('');
  const [importDiagnostics, setImportDiagnostics] = useState<LocalizationDiagnostic[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<{ scope: Scope; queue: ReviewQueue } | null>(null);

  const set = scope === 'editor' ? getLocaleSet() : getGameLocaleSet();
  const baseTable = set.getTable('en') ?? { locale: 'en', version: '0', entries: {} };
  const targetTable = set.getTable(targetLocale) ?? { locale: targetLocale, version: '0', entries: {} };
  const report = useMemo(() => set.report(), [set, tick, scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const contrast = useMemo(() => auditContrast(editorContrastPairs(tokens)), [tokens]);

  const getQueue = (): ReviewQueue => {
    if (!queueRef.current || queueRef.current.scope !== scope) {
      queueRef.current = { scope, queue: new ReviewQueue(baseTable) };
    }
    return queueRef.current.queue;
  };
  const proposals = getQueue().list();

  const keys = useMemo(() => {
    const all = set.allKeys();
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter((k) => k.toLowerCase().includes(q) || set.locales().some((loc) => entryText(set.getTable(loc)?.entries[k]).toLowerCase().includes(q)));
  }, [set, search, tick, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selectedKey) setDraft(entryText(targetTable.entries[selectedKey]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey, targetLocale, scope]);

  const propose = (key: string, entry: StringEntry): TranslationProposal => {
    const p = getQueue().propose({
      key, locale: targetLocale, proposed: entry, source: 'manual',
      current: targetTable.entries[key],
    });
    setNotice(t('ed.localization.proposed', { id: p.id }));
    setTick((n) => n + 1);
    return p;
  };

  const onProposeDraft = () => {
    if (!selectedKey) { setNotice(t('ed.localization.selectKey')); return; }
    const parsed = parseDraft(draft, baseTable.entries[selectedKey]);
    if (!parsed.entry) { setNotice(parsed.error ?? ''); return; }
    propose(selectedKey, parsed.entry);
  };

  const decide = (id: string, decision: 'approved' | 'rejected') => {
    getQueue().decide(id, decision, 'editor');
    setTick((n) => n + 1);
  };

  const applyApproved = () => {
    const newVersion = bumpVersion(targetTable.version);
    const result = getQueue().applyApproved(targetTable, newVersion);
    if (scope === 'editor') applyEditorTable(result.table);
    else applyGameTable(result.table);
    setNotice(t('ed.localization.applied', { applied: result.applied.length, skipped: result.skipped.length, version: newVersion }));
    setTick((n) => n + 1);
    return result;
  };

  const requestAi = async () => {
    const missing = set.missingKeys(targetLocale);
    const result = await getQueue().requestAiTranslations(new UnavailableTranslationProvider(), targetLocale, missing, targetTable);
    setAiStatus(result.status === 'unavailable'
      ? t('ed.localization.aiUnavailable')
      : t('ed.localization.aiDone', { created: result.created.length, failed: result.failures.length }));
    setTick((n) => n + 1);
    return result;
  };

  const importText = (text: string, filename: string) => {
    const isCsv = filename.toLowerCase().endsWith('.csv');
    const result = isCsv ? importCsv(text, targetLocale, baseTable) : importJson(text, baseTable);
    setImportDiagnostics(result.diagnostics);
    let created = 0;
    if (!result.diagnostics.some((d) => d.kind === 'corrupt-resource')) {
      for (const key of result.importedKeys) {
        const entry = result.table.entries[key]!;
        if (entryText(entry) !== entryText(targetTable.entries[key])) {
          getQueue().propose({ key, locale: targetLocale, proposed: entry, source: 'manual', current: targetTable.entries[key] });
          created++;
        }
      }
    }
    setNotice(t('ed.localization.importResult', { imported: created, rejected: result.rejectedKeys.length }));
    setTick((n) => n + 1);
    return { ...result, created };
  };

  const onImportFile = async (file: File) => {
    importText(await file.text(), file.name);
  };

  // E2E hook (deterministic panel driving, same pattern as other panels).
  useEffect(() => {
    (window as unknown as { __aetherLocalization?: unknown }).__aetherLocalization = {
      state: () => ({
        scope, targetLocale, selectedKey,
        pending: getQueue().list('pending').length,
        approved: getQueue().list('approved').length,
        missingByLocale: set.report().missingByLocale,
        diagnostics: set.getDiagnostics().map((d) => d.kind),
        importDiagnostics: importDiagnostics.map((d) => d.kind),
        notice, aiStatus,
        uiScale: a11y.settings.uiScale, reducedMotion: a11y.settings.reducedMotion,
        contrastFailures: contrast.filter((c) => !c.pass).map((c) => c.name),
      }),
      setScope: (s: Scope) => setScope(s),
      setTargetLocale: (l: string) => setTargetLocale(l),
      selectKey: (k: string) => setSelectedKey(k),
      propose: (key: string, value: string) => propose(key, value).id,
      decide: (id: string, decision: 'approved' | 'rejected') => decide(id, decision),
      applyApproved: () => applyApproved(),
      importText: (text: string, filename: string) => importText(text, filename),
      requestAi: () => requestAi(),
      value: (loc: string, key: string) => entryText(set.getTable(loc)?.entries[key]),
      setUiScale: (v: number) => a11y.setUiScale(v),
      setReducedMotion: (v: boolean) => a11y.setReducedMotion(v),
    };
  });

  const selectedBase = selectedKey ? baseTable.entries[selectedKey] : undefined;
  const selectedCurrent = selectedKey ? targetTable.entries[selectedKey] : undefined;
  const draftProblems = selectedKey && selectedBase !== undefined
    ? (() => { const p = parseDraft(draft, selectedBase); return p.entry ? placeholderMismatch(selectedBase, p.entry) : [p.error ?? '']; })()
    : [];

  return (
    <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="localization-panel">
      <SectionTitle>{t('ed.localization.title')}</SectionTitle>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: 12 }}>{t('ed.localization.scope')}</span>
        <Select
          ariaLabel={t('ed.localization.scope')}
          value={scope}
          onChange={(v) => { setScope(v as Scope); setSelectedKey(''); }}
          options={[
            { value: 'editor', label: t('ed.localization.scopeEditor') },
            { value: 'game', label: t('ed.localization.scopeGame') },
          ]}
        />
        <span style={{ fontSize: 12 }}>{t('ed.localization.targetLocale')}</span>
        <Select
          ariaLabel={t('ed.localization.targetLocale')}
          value={targetLocale}
          onChange={setTargetLocale}
          options={set.locales().map((loc) => ({ value: loc, label: loc }))}
        />
        <span style={{ fontSize: 12 }}>{t('ed.localization.language')}</span>
        <Select
          ariaLabel={t('ed.localization.language')}
          value={locale}
          onChange={(v) => setLocale(v as 'zh-CN' | 'en')}
          options={[{ value: 'zh-CN', label: '中文' }, { value: 'en', label: 'English' }]}
        />
      </div>

      <SectionTitle>{t('ed.localization.missingReport')}</SectionTitle>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {Object.entries(report.missingByLocale).map(([loc, missing]) => (
          <div key={loc} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {missing.length === 0
              ? <StatusBadge status="ok">{t('ed.localization.missingIn', { locale: loc, count: 0 })}</StatusBadge>
              : <StatusBadge status="warning">{t('ed.localization.missingIn', { locale: loc, count: missing.length })}</StatusBadge>}
            {missing.slice(0, 8).map((k) => <Badge key={k}>{k}</Badge>)}
          </div>
        ))}
        <div style={{ fontWeight: 600, marginTop: 4 }}>{t('ed.localization.runtimeDiagnostics')}</div>
        {report.diagnostics.length === 0
          ? <div>{t('ed.localization.noDiagnostics')}</div>
          : report.diagnostics.slice(-12).map((d, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <StatusBadge status={d.kind === 'missing-key' ? 'warning' : 'info'}>{d.kind}</StatusBadge>
              <span>{d.detail}</span>
            </div>
          ))}
      </div>

      <SectionTitle>{t('ed.localization.keyBrowser')}</SectionTitle>
      <TextInput value={search} onChange={setSearch} placeholder={t('ed.localization.searchKeys')} ariaLabel={t('ed.localization.searchKeys')} />
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>
        {t('ed.localization.keyCount', { count: keys.length, shown: Math.min(keys.length, 200) })}
      </div>
      <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--aether-border)', borderRadius: 6 }}>
        {keys.slice(0, 200).map((key) => {
          const missingIn = set.locales().filter((loc) => set.getTable(loc)?.entries[key] === undefined);
          return (
            <button
              key={key}
              type="button"
              onClick={() => setSelectedKey(key)}
              style={{
                display: 'flex', gap: 6, alignItems: 'center', width: '100%', textAlign: 'left',
                background: key === selectedKey ? 'var(--aether-bg-active)' : 'transparent',
                border: 'none', borderBottom: '1px solid var(--aether-border)', padding: '5px 8px',
                cursor: 'pointer', color: 'inherit', fontSize: 12, fontFamily: 'monospace',
              }}
            >
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{key}</span>
              {missingIn.map((loc) => <StatusBadge key={loc} status="warning">{loc}</StatusBadge>)}
            </button>
          );
        })}
      </div>

      {selectedKey && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 700 }}>{selectedKey}</div>
          <div style={{ fontSize: 12 }}><span style={{ color: 'var(--aether-text-muted)' }}>{t('ed.localization.baseValue')}: </span>{entryText(selectedBase)}</div>
          <div style={{ fontSize: 12 }}><span style={{ color: 'var(--aether-text-muted)' }}>{t('ed.localization.currentValue', { locale: targetLocale })}: </span>{entryText(selectedCurrent)}</div>
          <label style={{ fontSize: 12 }}>
            {t('ed.localization.proposedValue')}
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={3}
              aria-label={t('ed.localization.proposedValue')}
              style={{
                width: '100%', boxSizing: 'border-box', marginTop: 4, background: 'var(--aether-input-bg)',
                color: 'var(--aether-text)', border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8,
              }}
            />
          </label>
          {draftProblems.length > 0 && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
              <StatusBadge status="error">{t('ed.localization.problems')}</StatusBadge>
              <span>{draftProblems.join('; ')}</span>
            </div>
          )}
          <div>
            <Button variant="primary" onClick={onProposeDraft}>{t('ed.localization.propose')}</Button>
          </div>
        </div>
      )}

      <SectionTitle>{t('ed.localization.reviewQueue')}</SectionTitle>
      {proposals.length === 0
        ? <div style={{ fontSize: 12 }}>{t('ed.localization.queueEmpty')}</div>
        : proposals.map((p) => (
          <div key={p.id} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 700 }}>{p.key}</span>
              <Badge>{p.locale}</Badge>
              <Badge>{p.source}</Badge>
              <StatusBadge status={p.status === 'approved' ? 'ok' : p.status === 'rejected' ? 'error' : 'info'}>
                {p.status}
              </StatusBadge>
            </div>
            <DiffText current={entryText(p.current)} proposed={entryText(p.proposed)} />
            {p.problems.length > 0 && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <StatusBadge status="error">{t('ed.localization.problems')}</StatusBadge>
                <span>{p.problems.join('; ')}</span>
              </div>
            )}
            {p.status === 'pending' && (
              <div style={{ display: 'flex', gap: 6 }}>
                <Button onClick={() => decide(p.id, 'approved')}>{t('ed.localization.approve')}</Button>
                <Button variant="danger" onClick={() => decide(p.id, 'rejected')}>{t('ed.localization.reject')}</Button>
              </div>
            )}
          </div>
        ))}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={applyApproved}>{t('ed.localization.applyApproved')}</Button>
        <Button onClick={() => void requestAi()}>{t('ed.localization.aiRequest')}</Button>
        <Button onClick={() => fileRef.current?.click()}>{t('ed.localization.import')}</Button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,.csv"
          aria-hidden="true"
          tabIndex={-1}
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); e.target.value = ''; }}
        />
        <Button onClick={() => download(`${scope}.${targetLocale}.json`, exportJson(targetTable), 'application/json')}>{t('ed.localization.exportJson')}</Button>
        <Button onClick={() => download(`${scope}.${targetLocale}.csv`, exportCsv(targetTable, baseTable), 'text/csv')}>{t('ed.localization.exportCsv')}</Button>
      </div>
      {aiStatus && <div style={{ fontSize: 12 }} role="status">{aiStatus}</div>}
      {notice && <div style={{ fontSize: 12 }} role="status">{notice}</div>}
      {importDiagnostics.length > 0 && (
        <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontWeight: 600 }}>{t('ed.localization.importDiagnostics')}</div>
          {importDiagnostics.map((d, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <StatusBadge status={d.kind === 'corrupt-resource' ? 'error' : 'warning'}>{d.kind}</StatusBadge>
              <span>{d.detail}</span>
            </div>
          ))}
        </div>
      )}

      <SectionTitle>{t('ed.localization.a11yTitle')}</SectionTitle>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ minWidth: 120 }}>{t('ed.localization.uiScale')} {a11y.settings.uiScale.toFixed(2)}×</span>
          <Slider value={a11y.settings.uiScale} onChange={a11y.setUiScale} min={0.8} max={1.6} step={0.05} ariaLabel={t('ed.localization.uiScale')} />
        </label>
        <Checkbox checked={a11y.settings.reducedMotion} onChange={a11y.setReducedMotion} label={t('ed.localization.reducedMotion')} />
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.localization.reducedMotionHelp')}</div>
      </div>

      <SectionTitle>{t('ed.localization.contrastTitle')} · {theme}</SectionTitle>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
        {contrast.map((c) => (
          <div key={c.name} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <StatusBadge status={c.pass ? 'ok' : 'error'}>{c.pass ? t('ed.localization.contrastPass') : t('ed.localization.contrastFail')}</StatusBadge>
            <span style={{ flex: 1 }}>{c.name}</span>
            <span style={{ fontFamily: 'monospace' }}>{c.fg} / {c.bg}</span>
            <strong>{c.ratio.toFixed(2)}:1</strong>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.localization.rtlNote')}</div>
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.localization.srNote')}</div>
    </div>
  );
}
