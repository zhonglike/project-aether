// M13 AI Visual Debugger panel: deterministic geometry diagnostics over
// the editor mirror. Detection is read-only (zero scene modification);
// batch fixes require explicit user authorization and execute as ONE
// M0 transaction, then re-detect for a before/after comparison.
// Diagnosis records (pre/post reports) are retained in-panel and
// exportable as JSON.
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import {
  Badge, Button, Checkbox, SectionTitle, StatusBadge, getGameLocaleKeyIndex, useToast, t, useI18n,
} from '@aether/editor-ui';
import {
  diagnoseScene, diagnoseQa, qaReportAsDiagnosticReport, planBatchFix, templateExplainer,
  type DiagnosticIssue, type DiagnosticReport, type QaReport, type QaAssetIndexEntry, type QaInputs,
} from '@aether/engine-core';
import { parseGraph, compileGraph, type GraphDiagnostic, type GraphDocument } from '@aether/scripting';
import { useEditor } from './store.js';
import { apiClient } from './api.js';
import { getPluginNodeDefs } from './scriptGraph.js';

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
    const { diagnostics } = compileGraph(graph, { graphs: all, localeKeys: getGameLocaleKeyIndex(), extraNodeDefs: getPluginNodeDefs() });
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
  FLOATING: t('ed.diagnosticspanel.d9eaf6'),
  BURIED: t('ed.diagnosticspanel.fc613e'),
  ROAD_DISCONNECTED: t('ed.diagnosticspanel.bfa985'),
  BRIDGE_DISCONNECTED: t('ed.diagnosticspanel.12fcf0'),
  BRIDGE_END_FLOATING: t('ed.diagnosticspanel.a28af7'),
  BRIDGE_END_BURIED: t('ed.diagnosticspanel.7131a2'),
  BRIDGE_BURIED: t('ed.diagnosticspanel.c82792'),
  OUT_OF_BOUNDS: t('ed.diagnosticspanel.b5a09f'),
  COLLISION_INTERPENETRATION: t('ed.diagnosticspanel.2a2ace'),
  NAV_UNREACHABLE: t('ed.diagnosticspanel.b60aef'),
  ASSET_REF_MISSING: t('ed.diagnosticspanel.bd3b8f'),
  ASSET_LICENSE_BLOCKED: t('ed.diagnosticspanel.84ea53'),
  FLOW_QUEST_TARGET_MISSING: t('ed.diagnosticspanel.2d675f'),
  FLOW_QUEST_CYCLE: t('ed.diagnosticspanel.6b6f76'),
  FLOW_SWITCH_TARGET_MISSING: t('ed.diagnosticspanel.035ecc'),
  FLOW_INTERACT_TARGET_MISSING: t('ed.diagnosticspanel.f38c33'),
  RUNTIME_SPAWN_BLOCKED: t('ed.diagnosticspanel.a30ada'),
  RUNTIME_SPAWN_UNSAFE: t('ed.diagnosticspanel.283f7c'),
  UI_BINDING_MISSING: t('ed.diagnosticspanel.cd21b1'),
  UI_TEXT_OVERFLOW: t('ed.diagnosticspanel.3e9dea'),
  UI_DUPLICATE_ID: t('ed.diagnosticspanel.ee4562'),
};

