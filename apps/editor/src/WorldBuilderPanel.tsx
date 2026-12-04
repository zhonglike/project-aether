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
import { Badge, Button, SectionTitle, TextInput, useToast } from '@aether/editor-ui';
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
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const [requirement, setRequirement] = useState('做一个有村庄、河流和桥的世界，东边有森林，收集3个水晶的任务，用拉杆打开大门');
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
    toast.push(`已随机种子：${s}（生成前可修改）`);
  };

  const makeVariant = async (withRandomSeed: boolean): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (!bp) { toast.push('先载入或规划一个 Blueprint，再生成变体'); return; }
    setBusy(true);
    try {
      const r = await apiClient.worldVariant(sceneId, { blueprint: bp, ...(withRandomSeed ? {} : { seed: Number(seed) || 7 }) });
      if (!r.blueprint) { toast.push(`变体构建失败：${r.error ?? r.errorCode ?? ''}`); setIssues(r.issues ?? []); return; }
      setSeed(String(r.seed ?? seed));
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setIssues(r.issues ?? []);
      setTrace([{ rule: 'variant', detail: `seed ${r.seed} via ${r.source ?? ''}` }]);
      toast.push(r.ok ? `变体预览就绪（种子 ${r.seed}）：确认后点「生成世界」提交，单次撤销可恢复` : `变体有校验问题（种子 ${r.seed}），未提交`);
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const loadPreset = async (templateId: string): Promise<void> => {
    if (!sceneId) return;
    setBusy(true);
    try {
      const r = await apiClient.worldPreset(sceneId, { templateId, seed: Number(seed) || 7, mode });
      if (!r.blueprint) { toast.push(`预设构建失败：${r.error ?? r.errorCode ?? ''}`); setIssues(r.issues ?? []); return; }
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setIssues(r.issues ?? []);
      setTrace([{ rule: 'preset', detail: templateId }]);
      toast.push(r.ok ? `已载入预设 ${templateId}（校验通过，可生成）` : `预设 ${templateId} 有校验问题`);
    } catch (e) { toast.push(String(e)); } finally { setBusy(false); }
  };

  const parseBlueprintText = (): unknown | null => {
    try { return JSON.parse(blueprintText) as unknown; }
    catch { toast.push('Blueprint JSON 解析失败'); return null; }
  };

  const plan = async (): Promise<void> => {
    if (!sceneId) return;
    setBusy(true);
    try {
      const r = await apiClient.worldPlan(sceneId, { text: requirement, seed: Number(seed) || 7, mode });
      if (!r.ok || !r.blueprint) { toast.push(`规划失败：${r.error ?? r.errorCode ?? ''}`); setIssues(r.issues ?? []); return; }
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setTrace(r.trace ?? []);
      setIssues([]);
      toast.push('已生成 Blueprint（规则规划器，确定性）');
    } catch (e) { toast.push(`规划失败：${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  const loadDemo = async (): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldDemo(sceneId);
    setBlueprintText(JSON.stringify(r.blueprint, null, 2));
    setTrace([{ rule: 'demo', detail: '内置演示世界 Blueprint' }]);
    setIssues([]);
  };

  const validate = async (): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (bp === null) return;
    const r = await apiClient.worldValidate(sceneId, bp);
    setIssues(r.issues);
    toast.push(r.ok ? '校验通过' : '校验发现错误（见下方）');
  };

  const saveVersion = async (): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (bp === null) return;
    const r = await apiClient.worldBlueprintSave(sceneId, bp);
    if (r.ok && r.saved) {
      toast.push(`已保存 ${r.saved.blueprintId} v${r.saved.version}`);
      await refreshVersions();
    } else toast.push(`保存失败：${r.error ?? ''}`);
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
      toast.push(`已回退为新版本 v${r.saved.version}`);
      await refreshVersions();
    } else toast.push(`回退失败：${r.error ?? ''}`);
  };

  const generate = async (): Promise<void> => {
    if (!sceneId) return;
    const bp = parseBlueprintText();
    if (bp === null) return;
    setBusy(true);
    try {
      const r = await apiClient.worldGenerate(sceneId, { blueprint: bp });
      if (!r.ok || !r.report) {
        toast.push(`生成失败：${r.error ?? r.errorCode ?? ''}`);
        setIssues(r.issues ?? []);
        return;
      }
      setGenReport(r.report);
      toast.push(`世界已生成：${r.report.entityCount} 个实体（单事务，可整世界撤销）`);
      await runQuality();
    } catch (e) { toast.push(`生成失败：${(e as Error).message}`); }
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
      ? `已授权修复 ${r.fixedCount} 项：问题 ${r.before.issueCount} -> ${r.after.issueCount}`
      : `未授权：零命令执行，场景哈希不变（问题 ${r.after.issueCount} 项）`);
    await runQuality();
  };

  const agentSubmit = async (): Promise<void> => {
    if (!sceneId) return;
    const r = await apiClient.worldAgentRequirement(sceneId, { text: requirement, seed: Number(seed) || 7, mode });
    if (r.ok && r.manifest) {
      setAgentReqId(r.manifest.requirementId);
      toast.push(`已提交给 Agent 通道：${r.manifest.requirementId}`);
    } else toast.push(`提交失败：${r.error ?? ''}`);
  };

  const agentCollect = async (): Promise<void> => {
    if (!sceneId || !agentReqId) return;
    const r = await apiClient.worldAgentCollect(sceneId, agentReqId);
    if (r.ok && r.blueprint) {
      setBlueprintText(JSON.stringify(r.blueprint, null, 2));
      setTrace(r.trace ?? []);
      toast.push('已收取 Agent 提交的 Blueprint（已过校验门）');
    } else toast.push(`收取失败：${r.error ?? r.errorCode ?? ''}`);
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
      <SectionTitle>AI 世界构建（M5）</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        需求 → World Blueprint（结构化数据）→ 校验 → 确定性生成（单个 M0 事务，可整世界撤销）→ M13 质量诊断 → 授权修复。
        内置规划器为确定性规则规划器（非 LLM）；LLM 规划待所有者凭据（PARTIALLY VERIFIED）；Agent 通道可由连接的 AI Agent 提交 Blueprint，走同一校验门。
        资产全部经 M16 许可判定与 M36 质量门，商用模式自动排除许可不明资产并报告。
      </div>

      <div data-testid="preset-gallery">
        <SectionTitle>预设画廊（F6）</SectionTitle>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {presets.map((p) => (
            <div key={p.id} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8, width: 180 }}>
              <div><strong>{p.nameZh}</strong> <span style={{ fontSize: 11, opacity: 0.75 }}>{p.name}</span></div>
              <div style={{ fontSize: 12, opacity: 0.85, margin: '4px 0' }}>{p.description}</div>
              <div style={{ fontSize: 11, opacity: 0.7 }}>地形 {p.terrainPreset} · {p.defaultSize}m</div>
              <Button disabled={busy} onClick={() => void loadPreset(p.id)}>载入预设</Button>
            </div>
          ))}
          {presets.length === 0 && <div style={{ fontSize: 12, opacity: 0.7 }}>预设加载中…</div>}
        </div>
      </div>

      <label style={{ fontSize: 12 }}>世界需求（自然语言）</label>
      <textarea
        data-testid="world-requirement"
        value={requirement}
        onChange={(e) => setRequirement(e.target.value)}
        rows={3}
        style={{ ...inputStyle, resize: 'vertical' }}
      />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <label style={{ fontSize: 12 }}>种子</label>
        <TextInput value={seed} onChange={setSeed} placeholder="7" />
        <Button disabled={busy} onClick={randomizeSeed}>随机种子</Button>
        <Button disabled={busy} onClick={() => void makeVariant(true)}>随机变体预览</Button>
        <Button disabled={busy} onClick={() => void makeVariant(false)}>按种子生成变体</Button>
        <label style={{ fontSize: 12 }}>许可模式</label>
        <select data-testid="world-mode" value={mode} onChange={(e) => setMode(e.target.value as 'commercial' | 'noncommercial')} style={inputStyle}>
          <option value="noncommercial">非商用</option>
          <option value="commercial">商用（排除许可不明资产）</option>
        </select>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="primary" disabled={busy} onClick={() => void plan()}>规划 Blueprint</Button>
        <Button disabled={busy} onClick={() => void loadDemo()}>载入演示世界</Button>
        <Button disabled={busy} onClick={() => void agentSubmit()}>提交给 Agent 通道</Button>
        <Button disabled={busy || !agentReqId} onClick={() => void agentCollect()}>收取 Agent 结果</Button>
      </div>
      {agentReqId && <div style={{ fontSize: 12 }}>Agent 需求 ID：{agentReqId}</div>}
      {trace.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>
          规划轨迹：{trace.map((t) => `${t.rule}(${t.detail})`).join(' · ')}
        </div>
      )}

      <label style={{ fontSize: 12 }}>World Blueprint（可编辑数据，执行前必须过校验）</label>
      <textarea
        data-testid="world-blueprint"
        value={blueprintText}
        onChange={(e) => setBlueprintText(e.target.value)}
        rows={14}
        spellCheck={false}
        style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 11, resize: 'vertical' }}
      />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button disabled={busy} onClick={() => void validate()}>校验</Button>
        <Button disabled={busy} onClick={() => void saveVersion()}>保存为新版本</Button>
        <Button variant="primary" disabled={busy} onClick={() => void generate()}>{busy ? '生成中…' : '生成世界'}</Button>
      </div>
      {issues.map((i, idx) => (
        <div key={idx} style={{ fontSize: 12, color: i.severity === 'error' ? 'var(--aether-danger, #e5534b)' : 'var(--aether-warning, #d29922)' }}>
          [{i.severity}] {i.code}: {i.message}
        </div>
      ))}

      {versions.length > 0 && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>Blueprint 版本</SectionTitle>
          {versions.map((v) => (
            <div key={`${v.blueprintId}-v${v.version}`} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
              <span>{v.blueprintId} v{v.version} · {v.name} · {v.contentHash.slice(0, 8)}</span>
              <Button onClick={() => void loadVersion(v)}>载入</Button>
              <Button onClick={() => void rollback(v)}>回退到此版</Button>
            </div>
          ))}
        </div>
      )}

      {genReport && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>生成报告</SectionTitle>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Badge>实体 {genReport.entityCount}</Badge>
            <Badge>命令 {genReport.commandCount}</Badge>
            <Badge>建筑 {genReport.counts.buildings}</Badge>
            <Badge>植被 {genReport.counts.vegetation}</Badge>
            <Badge>岩石 {genReport.counts.rocks}</Badge>
            <Badge>道路 {genReport.counts.roads}</Badge>
            <Badge>桥 {genReport.counts.bridges}</Badge>
            <Badge>兴趣点 {genReport.counts.pois}</Badge>
          </div>
          <div style={{ fontSize: 12 }}>Blueprint 哈希 {genReport.blueprintHash.slice(0, 16)} · 场景哈希 {genReport.sceneHash.slice(0, 16)} · 修订 {genReport.revision}</div>
          <div style={{ fontSize: 12 }}>生成资产 {genReport.assetReport.generated.length} · 资产库资产 {genReport.assetReport.libraryUsed.length}</div>
          {genReport.assetReport.excluded.map((e) => (
            <div key={e.assetId} style={{ fontSize: 12, color: 'var(--aether-warning, #d29922)' }}>
              已排除资产 {e.name}（{e.menu}）：{e.reason}
            </div>
          ))}
          {genReport.assetReport.fallbacks.map((f, i) => (
            <div key={i} style={{ fontSize: 12 }}>回退：{f}</div>
          ))}
          {genReport.warnings.map((w, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{w}</div>
          ))}
        </div>
      )}

      <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
        <SectionTitle>世界质量（M13 诊断）</SectionTitle>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button onClick={() => void runQuality()}>运行诊断</Button>
          <Button onClick={() => void repair(false)}>未授权修复（应无操作）</Button>
          <Button variant="primary" onClick={() => void repair(true)}>授权修复</Button>
        </div>
        {repairNote && <div style={{ fontSize: 12 }}>{repairNote}</div>}
        {quality && (
          <>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Badge>问题 {quality.issueCount}</Badge>
              <Badge>可自动修复 {quality.fixableCount}</Badge>
              <Badge>报告哈希 {quality.reportHash.slice(0, 12)}</Badge>
              <Badge>阈值 floatGap {quality.config['floatGap']}</Badge>
            </div>
            {quality.issues.map((i) => (
              <div key={i.issueId} style={{ fontSize: 12, color: i.severity === 'error' ? 'var(--aether-danger, #e5534b)' : 'var(--aether-warning, #d29922)' }}>
                [{i.type}] {i.objectId}: {i.evidence}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
