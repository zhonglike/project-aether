// M16 Asset Library panel: two independent main menus (commercial /
// non-commercial) plus a License Unverified quarantine view. Licenses are
// first-class data: every entry shows its license, author, source and
// commercial judgement. Imports go through staging governance; commercial
// export is gated by the library export check.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { Badge, Button, SectionTitle, useToast } from '@aether/editor-ui';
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
  commercial: '可商用资产',
  noncommercial: '不可商用资产',
  unverified: '待核验（隔离区）',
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
      if (!r.ok) toast.push(`导入失败：${r.error ?? ''} ${(r.validationErrors ?? []).join('; ')}`);
      else toast.push(r.duplicate ? '内容重复，已返回既有条目' : `已导入 ${file.name}`);
      await refresh();
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const onPlace = async (entry: LibraryEntryInfo) => {
    if (!selectedEntityId) { toast.push('先在场景中选中一个实体'); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId: entry.assetId, contentHash: entry.contentHash });
    toast.push(r.status === 'committed' ? `已放置 ${entry.name}` : `放置被拒绝：${r.message ?? r.code ?? ''}`);
  };

  const onSetLicense = async (entry: LibraryEntryInfo) => {
    if (!sceneId) return;
    const r = await apiClient.librarySetLicense(sceneId, entry.assetId, buildLicense(), 'license verified in editor');
    toast.push(r.ok ? '许可证已更新' : `更新失败：${r.error ?? ''}`);
    await refresh();
  };

  const onExportCheck = async (commercial: boolean) => {
    if (!sceneId) return;
    const r = await apiClient.libraryExportCheck(sceneId, commercial);
    ui.set({ exportResult: r });
    toast.push(r.ok ? '导出检查通过' : `导出被拦截：${r.blocked.length} 项资产不合规`);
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
      toast.push(r.ok ? `已下载并入库 ${remote.name}` : `下载入库失败：${r.error ?? ''}`);
      await refresh();
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const selected = ui.entries.find((e) => e.assetId === ui.selectedId) ?? null;

  return (
    <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
      <SectionTitle>资产库（M16）</SectionTitle>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        {(Object.keys(MENU_LABEL) as Menu[]).map((m) => (
          <Button key={m} variant={ui.menu === m ? 'primary' : 'ghost'} onClick={() => ui.set({ menu: m, selectedId: null })}>
            {MENU_LABEL[m]}（{ui.counts[m]}）
          </Button>
        ))}
      </div>
      {ui.menu === 'noncommercial' && <div style={{ color: '#e5484d', marginBottom: 6 }}>本菜单资产禁止用于商业游戏和商业发布，除非获得额外授权。</div>}
      {ui.menu === 'unverified' && <div style={{ color: '#f5a524', marginBottom: 6 }}>待核验资产不得进入商用菜单与商用导出；核实许可证后可移出隔离区。</div>}
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="搜索名称/作者/标签" style={{ flex: 1 }} />
        <Button onClick={() => void refresh()}>搜索</Button>
      </div>
      {ui.staged.length > 0 && (
        <div style={{ border: '1px solid #f5a524', padding: 8, marginBottom: 8 }}>
          <div>暂存残留 {ui.staged.length} 项（导入中断）：{ui.staged.map((s) => s.originalName ?? s.assetId).join(', ')}</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <Button onClick={() => sceneId && void apiClient.libraryRecoverStaging(sceneId, 'adopt').then(refresh)}>采纳（入隔离区）</Button>
            <Button variant="ghost" onClick={() => sceneId && void apiClient.libraryRecoverStaging(sceneId, 'discard').then(refresh)}>丢弃</Button>
          </div>
        </div>
      )}
      <div>
        {ui.entries.map((e) => (
          <div key={e.assetId} onClick={() => ui.set({ selectedId: e.assetId })}
            style={{ padding: 6, borderBottom: '1px solid var(--border, #333)', cursor: 'pointer', background: ui.selectedId === e.assetId ? 'rgba(120,120,255,0.12)' : undefined }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <strong>{e.name}</strong>
              <Badge>{e.license.asset.licenseId}</Badge>
              <Badge>{e.sourceDetail}</Badge>
              {e.integrityError && <Badge>完整性异常</Badge>}
              {(() => {
                const n = ui.references?.report.byAsset[e.assetId]?.length ?? 0;
                return n > 0
                  ? <span data-testid={`ref-count-${e.assetId}`}><Badge>被引用 {n} 处</Badge></span>
                  : <span data-testid={`ref-count-${e.assetId}`}><Badge>未引用</Badge></span>;
              })()}
            </div>
            <div style={{ fontSize: 12, opacity: 0.8 }}>{e.format} · {(e.byteLength / 1024).toFixed(1)} KB · {e.license.author || '作者未记录'}</div>
          </div>
        ))}
        {ui.entries.length === 0 && <div style={{ opacity: 0.7 }}>本菜单暂无资产。</div>}
      </div>
      {ui.references && ui.references.report.dangling.length > 0 && (
        <div data-testid="dangling-refs" style={{ color: '#e5484d', marginTop: 6 }}>
          悬空引用 {ui.references.report.dangling.length} 处（指向库中不存在的资产）：
          {ui.references.report.dangling.map((r, i) => (
            <div key={i} style={{ fontSize: 12 }}>· {r.assetId}（{r.kind}{r.entityName ? ` · ${r.entityName}` : ''}）</div>
          ))}
        </div>
      )}
      {selected && (
        <div style={{ marginTop: 10, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
          <SectionTitle>资产详情</SectionTitle>
          <div>许可证：{selected.license.asset.licenseName}（{selected.license.asset.licenseId}）</div>
          <div>核实状态：{selected.license.asset.verification}{selected.license.asset.verificationNote ? ` — ${selected.license.asset.verificationNote}` : ''}</div>
          <div>作者：{selected.license.author || '未记录'}</div>
          <div>来源：{selected.license.sourceUrl || '未记录'}</div>
          <div>内容哈希：{selected.contentHash.slice(0, 16)}…</div>
          {selected.integrityError && <div style={{ color: '#e5484d' }}>{selected.integrityError}</div>}
          <div data-testid="asset-references" style={{ marginTop: 6 }}>
            {(() => {
              const refs = ui.references?.report.byAsset[selected.assetId] ?? [];
              if (refs.length === 0) return <div>引用情况：未被引用（可安全删除）</div>;
              return (
                <div>
                  <div style={{ color: '#f5a524' }}>引用情况：被引用 {refs.length} 处 — 删除前必须先解除引用（删除守卫）</div>
                  {refs.map((r, i) => (
                    <div key={i} style={{ fontSize: 12 }}>
                      · {r.kind === 'scene-entity' && `场景实体 ${r.entityName ?? r.entityId} · ${r.component}.${r.field}`}
                      {r.kind === 'prefab-template' && `预制体 ${r.prefabId} 模板节点 ${r.localId} · ${r.component}.${r.field}`}
                      {r.kind === 'prefab-override' && `预制体实例 ${r.entityName ?? r.entityId} 覆盖 ${r.localId ?? ''}`}
                      {r.kind === 'script-graph' && `脚本图 ${r.graphId} 节点 ${r.nodeId} 参数 ${r.param}`}
                      {r.kind === 'scene-setting' && `场景设置 ${r.path}`}
                      {r.kind === 'library-dependency' && `资产依赖（来自 ${r.fromAssetId}）`}
                      {r.staleHash && <span style={{ color: '#e5484d' }}>（引用哈希已过期）</span>}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <Button onClick={() => void onPlace(selected)}>放置到选中实体</Button>
            <Button variant="ghost" onClick={() => void onSetLicense(selected)}>按下方表单更新许可证</Button>
          </div>
        </div>
      )}
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
        <SectionTitle>导入资产（许可证表单）</SectionTitle>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <select value={licenseId} onChange={(e) => setLicenseId(e.target.value)}>
            <option value="unknown">未知（入隔离区）</option>
            {Object.keys(LICENSE_CATALOG).map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
          <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="作者" />
          <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="来源 URL" />
          <input type="file" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); }} />
        </div>
      </div>
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
        <SectionTitle>开源资产源</SectionTitle>
        <div style={{ display: 'flex', gap: 6 }}>
          <select value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="polyhaven">Poly Haven</option>
            <option value="ambientcg">ambientCG</option>
            <option value="kenney">Kenney</option>
            <option value="quaternius">Quaternius</option>
          </select>
          <input value={remoteQuery} onChange={(e) => setRemoteQuery(e.target.value)} placeholder="关键词" style={{ flex: 1 }} />
          <Button disabled={busy} onClick={() => void onSearchRemote()}>搜索</Button>
        </div>
        {ui.remoteResults.map((r) => (
          <div key={r.remoteId} style={{ padding: 6, borderBottom: '1px solid var(--border, #333)' }}>
            <div><strong>{r.name}</strong> · {r.license.asset.licenseId} · {r.author}</div>
            <div style={{ fontSize: 12, opacity: 0.8 }}>{r.pageUrl}</div>
            <Button variant="ghost" disabled={busy} onClick={() => void onDownload(r)}>下载入库</Button>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }}>
        <SectionTitle>导出许可门控</SectionTitle>
        <div style={{ display: 'flex', gap: 6 }}>
          <Button onClick={() => void onExportCheck(true)}>商用导出检查</Button>
          <Button variant="ghost" onClick={() => void onExportCheck(false)}>非商用导出检查</Button>
        </div>
        {ui.exportResult && (
          <div style={{ marginTop: 6 }}>
            <div>场景引用资产 {ui.exportResult.referencedCount} 项；{ui.exportResult.ok ? '检查通过' : '检查未通过'}</div>
            {ui.exportResult.blocked.map((b) => (
              <div key={b.assetId} style={{ color: '#e5484d' }}>{b.name}（{b.menu}）：{b.reasons.join('; ')}</div>
            ))}
            {ui.exportResult.missing.map((m) => (
              <div key={m.assetId} style={{ color: '#f5a524' }}>缺失 {m.assetId}：{m.reason}</div>
            ))}
            {(ui.exportResult.qualityWarnings ?? []).map((q) => (
              <div key={q.assetId} style={{ color: '#f5a524', marginTop: 4 }}>
                <div>{q.name} 质量警告{q.reportHash ? `（报告 ${q.reportHash.slice(0, 12)}…）` : ''}</div>
                {q.warnings.map((w, wi) => (
                  <div key={wi}>[{w.type}] {w.message}</div>
                ))}
                {q.waivers.map((wv) => (
                  <div key={wv.id}>豁免 {wv.id} [{wv.issueType}]：{wv.reason}</div>
                ))}
              </div>
            ))}
            <details>
              <summary>LICENSES 清单</summary>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{ui.exportResult.licensesManifest}</pre>
            </details>
          </div>
        )}
      </div>
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #333)', paddingTop: 8 }} data-testid="duplicates-section">
        <SectionTitle>重复资产（F5）</SectionTitle>
        <div style={{ fontSize: 12, opacity: 0.8 }}>仅报告与影响分析：不会自动合并或删除任何资产；哈希相同不代表许可相同。</div>
        {ui.duplicates && ui.duplicates.duplicates.exactGroups.length === 0 && ui.duplicates.duplicates.nearCandidates.length === 0 && (
          <div style={{ marginTop: 6 }}>未发现重复或近似重复资产（共 {ui.duplicates.duplicates.totalAssets} 项）。</div>
        )}
        {ui.duplicates?.duplicates.exactGroups.map((g) => (
          <div key={g.contentHash} style={{ marginTop: 8, border: '1px solid var(--border, #333)', padding: 8 }}>
            <div>精确重复组（哈希 {g.contentHash.slice(0, 12)}…）{g.licenseConflict && <span style={{ color: '#e5484d' }}> · 许可冲突</span>}</div>
            {g.members.map((m) => (
              <div key={m.assetId} style={{ fontSize: 12 }}>· {m.name} — {m.licenseId} / {m.menu}{m.integrityError ? '（完整性异常）' : ''}</div>
            ))}
            {g.conflictDetail && <div style={{ fontSize: 12, color: '#e5484d' }}>{g.conflictDetail}</div>}
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              {g.members.map((m) => (
                <Button key={m.assetId} variant="ghost" onClick={() => sceneId && void apiClient.libraryMergeImpact(sceneId, m.assetId, g.members.map((x) => x.assetId)).then((r) => ui.set({ duplicates: r }))}>
                  保留 {m.name} 的影响报告
                </Button>
              ))}
            </div>
          </div>
        ))}
        {ui.duplicates?.duplicates.nearCandidates.map((c, i) => (
          <div key={i} style={{ marginTop: 8, border: '1px dashed var(--border, #333)', padding: 8 }}>
            <div>近似重复候选{c.licenseConflict && <span style={{ color: '#e5484d' }}> · 许可冲突</span>}</div>
            <div style={{ fontSize: 12 }}>· {c.a.name} — {c.a.licenseId} / {c.a.menu}</div>
            <div style={{ fontSize: 12 }}>· {c.b.name} — {c.b.licenseId} / {c.b.menu}</div>
            <div style={{ fontSize: 12, opacity: 0.85 }}>理由：{c.reasons.join('；')}</div>
          </div>
        ))}
        {ui.duplicates?.impact && (
          <div data-testid="merge-impact" style={{ marginTop: 8, border: '1px solid #f5a524', padding: 8 }}>
            <div>合并影响报告（仅报告，未执行任何合并）</div>
            <div style={{ fontSize: 12 }}>保留 {ui.duplicates.impact.keepAssetId}；移除候选 {ui.duplicates.impact.removeAssetIds.join(', ') || '无'}</div>
            <div style={{ fontSize: 12 }}>需重指向引用 {ui.duplicates.impact.totalRepointReferences} 处</div>
            {ui.duplicates.impact.repoint.map((r) => (
              <div key={r.fromAssetId} style={{ fontSize: 12 }}>· 来自 {r.fromAssetId}：{r.locations.join('；')}</div>
            ))}
            <div style={{ fontSize: 12, color: ui.duplicates.impact.licenseConflict ? '#e5484d' : undefined }}>{ui.duplicates.impact.licenseConsequence}</div>
            {ui.duplicates.impact.stateNotes.map((n, i) => <div key={i} style={{ fontSize: 12 }}>· {n}</div>)}
          </div>
        )}
      </div>
    </div>
  );
}
