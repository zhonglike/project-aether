// M26 Perf Lab panel: quality presets (persisted via M0 scene.setSetting
// 'quality', applied live by the renderer), benchmark runs through the
// Core Host, and the structured performance report. Evidence classes are
// labeled honestly: automated-load / software-rendering (SwiftShader)
// numbers are never presented as real-hardware GPU results.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { Badge, Button, Checkbox, SectionTitle, TextInput, useToast } from '@aether/editor-ui';
import {
  apiClient, type PerfReportInfo, type QualitySettingsInfo,
} from './api.js';
import { useEditor } from './store.js';

const PRESETS = ['low', 'medium', 'high', 'ultra', 'custom'] as const;
const PRESET_LABEL: Record<string, string> = {
  low: '低', medium: '中', high: '高', ultra: '极高', custom: '自定义',
};
const CLASS_LABEL: Record<string, string> = {
  VALID: '有效（VALID）',
  CONTAMINATED: '受负载污染（CONTAMINATED）',
  INVALID: '无效（INVALID）',
};
const EVIDENCE_LABEL: Record<string, string> = {
  'automated-load': '自动化负载（无渲染器）',
  'software-rendering': '软件渲染基线（SwiftShader，非 GPU 性能）',
  'real-hardware': '真实硬件',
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
        toast.push(`质量预设已切换：${PRESET_LABEL[r.current.preset] ?? r.current.preset}（视口立即生效，场景已保存）`);
        // Refresh the editor mirror so the renderer picks up settings.quality.
        await useEditor.getState().syncMirror();
      } else {
        toast.push(`预设切换失败：${r.error ?? '未知错误'}`);
      }
    } catch (e) {
      toast.push(`预设切换失败：${e instanceof Error ? e.message : String(e)}`);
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
        toast.push(`基准完成：报告 ${r.report.reportHash.slice(0, 12)}（${EVIDENCE_LABEL[r.report.environment.evidenceClass] ?? r.report.environment.evidenceClass}）`);
      } else {
        ui.set({ running: false, runError: r.error ?? '基准失败' });
      }
    } catch (e) {
      ui.set({ running: false, runError: e instanceof Error ? e.message : String(e) });
    }
  };

  const r = ui.report;
  const cur = ui.currentSettings;
  return (
    <div data-testid="perf-panel" style={{ padding: 12, overflowY: 'auto', maxHeight: '100%' }}>
      <SectionTitle>性能实验室（M26 Perf Lab）</SectionTitle>
      <div style={{ fontSize: 12, color: '#9a9a9a', marginBottom: 8 }}>
        帧时/CPU/内存/DrawCall/三角面/纹理内存/加载时长采集 · 五档质量预设 · 瓶颈分析。
        本机无 GPU：渲染数据为软件渲染基线，GPU 性能标 NOT VERIFIED，真机验收在用户 PC。
      </div>

      <SectionTitle>质量预设</SectionTitle>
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
          <Badge>当前 {PRESET_LABEL[ui.currentPreset] ?? ui.currentPreset}</Badge>{' '}
          <Badge>像素比 {cur.pixelRatio}</Badge>{' '}
          <Badge>阴影 {cur.shadows ? `${cur.shadowType} ${cur.shadowMapSize}` : '关'}</Badge>{' '}
          <Badge>地形 LOD ×{cur.terrainLodDistanceScale}</Badge>{' '}
          <Badge>各向异性 {cur.anisotropy}</Badge>{' '}
          <Badge>曝光 {cur.toneExposure}</Badge>
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto 1fr', gap: 6, alignItems: 'center', fontSize: 12, marginBottom: 12 }}>
        <span>像素比</span>
        <TextInput value={String(ui.custom.pixelRatio)} onChange={(v) => ui.set({ custom: { ...ui.custom, pixelRatio: Number(v) || 1 } })} placeholder="1" />
        <span>阴影</span>
        <Checkbox checked={ui.custom.shadows} onChange={(v) => ui.set({ custom: { ...ui.custom, shadows: v } })} label="启用" />
        <span>阴影类型</span>
        <select style={inputStyle} value={ui.custom.shadowType} onChange={(e) => ui.set({ custom: { ...ui.custom, shadowType: e.target.value as QualitySettingsInfo['shadowType'] } })}>
          <option value="basic">basic</option><option value="pcf">pcf</option><option value="pcf-soft">pcf-soft</option>
        </select>
        <span>阴影贴图</span>
        <select style={inputStyle} value={ui.custom.shadowMapSize} onChange={(e) => ui.set({ custom: { ...ui.custom, shadowMapSize: Number(e.target.value) } })}>
          {[256, 512, 1024, 2048, 4096].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <span>LOD 距离 ×</span>
        <TextInput value={String(ui.custom.terrainLodDistanceScale)} onChange={(v) => ui.set({ custom: { ...ui.custom, terrainLodDistanceScale: Number(v) || 1 } })} placeholder="1" />
        <span>各向异性</span>
        <TextInput value={String(ui.custom.anisotropy)} onChange={(v) => ui.set({ custom: { ...ui.custom, anisotropy: Number(v) || 4 } })} placeholder="4" />
        <span>曝光</span>
        <TextInput value={String(ui.custom.toneExposure)} onChange={(v) => ui.set({ custom: { ...ui.custom, toneExposure: Number(v) || 1.1 } })} placeholder="1.1" />
        <span />
      </div>

      <SectionTitle>基准测试</SectionTitle>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12, marginBottom: 8 }}>
        <Checkbox checked={optWorldgen} onChange={setOptWorldgen} label="世界生成剖析（TD-032）" />
        <Checkbox checked={optPreview} onChange={setOptPreview} label="预览帧（TD-020）" />
        <Checkbox checked={optTerrain} onChange={setOptTerrain} label="地形（TD-021/007）" />
        <Checkbox checked={optLegacy} onChange={setOptLegacy} label="旧 dry-run 对照" />
      </div>
      <span data-testid="perf-run">
        <Button onClick={() => void runBenchmark()}>
          {ui.running ? `运行中… ${elapsed}s（最长 15 分钟）` : '运行基准'}
        </Button>
      </span>
      {ui.runError && <div style={{ color: '#e06c6c', fontSize: 12, marginTop: 6 }}>失败：{ui.runError}</div>}

      {r && (
        <div data-testid="perf-report" style={{ marginTop: 16 }}>
          <SectionTitle>性能报告</SectionTitle>
          <div style={{ fontSize: 12, marginBottom: 8 }}>
            <Badge>证据类别 {EVIDENCE_LABEL[r.environment.evidenceClass] ?? r.environment.evidenceClass}</Badge>{' '}
            <Badge>GPU {r.environment.gpuStatus}</Badge>{' '}
            <Badge>报告 {r.reportHash.slice(0, 12)}</Badge>{' '}
            <Badge>配置 {r.configHash.slice(0, 12)}</Badge>{' '}
            <Badge>环境指纹 {r.environment.fingerprintHash.slice(0, 12)}</Badge>{' '}
            <Badge>运行分类 {r.classification ? CLASS_LABEL[r.classification.classification] ?? r.classification.classification : '未记录（非正式证据）'}</Badge>
            {r.methodologyHash && <>{' '}<Badge>方法论 {r.methodologyHash.slice(0, 12)}</Badge></>}
          </div>
          {r.classification && r.classification.classification !== 'VALID' && (
            <div data-testid="perf-classification-warning" style={{ fontSize: 12, color: '#e0a86c', marginBottom: 8 }}>
              本次运行{CLASS_LABEL[r.classification.classification]}：{r.classification.reasons.join('；')}。受污染/无效运行的数值仅供诊断，不得作为正式性能证据。
            </div>
          )}
          {r.load?.summary && (
            <div data-testid="perf-load-summary" style={{ fontSize: 11, color: '#9a9a9a', marginBottom: 10 }}>
              负载控制：测量窗 CPU 可用率 {r.load.summary.measuredAvailability ?? '—'}（最差段 {r.load.summary.minMeasuredAvailability ?? '—'}）· 外部 CPU 均值 {(r.load.summary.meanExternalCpuRatio * 100).toFixed(1)}% · 负载均值/核 {r.load.summary.meanLoadAvgPerCore} · 最低可用内存 {Math.round(r.load.summary.minFreeMemoryMiB)} MiB · 并行任务 {r.load.parallelTaskState === 'external-load-present' ? '检测到外部负载' : '未检测到'}
            </div>
          )}
          <div style={{ fontSize: 11, color: '#9a9a9a', marginBottom: 10 }}>
            {r.environment.cpuModel} · {r.environment.cpuCount} 核 · {Math.round(r.environment.totalMemoryMiB)} MiB · Node {r.environment.nodeVersion} · {r.environment.platform}/{r.environment.arch}
            <br />渲染后端 {r.environment.renderer.backend}（{r.environment.renderer.api}）{r.environment.renderer.rendererString ? ` · ${r.environment.renderer.rendererString}` : ''} · {r.environment.gpuNote}
          </div>

          <SectionTitle>参考场景（冷/热启动分开，帧时 ms）</SectionTitle>
          <table style={tableStyle}><thead><tr>
            <th style={{ ...headStyle, textAlign: 'left' }}>场景</th><th style={headStyle}>实体</th><th style={headStyle}>加载</th>
            <th style={headStyle}>冷 P50</th><th style={headStyle}>冷 P95</th><th style={headStyle}>热 P50</th><th style={headStyle}>热 P95</th>
            <th style={headStyle}>热 P99</th><th style={headStyle}>最坏</th><th style={headStyle}>内存Δ MiB</th><th style={headStyle}>DrawCall*</th><th style={headStyle}>三角*</th>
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
          <div style={{ fontSize: 10, color: '#777' }}>* DrawCall/三角为静态估算（estimate），非 GPU 实测。</div>

          <SectionTitle>规模扩展曲线</SectionTitle>
          <table style={tableStyle}><thead><tr>
            <th style={{ ...headStyle, textAlign: 'left' }}>档位</th><th style={headStyle}>实体</th><th style={headStyle}>地形格</th>
            <th style={headStyle}>加载 ms</th><th style={headStyle}>帧 P50</th><th style={headStyle}>帧 P95</th><th style={headStyle}>内存Δ MiB</th><th style={headStyle}>DrawCall*</th>
          </tr></thead><tbody>
            {r.scaling.map((s) => (
              <tr key={s.tier}>
                <td style={firstCell}>{s.tier}</td><td style={cellStyle}>{s.entities}</td><td style={cellStyle}>{s.terrainCells}</td>
                <td style={cellStyle}>{fmt(s.loadMs, 0)}</td><td style={cellStyle}>{fmt(s.frame.p50)}</td><td style={cellStyle}>{fmt(s.frame.p95)}</td>
                <td style={cellStyle}>{fmt(s.memoryDeltaMiB, 1)}</td><td style={cellStyle}>{s.drawCallsEstimate}</td>
              </tr>
            ))}
          </tbody></table>

          <SectionTitle>预设对比（静态估算）</SectionTitle>
          <table style={tableStyle}><thead><tr>
            <th style={{ ...headStyle, textAlign: 'left' }}>预设</th><th style={headStyle}>DrawCall</th><th style={headStyle}>三角</th>
            <th style={headStyle}>阴影贴图</th><th style={headStyle}>帧缓冲</th><th style={headStyle}>纹理内存</th>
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
              <SectionTitle>世界生成阶段剖析（TD-032）</SectionTitle>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                蓝图 {r.worldgen.blueprintId} · 实体 {r.worldgen.entityCount} · 命令 {r.worldgen.commandCount} · 总 {fmt(r.worldgen.totalMs, 0)} ms · 质量问题 {r.worldgen.qualityIssues}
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
              <SectionTitle>预览帧增量（TD-020）</SectionTitle>
              <div style={{ fontSize: 12 }}>
                {r.previewFrames.entityCount} 实体 · 全帧 {r.previewFrames.fullFrameBytes} B · 增量帧均值 {fmt(r.previewFrames.deltaFrameBytes.mean, 0)} B
                （P95 {fmt(r.previewFrames.deltaFrameBytes.p95, 0)} B）· 相对旧全帧节省 {fmt(r.previewFrames.meanSavingPct, 1)}% · 构建 {fmt(r.previewFrames.frameBuildMs.mean)} ms/帧
              </div>
            </>
          )}

          {r.terrainPatch && (
            <>
              <SectionTitle>地形增量更新（TD-021）</SectionTitle>
              <div style={{ fontSize: 12 }}>
                增量补丁 {fmt(r.terrainPatch.patchMs)} ms（全量重载 {r.terrainPatch.fullReload ? '是' : '否'}）· 旧路径 {fmt(r.terrainPatch.legacyReloadMs, 0)} ms
                · 加速 ×{fmt(r.terrainPatch.speedup, 1)} · 玩家重新接地 {fmt(r.terrainPatch.playerYAfter)}（期望 {fmt(r.terrainPatch.expectedGroundY)}）· 状态保留 {r.terrainPatch.statePreserved ? '是' : '否'}
              </div>
            </>
          )}

          {r.terrainScale.length > 0 && (
            <>
              <SectionTitle>地形规模基线（TD-007）</SectionTitle>
              <table style={tableStyle}><thead><tr>
                <th style={{ ...headStyle, textAlign: 'left' }}>格数</th><th style={headStyle}>网格字节</th><th style={headStyle}>块构建 ms</th>
                <th style={headStyle}>三角</th><th style={headStyle}>高度场 ms</th><th style={headStyle}>加载 ms</th><th style={headStyle}>帧 P95</th>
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

          <SectionTitle>瓶颈分析</SectionTitle>
          {r.bottlenecks.map((b) => (
            <div key={b.id} style={{ fontSize: 12, marginBottom: 8, borderLeft: '2px solid #444', paddingLeft: 8 }}>
              <b>{b.id} {b.title}</b>
              <div>方法：{b.method}</div>
              <div>证据：{b.evidence}</div>
              <div>处置：{b.disposition}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
