// M16 Asset Library panel: two independent main menus (commercial /
// non-commercial) plus a License Unverified quarantine view. Licenses are
// first-class data: every entry shows its license, author, source and
// commercial judgement. Imports go through staging governance; commercial
// export is gated by the library export check.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import {
  Badge, Button, SectionTitle, StatusBadge, useToast, t, useI18n,
} from '@aether/editor-ui';
import { layerFromCatalog, unverifiedRecord, LICENSE_CATALOG, type LicenseRecord } from '@aether/engine-core';
import { apiClient, type LibraryEntryInfo, type ExportCheckInfo, type RemoteAssetInfo, type LibraryReferencesResult, type LibraryDuplicatesResult } from './api.js';
import { useEditor } from './store.js';

type Menu = 'commercial' | 'noncommercial' | 'unverified';

interface LibraryUiState {
  menu: Menu;
  entries: LibraryEntryInfo[];
  counts: { commercial: number; noncommercial: number; unverified: number };
  staged: { assetId: string; originalName?: string }[];
  selectedId: string | null;
  exportResult: ExportCheckInfo | null;
  remoteResults: RemoteAssetInfo[];
  references: LibraryReferencesResult | null;
  duplicates: LibraryDuplicatesResult | null;
  set: (patch: Partial<LibraryUiState>) => void;
}
const useLibraryUi = create<LibraryUiState>((set) => ({
  menu: 'commercial',
  entries: [],
  counts: { commercial: 0, noncommercial: 0, unverified: 0 },
  staged: [],
  selectedId: null,
  exportResult: null,
  remoteResults: [],
  references: null,
  duplicates: null,
  set: (patch) => set(patch),
}));

