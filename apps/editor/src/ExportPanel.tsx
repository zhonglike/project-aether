// M8 Build & Export panel: target selection, commercial toggle, build
// with manifest/state badges (BUILD GENERATED / PACKAGE VERIFIED shown
// separately; RELEASED is a human action outside this panel), ForgeAX
// conversion with five-gate report. Builds are transactional — a failed
// build never overwrites the previous good output.
import { useState } from 'react';
import { create } from 'zustand';
import {
  Badge, Button, Checkbox, SectionTitle, useToast, t, useI18n, StatusBadge } from '@aether/editor-ui';
import { apiClient, type DispositionFinding, type ExportBuildResult, type ExportDispositionReport, type ExportForgeaxResult, type ExportWaiverInput } from './api.js';
import { useEditor } from './store.js';

interface ExportUiState {
  target: 'web' | 'windows-portable';
  commercial: boolean;
  building: boolean;
  converting: boolean;
  build: ExportBuildResult | null;
  forgeax: ExportForgeaxResult | null;
  error: string | null;
  set: (patch: Partial<ExportUiState>) => void;
}
const useExportUi = create<ExportUiState>((set) => ({
  target: 'web', commercial: false, building: false, converting: false,
  build: null, forgeax: null, error: null,
  set: (patch) => set(patch),
}));

const selectStyle: React.CSSProperties = {
  background: 'var(--surface-2, #1c1c1c)', color: 'inherit', border: '1px solid #333',
  borderRadius: 6, padding: '4px 8px', fontSize: 12,
};
const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace', fontSize: 11, wordBreak: 'break-all' };

