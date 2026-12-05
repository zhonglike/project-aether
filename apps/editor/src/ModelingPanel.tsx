// M36 3D Generation panel: parametric generator selection + parameter
// form, generation through the M4 task pipeline (quality gate enforced
// server-side before library import), quality report + LOD/collision
// inspection, and placement into the scene via M0.
//
// Honest scope shown in UI: procedural/parametric generation (verified);
// neural 3D providers are declared slots pending owner credentials.
import { useEffect, useState } from 'react';
import {
  Badge, Button, SectionTitle, TextInput, useToast, t as tr, useI18n, StatusBadge } from '@aether/editor-ui';
import { apiClient, type GenerationTaskInfo, type ModelingGeneratorInfo, type ModelingLodInfo, type ModelingQualityInfo } from './api.js';
import { useEditor } from './store.js';

const STATUS_LABEL: Record<string, string> = {
  queued: tr('ed.modelingpanel.4dcbbc'), running: tr('ed.modelingpanel.57c08c'), succeeded: tr('ed.modelingpanel.e99b48'), failed: tr('ed.modelingpanel.3e3c80'), cancelled: tr('ed.modelingpanel.a5ffdc'),
};

export function ModelingPanel() {
  useI18n(); // M35: re-render on locale change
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
        toast.push(tr('ed.modelingpanel.66e4ca', { a0: r.error ?? r.errorCode ?? '' }));
        return;
      }
      toast.push(r.duplicate ? tr('ed.modelingpanel.3d2425') : tr('ed.modelingpanel.794baa'));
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
          toast.push(tr('ed.modelingpanel.674174'));
          break;
        }
        if (task.status === 'failed' || task.status === 'cancelled') {
          toast.push(tr('ed.modelingpanel.55142e', { a0: task.errorCode ?? '', a1: task.error ?? '' }));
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
    if (!selectedEntityId) { toast.push(tr('ed.modelingpanel.c52674')); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId: lastAsset.assetId, contentHash: lastAsset.contentHash });
    toast.push(r ? tr('ed.modelingpanel.f32735') : tr('ed.modelingpanel.442ff4'));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>{tr('ed.modelingpanel.e3631f')}</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        {tr('ed.modelingpanel.95c9d8')}
      </div>
      <label style={{ fontSize: 12 }}>{tr('ed.modelingpanel.c2b024')}</label>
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
      <label style={{ fontSize: 12 }}>{tr('ed.modelingpanel.ca2122')}</label>
      <TextInput value={prompt} onChange={setPrompt} placeholder={tr('ed.modelingpanel.bcadcb')} />
      <Button variant="primary" disabled={busy || !gen} onClick={() => void generate()}>
        {busy ? tr('ed.modelingpanel.3a98de') : tr('ed.modelingpanel.a85d52')}
      </Button>

      {quality?.report && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>{tr('ed.modelingpanel.9ac234')}</SectionTitle>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <StatusBadge status={quality.report.verdict === 'pass' ? 'ok' : 'error'}>{quality.report.verdict === 'pass' ? tr('ed.modelingpanel.257c98') : tr('ed.modelingpanel.4efa81')}</StatusBadge>
            <Badge>{tr('ed.modelingpanel.579b4f')} {quality.report.metrics.triangles}</Badge>
            <Badge>{tr('ed.modelingpanel.56e218')} {quality.report.metrics.vertices}</Badge>
            <Badge>{tr('ed.modelingpanel.bd01fc')} {quality.report.metrics.boundaryEdges}</Badge>
            <Badge>{tr('ed.modelingpanel.ff7fae')} {quality.report.metrics.selfIntersections}</Badge>
            <Badge>{tr('ed.modelingpanel.7f491b')} {quality.report.metrics.partIntersections ?? 0}</Badge>
            <Badge>{tr('ed.modelingpanel.1cc9d3')} {((quality.report.metrics.uvOverlapAccidentalRatio ?? quality.report.metrics.uvOverlapRatio) * 100).toFixed(1)}%</Badge>
            <Badge>{tr('ed.modelingpanel.635fa5')} {((quality.report.metrics.uvOverlapIntentionalRatio ?? 0) * 100).toFixed(1)}%</Badge>
            <Badge>{tr('ed.modelingpanel.60f424')} {quality.report.algorithmVersion ?? 'm36-quality-v1'}</Badge>
            <Badge>{tr('ed.modelingpanel.ed0eea')} {quality.report.thresholds?.mode ?? 'production'}</Badge>
          </div>
          {(quality.report.metrics.uvOverlapDetails ?? []).map((d) => (
            <div key={d.material} style={{ fontSize: 12 }}>
              UV[{d.material}/{d.mode}/{d.intent}{tr('ed.modelingpanel.54aa88')} {(d.totalRatio * 100).toFixed(1)}{tr('ed.modelingpanel.6452e7')} {(d.accidentalRatio * 100).toFixed(1)}{tr('ed.modelingpanel.dda439')} {(d.intentionalRatio * 100).toFixed(1)}%
              {d.affectedBounds ? tr('ed.modelingpanel.0145e6', { a0: d.affectedBounds.minU.toFixed(2), a1: d.affectedBounds.maxU.toFixed(2), a2: d.affectedBounds.minV.toFixed(2), a3: d.affectedBounds.maxV.toFixed(2) }) : ''}
              <div style={{ color: 'var(--aether-text-muted)' }}>{d.method}</div>
            </div>
          ))}
          {(quality.report.waivers ?? []).map((w) => (
            <div key={w.id} style={{ fontSize: 12 }}>
              {tr('ed.modelingpanel.b63445')}  {w.id} [{w.issueType}]：{w.reason}{(quality.report?.effectiveWaivers ?? []).includes(w.id) ? tr('ed.modelingpanel.38cec4') : tr('ed.modelingpanel.eb6514')}
            </div>
          ))}
          {quality.report.issues.map((i) => (
            <div key={i.id} style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
              <StatusBadge status={i.severity === 'error' ? 'error' : i.severity === 'warning' ? 'warning' : 'info'}>{i.severity}{i.waived ? '/waived' : ''}</StatusBadge>
              <span>{i.type}: {i.message}</span>
            </div>
          ))}
        </div>
      )}
      {lod?.ok && (
        <div style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <SectionTitle>{tr('ed.modelingpanel.64b9b6')}</SectionTitle>
          <div style={{ fontSize: 12 }}>
            LOD0 {lod.faces} {tr('ed.modelingpanel.3045ce')}{(lod.lod ?? []).map((l, i) => tr('ed.modelingpanel.9d3615', { a0: i + 1, a1: l.faces, a2: l.maxError.toFixed(3) })).join('；')}
          </div>
          <div style={{ fontSize: 12 }}>
            {tr('ed.modelingpanel.8f0895')}  {lod.collision?.hullPoints}{tr('ed.modelingpanel.b52d38')} {lod.collision?.trimeshFaces} {tr('ed.modelingpanel.4dfa00')}
          </div>
          <div style={{ fontSize: 12 }}>
            {tr('ed.modelingpanel.408c03')}  {lod.budget?.drawCalls}{tr('ed.modelingpanel.30dd69')} {((lod.budget?.textureMemoryBytes ?? 0) / 1048576).toFixed(1)}MB；{lod.budget?.ok ? tr('ed.modelingpanel.c32474') : tr('ed.modelingpanel.a87e52', { a0: lod.budget?.violations.join('; ') })}
          </div>
        </div>
      )}
      {lastAsset && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Badge>{tr('ed.modelingpanel.713fd9')} {lastAsset.assetId.slice(0, 8)}…</Badge>
          <StatusBadge status={lastAsset.menu === 'commercial' ? 'ok' : lastAsset.menu === 'noncommercial' ? 'warning' : 'quarantined'}>{lastAsset.menu === 'commercial' ? tr('ed.modelingpanel.77a83e') : lastAsset.menu === 'noncommercial' ? tr('ed.modelingpanel.b5f841') : tr('ed.modelingpanel.192fbe')}</StatusBadge>
          <Button onClick={() => void place()}>{tr('ed.modelingpanel.26a87f')}</Button>
          <Button onClick={() => void inspect(lastAsset.assetId)}>{tr('ed.modelingpanel.63a32b')}</Button>
        </div>
      )}

      <SectionTitle>{tr('ed.modelingpanel.cafe3d')}</SectionTitle>
      {tasks.slice(0, 8).map((t) => (
        <div key={t.taskId} style={{ fontSize: 12, borderBottom: '1px solid var(--aether-border)', paddingBottom: 4 }}>
          <StatusBadge status={t.status === 'succeeded' ? 'ok' : t.status === 'failed' ? 'error' : t.status === 'cancelled' ? 'warning' : 'info'}>{STATUS_LABEL[t.status] ?? t.status}</StatusBadge> {t.modelId}
          {t.outputs.map((o) => (
            <span key={o.assetId}> · <button onClick={() => { setLastAsset(o); void inspect(o.assetId); }} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}>{tr('ed.modelingpanel.713fd9')} {o.assetId.slice(0, 8)}…</button></span>
          ))}
          {t.error && <span style={{ color: 'var(--aether-danger, #e5534b)' }}> {t.errorCode}: {t.error}</span>}
        </div>
      ))}
    </div>
  );
}
