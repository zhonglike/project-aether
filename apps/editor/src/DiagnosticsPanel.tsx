// M13 AI Visual Debugger panel: deterministic geometry diagnostics over
// the editor mirror. Detection is read-only (zero scene modification);
// batch fixes require explicit user authorization and execute as ONE
// M0 transaction, then re-detect for a before/after comparison.
// Diagnosis records (pre/post reports) are retained in-panel and
// exportable as JSON.
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { Badge, Button, Checkbox, SectionTitle, useToast } from '@aether/editor-ui';
import {
  diagnoseScene, diagnoseQa, qaReportAsDiagnosticReport, planBatchFix, templateExplainer,
  type DiagnosticIssue, type DiagnosticReport, type QaReport, type QaAssetIndexEntry, type QaInputs,
} from '@aether/engine-core';
import { parseGraph, compileGraph, type GraphDiagnostic, type GraphDocument } from '@aether/scripting';
import { useEditor } from './store.js';
import { apiClient } from './api.js';

/** FID-03 (judge finding 2026-12-05): script-graph compile diagnostics
 * (incl. UNREACHABLE warnings) surfaced in the QA panel next to the
 * geometry/QA findings, so a disconnected quest chain is visible in
 * one place instead of only inside the script editor. Warnings stay
 * warnings — they do not block save/build (see M17 report decision);
 * errors mean the graph is disabled at runtime. */
export interface GraphDiagnosticEntry extends GraphDiagnostic { graphId: string }

function collectGraphDiagnostics(mirror: { settings: Record<string, unknown> }): GraphDiagnosticEntry[] {
  const raw = (mirror.settings['graphs'] ?? {}) as Record<string, unknown>;
  const parsed = new Map<string, GraphDocument>();
  const out: GraphDiagnosticEntry[] = [];
  for (const [graphId, g] of Object.entries(raw)) {
    const { graph, diagnostics } = parseGraph(g);
    for (const d of diagnostics) out.push({ ...d, graphId });
    if (graph) parsed.set(graphId, graph);
  }
  const all = Object.fromEntries(parsed);
  for (const [graphId, graph] of parsed) {
    const { diagnostics } = compileGraph(graph, { graphs: all });
    for (const d of diagnostics) out.push({ ...d, graphId });
  }
  return out;
}

interface FixRecord {
  at: string;
  beforeHash: string;
  afterHash: string | null;
  accepted: string[];
  rejected: { issueId: string; code: string; reason: string }[];
  resolved: string[];
  remaining: string[];
  introduced: string[];
  transactionStatus: string;
}

// Panel state lives in a module store: selecting an issue switches the
// App layout branch and remounts the panel, which must not lose the
// current diagnosis or its records.
interface DiagnosticsUiState {
  report: DiagnosticReport | null;
  qaReport: QaReport | null;
  graphDiagnostics: GraphDiagnosticEntry[];
  selected: Set<string>;
  records: FixRecord[];
  lastComparison: FixRecord | null;
  set: (patch: Partial<DiagnosticsUiState>) => void;
}
const useDiagnosticsUi = create<DiagnosticsUiState>((set) => ({
  report: null,
  qaReport: null,
  graphDiagnostics: [],
  selected: new Set(),
  records: [],
  lastComparison: null,
  set: (patch) => set(patch),
}));

function defaultSelection(report: DiagnosticReport, mirror: { entities: Record<string, { locked?: boolean }> }): Set<string> {
  return new Set(report.issues.filter((i) => i.fix.autoFixable && mirror.entities[i.objectId]?.locked !== true).map((i) => i.issueId));
}

const TYPE_LABEL: Record<string, string> = {
  FLOATING: '悬空',
  BURIED: '穿地',
  ROAD_DISCONNECTED: '道路断连',
  BRIDGE_DISCONNECTED: '桥梁未连接',
  BRIDGE_END_FLOATING: '桥端悬空',
  BRIDGE_END_BURIED: '桥端被埋',
  BRIDGE_BURIED: '桥身被埋',
  OUT_OF_BOUNDS: '场景越界',
  COLLISION_INTERPENETRATION: '碰撞穿插',
  NAV_UNREACHABLE: '导航不可达',
  ASSET_REF_MISSING: '资产引用缺失',
  ASSET_LICENSE_BLOCKED: '资产许可受限',
  FLOW_QUEST_TARGET_MISSING: '任务目标缺失',
  FLOW_QUEST_CYCLE: '任务自循环',
  FLOW_SWITCH_TARGET_MISSING: '场景切换目标缺失',
  FLOW_INTERACT_TARGET_MISSING: '交互目标缺失',
  RUNTIME_SPAWN_BLOCKED: '出生点被堵',
  RUNTIME_SPAWN_UNSAFE: '出生点不安全',
  UI_BINDING_MISSING: '界面绑定缺失',
  UI_TEXT_OVERFLOW: '界面文本溢出',
  UI_DUPLICATE_ID: '界面标识重复',
};

