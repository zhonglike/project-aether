// M26 Perf Lab panel: quality presets (persisted via M0 scene.setSetting
// 'quality', applied live by the renderer), benchmark runs through the
// Core Host, and the structured performance report. Evidence classes are
// labeled honestly: automated-load / software-rendering (SwiftShader)
// numbers are never presented as real-hardware GPU results.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import {
  Badge, Button, Checkbox, SectionTitle, TextInput, useToast, t, useI18n,
} from '@aether/editor-ui';
import {
  apiClient, type PerfReportInfo, type QualitySettingsInfo,
} from './api.js';
import { useEditor } from './store.js';

const PRESETS = ['low', 'medium', 'high', 'ultra', 'custom'] as const;
const PRESET_LABEL: Record<string, string> = {
  low: t('ed.perfpanel.b9ee25'), medium: t('ed.perfpanel.086907'), high: t('ed.perfpanel.b096b3'), ultra: t('ed.perfpanel.c34687'), custom: t('ed.perfpanel.c49333'),
};
const CLASS_LABEL: Record<string, string> = {
  VALID: t('ed.perfpanel.dbb99c'),
  CONTAMINATED: t('ed.perfpanel.ad16b9'),
  INVALID: t('ed.perfpanel.97160f'),
};
const EVIDENCE_LABEL: Record<string, string> = {
  'automated-load': t('ed.perfpanel.266089'),
  'software-rendering': t('ed.perfpanel.d74df9'),
  'real-hardware': t('ed.perfpanel.823041'),
};

interface PerfUiState {
  currentPreset: string;
  currentSettings: QualitySettingsInfo | null;
  presetTable: Record<string, QualitySettingsInfo>;
  custom: QualitySettingsInfo;
  report: PerfReportInfo | null;
  running: boolean;
  runError: string | null;
  set: (patch: Partial<PerfUiState>) => void;
}
const DEFAULT_CUSTOM: QualitySettingsInfo = {
  pixelRatio: 1, shadows: true, shadowType: 'pcf', shadowMapSize: 1024,
  terrainLodDistanceScale: 1, anisotropy: 4, toneExposure: 1.1,
};
const usePerfUi = create<PerfUiState>((set) => ({
  currentPreset: 'medium',
  currentSettings: null,
  presetTable: {},
  custom: DEFAULT_CUSTOM,
  report: null,
  running: false,
  runError: null,
  set: (patch) => set(patch),
}));

const inputStyle: React.CSSProperties = {
  background: 'var(--surface-2, #1c1c1c)', color: 'inherit', border: '1px solid #333',
  borderRadius: 6, padding: '4px 8px', fontSize: 12,
};
const tableStyle: React.CSSProperties = { borderCollapse: 'collapse', fontSize: 11, width: '100%' };
const cellStyle: React.CSSProperties = { borderBottom: '1px solid #2a2a2a', padding: '3px 6px', textAlign: 'right', fontFamily: 'ui-monospace, monospace' };
const headStyle: React.CSSProperties = { ...cellStyle, textAlign: 'right', color: '#9a9a9a', fontFamily: 'inherit' };
const firstCell: React.CSSProperties = { ...cellStyle, textAlign: 'left', fontFamily: 'inherit' };

function fmt(n: number, digits = 2): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}
function mib(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}

