// M8 Build & Export panel: target selection, commercial toggle, build
// with manifest/state badges (BUILD GENERATED / PACKAGE VERIFIED shown
// separately; RELEASED is a human action outside this panel), ForgeAX
// conversion with five-gate report. Builds are transactional — a failed
// build never overwrites the previous good output.
import { useState } from 'react';
import { create } from 'zustand';
import { Badge, Button, Checkbox, SectionTitle, useToast } from '@aether/editor-ui';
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
      if (r.disposition.verdict === 'pass') toast.push('导出处置检查通过', 'success');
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
      const r = await apiClient.exportForgeax(sceneId, { commercial: ui.commercial, runSdk: true, waivers: collectWaivers() });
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
        <Button onClick={() => void runDispositionCheck()} disabled={checking || !sceneId}>{checking ? '检查中…' : '检查导出处置'}</Button>
        <Button onClick={() => void runBuild()} disabled={ui.building || !sceneId}>{ui.building ? '构建中…' : '构建'}</Button>
        <Button onClick={() => void runForgeax()} disabled={ui.converting || !sceneId}>{ui.converting ? '转换中（SDK 构建约数分钟）…' : '转换到 ForgeAX（天工）'}</Button>
      </div>
      {ui.error ? <div style={{ color: '#e06c60', fontSize: 12, marginBottom: 8 }}>{ui.error}</div> : null}

      {disposition ? (
        <div style={{ marginBottom: 12 }}>
          <SectionTitle>导出处置（QA 门控）</SectionTitle>
          <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
            <Badge>{disposition.verdict === 'pass' ? '可导出' : '已阻断'}</Badge>
            <Badge>阻断 {disposition.blocking.length}</Badge>
            <Badge>警告 {disposition.warnings.length}</Badge>
            <Badge>已豁免 {disposition.waiversApplied.length}</Badge>
          </div>
          <div style={mono}>策略 {disposition.policyVersion} · 规则 {disposition.rulesVersion} · 报告 {disposition.reportHash.slice(0, 12)}…</div>
          {disposition.blocking.map((f) => {
            const key = waiverKey(f);
            return (
              <div key={key + f.ruleId} style={{ border: '1px solid #333', borderRadius: 6, padding: 8, marginBottom: 6 }}>
                <div style={{ fontSize: 12, color: '#e06c60' }}>{f.ruleId} · {f.severity}{f.objectId ? ` · ${f.objectId}` : ''}{f.position ? ` @ ${f.position.x},${f.position.y},${f.position.z}` : ''}</div>
                <div style={{ fontSize: 12 }}>{f.message}</div>
                {f.core ? (
                  <div style={{ fontSize: 11, color: '#d8a24a' }}>核心规则（许可/安全/结构/编译/资源/质量）：不可豁免，必须修复后才能导出。</div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4, flexWrap: 'wrap' }}>
                    <Checkbox checked={!!waiverOn[key]} onChange={(v: boolean) => setWaiverOn((s) => ({ ...s, [key]: v }))} label="豁免此项" />
                    <input
                      style={{ ...selectStyle, flex: 1, minWidth: 160 }}
                      placeholder="豁免理由（必填，记入审计）"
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
              被拒豁免：{disposition.waiversRejected.map((x) => `${x.waiver.ruleId}（${x.reason}）`).join('；')}
            </div>
          ) : null}
          {disposition.warnings.length ? (
            <div>
              <Button onClick={() => setShowWarnings((v) => !v)}>{showWarnings ? '收起警告' : `查看警告（${disposition.warnings.length}）`}</Button>
              {showWarnings ? disposition.warnings.map((f, i) => (
                <div key={i} style={{ fontSize: 11, color: '#9a9a9a' }}>{f.ruleId}{f.objectId ? ` · ${f.objectId}` : ''}：{f.message}</div>
              )) : null}
            </div>
          ) : null}
          <div style={{ fontSize: 11, color: '#9a9a9a' }}>构建时将按当前场景重新校验（旧报告不作数）；豁免以当前操作者身份记入构建清单审计。</div>
        </div>
      ) : null}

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