const CLASS_LABEL: Record<string, string> = {
  geometry: '几何（M13）',
  collision: '碰撞',
  navigation: '导航',
  asset: '资产',
  flow: '流程',
  runtime: '运行时',
  ui: '界面',
};

function classOf(issue: DiagnosticIssue): string {
  return issue.detectorClass ?? 'geometry';
}

/** Merge M13 + QA reports into one repair-plannable report. */
function mergedReport(m13: DiagnosticReport, qa: QaReport): DiagnosticReport {
  const qaAsDiag = qaReportAsDiagnosticReport(qa);
  return {
    ...m13,
    issues: [...m13.issues, ...qaAsDiag.issues],
    resultHash: `${m13.resultHash}+${qa.reportHash}`,
  };
}

async function fetchAssetIndex(sceneId: string | null): Promise<QaAssetIndexEntry[] | undefined> {
  if (!sceneId) return undefined;
  try {
    const lib = await apiClient.libraryList(sceneId);
    return lib.entries.map((e) => ({
      assetId: e.assetId,
      licenseStatus: e.menu === 'commercial' ? 'commercial' : e.menu === 'noncommercial' ? 'noncommercial' : 'quarantined',
    }));
  } catch {
    return undefined;
  }
}

export function DiagnosticsPanel() {
  const mirror = useEditor((s) => s.mirror);
  const revision = useEditor((s) => s.revision);
  const mode = useEditor((s) => s.mode);
  const setSelection = useEditor((s) => s.setSelection);
  const toast = useToast();
  const qaReport = useDiagnosticsUi((s) => s.qaReport);
  const graphDiagnostics = useDiagnosticsUi((s) => s.graphDiagnostics);
  const report = useDiagnosticsUi((s) => s.report);
  const selected = useDiagnosticsUi((s) => s.selected);
  const records = useDiagnosticsUi((s) => s.records);
  const lastComparison = useDiagnosticsUi((s) => s.lastComparison);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const stale = report !== null && report.sceneRevision !== revision;
  const errors = useMemo(() => report?.issues.filter((i) => i.severity === 'error').length ?? 0, [report]);
  const warnings = useMemo(() => report?.issues.filter((i) => i.severity === 'warning').length ?? 0, [report]);

  const runDetection = async (): Promise<DiagnosticReport | null> => {
    const st = useEditor.getState();
    if (!st.mirror) return null;
    const m13 = diagnoseScene(st.mirror, st.revision);
    // QA inputs: asset index from the governed library (menu ->
    // license status); on fetch failure the asset detector reports
    // itself skipped instead of fabricating findings.
    const assetIndex = await fetchAssetIndex(st.sceneId);
    const knownSceneIds = [...st.scenes.map((s) => s.id), st.mirror.sceneId];
    const qaInputs: QaInputs = {
      knownSceneIds,
      commercialMode: false,
      environmentFingerprint: `editor:${navigator.userAgent.slice(0, 60)}`,
    };
    if (assetIndex) qaInputs.assetIndex = assetIndex;
    const qa = diagnoseQa(st.mirror, st.revision, qaInputs);
    const merged = mergedReport(m13, qa);
    const graphDiagnostics = collectGraphDiagnostics(st.mirror);
    useDiagnosticsUi.getState().set({ report: merged, qaReport: qa, graphDiagnostics, selected: defaultSelection(merged, st.mirror) });
    setConfirming(false);
    return merged;
  };

  const toggle = (issueId: string, v: boolean): void => {
    const next = new Set(useDiagnosticsUi.getState().selected);
    if (v) next.add(issueId); else next.delete(issueId);
    useDiagnosticsUi.getState().set({ selected: next });
  };

  const locate = (issue: DiagnosticIssue): void => {
    setSelection([issue.objectId, ...issue.relatedIds]);
    setExpanded(issue.issueId);
  };

  const executeFix = async (issueIds: string[]): Promise<FixRecord | null> => {
    const st = useEditor.getState();
    const current = useDiagnosticsUi.getState().report;
    if (!current || !st.mirror) return null;
    setBusy(true);
    try {
      const plan = planBatchFix(current, issueIds, st.mirror, st.revision);
      if (plan.commands.length === 0) {
        toast.push('无可执行修复（见拒绝原因）', 'danger');
        const rec: FixRecord = {
          at: new Date().toISOString(), beforeHash: current.resultHash, afterHash: null,
          accepted: [], rejected: plan.rejected, resolved: [], remaining: current.issues.map((i) => i.issueId),
          introduced: [], transactionStatus: 'no-commands',
        };
        useDiagnosticsUi.getState().set({ records: [...useDiagnosticsUi.getState().records, rec], lastComparison: rec });
        return rec;
      }
      const result = await st.submitTransaction(plan.commands);
      const after = useEditor.getState();
      let rec: FixRecord;
      if (result.status === 'committed' && after.mirror) {
        const postM13 = diagnoseScene(after.mirror, after.revision);
        const postInputs: QaInputs = {
          knownSceneIds: [...after.scenes.map((s) => s.id), after.mirror.sceneId],
          commercialMode: false,
        };
        const postAssets = await fetchAssetIndex(after.sceneId);
        if (postAssets) postInputs.assetIndex = postAssets;
        const postQa = diagnoseQa(after.mirror, after.revision, postInputs);
        const post = mergedReport(postM13, postQa);
        const beforeIds = new Set(current.issues.map((i) => i.issueId));
        const afterIds = new Set(post.issues.map((i) => i.issueId));
        rec = {
          at: new Date().toISOString(), beforeHash: current.resultHash, afterHash: post.resultHash,
          accepted: plan.accepted, rejected: plan.rejected,
          resolved: [...beforeIds].filter((id) => !afterIds.has(id)),
          remaining: [...afterIds].filter((id) => beforeIds.has(id)),
          introduced: [...afterIds].filter((id) => !beforeIds.has(id)),
          transactionStatus: 'committed',
        };
        useDiagnosticsUi.getState().set({ report: post, qaReport: postQa, selected: defaultSelection(post, after.mirror) });
        toast.push(`批量修复完成：解决 ${rec.resolved.length}，剩余 ${rec.remaining.length}，新增 ${rec.introduced.length}`, rec.introduced.length > 0 ? 'danger' : 'success');
      } else {
        rec = {
          at: new Date().toISOString(), beforeHash: current.resultHash, afterHash: null,
          accepted: plan.accepted, rejected: plan.rejected,
          resolved: [], remaining: current.issues.map((i) => i.issueId), introduced: [],
          transactionStatus: `rejected:${result.code ?? 'unknown'}`,
        };
        toast.push(`批量修复被拒（整批回滚）：${result.code ?? ''} ${result.message ?? ''}`, 'danger');
      }
      useDiagnosticsUi.getState().set({ records: [...useDiagnosticsUi.getState().records, rec], lastComparison: rec });
      setConfirming(false);
      return rec;
    } finally {
      setBusy(false);
    }
  };

  const exportRecords = (): void => {
    const ui = useDiagnosticsUi.getState();
    const payload = JSON.stringify({ report: ui.report, qaReport: ui.qaReport, records: ui.records }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'aether-diagnostics.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  // Automation hook for E2E (mirrors __aetherPreview).
  useEffect(() => {
    const w = window as unknown as { __aetherDiagnostics?: unknown };
    w.__aetherDiagnostics = {
      runDetection: () => runDetection(),
      getReport: () => useDiagnosticsUi.getState().report,
      getQaReport: () => useDiagnosticsUi.getState().qaReport,
      getGraphDiagnostics: () => useDiagnosticsUi.getState().graphDiagnostics,
      getRecords: () => useDiagnosticsUi.getState().records,
      authorizeFix: (ids: string[]) => executeFix(ids),
      selectIssue: (issueId: string) => {
        const issue = useDiagnosticsUi.getState().report?.issues.find((i) => i.issueId === issueId);
        if (issue) locate(issue);
      },
    };
    return () => { delete w.__aetherDiagnostics; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedFixable = report ? report.issues.filter((i) => selected.has(i.issueId)) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 10, overflowY: 'auto' }}>
      <SectionTitle>AI 诊断（几何 + QA 六类检测）</SectionTitle>
      <div style={{ fontSize: 12, opacity: 0.8 }}>
        确定性检测：几何（悬空/穿地/路网/桥梁/越界）+ QA 六类（碰撞/导航/资产/流程/运行时/界面）。检测只读，不修改场景；修复须明确授权并以单个 M0 事务提交。
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={() => { void runDetection().then((r) => { if (r) toast.push(r.issues.length === 0 ? '诊断完成：无问题' : `诊断完成：${r.issues.length} 个问题`, r.issues.length === 0 ? 'success' : 'info'); }); }} disabled={!mirror || busy}>
          运行诊断
        </Button>
        <Button onClick={exportRecords} disabled={!report}>导出诊断记录</Button>
      </div>

      {report && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
            <Badge tone={errors > 0 ? 'danger' : 'success'}>错误 {errors}</Badge>
            <Badge tone={warnings > 0 ? 'warning' : 'default'}>警告 {warnings}</Badge>
            <span style={{ opacity: 0.75 }}>修订 {report.sceneRevision} · 结果哈希 {report.resultHash}</span>
            {stale && <Badge tone="warning">诊断已过期（场景已变更，请重检）</Badge>}
          </div>
          <div style={{ fontSize: 12, opacity: 0.75 }}>
            已检：物理对象 {report.checked.physical} · 道路 {report.checked.roads} · 桥梁 {report.checked.bridges} · 边界 {report.checked.bounded}
            {report.skipped.length > 0 && <> · 跳过：{report.skipped.join('；')}</>}
          </div>
          {qaReport && (
            <div style={{ fontSize: 12, opacity: 0.75 }}>
              QA 已检：碰撞 {qaReport.checked.collision} · 导航 {qaReport.checked.navigation} · 资产 {qaReport.checked.asset} · 流程 {qaReport.checked.flow} · 运行时 {qaReport.checked.runtime} · 界面 {qaReport.checked.ui}
              {' '}· 报告哈希 {qaReport.reportHash.slice(0, 12)} · 检测器 {qaReport.detectorVersion} / 规则 {qaReport.rulesVersion}
              {qaReport.skipped.length > 0 && <> · 跳过：{qaReport.skipped.map((s) => `${CLASS_LABEL[s.detectorClass] ?? s.detectorClass}（${s.reason}）`).join('；')}</>}
            </div>
          )}
          {report.issues.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--aether-success, #4caf50)' }}>无问题：支撑、路网、桥梁与边界检查全部通过。</div>
          )}
          <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.85, marginTop: 6 }}>
            脚本图编译诊断（{graphDiagnostics.length}）
          </div>
          {graphDiagnostics.length === 0 ? (
            <div style={{ fontSize: 12, opacity: 0.75 }}>脚本图编译无诊断（含警告）。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {graphDiagnostics.map((d, i) => (
                <div key={`${d.graphId}-${d.code}-${d.nodeId ?? ''}-${i}`} data-graph-diagnostic={d.code} style={{ fontSize: 12, border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8 }}>
                  <span style={{ fontWeight: 600, color: d.severity === 'error' ? 'var(--aether-danger, #e57373)' : 'var(--aether-warning, #ffb74d)' }}>
                    {d.severity === 'error' ? '错误' : '警告'} {d.code}
                  </span>
                  <span style={{ opacity: 0.8 }}> · 图 {d.graphId}{d.nodeId ? ` · 节点 ${d.nodeId}` : ''}</span>
                  <div style={{ opacity: 0.85, marginTop: 2 }}>{d.message}</div>
                  {d.code === 'UNREACHABLE' && (
                    <div style={{ opacity: 0.65, marginTop: 2 }}>该节点从任何事件入口不可达：若它承担任务/开门等关键效果，对应玩法将无法触发（警告不阻断保存与构建，请在脚本图中修复连线）。</div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {report.issues.map((issue, issueIdx) => {
              const locked = mirror?.entities[issue.objectId]?.locked === true;
              const fixable = issue.fix.autoFixable && !locked && mode === 'developer' && !stale;
              const showClassHeader = issueIdx === 0 || classOf(report.issues[issueIdx - 1]!) !== classOf(issue);
              return (
                <>
                {showClassHeader && (
                  <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.85, marginTop: issueIdx === 0 ? 0 : 6 }}>
                    {CLASS_LABEL[classOf(issue)] ?? classOf(issue)}
                  </div>
                )}
                <div key={issue.issueId} data-issue-id={issue.issueId} data-detector-class={classOf(issue)} style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8, fontSize: 12 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Checkbox
                      checked={selected.has(issue.issueId)}
                      onChange={(v) => toggle(issue.issueId, v)}
                      label=""
                    />
                    <span style={{ fontWeight: 600, color: issue.severity === 'error' ? 'var(--aether-danger, #e57373)' : 'var(--aether-warning, #ffb74d)' }}>
                      {TYPE_LABEL[issue.type] ?? issue.type}
                    </span>
                    <button
                      onClick={() => locate(issue)}
                      style={{ background: 'none', border: 'none', color: 'var(--aether-accent, #7ab8ff)', cursor: 'pointer', padding: 0, fontSize: 12 }}
                      title="在视口中定位并高亮"
                    >
                      {issue.objectId}
                    </button>
                    <Badge>{issue.severity === 'error' ? '错误' : '警告'}</Badge>
                    {locked && <Badge tone="warning">已锁定</Badge>}
                    {!issue.fix.autoFixable && <Badge>需手动修复</Badge>}
                  </div>
                  <div style={{ opacity: 0.85, marginTop: 4 }}>{templateExplainer.explain(issue)}</div>
                  <div style={{ opacity: 0.65, marginTop: 2 }}>修复：{issue.fix.description}{!issue.fix.autoFixable && issue.fix.reason ? `（${issue.fix.reason}）` : ''}</div>
                  <button
                    onClick={() => setExpanded(expanded === issue.issueId ? null : issue.issueId)}
                    style={{ background: 'none', border: 'none', color: 'var(--aether-text-muted)', cursor: 'pointer', padding: 0, fontSize: 12, marginTop: 2 }}
                  >
                    {expanded === issue.issueId ? '收起证据' : '展开证据'}
                  </button>
                  {expanded === issue.issueId && (
                    <pre style={{ background: 'var(--aether-input-bg)', border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8, overflowX: 'auto', fontSize: 11 }}>
                      {JSON.stringify({
                        issueId: issue.issueId, rule: issue.rule, threshold: issue.threshold,
                        measured: issue.measured, position: issue.position, extent: issue.extent,
                        relatedIds: issue.relatedIds, evidence: issue.evidence,
                        objectVersion: issue.objectVersion, sceneRevision: issue.sceneRevision,
                        commands: issue.fix.commands,
                      }, null, 2)}
                    </pre>
                  )}
                  {!fixable && issue.fix.autoFixable && (
                    <div style={{ opacity: 0.6, marginTop: 2 }}>{locked ? '对象已锁定，解锁后可修复' : stale ? '诊断已过期，重检后可修复' : '玩家模式不可修复'}</div>
                  )}
                </div>
                </>
              );
            })}
          </div>

          {report.issues.length > 0 && !confirming && (
            <Button
              variant="primary"
              disabled={busy || selectedFixable.length === 0 || stale || mode !== 'developer'}
              onClick={() => setConfirming(true)}
            >
              授权批量修复（已选 {selectedFixable.length} 项）
            </Button>
          )}
          {confirming && (
            <div style={{ border: '1px solid var(--aether-warning, #ffb74d)', borderRadius: 8, padding: 10, fontSize: 12 }}>
              <div style={{ fontWeight: 600 }}>确认授权批量修复</div>
              <div style={{ opacity: 0.85, marginTop: 4 }}>
                将把 {selectedFixable.length} 项修复作为<b>单个 M0 原子事务</b>提交：任一命令被拒则整批回滚，可用一次 Undo 恢复。
                修复前诊断哈希 {report.resultHash}（修订 {report.sceneRevision}）。
              </div>
              <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
                {selectedFixable.map((i) => <li key={i.issueId}>{TYPE_LABEL[i.type] ?? i.type} · {i.objectId}：{i.fix.description}</li>)}
              </ul>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="primary" disabled={busy} onClick={() => void executeFix(selectedFixable.map((i) => i.issueId))}>确认授权并执行</Button>
                <Button disabled={busy} onClick={() => setConfirming(false)}>取消（不修改场景）</Button>
              </div>
            </div>
          )}
        </>
      )}

      {lastComparison && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8, fontSize: 12 }}>
          <div style={{ fontWeight: 600 }}>修复前后对比</div>
          <div style={{ opacity: 0.85, marginTop: 4 }}>
            事务：{lastComparison.transactionStatus} · 解决 {lastComparison.resolved.length} · 剩余 {lastComparison.remaining.length} · 新增 {lastComparison.introduced.length}
          </div>
          {lastComparison.rejected.length > 0 && (
            <div style={{ opacity: 0.75 }}>拒绝：{lastComparison.rejected.map((r) => `${r.issueId}(${r.code})`).join('、')}</div>
          )}
          <div style={{ opacity: 0.6 }}>诊断记录已保留（共 {records.length} 条，可导出 JSON）</div>
        </div>
      )}
    </div>
  );
}