export function PerfPanel() {
  useI18n(); // M35: re-render on locale change
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const ui = usePerfUi();
  const [optWorldgen, setOptWorldgen] = useState(true);
  const [optPreview, setOptPreview] = useState(true);
  const [optTerrain, setOptTerrain] = useState(true);
  const [optLegacy, setOptLegacy] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!sceneId) return;
    let alive = true;
    apiClient.perfPresets(sceneId).then((r) => {
      if (!alive || !r.ok) return;
      usePerfUi.getState().set({
        presetTable: r.presets,
        currentPreset: r.current.preset,
        currentSettings: r.current.settings,
        custom: r.current.settings,
      });
    }).catch(() => undefined);
    apiClient.perfReport(sceneId).then((r) => {
      if (alive && r.ok && r.report) usePerfUi.getState().set({ report: r.report });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [sceneId]);

  useEffect(() => {
    if (!ui.running) return;
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [ui.running]);

  const applyPreset = async (preset: string) => {
    if (!sceneId) return;
    try {
      const r = await apiClient.perfSetPreset(sceneId, preset, preset === 'custom' ? ui.custom : undefined);
      if (r.ok && r.current) {
        ui.set({ currentPreset: r.current.preset, currentSettings: r.current.settings });
        toast.push(t('ed.perfpanel.15368f', { a0: PRESET_LABEL[r.current.preset] ?? r.current.preset }));
        // Refresh the editor mirror so the renderer picks up settings.quality.
        await useEditor.getState().syncMirror();
      } else {
        toast.push(t('ed.perfpanel.1bd053', { a0: r.error ?? t('ed.perfpanel.5f76ed') }));
      }
    } catch (e) {
      toast.push(t('ed.perfpanel.1bd053', { a0: e instanceof Error ? e.message : String(e) }));
    }
  };

  const runBenchmark = async () => {
    if (!sceneId || ui.running) return;
    ui.set({ running: true, runError: null });
    setElapsed(0);
    try {
      const r = await apiClient.perfRun(sceneId, {
        worldgen: optWorldgen, preview: optPreview, terrain: optTerrain, legacyDryRun: optLegacy,
      });
      if (r.ok && r.report) {
        ui.set({ report: r.report, running: false });
        toast.push(t('ed.perfpanel.0ba953', { a0: r.report.reportHash.slice(0, 12), a1: EVIDENCE_LABEL[r.report.environment.evidenceClass] ?? r.report.environment.evidenceClass }));
      } else {
        ui.set({ running: false, runError: r.error ?? t('ed.perfpanel.68487d') });
      }
    } catch (e) {
      ui.set({ running: false, runError: e instanceof Error ? e.message : String(e) });
    }
  };

  const r = ui.report;
  const cur = ui.currentSettings;
  return (
    <div data-testid="perf-panel" style={{ padding: 12, overflowY: 'auto', maxHeight: '100%' }}>
      <SectionTitle>{t('ed.perfpanel.00b4ba')}</SectionTitle>
      <div style={{ fontSize: 12, color: '#9a9a9a', marginBottom: 8 }}>
        {t('ed.perfpanel.478795')}
        {t('ed.perfpanel.c7f550')}
      </div>

      <SectionTitle>{t('ed.perfpanel.0957d6')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
        {PRESETS.map((p) => (
          <span key={p} data-testid={`perf-preset-${p}`}>
            <Button onClick={() => void applyPreset(p)}>
              {ui.currentPreset === p ? '● ' : ''}{PRESET_LABEL[p]}
            </Button>
          </span>
        ))}
      </div>
      {cur && (
        <div data-testid="perf-current-settings" style={{ fontSize: 12, marginBottom: 8 }}>
          <Badge>{t('ed.perfpanel.25e74d')} {PRESET_LABEL[ui.currentPreset] ?? ui.currentPreset}</Badge>{' '}
          <Badge>{t('ed.perfpanel.90a843')} {cur.pixelRatio}</Badge>{' '}
          <Badge>{t('ed.perfpanel.7cfeac')} {cur.shadows ? `${cur.shadowType} ${cur.shadowMapSize}` : t('ed.perfpanel.a3332f')}</Badge>{' '}
          <Badge>{t('ed.perfpanel.70dab2')}{cur.terrainLodDistanceScale}</Badge>{' '}
          <Badge>{t('ed.perfpanel.dce3fc')} {cur.anisotropy}</Badge>{' '}
          <Badge>{t('ed.perfpanel.2c154b')} {cur.toneExposure}</Badge>
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto 1fr', gap: 6, alignItems: 'center', fontSize: 12, marginBottom: 12 }}>
        <span>{t('ed.perfpanel.90a843')}</span>
        <TextInput value={String(ui.custom.pixelRatio)} onChange={(v) => ui.set({ custom: { ...ui.custom, pixelRatio: Number(v) || 1 } })} placeholder="1" />
        <span>{t('ed.perfpanel.7cfeac')}</span>
        <Checkbox checked={ui.custom.shadows} onChange={(v) => ui.set({ custom: { ...ui.custom, shadows: v } })} label={t('ed.perfpanel.d4e9ca')} />
        <span>{t('ed.perfpanel.a38eee')}</span>
        <select style={inputStyle} value={ui.custom.shadowType} onChange={(e) => ui.set({ custom: { ...ui.custom, shadowType: e.target.value as QualitySettingsInfo['shadowType'] } })}>
          <option value="basic">basic</option><option value="pcf">pcf</option><option value="pcf-soft">pcf-soft</option>
        </select>
        <span>{t('ed.perfpanel.93cb90')}</span>
        <select style={inputStyle} value={ui.custom.shadowMapSize} onChange={(e) => ui.set({ custom: { ...ui.custom, shadowMapSize: Number(e.target.value) } })}>
          {[256, 512, 1024, 2048, 4096].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <span>{t('ed.perfpanel.c20014')}</span>
        <TextInput value={String(ui.custom.terrainLodDistanceScale)} onChange={(v) => ui.set({ custom: { ...ui.custom, terrainLodDistanceScale: Number(v) || 1 } })} placeholder="1" />
        <span>{t('ed.perfpanel.dce3fc')}</span>
        <TextInput value={String(ui.custom.anisotropy)} onChange={(v) => ui.set({ custom: { ...ui.custom, anisotropy: Number(v) || 4 } })} placeholder="4" />
        <span>{t('ed.perfpanel.2c154b')}</span>
        <TextInput value={String(ui.custom.toneExposure)} onChange={(v) => ui.set({ custom: { ...ui.custom, toneExposure: Number(v) || 1.1 } })} placeholder="1.1" />
        <span />
      </div>

      <SectionTitle>{t('ed.perfpanel.4aeb74')}</SectionTitle>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12, marginBottom: 8 }}>
        <Checkbox checked={optWorldgen} onChange={setOptWorldgen} label={t('ed.perfpanel.e9923a')} />
        <Checkbox checked={optPreview} onChange={setOptPreview} label={t('ed.perfpanel.fce9d5')} />
        <Checkbox checked={optTerrain} onChange={setOptTerrain} label={t('ed.perfpanel.424b3e')} />
        <Checkbox checked={optLegacy} onChange={setOptLegacy} label={t('ed.perfpanel.96a349')} />
      </div>
      <span data-testid="perf-run">
        <Button onClick={() => void runBenchmark()}>
          {ui.running ? t('ed.perfpanel.ba95d3', { a0: elapsed }) : t('ed.perfpanel.e52970')}
        </Button>
      </span>
      {ui.runError && <div style={{ color: '#e06c6c', fontSize: 12, marginTop: 6 }}>{t('ed.perfpanel.8703d7')}{ui.runError}</div>}

      {r && (
        <div data-testid="perf-report" style={{ marginTop: 16 }}>
          <SectionTitle>{t('ed.perfpanel.de6647')}</SectionTitle>
          <div style={{ fontSize: 12, marginBottom: 8 }}>
            <Badge>{t('ed.perfpanel.c1f754')} {EVIDENCE_LABEL[r.environment.evidenceClass] ?? r.environment.evidenceClass}</Badge>{' '}
            <Badge>GPU {r.environment.gpuStatus}</Badge>{' '}
            <Badge>{t('ed.perfpanel.93e6f9')} {r.reportHash.slice(0, 12)}</Badge>{' '}
            <Badge>{t('ed.perfpanel.d7d7ce')} {r.configHash.slice(0, 12)}</Badge>{' '}
            <Badge>{t('ed.perfpanel.9ff84c')} {r.environment.fingerprintHash.slice(0, 12)}</Badge>{' '}
            <Badge>{t('ed.perfpanel.6449f7')} {r.classification ? CLASS_LABEL[r.classification.classification] ?? r.classification.classification : t('ed.perfpanel.57838b')}</Badge>
            {r.methodologyHash && <>{' '}<Badge>{t('ed.perfpanel.84556b')} {r.methodologyHash.slice(0, 12)}</Badge></>}
          </div>
          {r.classification && r.classification.classification !== 'VALID' && (
            <div data-testid="perf-classification-warning" style={{ fontSize: 12, color: '#e0a86c', marginBottom: 8 }}>
              {t('ed.perfpanel.a71149')}{CLASS_LABEL[r.classification.classification]}：{r.classification.reasons.join('；')}{t('ed.perfpanel.067bcd')}
            </div>
          )}
          {r.load?.summary && (
            <div data-testid="perf-load-summary" style={{ fontSize: 11, color: '#9a9a9a', marginBottom: 10 }}>
              {t('ed.perfpanel.efea60')}  {r.load.summary.measuredAvailability ?? '—'}{t('ed.perfpanel.f474ab')} {r.load.summary.minMeasuredAvailability ?? '—'}{t('ed.perfpanel.27b362')} {(r.load.summary.meanExternalCpuRatio * 100).toFixed(1)}{t('ed.perfpanel.9c40d6')} {r.load.summary.meanLoadAvgPerCore} {t('ed.perfpanel.62863f')} {Math.round(r.load.summary.minFreeMemoryMiB)} {t('ed.perfpanel.d02b68')} {r.load.parallelTaskState === 'external-load-present' ? t('ed.perfpanel.1eb64e') : t('ed.perfpanel.6b23a2')}
            </div>
          )}
          <div style={{ fontSize: 11, color: '#9a9a9a', marginBottom: 10 }}>
            {r.environment.cpuModel} · {r.environment.cpuCount} {t('ed.perfpanel.68771e')} {Math.round(r.environment.totalMemoryMiB)} MiB · Node {r.environment.nodeVersion} · {r.environment.platform}/{r.environment.arch}
            <br />{t('ed.perfpanel.38a6d1')} {r.environment.renderer.backend}（{r.environment.renderer.api}）{r.environment.renderer.rendererString ? ` · ${r.environment.renderer.rendererString}` : ''} · {r.environment.gpuNote}
          </div>

          <SectionTitle>{t('ed.perfpanel.bce810')}</SectionTitle>
          <table style={tableStyle}><thead><tr>
            <th style={{ ...headStyle, textAlign: 'left' }}>{t('ed.perfpanel.625b39')}</th><th style={headStyle}>{t('ed.perfpanel.b296a7')}</th><th style={headStyle}>{t('ed.perfpanel.3363f3')}</th>
            <th style={headStyle}>{t('ed.perfpanel.63319b')}</th><th style={headStyle}>{t('ed.perfpanel.ec7b21')}</th><th style={headStyle}>{t('ed.perfpanel.f2200d')}</th><th style={headStyle}>{t('ed.perfpanel.0b6708')}</th>
            <th style={headStyle}>{t('ed.perfpanel.db8067')}</th><th style={headStyle}>{t('ed.perfpanel.ba6ec7')}</th><th style={headStyle}>{t('ed.perfpanel.f5ebdf')}</th><th style={headStyle}>DrawCall*</th><th style={headStyle}>{t('ed.perfpanel.0f22f4')}</th>
          </tr></thead><tbody>
            {r.scenes.map((s) => (
              <tr key={s.sceneId}>
                <td style={firstCell}>{s.sceneName}</td><td style={cellStyle}>{s.entityCount}</td><td style={cellStyle}>{fmt(s.loadMs, 0)}</td>
                <td style={cellStyle}>{fmt(s.coldFrame.p50)}</td><td style={cellStyle}>{fmt(s.coldFrame.p95)}</td>
                <td style={cellStyle}>{fmt(s.warmFrame.p50)}</td><td style={cellStyle}>{fmt(s.warmFrame.p95)}</td>
                <td style={cellStyle}>{fmt(s.warmFrame.p99)}</td><td style={cellStyle}>{fmt(s.warmFrame.max)}</td>
                <td style={cellStyle}>{fmt(s.memoryDeltaMiB, 1)}</td><td style={cellStyle}>{s.renderEstimate.drawCalls}</td><td style={cellStyle}>{s.renderEstimate.triangles}</td>
              </tr>
            ))}
          </tbody></table>
          <div style={{ fontSize: 10, color: '#777' }}>{t('ed.perfpanel.dec501')}</div>

          <SectionTitle>{t('ed.perfpanel.89152c')}</SectionTitle>
          <table style={tableStyle}><thead><tr>
            <th style={{ ...headStyle, textAlign: 'left' }}>{t('ed.perfpanel.2cfe7e')}</th><th style={headStyle}>{t('ed.perfpanel.b296a7')}</th><th style={headStyle}>{t('ed.perfpanel.53ba94')}</th>
            <th style={headStyle}>{t('ed.perfpanel.2ea8b2')}</th><th style={headStyle}>{t('ed.perfpanel.4438da')}</th><th style={headStyle}>{t('ed.perfpanel.0d5731')}</th><th style={headStyle}>{t('ed.perfpanel.f5ebdf')}</th><th style={headStyle}>DrawCall*</th>
          </tr></thead><tbody>
            {r.scaling.map((s) => (
              <tr key={s.tier}>
                <td style={firstCell}>{s.tier}</td><td style={cellStyle}>{s.entities}</td><td style={cellStyle}>{s.terrainCells}</td>
                <td style={cellStyle}>{fmt(s.loadMs, 0)}</td><td style={cellStyle}>{fmt(s.frame.p50)}</td><td style={cellStyle}>{fmt(s.frame.p95)}</td>
                <td style={cellStyle}>{fmt(s.memoryDeltaMiB, 1)}</td><td style={cellStyle}>{s.drawCallsEstimate}</td>
              </tr>
            ))}
          </tbody></table>

          <SectionTitle>{t('ed.perfpanel.cd4d17')}</SectionTitle>
          <table style={tableStyle}><thead><tr>
            <th style={{ ...headStyle, textAlign: 'left' }}>{t('ed.perfpanel.9a0158')}</th><th style={headStyle}>DrawCall</th><th style={headStyle}>{t('ed.perfpanel.b721d1')}</th>
            <th style={headStyle}>{t('ed.perfpanel.93cb90')}</th><th style={headStyle}>{t('ed.perfpanel.f83ada')}</th><th style={headStyle}>{t('ed.perfpanel.fae74e')}</th>
          </tr></thead><tbody>
            {r.presets.map((p) => (
              <tr key={p.preset}>
                <td style={firstCell}>{PRESET_LABEL[p.preset] ?? p.preset}</td><td style={cellStyle}>{p.drawCallsEstimate}</td>
                <td style={cellStyle}>{p.trianglesEstimate}</td><td style={cellStyle}>{mib(p.shadowMapBytes)}</td>
                <td style={cellStyle}>{mib(p.framebufferBytes)}</td><td style={cellStyle}>{mib(p.textureMemoryBytes)}</td>
              </tr>
            ))}
          </tbody></table>

          {r.worldgen && (
            <>
              <SectionTitle>{t('ed.perfpanel.e995e5')}</SectionTitle>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                {t('ed.perfpanel.6c7266')}  {r.worldgen.blueprintId} {t('ed.perfpanel.2c0cd8')} {r.worldgen.entityCount} {t('ed.perfpanel.89e678')} {r.worldgen.commandCount} {t('ed.perfpanel.312ff4')} {fmt(r.worldgen.totalMs, 0)} {t('ed.perfpanel.136770')} {r.worldgen.qualityIssues}
              </div>
              <table style={tableStyle}><tbody>
                {r.worldgen.stageShares.map((s) => (
                  <tr key={s.stage}><td style={firstCell}>{s.stage}</td><td style={cellStyle}>{fmt(s.ms, 0)} ms</td><td style={cellStyle}>{fmt(s.sharePct, 1)}%</td></tr>
                ))}
              </tbody></table>
            </>
          )}

          {r.previewFrames && (
            <>
              <SectionTitle>{t('ed.perfpanel.9c03a2')}</SectionTitle>
              <div style={{ fontSize: 12 }}>
                {r.previewFrames.entityCount} {t('ed.perfpanel.02572a')} {r.previewFrames.fullFrameBytes} {t('ed.perfpanel.f987f5')} {fmt(r.previewFrames.deltaFrameBytes.mean, 0)} B
                （P95 {fmt(r.previewFrames.deltaFrameBytes.p95, 0)} {t('ed.perfpanel.324414')} {fmt(r.previewFrames.meanSavingPct, 1)}{t('ed.perfpanel.06d8e4')} {fmt(r.previewFrames.frameBuildMs.mean)} {t('ed.perfpanel.d9447b')}
              </div>
            </>
          )}

          {r.terrainPatch && (
            <>
              <SectionTitle>{t('ed.perfpanel.03fabb')}</SectionTitle>
              <div style={{ fontSize: 12 }}>
                {t('ed.perfpanel.d539b7')}  {fmt(r.terrainPatch.patchMs)} {t('ed.perfpanel.b797f4')} {r.terrainPatch.fullReload ? t('ed.perfpanel.30160a') : t('ed.perfpanel.8bf5c1')}{t('ed.perfpanel.b8258e')} {fmt(r.terrainPatch.legacyReloadMs, 0)} ms
                {t('ed.perfpanel.7baa54')}{fmt(r.terrainPatch.speedup, 1)} {t('ed.perfpanel.bea8f9')} {fmt(r.terrainPatch.playerYAfter)}{t('ed.perfpanel.2ff44a')} {fmt(r.terrainPatch.expectedGroundY)}{t('ed.perfpanel.644cc1')} {r.terrainPatch.statePreserved ? t('ed.perfpanel.30160a') : t('ed.perfpanel.8bf5c1')}
              </div>
            </>
          )}

          {r.terrainScale.length > 0 && (
            <>
              <SectionTitle>{t('ed.perfpanel.d9fe8b')}</SectionTitle>
              <table style={tableStyle}><thead><tr>
                <th style={{ ...headStyle, textAlign: 'left' }}>{t('ed.perfpanel.678e19')}</th><th style={headStyle}>{t('ed.perfpanel.b54482')}</th><th style={headStyle}>{t('ed.perfpanel.4116e8')}</th>
                <th style={headStyle}>{t('ed.perfpanel.b721d1')}</th><th style={headStyle}>{t('ed.perfpanel.3e35a7')}</th><th style={headStyle}>{t('ed.perfpanel.2ea8b2')}</th><th style={headStyle}>{t('ed.perfpanel.0d5731')}</th>
              </tr></thead><tbody>
                {r.terrainScale.map((t) => (
                  <tr key={t.cells}>
                    <td style={firstCell}>{t.cells}×{t.cells}</td><td style={cellStyle}>{t.gridBytes}</td><td style={cellStyle}>{fmt(t.chunkBuildMs, 0)}</td>
                    <td style={cellStyle}>{t.chunkTriangles}</td><td style={cellStyle}>{fmt(t.heightfieldBuildMs, 0)}</td><td style={cellStyle}>{fmt(t.runtimeLoadMs, 0)}</td><td style={cellStyle}>{fmt(t.frameStats.p95)}</td>
                  </tr>
                ))}
              </tbody></table>
            </>
          )}

          <SectionTitle>{t('ed.perfpanel.08d246')}</SectionTitle>
          {r.bottlenecks.map((b) => (
            <div key={b.id} style={{ fontSize: 12, marginBottom: 8, borderLeft: '2px solid #444', paddingLeft: 8 }}>
              <b>{b.id} {b.title}</b>
              <div>{t('ed.perfpanel.5a47b3')}{b.method}</div>
              <div>{t('ed.perfpanel.349d6f')}{b.evidence}</div>
              <div>{t('ed.perfpanel.45aa76')}{b.disposition}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