const CLASS_LABEL: Record<string, string> = {
  geometry: t('ed.diagnosticspanel.2ec0e9'),
  collision: t('ed.diagnosticspanel.bb54a4'),
  navigation: t('ed.diagnosticspanel.c7ed24'),
  asset: t('ed.diagnosticspanel.713fd9'),
  flow: t('ed.diagnosticspanel.09d316'),
  runtime: t('ed.diagnosticspanel.cef815'),
  ui: t('ed.diagnosticspanel.3c4065'),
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
  useI18n(); // M35: re-render on locale change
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
        toast.push(t('ed.diagnosticspanel.0260e3'), 'danger');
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
        toast.push(t('ed.diagnosticspanel.082ca0', { a0: rec.resolved.length, a1: rec.remaining.length, a2: rec.introduced.length }), rec.introduced.length > 0 ? 'danger' : 'success');
      } else {
        rec = {
          at: new Date().toISOString(), beforeHash: current.resultHash, afterHash: null,
          accepted: plan.accepted, rejected: plan.rejected,
          resolved: [], remaining: current.issues.map((i) => i.issueId), introduced: [],
          transactionStatus: `rejected:${result.code ?? 'unknown'}`,
        };
        toast.push(t('ed.diagnosticspanel.bb2a63', { a0: result.code ?? '', a1: result.message ?? '' }), 'danger');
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
      <SectionTitle>{t('ed.diagnosticspanel.75e8c9')}</SectionTitle>
      <div style={{ fontSize: 12, opacity: 0.8 }}>
        {t('ed.diagnosticspanel.c1093d')}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={() => { void runDetection().then((r) => { if (r) toast.push(r.issues.length === 0 ? t('ed.diagnosticspanel.5d28f5') : t('ed.diagnosticspanel.331a47', { a0: r.issues.length }), r.issues.length === 0 ? 'success' : 'info'); }); }} disabled={!mirror || busy}>
          {t('ed.diagnosticspanel.5d9592')}
        </Button>
        <Button onClick={exportRecords} disabled={!report}>{t('ed.diagnosticspanel.2e504a')}</Button>
      </div>

      {report && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
            <StatusBadge status={errors > 0 ? 'error' : 'ok'}>{t('ed.diagnosticspanel.b859c7')} {errors}</StatusBadge>
            <StatusBadge status={warnings > 0 ? 'warning' : 'ok'}>{t('ed.diagnosticspanel.5521e3')} {warnings}</StatusBadge>
            <span style={{ opacity: 0.75 }}>{t('ed.diagnosticspanel.b977cd')} {report.sceneRevision} {t('ed.diagnosticspanel.761bc3')} {report.resultHash}</span>
            {stale && <StatusBadge status="warning">{t('ed.diagnosticspanel.7f7a4e')}</StatusBadge>}
          </div>
          <div style={{ fontSize: 12, opacity: 0.75 }}>
            {t('ed.diagnosticspanel.0e65d9')}  {report.checked.physical} {t('ed.diagnosticspanel.8dd311')} {report.checked.roads} {t('ed.diagnosticspanel.b8af9f')} {report.checked.bridges} {t('ed.diagnosticspanel.36cd5b')} {report.checked.bounded}
            {report.skipped.length > 0 && <> {t('ed.diagnosticspanel.5eceba')}{report.skipped.join('；')}</>}
          </div>
          {qaReport && (
            <div style={{ fontSize: 12, opacity: 0.75 }}>
              {t('ed.diagnosticspanel.de2535')}  {qaReport.checked.collision} {t('ed.diagnosticspanel.c2f539')} {qaReport.checked.navigation} {t('ed.diagnosticspanel.6d3f43')} {qaReport.checked.asset} {t('ed.diagnosticspanel.467258')} {qaReport.checked.flow} {t('ed.diagnosticspanel.04a263')} {qaReport.checked.runtime} {t('ed.diagnosticspanel.a8ebc5')} {qaReport.checked.ui}
              {' '}{t('ed.diagnosticspanel.f41711')} {qaReport.reportHash.slice(0, 12)} {t('ed.diagnosticspanel.bf10ba')} {qaReport.detectorVersion} {t('ed.diagnosticspanel.93ac8c')} {qaReport.rulesVersion}
              {qaReport.skipped.length > 0 && <> {t('ed.diagnosticspanel.5eceba')}{qaReport.skipped.map((s) => `${CLASS_LABEL[s.detectorClass] ?? s.detectorClass}（${s.reason}）`).join('；')}</>}
            </div>
          )}
          {report.issues.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--aether-success, #4caf50)' }}>{t('ed.diagnosticspanel.ec2891')}</div>
          )}
          <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.85, marginTop: 6 }}>
            {t('ed.diagnosticspanel.be94d9')}{graphDiagnostics.length}）
          </div>
          {graphDiagnostics.length === 0 ? (
            <div style={{ fontSize: 12, opacity: 0.75 }}>{t('ed.diagnosticspanel.a26033')}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {graphDiagnostics.map((d, i) => (
                <div key={`${d.graphId}-${d.code}-${d.nodeId ?? ''}-${i}`} data-graph-diagnostic={d.code} style={{ fontSize: 12, border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8 }}>
                  <StatusBadge status={d.severity === 'error' ? 'error' : 'warning'}>
                    {d.severity === 'error' ? t('ed.diagnosticspanel.b859c7') : t('ed.diagnosticspanel.5521e3')} {d.code}
                  </StatusBadge>
                  <span style={{ opacity: 0.8 }}> {t('ed.diagnosticspanel.975412')} {d.graphId}{d.nodeId ? t('ed.diagnosticspanel.8a54d2', { a0: d.nodeId }) : ''}</span>
                  <div style={{ opacity: 0.85, marginTop: 2 }}>{d.message}</div>
                  {d.code === 'UNREACHABLE' && (
                    <div style={{ opacity: 0.65, marginTop: 2 }}>{t('ed.diagnosticspanel.48292b')}</div>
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
                      title={t('ed.diagnosticspanel.ab1be9')}
                    >
                      {issue.objectId}
                    </button>
                    <StatusBadge status={issue.severity === 'error' ? 'error' : 'warning'}>{issue.severity === 'error' ? t('ed.diagnosticspanel.b859c7') : t('ed.diagnosticspanel.5521e3')}</StatusBadge>
                    {locked && <StatusBadge status="blocked">{t('ed.diagnosticspanel.3cc7a5')}</StatusBadge>}
                    {!issue.fix.autoFixable && <StatusBadge status="info">{t('ed.diagnosticspanel.8c27de')}</StatusBadge>}
                  </div>
                  <div style={{ opacity: 0.85, marginTop: 4 }}>{templateExplainer.explain(issue)}</div>
                  <div style={{ opacity: 0.65, marginTop: 2 }}>{t('ed.diagnosticspanel.c2eb9c')}{issue.fix.description}{!issue.fix.autoFixable && issue.fix.reason ? `（${issue.fix.reason}）` : ''}</div>
                  <button
                    onClick={() => setExpanded(expanded === issue.issueId ? null : issue.issueId)}
                    style={{ background: 'none', border: 'none', color: 'var(--aether-text-muted)', cursor: 'pointer', padding: 0, fontSize: 12, marginTop: 2 }}
                  >
                    {expanded === issue.issueId ? t('ed.diagnosticspanel.3070c9') : t('ed.diagnosticspanel.014c05')}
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
                    <div style={{ opacity: 0.6, marginTop: 2 }}>{locked ? t('ed.diagnosticspanel.ba6472') : stale ? t('ed.diagnosticspanel.541903') : t('ed.diagnosticspanel.9efd56')}</div>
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
              {t('ed.diagnosticspanel.d4558c')}  {selectedFixable.length} {t('ed.diagnosticspanel.5f36ff')}
            </Button>
          )}
          {confirming && (
            <div style={{ border: '1px solid var(--aether-warning, #ffb74d)', borderRadius: 8, padding: 10, fontSize: 12 }}>
              <div style={{ fontWeight: 600 }}>{t('ed.diagnosticspanel.9810ad')}</div>
              <div style={{ opacity: 0.85, marginTop: 4 }}>
                {t('ed.diagnosticspanel.2b13d9')}  {selectedFixable.length} {t('ed.diagnosticspanel.eecdf9')}<b>{t('ed.diagnosticspanel.581fd9')}</b>{t('ed.diagnosticspanel.e9e8c2')}
                {t('ed.diagnosticspanel.8701fd')}  {report.resultHash}{t('ed.diagnosticspanel.5aed92')} {report.sceneRevision}）。
              </div>
              <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
                {selectedFixable.map((i) => <li key={i.issueId}>{TYPE_LABEL[i.type] ?? i.type} · {i.objectId}：{i.fix.description}</li>)}
              </ul>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="primary" disabled={busy} onClick={() => void executeFix(selectedFixable.map((i) => i.issueId))}>{t('ed.diagnosticspanel.fa38f9')}</Button>
                <Button disabled={busy} onClick={() => setConfirming(false)}>{t('ed.diagnosticspanel.9203af')}</Button>
              </div>
            </div>
          )}
        </>
      )}

      {lastComparison && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8, fontSize: 12 }}>
          <div style={{ fontWeight: 600 }}>{t('ed.diagnosticspanel.550c9a')}</div>
          <div style={{ opacity: 0.85, marginTop: 4 }}>
            {t('ed.diagnosticspanel.718cc0')}{lastComparison.transactionStatus} {t('ed.diagnosticspanel.cc8115')} {lastComparison.resolved.length} {t('ed.diagnosticspanel.2b1416')} {lastComparison.remaining.length} {t('ed.diagnosticspanel.c2f17d')} {lastComparison.introduced.length}
          </div>
          {lastComparison.rejected.length > 0 && (
            <div style={{ opacity: 0.75 }}>{t('ed.diagnosticspanel.da560e')}{lastComparison.rejected.map((r) => `${r.issueId}(${r.code})`).join('、')}</div>
          )}
          <div style={{ opacity: 0.6 }}>{t('ed.diagnosticspanel.340ed3')} {records.length} {t('ed.diagnosticspanel.8f6706')}</div>
        </div>
      )}
    </div>
  );
}
