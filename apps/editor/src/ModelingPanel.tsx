// M36 3D Generation panel: parametric generator selection + parameter
// form, generation through the M4 task pipeline (quality gate enforced
// server-side before library import), quality report + LOD/collision
// inspection, and placement into the scene via M0.
//
// Honest scope shown in UI: procedural/parametric generation (verified);
// neural 3D providers are declared slots pending owner credentials.
import { useEffect, useState } from 'react';
import { Badge, Button, SectionTitle, TextInput, useToast } from '@aether/editor-ui';
import { apiClient, type GenerationTaskInfo, type ModelingGeneratorInfo, type ModelingLodInfo, type ModelingQualityInfo } from './api.js';
import { useEditor } from './store.js';

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中', running: '生成中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
};

export function ModelingPanel() {
  const sceneId = useEditor((s) => s.sceneId);
  const submit = useEditor((s) => s.submit);
  const selectedEntityId = useEditor((s) => s.selectedEntityId);
  const toast = useToast();
  const [generators, setGenerators] = useState<ModelingGeneratorInfo[]>([]);
  const [genId, setGenId] = useState('house');
  const [values, setValues] = useState<Record<string, string>>({});
  const [prompt, setPrompt] = useState('');
  const [tasks, setTasks] = useState<GenerationTaskInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [quality, setQuality] = useState<ModelingQualityInfo | null>(null);
  const [lod, setLod] = useState<ModelingLodInfo | null>(null);
  const [lastAsset, setLastAsset] = useState<{ assetId: string; contentHash: string; menu: string } | null>(null);

  const gen = generators.find((g) => g.id === genId);

  const refresh = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const [g, t] = await Promise.all([apiClient.modelingGenerators(sceneId), apiClient.generationTasks(sceneId)]);
      setGenerators(g.generators);
      setTasks(t.tasks.filter((x) => x.providerId === 'aether-procedural-3d'));
    } catch { /* retry next poll */ }
  };

  useEffect(() => {
    void refresh();
    const iv = setInterval(() => { void refresh(); }, 1500);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  // E2E hook (same pattern as other panels).
  useEffect(() => {
    (window as unknown as { __aetherModeling?: unknown }).__aetherModeling = {
      generators: generators.map((g) => g.id),
      tasks: tasks.map((t) => ({ taskId: t.taskId, status: t.status, modelId: t.modelId, outputs: t.outputs })),
      quality: quality ? { ok: quality.ok, verdict: quality.report?.verdict, issues: quality.report?.issues.length } : null,
      lod: lod ? { ok: lod.ok, faces: lod.faces, lod: lod.lod } : null,
      lastAsset,
      setGenerator: (id: string) => setGenId(id),
      setParam: (name: string, value: string) => setValues((v) => ({ ...v, [`${genId}:${name}`]: value })),
      generate: () => generate(),
    };
  }, [generators, tasks, quality, lod, lastAsset, genId]);

  const inspect = async (assetId: string): Promise<void> => {
    if (!sceneId) return;
    try {
      const [q, l] = await Promise.all([apiClient.modelingQuality(sceneId, assetId), apiClient.modelingLod(sceneId, assetId)]);
      setQuality(q);
      setLod(l);
    } catch { /* ignore */ }
  };

  const generate = async (): Promise<void> => {
    if (!sceneId || !gen) return;
    const params: Record<string, string | number | boolean> = {};
    for (const p of gen.params) {
      const raw = values[`${gen.id}:${p.name}`] ?? String(p.default);
      params[p.name] = p.kind === 'number' ? Number(raw) : p.kind === 'boolean' ? raw === 'true' : raw;
    }
    setBusy(true);
    try {
      const r = await apiClient.generationCreate(sceneId, {
        kind: 'model',
        providerId: 'aether-procedural-3d',
        modelId: gen.id,
        prompt: prompt || gen.displayName,
        params,
        idempotencyKey: `modeling-${gen.id}-${JSON.stringify(params)}`,
      });
      if (!r.ok) {
        toast.push(`生成任务创建失败：${r.error ?? r.errorCode ?? ''}`);
        return;
      }
      toast.push(r.duplicate ? '相同参数任务已存在（幂等）' : '3D 生成任务已提交');
      const taskId = r.task?.taskId;
      // Poll until terminal, then inspect outputs.
      for (let i = 0; i < 40 && taskId; i++) {
        await new Promise((res) => setTimeout(res, 500));
        const t = await apiClient.generationTasks(sceneId);
        const task = t.tasks.find((x) => x.taskId === taskId);
        if (!task) break;
        if (task.status === 'succeeded' && task.outputs.length > 0) {
          setLastAsset(task.outputs[0]!);
          await inspect(task.outputs[0]!.assetId);
          toast.push('生成完成，已通过质量门入库');
          break;
        }
        if (task.status === 'failed' || task.status === 'cancelled') {
          toast.push(`生成失败：${task.errorCode ?? ''} ${task.error ?? ''}`);
          break;
        }
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const place = async (): Promise<void> => {
    if (!lastAsset) return;
    if (!selectedEntityId) { toast.push('先在场景中选中一个实体再放置'); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId: lastAsset.assetId, contentHash: lastAsset.contentHash });
    toast.push(r ? '已放置到选中实体' : '放置失败');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>3D 生成（M36 参数化生成器）</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        本地参数化/程序化真实生成（确定性），产物经几何质量门（拓扑/法线/UV/自交）后才入库；神经 3D Provider 为待凭据槽位（PARTIALLY VERIFIED）。
      </div>
      <label style={{ fontSize: 12 }}>生成器</label>
      <select
        data-testid="modeling-generator"
        value={genId}
        onChange={(e) => setGenId(e.target.value)}
        style={{ background: 'var(--aether-input-bg)', color: 'inherit', border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6 }}
      >
        {generators.map((g) => (
          <option key={g.id} value={g.id}>{g.displayName}（{g.category}）</option>
        ))}
      </select>
      {gen && <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>{gen.description}</div>}
      {gen?.params.map((p) => (
        <div key={p.name} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <label style={{ fontSize: 12, minWidth: 150 }}>{p.label}</label>
          {p.kind === 'enum' ? (
            <select
              data-testid={`modeling-param-${p.name}`}
              value={values[`${gen.id}:${p.name}`] ?? String(p.default)}
              onChange={(e) => setValues((v) => ({ ...v, [`${gen.id}:${p.name}`]: e.target.value }))}
              style={{ background: 'var(--aether-input-bg)', color: 'inherit', border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6 }}
            >
              {(p.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <TextInput
              value={values[`${gen.id}:${p.name}`] ?? String(p.default)}
              onChange={(v) => setValues((prev) => ({ ...prev, [`${gen.id}:${p.name}`]: v }))}
              placeholder={p.min !== undefined ? `${p.min}–${p.max}` : ''}
            />
          )}
        </div>
      ))}
      <label style={{ fontSize: 12 }}>说明（溯源记录，不驱动几何）</label>
      <TextInput value={prompt} onChange={setPrompt} placeholder="例如：一栋带烟囱的房子" />
      <Button variant="primary" disabled={busy || !gen} onClick={() => void generate()}>
        {busy ? '生成中…' : '生成 3D 资产'}
      </Button>

      {quality?.report && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>质量报告</SectionTitle>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Badge>{quality.report.verdict === 'pass' ? '质量门通过' : '质量门未通过'}</Badge>
            <Badge>三角面 {quality.report.metrics.triangles}</Badge>
            <Badge>顶点 {quality.report.metrics.vertices}</Badge>
            <Badge>边界边 {quality.report.metrics.boundaryEdges}</Badge>
            <Badge>自交 {quality.report.metrics.selfIntersections}</Badge>
            <Badge>部件穿插 {quality.report.metrics.partIntersections ?? 0}</Badge>
            <Badge>UV 意外重叠 {((quality.report.metrics.uvOverlapAccidentalRatio ?? quality.report.metrics.uvOverlapRatio) * 100).toFixed(1)}%</Badge>
            <Badge>UV 有意重叠 {((quality.report.metrics.uvOverlapIntentionalRatio ?? 0) * 100).toFixed(1)}%</Badge>
            <Badge>算法 {quality.report.algorithmVersion ?? 'm36-quality-v1'}</Badge>
            <Badge>模式 {quality.report.thresholds?.mode ?? 'production'}</Badge>
          </div>
          {(quality.report.metrics.uvOverlapDetails ?? []).map((d) => (
            <div key={d.material} style={{ fontSize: 12 }}>
              UV[{d.material}/{d.mode}/{d.intent}] 总 {(d.totalRatio * 100).toFixed(1)}% · 意外 {(d.accidentalRatio * 100).toFixed(1)}% · 有意 {(d.intentionalRatio * 100).toFixed(1)}%
              {d.affectedBounds ? ` · 区域 U${d.affectedBounds.minU.toFixed(2)}–${d.affectedBounds.maxU.toFixed(2)} V${d.affectedBounds.minV.toFixed(2)}–${d.affectedBounds.maxV.toFixed(2)}` : ''}
              <div style={{ color: 'var(--aether-text-muted)' }}>{d.method}</div>
            </div>
          ))}
          {(quality.report.waivers ?? []).map((w) => (
            <div key={w.id} style={{ fontSize: 12 }}>
              豁免 {w.id} [{w.issueType}]：{w.reason}{(quality.report?.effectiveWaivers ?? []).includes(w.id) ? '（生效）' : '（未生效）'}
            </div>
          ))}
          {quality.report.issues.map((i) => (
            <div key={i.id} style={{ fontSize: 12, color: i.severity === 'error' ? 'var(--aether-danger, #e5534b)' : i.severity === 'warning' ? 'var(--aether-warning, #d29922)' : 'var(--aether-text-muted)' }}>
              [{i.severity}{i.waived ? '/waived' : ''}] {i.type}: {i.message}
            </div>
          ))}
        </div>
      )}
      {lod?.ok && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>LOD / 碰撞 / 预算</SectionTitle>
          <div style={{ fontSize: 12 }}>
            LOD0 {lod.faces} 面；{(lod.lod ?? []).map((l, i) => `LOD${i + 1} ${l.faces} 面（误差 ≤${l.maxError.toFixed(3)}m）`).join('；')}
          </div>
          <div style={{ fontSize: 12 }}>
            碰撞：凸包点 {lod.collision?.hullPoints}；简化网格 {lod.collision?.trimeshFaces} 面
          </div>
          <div style={{ fontSize: 12 }}>
            预算：DrawCall {lod.budget?.drawCalls}；纹理内存 {((lod.budget?.textureMemoryBytes ?? 0) / 1048576).toFixed(1)}MB；{lod.budget?.ok ? '预算内' : `超预算：${lod.budget?.violations.join('; ')}`}
          </div>
        </div>
      )}
      {lastAsset && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Badge>资产 {lastAsset.assetId.slice(0, 8)}…</Badge>
          <Badge>{lastAsset.menu === 'commercial' ? '可商用' : lastAsset.menu === 'noncommercial' ? '不可商用' : '待核验（隔离区）'}</Badge>
          <Button onClick={() => void place()}>放置到选中实体</Button>
          <Button onClick={() => void inspect(lastAsset.assetId)}>复检质量/LOD</Button>
        </div>
      )}

      <SectionTitle>生成任务</SectionTitle>
      {tasks.slice(0, 8).map((t) => (
        <div key={t.taskId} style={{ fontSize: 12, borderBottom: '1px solid var(--aether-border)', paddingBottom: 4 }}>
          <Badge>{STATUS_LABEL[t.status] ?? t.status}</Badge> {t.modelId}
          {t.outputs.map((o) => (
            <span key={o.assetId}> · <button onClick={() => { setLastAsset(o); void inspect(o.assetId); }} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}>资产 {o.assetId.slice(0, 8)}…</button></span>
          ))}
          {t.error && <span style={{ color: 'var(--aether-danger, #e5534b)' }}> {t.errorCode}: {t.error}</span>}
        </div>
      ))}
    </div>
  );
}