export function ExportPanel(): React.JSX.Element {
  useI18n(); // M35: re-render on locale change
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const ui = useExportUi();
  const [states, setStates] = useState<string[]>([]);
  // FID-03 disposition preview + waiver state (waivers keyed by issueId or ruleId).
  const [disposition, setDisposition] = useState<ExportDispositionReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [waiverOn, setWaiverOn] = useState<Record<string, boolean>>({});
  const [waiverReason, setWaiverReason] = useState<Record<string, string>>({});
  const [showWarnings, setShowWarnings] = useState(false);

  const waiverKey = (f: DispositionFinding): string => f.issueId ?? f.ruleId;
  const collectWaivers = (): ExportWaiverInput[] => {
    if (!disposition) return [];
    const out: ExportWaiverInput[] = [];
    for (const f of disposition.blocking) {
      if (f.core) continue; // core rules have no waiver control at all
      const key = waiverKey(f);
      if (waiverOn[key] && (waiverReason[key] ?? '').trim()) {
        out.push({ ruleId: f.ruleId, ...(f.issueId ? { issueId: f.issueId } : {}), reason: waiverReason[key]!.trim() });
      }
    }
    return out;
  };

  const runDispositionCheck = async (): Promise<void> => {
    if (!sceneId) return;
    setChecking(true);
    try {
      const r = await apiClient.exportDisposition(sceneId, { commercial: ui.commercial, waivers: collectWaivers() });
      setDisposition(r.disposition);
      if (r.disposition.verdict === 'pass') toast.push(t('ed.exportpanel.cebe3f'), 'success');
    } catch (e) {
      ui.set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      setChecking(false);
    }
  };

  const runBuild = async (): Promise<void> => {
    if (!sceneId) return;
    ui.set({ building: true, error: null });
    try {
      const r = await apiClient.exportBuild(sceneId, { target: ui.target, commercial: ui.commercial, waivers: collectWaivers() });
      if (r.disposition) setDisposition(r.disposition);
      ui.set({ build: r, building: false });
      if (r.ok) {
        toast.push(t('ed.exportpanel.f6d1e4', { a0: r.buildId }), 'success');
        const s = await apiClient.exportStates(sceneId, r.buildId);
        setStates(s.states.map((x) => x.state));
      } else {
        ui.set({ error: `${r.stage}: ${r.errors.join('; ')}` });
      }
    } catch (e) {
      ui.set({ building: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const runForgeax = async (): Promise<void> => {
    if (!sceneId) return;
    ui.set({ converting: true, error: null });
    try {
      const r = await apiClient.exportForgeax(sceneId, { commercial: ui.commercial, runSdk: true, waivers: collectWaivers() });
      ui.set({ forgeax: r, converting: false });
      if (!r.ok) ui.set({ error: `${r.stage}: ${r.errors.join('; ')}` });
      else toast.push(t('ed.exportpanel.10dc0a'), 'success');
    } catch (e) {
      ui.set({ converting: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const rep = ui.forgeax?.report;
  return (
    <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
      <SectionTitle>{t('ed.exportpanel.81a7dc')}</SectionTitle>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <select style={selectStyle} value={ui.target} onChange={(e) => ui.set({ target: e.target.value as ExportUiState['target'] })}>
          <option value="web">{t('ed.exportpanel.ee7879')}</option>
          <option value="windows-portable">{t('ed.exportpanel.34108b')}</option>
        </select>
        <Checkbox checked={ui.commercial} onChange={(v: boolean) => ui.set({ commercial: v })} label={t('ed.exportpanel.01d03e')} />
        <Button onClick={() => void runDispositionCheck()} disabled={checking || !sceneId}>{checking ? t('ed.exportpanel.5fc65a') : t('ed.exportpanel.45d7bd')}</Button>
        <Button onClick={() => void runBuild()} disabled={ui.building || !sceneId}>{ui.building ? t('ed.exportpanel.5a5d3f') : t('ed.exportpanel.81a94d')}</Button>
        <Button onClick={() => void runForgeax()} disabled={ui.converting || !sceneId}>{ui.converting ? t('ed.exportpanel.2e817b') : t('ed.exportpanel.7beecf')}</Button>
      </div>
      {ui.error ? <div style={{ color: '#e06c60', fontSize: 12, marginBottom: 8 }}>{ui.error}</div> : null}

      {disposition ? (
        <div style={{ marginBottom: 12 }}>
          <SectionTitle>{t('ed.exportpanel.8a0884')}</SectionTitle>
          <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
            <StatusBadge status={disposition.verdict === 'pass' ? 'ok' : 'blocked'}>{disposition.verdict === 'pass' ? t('ed.exportpanel.628c69') : t('ed.exportpanel.0f3a55')}</StatusBadge>
            <StatusBadge status={disposition.blocking.length > 0 ? 'blocked' : 'ok'}>{t('ed.exportpanel.8b8621')} {disposition.blocking.length}</StatusBadge>
            <Badge>{t('ed.exportpanel.5521e3')} {disposition.warnings.length}</Badge>
            <Badge>{t('ed.exportpanel.e15780')} {disposition.waiversApplied.length}</Badge>
          </div>
          <div style={mono}>{t('ed.exportpanel.f3c498')} {disposition.policyVersion} {t('ed.exportpanel.a2e5cd')} {disposition.rulesVersion} {t('ed.exportpanel.ea4c6e')} {disposition.reportHash.slice(0, 12)}…</div>
          {disposition.blocking.map((f) => {
            const key = waiverKey(f);
            return (
              <div key={key + f.ruleId} style={{ border: '1px solid #333', borderRadius: 6, padding: 8, marginBottom: 6 }}>
                <div style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}><StatusBadge status="blocked">{f.severity}</StatusBadge><span>{f.ruleId}{f.objectId ? ` · ${f.objectId}` : ''}{f.position ? ` @ ${f.position.x},${f.position.y},${f.position.z}` : ''}</span></div>
                <div style={{ fontSize: 12 }}>{f.message}</div>
                {f.core ? (
                  <div style={{ fontSize: 11, color: '#d8a24a' }}>{t('ed.exportpanel.ed1264')}</div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4, flexWrap: 'wrap' }}>
                    <Checkbox checked={!!waiverOn[key]} onChange={(v: boolean) => setWaiverOn((s) => ({ ...s, [key]: v }))} label={t('ed.exportpanel.c10fff')} />
                    <input
                      style={{ ...selectStyle, flex: 1, minWidth: 160 }}
                      placeholder={t('ed.exportpanel.f4ebc8')}
                      value={waiverReason[key] ?? ''}
                      onChange={(e) => setWaiverReason((s) => ({ ...s, [key]: e.target.value }))}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {disposition.waiversRejected.length ? (
            <div style={{ fontSize: 11, color: '#d8a24a' }}>
              {t('ed.exportpanel.d40513')}{disposition.waiversRejected.map((x) => `${x.waiver.ruleId}（${x.reason}）`).join('；')}
            </div>
          ) : null}
          {disposition.warnings.length ? (
            <div>
              <Button onClick={() => setShowWarnings((v) => !v)}>{showWarnings ? t('ed.exportpanel.f939c4') : t('ed.exportpanel.6e7d4b', { a0: disposition.warnings.length })}</Button>
              {showWarnings ? disposition.warnings.map((f, i) => (
                <div key={i} style={{ fontSize: 11, color: '#9a9a9a' }}>{f.ruleId}{f.objectId ? ` · ${f.objectId}` : ''}：{f.message}</div>
              )) : null}
            </div>
          ) : null}
          <div style={{ fontSize: 11, color: '#9a9a9a' }}>{t('ed.exportpanel.6ab60f')}</div>
        </div>
      ) : null}

      {ui.build?.ok ? (
        <div style={{ marginBottom: 12 }}>
          <SectionTitle>{t('ed.exportpanel.6ba4c5')}</SectionTitle>
          <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            {states.map((s) => <Badge key={s}>{s}</Badge>)}
            <Badge>{t('ed.exportpanel.e253ec')}</Badge>
          </div>
          <div style={mono}>buildId: {ui.build.buildId}</div>
          <div style={mono}>{t('ed.exportpanel.237b0a')} {ui.build.outputDir}</div>
          <div style={mono}>{t('ed.exportpanel.01abf3')} {ui.build.manifest?.reproducibilityHash}</div>
          <div style={mono}>{t('ed.exportpanel.b78cb4')} {ui.build.manifest?.files}</div>
        </div>
      ) : null}

      {rep ? (
        <div>
          <SectionTitle>{t('ed.exportpanel.58fbc8')}</SectionTitle>
          <div style={mono}>{t('ed.exportpanel.da5f5c')} {rep.gates.G1}</div>
          <div style={mono}>{t('ed.exportpanel.aa2cbf')} {rep.gates.G2}</div>
          <div style={mono}>G3 SDK: {rep.gates.G3}</div>
          <div style={mono}>{t('ed.exportpanel.a5c60e')} {rep.gates.G4}</div>
          <div style={mono}>{t('ed.exportpanel.25b8d3')} {rep.gates.G5}</div>
          <div style={mono}>{t('ed.exportpanel.b171c3')} {rep.structureCoverage.entitiesMapped}/{rep.structureCoverage.entitiesTotal}</div>
          <div style={mono}>{t('ed.exportpanel.536e96')} {rep.assetCoverage.assetsMapped}/{rep.assetCoverage.assetsTotal}</div>
          {rep.graphCoverage.map((g) => (
            <div key={g.graphId} style={mono}>{t('ed.exportpanel.611a65')} {g.graphId}{t('ed.exportpanel.5a51c9')} {(g.byCount * 100).toFixed(0)}{t('ed.exportpanel.b10e79')} {(g.byImportance * 100).toFixed(0)}%</div>
          ))}
          {rep.degraded.length ? <div style={{ fontSize: 12, color: '#d8a24a' }}>{t('ed.exportpanel.8708be')} {rep.degraded.length} {t('ed.exportpanel.9be904')}</div> : null}
          <div style={mono}>{t('ed.exportpanel.0f2cf6')} {rep.hostCompatibility}</div>
          <div style={mono}>{t('ed.exportpanel.a79194')} {ui.forgeax?.publishDir}</div>
        </div>
      ) : null}

      <div style={{ fontSize: 11, color: '#9a9a9a', marginTop: 12 }}>
        {t('ed.exportpanel.2338ce')}
        {t('ed.exportpanel.40ff74')}
      </div>
    </div>
  );
}