const MENU_LABEL: Record<Menu, string> = {
  commercial: t('ed.assetlibrarypanel.a42f49'),
  noncommercial: t('ed.assetlibrarypanel.1069d7'),
  unverified: t('ed.assetlibrarypanel.192fbe'),
};

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function AssetLibraryPanel() {
  useI18n(); // M35: re-render on locale change
  const sceneId = useEditor((s) => s.sceneId);
  const submit = useEditor((s) => s.submit);
  const selectedEntityId = useEditor((s) => s.selectedEntityId);
  const toast = useToast();
  const ui = useLibraryUi();
  const [text, setText] = useState('');
  const [licenseId, setLicenseId] = useState('unknown');
  const [author, setAuthor] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [provider, setProvider] = useState('polyhaven');
  const [remoteQuery, setRemoteQuery] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!sceneId) return;
    const r = await apiClient.libraryList(sceneId, { menu: ui.menu, ...(text ? { text } : {}) });
    ui.set({ entries: r.entries, counts: r.counts, staged: r.staged });
    const refs = await apiClient.libraryReferences(sceneId).catch(() => null);
    if (refs) ui.set({ references: refs });
    const dups = await apiClient.libraryDuplicates(sceneId).catch(() => null);
    if (dups) ui.set({ duplicates: dups });
  };

  useEffect(() => { void refresh().catch((e) => toast.push(String(e))); }, [sceneId, ui.menu]);

  // E2E hook: lets the acceptance script drive the panel deterministically.
  useEffect(() => {
    (window as unknown as { __aetherLibrary?: unknown }).__aetherLibrary = {
      refresh,
      setMenu: (m: Menu) => ui.set({ menu: m }),
      state: () => ({ menu: useLibraryUi.getState().menu, counts: useLibraryUi.getState().counts, names: useLibraryUi.getState().entries.map((e) => e.name), references: useLibraryUi.getState().references?.report ?? null }),
      references: async (assetId?: string) => {
        if (!sceneId) return null;
        const r = await apiClient.libraryReferences(sceneId, assetId);
        ui.set({ references: r });
        return r;
      },
      duplicates: async () => {
        if (!sceneId) return null;
        const r = await apiClient.libraryDuplicates(sceneId);
        ui.set({ duplicates: r });
        return r;
      },
      mergeImpact: async (keepAssetId: string, groupAssetIds: string[]) => {
        if (!sceneId) return null;
        const r = await apiClient.libraryMergeImpact(sceneId, keepAssetId, groupAssetIds);
        ui.set({ duplicates: r });
        return r;
      },
      exportCheck: async (commercial: boolean) => {
        if (!sceneId) return null;
        const r = await apiClient.libraryExportCheck(sceneId, commercial);
        ui.set({ exportResult: r });
        return r;
      },
    };
  }, [sceneId]);

  const buildLicense = (): LicenseRecord => {
    if (licenseId === 'unknown') return unverifiedRecord({ author, sourceUrl });
    return {
      asset: layerFromCatalog(licenseId),
      author,
      sourceUrl,
      ...(author ? { attributionText: `by ${author}` } : {}),
      acquiredAt: new Date().toISOString(),
      verifiedBy: 'manual:editor',
      modificationHistory: [],
    };
  };

  const onImportFile = async (file: File) => {
    if (!sceneId) return;
    setBusy(true);
    try {
      const base64 = await fileToBase64(file);
      const r = await apiClient.libraryImport(sceneId, { name: file.name, base64, license: buildLicense() });
      if (!r.ok) toast.push(t('ed.assetlibrarypanel.167246', { a0: r.error ?? '', a1: (r.validationErrors ?? []).join('; ') }));
      else toast.push(r.duplicate ? t('ed.assetlibrarypanel.8bbdff') : t('ed.assetlibrarypanel.e6d452', { a0: file.name }));
      await refresh();
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const onPlace = async (entry: LibraryEntryInfo) => {
    if (!selectedEntityId) { toast.push(t('ed.assetlibrarypanel.c8cca0')); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId: entry.assetId, contentHash: entry.contentHash });
    toast.push(r.status === 'committed' ? t('ed.assetlibrarypanel.d6e79f', { a0: entry.name }) : t('ed.assetlibrarypanel.07f6bd', { a0: r.message ?? r.code ?? '' }));
  };

  const onSetLicense = async (entry: LibraryEntryInfo) => {
    if (!sceneId) return;
    const r = await apiClient.librarySetLicense(sceneId, entry.assetId, buildLicense(), 'license verified in editor');
    toast.push(r.ok ? t('ed.assetlibrarypanel.365a14') : t('ed.assetlibrarypanel.88a96e', { a0: r.error ?? '' }));
    await refresh();
  };

  const onExportCheck = async (commercial: boolean) => {
    if (!sceneId) return;
    const r = await apiClient.libraryExportCheck(sceneId, commercial);
    ui.set({ exportResult: r });
    toast.push(r.ok ? t('ed.assetlibrarypanel.4e72f8') : t('ed.assetlibrarypanel.fadf1f', { a0: r.blocked.length }));
  };

  const onSearchRemote = async () => {
    if (!sceneId) return;
    setBusy(true);
    try {
      const r = await apiClient.librarySearchRemote(sceneId, provider, remoteQuery);
      ui.set({ remoteResults: r.results });
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const onDownload = async (remote: RemoteAssetInfo) => {
    if (!sceneId) return;
    setBusy(true);
    try {
      const r = await apiClient.libraryDownload(sceneId, provider, remote, remote.license);
      toast.push(r.ok ? t('ed.assetlibrarypanel.8038cd', { a0: remote.name }) : t('ed.assetlibrarypanel.61be3e', { a0: r.error ?? '' }));
      await refresh();
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const selected = ui.entries.find((e) => e.assetId === ui.selectedId) ?? null;

  return (
    <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
      <SectionTitle>{t('ed.assetlibrarypanel.60c9d4')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        {(Object.keys(MENU_LABEL) as Menu[]).map((m) => (
          <Button key={m} variant={ui.menu === m ? 'primary' : 'ghost'} onClick={() => ui.set({ menu: m, selectedId: null })}>
            {MENU_LABEL[m]}（{ui.counts[m]}）
          </Button>
        ))}
      </div>
      {ui.menu === 'noncommercial' && <div style={{ marginBottom: 6 }}><StatusBadge status="warning">{t('ed.assetlibrarypanel.f99e64')}</StatusBadge></div>}
      {ui.menu === 'unverified' && <div style={{ marginBottom: 6 }}><StatusBadge status="quarantined">{t('ed.assetlibrarypanel.d09c09')}</StatusBadge></div>}
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('ed.assetlibrarypanel.9c0b6e')} style={{ flex: 1 }} />
        <Button onClick={() => void refresh()}>{t('ed.assetlibrarypanel.f04090')}</Button>
      </div>
      {ui.staged.length > 0 && (
        <div style={{ border: '1px solid #f5a524', padding: 8, marginBottom: 8 }}>
          <div>{t('ed.assetlibrarypanel.2f444d')} {ui.staged.length} {t('ed.assetlibrarypanel.719262')}{ui.staged.map((s) => s.originalName ?? s.assetId).join(', ')}</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <Button onClick={() => sceneId && void apiClient.libraryRecoverStaging(sceneId, 'adopt').then(refresh)}>{t('ed.assetlibrarypanel.8535c8')}</Button>
            <Button variant="ghost" onClick={() => sceneId && void apiClient.libraryRecoverStaging(sceneId, 'discard').then(refresh)}>{t('ed.assetlibrarypanel.ea4899')}</Button>
          </div>
        </div>
      )}
      <div>
        {ui.entries.map((e) => (
          <button key={e.assetId} type="button" onClick={() => ui.set({ selectedId: e.assetId })} aria-current={ui.selectedId === e.assetId ? 'true' : undefined}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: 6, border: 'none', borderBottom: '1px solid var(--border, #333)', cursor: 'pointer', color: 'inherit', background: ui.selectedId === e.assetId ? 'rgba(120,120,255,0.12)' : 'transparent' }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <strong>{e.name}</strong>
              <Badge>{e.license.asset.licenseId}</Badge>
              <Badge>{e.sourceDetail}</Badge>
              <StatusBadge status={e.menu === 'unverified' ? 'quarantined' : e.menu === 'noncommercial' ? 'warning' : 'ok'}>{MENU_LABEL[e.menu]}</StatusBadge>
              {e.integrityError && <StatusBadge status="error">{t('ed.assetlibrarypanel.db4236')}</StatusBadge>}
              {(() => {
                const n = ui.references?.report.byAsset[e.assetId]?.length ?? 0;
                return n > 0
                  ? <span data-testid={`ref-count-${e.assetId}`}><Badge>{t('ed.assetlibrarypanel.96f8d4')} {n} {t('ed.assetlibrarypanel.59e25a')}</Badge></span>
                  : <span data-testid={`ref-count-${e.assetId}`}><Badge>{t('ed.assetlibrarypanel.2c6270')}</Badge></span>;
              })()}
            </div>
            <div style={{ fontSize: 12, opacity: 0.8 }}>{e.format} · {(e.byteLength / 1024).toFixed(1)} KB · {e.license.author || t('ed.assetlibrarypanel.87e72c')}</div>
          </button>
        ))}
        {ui.entries.length === 0 && <div style={{ opacity: 0.7 }}>{t('ed.assetlibrarypanel.4ca55b')}</div>}
      </div>
      {ui.references && ui.references.report.dangling.length > 0 && (
        <div data-testid="dangling-refs" style={{ marginTop: 6 }}>
          <StatusBadge status="error">{t('ed.assetlibrarypanel.445bf6')}</StatusBadge>{' '}
          {ui.references.report.dangling.length} {t('ed.assetlibrarypanel.76c7a7')}
          {ui.references.report.dangling.map((r, i) => (
            <div key={i} style={{ fontSize: 12 }}>· {r.assetId}（{r.kind}{r.entityName ? ` · ${r.entityName}` : ''}）</div>
          ))}
        </div>
      )}
      {selected && (
        <div style={{ marginTop: 10, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
          <SectionTitle>{t('ed.assetlibrarypanel.2d725d')}</SectionTitle>
          <div>{t('ed.assetlibrarypanel.3d1017')}{selected.license.asset.licenseName}（{selected.license.asset.licenseId}）</div>
          <div>{t('ed.assetlibrarypanel.182c9b')}{selected.license.asset.verification}{selected.license.asset.verificationNote ? ` — ${selected.license.asset.verificationNote}` : ''}</div>
          <div>{t('ed.assetlibrarypanel.40deed')}{selected.license.author || t('ed.assetlibrarypanel.f1b46a')}</div>
          <div>{t('ed.assetlibrarypanel.64b3b5')}{selected.license.sourceUrl || t('ed.assetlibrarypanel.f1b46a')}</div>
          <div>{t('ed.assetlibrarypanel.4eec32')}{selected.contentHash.slice(0, 16)}…</div>
          {selected.integrityError && <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><StatusBadge status="error">{t('ed.assetlibrarypanel.db4236')}</StatusBadge><span>{selected.integrityError}</span></div>}
          <div data-testid="asset-references" style={{ marginTop: 6 }}>
            {(() => {
              const refs = ui.references?.report.byAsset[selected.assetId] ?? [];
              if (refs.length === 0) return <div>{t('ed.assetlibrarypanel.477e25')}</div>;
              return (
                <div>
                  <div style={{ color: '#f5a524' }}>{t('ed.assetlibrarypanel.cdcec6')} {refs.length} {t('ed.assetlibrarypanel.b6a47f')}</div>
                  {refs.map((r, i) => (
                    <div key={i} style={{ fontSize: 12 }}>
                      · {r.kind === 'scene-entity' && t('ed.assetlibrarypanel.814ec6', { a0: r.entityName ?? r.entityId, a1: r.component, a2: r.field })}
                      {r.kind === 'prefab-template' && t('ed.assetlibrarypanel.e4e918', { a0: r.prefabId, a1: r.localId, a2: r.component, a3: r.field })}
                      {r.kind === 'prefab-override' && t('ed.assetlibrarypanel.057de2', { a0: r.entityName ?? r.entityId, a1: r.localId ?? '' })}
                      {r.kind === 'script-graph' && t('ed.assetlibrarypanel.e2751e', { a0: r.graphId, a1: r.nodeId, a2: r.param })}
                      {r.kind === 'scene-setting' && t('ed.assetlibrarypanel.e235c3', { a0: r.path })}
                      {r.kind === 'library-dependency' && t('ed.assetlibrarypanel.e65a4e', { a0: r.fromAssetId })}
                      {r.staleHash && <span style={{ color: '#e5484d' }}>{t('ed.assetlibrarypanel.a350d9')}</span>}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <Button onClick={() => void onPlace(selected)}>{t('ed.assetlibrarypanel.26a87f')}</Button>
            <Button variant="ghost" onClick={() => void onSetLicense(selected)}>{t('ed.assetlibrarypanel.2dd5f7')}</Button>
          </div>
        </div>
      )}
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
        <SectionTitle>{t('ed.assetlibrarypanel.449519')}</SectionTitle>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <select value={licenseId} onChange={(e) => setLicenseId(e.target.value)}>
            <option value="unknown">{t('ed.assetlibrarypanel.3a5518')}</option>
            {Object.keys(LICENSE_CATALOG).map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
          <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder={t('ed.assetlibrarypanel.698bea')} />
          <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder={t('ed.assetlibrarypanel.4d0cf4')} />
          <input type="file" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); }} />
        </div>
      </div>
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
        <SectionTitle>{t('ed.assetlibrarypanel.01257a')}</SectionTitle>
        <div style={{ display: 'flex', gap: 6 }}>
          <select value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="polyhaven">Poly Haven</option>
            <option value="ambientcg">ambientCG</option>
            <option value="kenney">Kenney</option>
            <option value="quaternius">Quaternius</option>
          </select>
          <input value={remoteQuery} onChange={(e) => setRemoteQuery(e.target.value)} placeholder={t('ed.assetlibrarypanel.cc1b21')} style={{ flex: 1 }} />
          <Button disabled={busy} onClick={() => void onSearchRemote()}>{t('ed.assetlibrarypanel.f04090')}</Button>
        </div>
        {ui.remoteResults.map((r) => (
          <div key={r.remoteId} style={{ padding: 6, borderBottom: '1px solid var(--border, #333)' }}>
            <div><strong>{r.name}</strong> · {r.license.asset.licenseId} · {r.author}</div>
            <div style={{ fontSize: 12, opacity: 0.8 }}>{r.pageUrl}</div>
            <Button variant="ghost" disabled={busy} onClick={() => void onDownload(r)}>{t('ed.assetlibrarypanel.9fdcdc')}</Button>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
        <SectionTitle>{t('ed.assetlibrarypanel.0e4344')}</SectionTitle>
        <div style={{ display: 'flex', gap: 6 }}>
          <Button onClick={() => void onExportCheck(true)}>{t('ed.assetlibrarypanel.0573eb')}</Button>
          <Button variant="ghost" onClick={() => void onExportCheck(false)}>{t('ed.assetlibrarypanel.0e6d14')}</Button>
        </div>
        {ui.exportResult && (
          <div style={{ marginTop: 6 }}>
            <div>{t('ed.assetlibrarypanel.010f73')} {ui.exportResult.referencedCount} {t('ed.assetlibrarypanel.d0ae19')}{ui.exportResult.ok ? t('ed.assetlibrarypanel.97fcbb') : t('ed.assetlibrarypanel.38c80b')}</div>
            {ui.exportResult.blocked.map((b) => (
              <div key={b.assetId} style={{ display: 'flex', gap: 6, alignItems: 'center' }}><StatusBadge status="blocked">{b.menu}</StatusBadge><span>{b.name}：{b.reasons.join('; ')}</span></div>
            ))}
            {ui.exportResult.missing.map((m) => (
              <div key={m.assetId} style={{ display: 'flex', gap: 6, alignItems: 'center' }}><StatusBadge status="warning">{t('ed.assetlibrarypanel.2fe9b7')}</StatusBadge><span>{m.assetId}：{m.reason}</span></div>
            ))}
            {(ui.exportResult.qualityWarnings ?? []).map((q) => (
              <div key={q.assetId} style={{ color: '#f5a524', marginTop: 4 }}>
                <div>{q.name} {t('ed.assetlibrarypanel.793112')}{q.reportHash ? t('ed.assetlibrarypanel.987ea9', { a0: q.reportHash.slice(0, 12) }) : ''}</div>
                {q.warnings.map((w, wi) => (
                  <div key={wi}>[{w.type}] {w.message}</div>
                ))}
                {q.waivers.map((wv) => (
                  <div key={wv.id}>{t('ed.assetlibrarypanel.b63445')} {wv.id} [{wv.issueType}]：{wv.reason}</div>
                ))}
              </div>
            ))}
            <details>
              <summary>{t('ed.assetlibrarypanel.f8ca1c')}</summary>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{ui.exportResult.licensesManifest}</pre>
            </details>
          </div>
        )}
      </div>
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }} data-testid="duplicates-section">
        <SectionTitle>{t('ed.assetlibrarypanel.a43be4')}</SectionTitle>
        <div style={{ fontSize: 12, opacity: 0.8 }}>{t('ed.assetlibrarypanel.c9312d')}</div>
        {ui.duplicates && ui.duplicates.duplicates.exactGroups.length === 0 && ui.duplicates.duplicates.nearCandidates.length === 0 && (
          <div style={{ marginTop: 6 }}>{t('ed.assetlibrarypanel.b851b6')} {ui.duplicates.duplicates.totalAssets} {t('ed.assetlibrarypanel.9b5d21')}</div>
        )}
        {ui.duplicates?.duplicates.exactGroups.map((g) => (
          <div key={g.contentHash} style={{ marginTop: 8, border: '1px solid var(--border, #333)', padding: 8 }}>
            <div>{t('ed.assetlibrarypanel.0f7d93')} {g.contentHash.slice(0, 12)}…）{g.licenseConflict && <> <StatusBadge status="error">{t('ed.assetlibrarypanel.d80750')}</StatusBadge></>}</div>
            {g.members.map((m) => (
              <div key={m.assetId} style={{ fontSize: 12 }}>· {m.name} — {m.licenseId} / {m.menu}{m.integrityError ? t('ed.assetlibrarypanel.d0fc03') : ''}</div>
            ))}
            {g.conflictDetail && <div style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}><StatusBadge status="error">{t('ed.assetlibrarypanel.d80750')}</StatusBadge><span>{g.conflictDetail}</span></div>}
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              {g.members.map((m) => (
                <Button key={m.assetId} variant="ghost" onClick={() => sceneId && void apiClient.libraryMergeImpact(sceneId, m.assetId, g.members.map((x) => x.assetId)).then((r) => ui.set({ duplicates: r }))}>
                  {t('ed.assetlibrarypanel.d046ac')}  {m.name} {t('ed.assetlibrarypanel.521315')}
                </Button>
              ))}
            </div>
          </div>
        ))}
        {ui.duplicates?.duplicates.nearCandidates.map((c, i) => (
          <div key={i} style={{ marginTop: 8, border: '1px dashed var(--border, #333)', padding: 8 }}>
            <div>{t('ed.assetlibrarypanel.f96a38')}{c.licenseConflict && <> <StatusBadge status="error">{t('ed.assetlibrarypanel.d80750')}</StatusBadge></>}</div>
            <div style={{ fontSize: 12 }}>· {c.a.name} — {c.a.licenseId} / {c.a.menu}</div>
            <div style={{ fontSize: 12 }}>· {c.b.name} — {c.b.licenseId} / {c.b.menu}</div>
            <div style={{ fontSize: 12, opacity: 0.85 }}>{t('ed.assetlibrarypanel.f6d9ae')}{c.reasons.join('；')}</div>
          </div>
        ))}
        {ui.duplicates?.impact && (
          <div data-testid="merge-impact" style={{ marginTop: 8, border: '1px solid #f5a524', padding: 8 }}>
            <div>{t('ed.assetlibrarypanel.ceca4a')}</div>
            <div style={{ fontSize: 12 }}>{t('ed.assetlibrarypanel.d046ac')} {ui.duplicates.impact.keepAssetId}{t('ed.assetlibrarypanel.5343b7')} {ui.duplicates.impact.removeAssetIds.join(', ') || t('ed.assetlibrarypanel.720777')}</div>
            <div style={{ fontSize: 12 }}>{t('ed.assetlibrarypanel.c2b86e')} {ui.duplicates.impact.totalRepointReferences} {t('ed.assetlibrarypanel.59e25a')}</div>
            {ui.duplicates.impact.repoint.map((r) => (
              <div key={r.fromAssetId} style={{ fontSize: 12 }}>{t('ed.assetlibrarypanel.688ad1')} {r.fromAssetId}：{r.locations.join('；')}</div>
            ))}
            <div style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
              <StatusBadge status={ui.duplicates.impact.licenseConflict ? 'error' : 'ok'}>{ui.duplicates.impact.licenseConflict ? t('ed.assetlibrarypanel.d80750') : t('status.ok')}</StatusBadge>
              <span>{ui.duplicates.impact.licenseConsequence}</span>
            </div>
            {ui.duplicates.impact.stateNotes.map((n, i) => <div key={i} style={{ fontSize: 12 }}>· {n}</div>)}
          </div>
        )}
      </div>
    </div>
  );
}
