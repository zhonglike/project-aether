// M8 Build & Export panel: target selection, commercial toggle, build
// with manifest/state badges (BUILD GENERATED / PACKAGE VERIFIED shown
// separately; RELEASED is a human action outside this panel), ForgeAX
// conversion with five-gate report. Builds are transactional — a failed
// build never overwrites the previous good output.
import { useState } from 'react';
import { create } from 'zustand';
import { Badge, Button, Checkbox, SectionTitle, useToast } from '@aether/editor-ui';
import { apiClient, type ExportBuildResult, type ExportForgeaxResult } from './api.js';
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
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const ui = useExportUi();
  const [states, setStates] = useState<string[]>([]);

  const runBuild = async (): Promise<void> => {
    if (!sceneId) return;
    ui.set({ building: true, error: null });
    try {
      const r = await apiClient.exportBuild(sceneId, { target: ui.target, commercial: ui.commercial });
      ui.set({ build: r, building: false });
      if (r.ok) {
        toast.push(`构建完成：${r.buildId}`, 'success');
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
      const r = await apiClient.exportForgeax(sceneId, { commercial: ui.commercial, runSdk: true });
      ui.set({ forgeax: r, converting: false });
      if (!r.ok) ui.set({ error: `${r.stage}: ${r.errors.join('; ')}` });
      else toast.push('ForgeAX 转换完成', 'success');
    } catch (e) {
      ui.set({ converting: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const rep = ui.forgeax?.report;
  return (
    <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
      <SectionTitle>构建与导出</SectionTitle>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <select style={selectStyle} value={ui.target} onChange={(e) => ui.set({ target: e.target.value as ExportUiState['target'] })}>
          <option value="web">Web（静态包）</option>
          <option value="windows-portable">Windows 便携版（未真机验证）</option>
        </select>
        <Checkbox checked={ui.commercial} onChange={(v: boolean) => ui.set({ commercial: v })} label="商用构建（许可门控）" />
        <Button onClick={() => void runBuild()} disabled={ui.building || !sceneId}>{ui.building ? '构建中…' : '构建'}</Button>
        <Button onClick={() => void runForgeax()} disabled={ui.converting || !sceneId}>{ui.converting ? '转换中（SDK 构建约数分钟）…' : '转换到 ForgeAX（天工）'}</Button>
      </div>
      {ui.error ? <div style={{ color: '#e06c60', fontSize: 12, marginBottom: 8 }}>{ui.error}</div> : null}

      {ui.build?.ok ? (
        <div style={{ marginBottom: 12 }}>
          <SectionTitle>构建结果</SectionTitle>
          <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            {states.map((s) => <Badge key={s}>{s}</Badge>)}
            <Badge>RELEASED 需人工发布</Badge>
          </div>
          <div style={mono}>buildId: {ui.build.buildId}</div>
          <div style={mono}>输出目录: {ui.build.outputDir}</div>
          <div style={mono}>可复现哈希: {ui.build.manifest?.reproducibilityHash}</div>
          <div style={mono}>文件数: {ui.build.manifest?.files}</div>
        </div>
      ) : null}

      {rep ? (
        <div>
          <SectionTitle>ForgeAX 转换报告（五道门）</SectionTitle>
          <div style={mono}>G1 结构等价: {rep.gates.G1}</div>
          <div style={mono}>G2 资产等价: {rep.gates.G2}</div>
          <div style={mono}>G3 SDK: {rep.gates.G3}</div>
          <div style={mono}>G4 行为等价: {rep.gates.G4}</div>
          <div style={mono}>G5 平台/宿主: {rep.gates.G5}</div>
          <div style={mono}>实体覆盖: {rep.structureCoverage.entitiesMapped}/{rep.structureCoverage.entitiesTotal}</div>
          <div style={mono}>资产覆盖: {rep.assetCoverage.assetsMapped}/{rep.assetCoverage.assetsTotal}</div>
          {rep.graphCoverage.map((g) => (
            <div key={g.graphId} style={mono}>图 {g.graphId}: 计数覆盖 {(g.byCount * 100).toFixed(0)}% · 重要性覆盖 {(g.byImportance * 100).toFixed(0)}%</div>
          ))}
          {rep.degraded.length ? <div style={{ fontSize: 12, color: '#d8a24a' }}>降级节点 {rep.degraded.length} 个（兼容解释器运行，报告已列明）</div> : null}
          <div style={mono}>宿主兼容: {rep.hostCompatibility}</div>
          <div style={mono}>输出: {ui.forgeax?.publishDir}</div>
        </div>
      ) : null}

      <div style={{ fontSize: 11, color: '#9a9a9a', marginTop: 12 }}>
        构建为事务式：失败不破坏上一版产物；商用构建会被未授权/不可商用资产拦截；
        Windows 便携版与造化宿主兼容均需真机验证后才可宣称。
      </div>
    </div>
  );
}
