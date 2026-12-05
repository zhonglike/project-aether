// M5 AI World Building panel: requirement -> World Blueprint -> validated
// deterministic generation (one M0 transaction) -> M13 quality report ->
// authorized repair. Planning and execution stay separated in the UI too:
// the blueprint is inspectable/editable data before anything is generated.
//
// Honest scope shown in UI: the built-in planner is a deterministic rule
// planner (not an LLM); the LLM planner needs owner credentials
// (PARTIALLY VERIFIED); the agent channel lets the connected AI agent
// submit blueprints through the same validation gate.
import { useEffect, useState } from 'react';
import {
  Badge, Button, SectionTitle, TextInput, useToast, t, useI18n, StatusBadge } from '@aether/editor-ui';
import {
  apiClient, type WorldBlueprintInfo, type WorldBlueprintIssue,
  type WorldGenerationReport, type WorldPresetInfo, type WorldQualityResult,
} from './api.js';
import { useEditor } from './store.js';

const inputStyle = {
  background: 'var(--aether-input-bg)', color: 'inherit',
  border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6,
} as const;

export function WorldBuilderPanel() {
  useI18n(); // M35: re-render on locale change
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const [requirement, setRequirement] = useState(t('ed.worldbuilderpanel.0a5b45'));
  const [seed, setSeed] = useState('7');
  const [mode, setMode] = useState<'commercial' | 'noncommercial'>('noncommercial');
  const [blueprintText, setBlueprintText] = useState('');
  const [trace, setTrace] = useState<{ rule: string; detail: string }[]>([]);
  const [issues, setIssues] = useState<WorldBlueprintIssue[]>([]);
  const [versions, setVersions] = useState<WorldBlueprintInfo[]>([]);
  const [genReport, setGenReport] = useState<WorldGenerationReport | null>(null);
  const [quality, setQuality] = useState<WorldQualityResult['report'] | null>(null);
  const [repairNote, setRepairNote] = useState('');
  const [agentReqId, setAgentReqId] = useState('');
  const [busy, setBusy] = useState(false);
  const [presets, setPresets] = useState<WorldPresetInfo[]>([]);

  const refreshVersions = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const r = await apiClient.worldBlueprints(sceneId);
      setVersions(r.blueprints);
    } catch { /* retry later */ }
  };

  useEffect(() => { void refreshVersions(); }, [sceneId]);

  useEffect(() => {
    if (!sceneId) return;
    void apiClient.worldPresets(sceneId).then((r) => setPresets(r.templates)).catch(() => { /* gallery optional */ });
  }, [sceneId]);

  const randomizeSeed = (): void => {
    const s = 1 + Math.floor(Math.random() * 0x7ffffffe);
    setSeed(String(s));
    toast.push(t('ed.worldbuilderpanel.b407a3', { a0: s }));
  };

  const makeVariant = async (withRandomSeed: boolean): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (!bp) { toast.push(t('ed.worldbuilderpanel.9b3d51')); return; }
    setBusy(true);
    try {
      const r = await apiClient.worldVariant(sceneId, { blueprint: bp, ...(withRandomSeed ? {} : { seed: Number(seed) || 7 }) });
      if (!r.blueprint) { toast.push(t('ed.worldbuilderpanel.32214c', { a0: r.error ?? r.errorCode ?? '' })); setIssues(r.issues ?? []); return; }
      setSeed(String(r.seed ?? seed));
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setIssues(r.issues ?? []);
      setTrace([{ rule: 'variant', detail: `seed ${r.seed} via ${r.source ?? ''}` }]);
      toast.push(r.ok ? t('ed.worldbuilderpanel.88d314', { a0: r.seed }) : t('ed.worldbuilderpanel.cabb89', { a0: r.seed }));
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const loadPreset = async (templateId: string): Promise<void> => {
    if (!sceneId) return;
    setBusy(true);
    try {
      const r = await apiClient.worldPreset(sceneId, { templateId, seed: Number(seed) || 7, mode });
      if (!r.blueprint) { toast.push(t('ed.worldbuilderpanel.996150', { a0: r.error ?? r.errorCode ?? '' })); setIssues(r.issues ?? []); return; }
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setIssues(r.issues ?? []);
      setTrace([{ rule: 'preset', detail: templateId }]);
      toast.push(r.ok ? t('ed.worldbuilderpanel.e4b163', { a0: templateId }) : t('ed.worldbuilderpanel.4c4990', { a0: templateId }));
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const parseBlueprintText = (): unknown | null => {
    try { return JSON.parse(blueprintText) as unknown; }
    catch { toast.push(t('ed.worldbuilderpanel.1f531a')); return null; }
  };

  const plan = async (): Promise<void> => {
    if (!sceneId) return;
    setBusy(true);
    try {
      const r = await apiClient.worldPlan(sceneId, { text: requirement, seed: Number(seed) || 7, mode });
      if (!r.ok || !r.blueprint) { toast.push(t('ed.worldbuilderpanel.af0182', { a0: r.error ?? r.errorCode ?? '' })); setIssues(r.issues ?? []); return; }
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setTrace(r.trace ?? []);
      setIssues([]);
      toast.push(t('ed.worldbuilderpanel.ae9acc'));
    } catch (e) { toast.push(t('ed.worldbuilderpanel.af0182', { a0: (e as Error).message })); }
    finally { setBusy(false); }
  };

  const loadDemo = async (): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldDemo(sceneId);
    setBlueprintText(JSON.stringify(r.blueprint, null, 2));
    setTrace([{ rule: 'demo', detail: t('ed.worldbuilderpanel.1742bd') }]);
    setIssues([]);
  };

  const validate = async (): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (bp === null) return;
    const r = await apiClient.worldValidate(sceneId, bp);
    setIssues(r.issues);
    toast.push(r.ok ? t('ed.worldbuilderpanel.7035f8') : t('ed.worldbuilderpanel.dc57d6'));
  };

  const saveVersion = async (): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (bp === null) return;
    const r = await apiClient.worldBlueprintSave(sceneId, bp);
    if (r.ok && r.saved) {
      toast.push(t('ed.worldbuilderpanel.f1b7e8', { a0: r.saved.blueprintId, a1: r.saved.version }));
      await refreshVersions();
    } else toast.push(t('ed.worldbuilderpanel.400acf', { a0: r.error ?? '' }));
  };

  const loadVersion = async (info: WorldBlueprintInfo): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldBlueprintGet(sceneId, info.blueprintId, info.version);
    if (r.ok && r.blueprint) setBlueprintText(JSON.stringify(r.blueprint, null, 2));
  };

  const rollback = async (info: WorldBlueprintInfo): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldBlueprintRollback(sceneId, info.blueprintId, info.version);
    if (r.ok && r.saved) {
      toast.push(t('ed.worldbuilderpanel.d888e4', { a0: r.saved.version }));
      await refreshVersions();
    } else toast.push(t('ed.worldbuilderpanel.dbe6e0', { a0: r.error ?? '' }));
  };

  const generate = async (): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (bp === null) return;
    setBusy(true);
    try {
      const r = await apiClient.worldGenerate(sceneId, { blueprint: bp });
      if (!r.ok || !r.report) {
        toast.push(t('ed.worldbuilderpanel.03d5cd', { a0: r.error ?? r.errorCode ?? '' }));
        setIssues(r.issues ?? []);
        return;
      }
      setGenReport(r.report);
      toast.push(t('ed.worldbuilderpanel.f3f40a', { a0: r.report.entityCount }));
      await runQuality();
    } catch (e) { toast.push(t('ed.worldbuilderpanel.03d5cd', { a0: (e as Error).message })); }
    finally { setBusy(false); }
  };

  const runQuality = async (): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldQuality(sceneId);
    setQuality(r.report);
  };

  const repair = async (authorized: boolean): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldRepair(sceneId, authorized);
    setRepairNote(authorized
      ? t('ed.worldbuilderpanel.db4b5c', { a0: r.fixedCount, a1: r.before.issueCount, a2: r.after.issueCount })
      : t('ed.worldbuilderpanel.95b2b2', { a0: r.after.issueCount }));
    await runQuality();
  };

  const agentSubmit = async (): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldAgentRequirement(sceneId, { text: requirement, seed: Number(seed) || 7, mode });
    if (r.ok && r.manifest) {
      setAgentReqId(r.manifest.requirementId);
      toast.push(t('ed.worldbuilderpanel.ebc85d', { a0: r.manifest.requirementId }));
    } else toast.push(t('ed.worldbuilderpanel.9ab6f3', { a0: r.error ?? '' }));
  };

  const agentCollect = async (): Promise<void> => {
    if (!sceneId || !agentReqId) return;
    const r = await apiClient.worldAgentCollect(sceneId, agentReqId);
    if (r.ok && r.blueprint) {
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setTrace(r.trace ?? []);
      toast.push(t('ed.worldbuilderpanel.af8618'));
    } else toast.push(t('ed.worldbuilderpanel.182032', { a0: r.error ?? r.errorCode ?? '' }));
  };

  // E2E hook (same pattern as other panels).
  useEffect(() => {
    (window as unknown as { __aetherWorldBuilder?: unknown }).__aetherWorldBuilder = {
      hasBlueprint: blueprintText.length > 0,
      genReport: genReport ? {
        blueprintHash: genReport.blueprintHash, entityCount: genReport.entityCount,
        revision: genReport.revision, counts: genReport.counts,
        excluded: genReport.assetReport.excluded.length,
      } : null,
      quality: quality ? { issueCount: quality.issueCount, fixableCount: quality.fixableCount, reportHash: quality.reportHash } : null,
      versions: versions.map((v) => ({ blueprintId: v.blueprintId, version: v.version })),
      issues,
      plan: () => plan(),
      loadDemo: () => loadDemo(),
      loadPreset: (id: string) => loadPreset(id),
      makeVariant: (random: boolean) => makeVariant(random),
      seedValue: seed,
      presets: presets.map((p) => p.id),
      generate: () => generate(),
      runQuality: () => runQuality(),
      repair: (authorized: boolean) => repair(authorized),
      setRequirement: (t: string) => setRequirement(t),
      agentSubmit: () => agentSubmit(),
      agentCollect: () => agentCollect(),
    };
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>{t('ed.worldbuilderpanel.625cf8')}</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        {t('ed.worldbuilderpanel.e318a4')}
        {t('ed.worldbuilderpanel.aec880')}
        {t('ed.worldbuilderpanel.851274')}
      </div>

      <div data-testid="preset-gallery">
        <SectionTitle>{t('ed.worldbuilderpanel.74b323')}</SectionTitle>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {presets.map((p) => (
            <div key={p.id} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8, width: 180 }}>
              <div><strong>{p.nameZh}</strong> <span style={{ fontSize: 11, opacity: 0.75 }}>{p.name}</span></div>
              <div style={{ fontSize: 12, opacity: 0.85, margin: '4px 0' }}>{p.description}</div>
              <div style={{ fontSize: 11, opacity: 0.7 }}>{t('ed.worldbuilderpanel.2f5646')} {p.terrainPreset} · {p.defaultSize}m</div>
              <Button disabled={busy} onClick={() => void loadPreset(p.id)}>{t('ed.worldbuilderpanel.b4267b')}</Button>
            </div>
          ))}
          {presets.length === 0 && <div style={{ fontSize: 12, opacity: 0.7 }}>{t('ed.worldbuilderpanel.913ca3')}</div>}
        </div>
      </div>

      <label style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.07599a')}</label>
      <textarea
        data-testid="world-requirement"
        value={requirement}
        onChange={(e) => setRequirement(e.target.value)}
        rows={3}
        style={{ ...inputStyle, resize: 'vertical' }}
      />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <label style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.49e809')}</label>
        <TextInput value={seed} onChange={setSeed} placeholder="7" />
        <Button disabled={busy} onClick={randomizeSeed}>{t('ed.worldbuilderpanel.ed7392')}</Button>
        <Button disabled={busy} onClick={() => void makeVariant(true)}>{t('ed.worldbuilderpanel.f1dce1')}</Button>
        <Button disabled={busy} onClick={() => void makeVariant(false)}>{t('ed.worldbuilderpanel.1f693b')}</Button>
        <label style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.3746a6')}</label>
        <select data-testid="world-mode" value={mode} onChange={(e) => setMode(e.target.value as 'commercial' | 'noncommercial')} style={inputStyle}>
          <option value="noncommercial">{t('ed.worldbuilderpanel.8daeb1')}</option>
          <option value="commercial">{t('ed.worldbuilderpanel.912a4b')}</option>
        </select>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="primary" disabled={busy} onClick={() => void plan()}>{t('ed.worldbuilderpanel.10c279')}</Button>
        <Button disabled={busy} onClick={() => void loadDemo()}>{t('ed.worldbuilderpanel.df981b')}</Button>
        <Button disabled={busy} onClick={() => void agentSubmit()}>{t('ed.worldbuilderpanel.6ee85d')}</Button>
        <Button disabled={busy || !agentReqId} onClick={() => void agentCollect()}>{t('ed.worldbuilderpanel.8ea5f9')}</Button>
      </div>
      {agentReqId && <div style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.a220a7')}{agentReqId}</div>}
      {trace.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>
          {t('ed.worldbuilderpanel.b377b2')}{trace.map((t) => `${t.rule}(${t.detail})`).join(' · ')}
        </div>
      )}

      <label style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.0012f2')}</label>
      <textarea
        data-testid="world-blueprint"
        value={blueprintText}
        onChange={(e) => setBlueprintText(e.target.value)}
        rows={14}
        spellCheck={false}
        style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 11, resize: 'vertical' }}
      />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button disabled={busy} onClick={() => void validate()}>{t('ed.worldbuilderpanel.20feec')}</Button>
        <Button disabled={busy} onClick={() => void saveVersion()}>{t('ed.worldbuilderpanel.192990')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => void generate()}>{busy ? t('ed.worldbuilderpanel.3a98de') : t('ed.worldbuilderpanel.72f67f')}</Button>
      </div>
      {issues.map((i, idx) => (
        <div key={idx} style={{ fontSize: 12, color: i.severity === 'error' ? 'var(--aether-danger, #e5534b)' : 'var(--aether-warning, #d29922)' }}>
          [{i.severity}] {i.code}: {i.message}
        </div>
      ))}

      {versions.length > 0 && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>{t('ed.worldbuilderpanel.38bdfd')}</SectionTitle>
          {versions.map((v) => (
            <div key={`${v.blueprintId}-v${v.version}`} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
              <span>{v.blueprintId} v{v.version} · {v.name} · {v.contentHash.slice(0, 8)}</span>
              <Button onClick={() => void loadVersion(v)}>{t('ed.worldbuilderpanel.da4738')}</Button>
              <Button onClick={() => void rollback(v)}>{t('ed.worldbuilderpanel.a5c42f')}</Button>
            </div>
          ))}
        </div>
      )}

      {genReport && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>{t('ed.worldbuilderpanel.9f76ff')}</SectionTitle>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Badge>{t('ed.worldbuilderpanel.b296a7')} {genReport.entityCount}</Badge>
            <Badge>{t('ed.worldbuilderpanel.b114b9')} {genReport.commandCount}</Badge>
            <Badge>{t('ed.worldbuilderpanel.50f624')} {genReport.counts.buildings}</Badge>
            <Badge>{t('ed.worldbuilderpanel.e49392')} {genReport.counts.vegetation}</Badge>
            <Badge>{t('ed.worldbuilderpanel.30dbe6')} {genReport.counts.rocks}</Badge>
            <Badge>{t('ed.worldbuilderpanel.35cacc')} {genReport.counts.roads}</Badge>
            <Badge>{t('ed.worldbuilderpanel.579c8d')} {genReport.counts.bridges}</Badge>
            <Badge>{t('ed.worldbuilderpanel.dc21ff')} {genReport.counts.pois}</Badge>
          </div>
          <div style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.d044a7')} {genReport.blueprintHash.slice(0, 16)} {t('ed.worldbuilderpanel.406614')} {genReport.sceneHash.slice(0, 16)} {t('ed.worldbuilderpanel.dc8070')} {genReport.revision}</div>
          <div style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.485b7b')} {genReport.assetReport.generated.length} {t('ed.worldbuilderpanel.c6536c')} {genReport.assetReport.libraryUsed.length}</div>
          {genReport.assetReport.excluded.map((e) => (
            <div key={e.assetId} style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
              <StatusBadge status="quarantined">{e.menu}</StatusBadge>
              <span>{t('ed.worldbuilderpanel.ec1b78')} {e.name}：{e.reason}</span>
            </div>
          ))}
          {genReport.assetReport.fallbacks.map((f, i) => (
            <div key={i} style={{ fontSize: 12 }}>{t('ed.worldbuilderpanel.b80458')}{f}</div>
          ))}
          {genReport.warnings.map((w, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{w}</div>
          ))}
        </div>
      )}

      <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
        <SectionTitle>{t('ed.worldbuilderpanel.a0faf7')}</SectionTitle>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button onClick={() => void runQuality()}>{t('ed.worldbuilderpanel.5d9592')}</Button>
          <Button onClick={() => void repair(false)}>{t('ed.worldbuilderpanel.f9d1f7')}</Button>
          <Button variant="primary" onClick={() => void repair(true)}>{t('ed.worldbuilderpanel.85b643')}</Button>
        </div>
        {repairNote && <div style={{ fontSize: 12 }}>{repairNote}</div>}
        {quality && (
          <>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Badge>{t('ed.worldbuilderpanel.2fb49e')} {quality.issueCount}</Badge>
              <Badge>{t('ed.worldbuilderpanel.056e94')} {quality.fixableCount}</Badge>
              <Badge>{t('ed.worldbuilderpanel.1f5529')} {quality.reportHash.slice(0, 12)}</Badge>
              <Badge>{t('ed.worldbuilderpanel.f07084')} {quality.config['floatGap']}</Badge>
            </div>
            {quality.issues.map((i) => (
              <div key={i.issueId} style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
                <StatusBadge status={i.severity === 'error' ? 'error' : 'warning'}>{i.severity}</StatusBadge>
                <span>[{i.type}] {i.objectId}: {i.evidence}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
