// M4 AI Generation panel: create generation tasks, watch the queue,
// cancel/retry, inspect results with their license judgement, and place
// generated assets into the scene via M0. Provider verification labels
// are shown honestly (test double / agent-mediated / unverified API);
// generated assets land in License Unverified quarantine until their
// license layers are verified.
import { useEffect, useState } from 'react';
import { Badge, Button, SectionTitle, TextInput, useToast } from '@aether/editor-ui';
import { apiClient, type GenerationTaskInfo, type ProviderInfo } from './api.js';
import { useEditor } from './store.js';

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中', running: '生成中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
};
const VERIFICATION_LABEL: Record<string, string> = {
  TEST_DOUBLE: '测试替身（非真实生成）',
  PARTIALLY_VERIFIED: '部分验证（Agent 中介）',
  UNVERIFIED: '未验证（待凭据）',
  VERIFIED: '已验证',
};
const MENU_LABEL: Record<string, string> = {
  commercial: '可商用', noncommercial: '不可商用', unverified: '待核验（隔离区）',
};

export function GenerationPanel() {
  const sceneId = useEditor((s) => s.sceneId);
  const submit = useEditor((s) => s.submit);
  const selectedEntityId = useEditor((s) => s.selectedEntityId);
  const mode = useEditor((s) => s.mode);
  const toast = useToast();
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [tasks, setTasks] = useState<GenerationTaskInfo[]>([]);
  const [providerId, setProviderId] = useState('test-double');
  const [kind, setKind] = useState('texture');
  const [prompt, setPrompt] = useState('');
  const [seed, setSeed] = useState('42');
  const [busy, setBusy] = useState(false);

  const provider = providers.find((p) => p.id === providerId);
  const kinds = provider?.capabilities.map((c) => c.kind) ?? [];
  const modelId = provider?.models[0]?.modelId ?? '';

  const refresh = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const [p, t] = await Promise.all([apiClient.generationProviders(sceneId), apiClient.generationTasks(sceneId)]);
      setProviders(p.providers);
      setTasks(t.tasks);
    } catch { /* backend momentarily unavailable; next poll retries */ }
  };

  useEffect(() => {
    void refresh();
    const iv = setInterval(() => { void refresh(); }, 1500);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  // E2E hook (same pattern as the library panel).
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w['__aetherGeneration'] = {
      refresh,
      state: () => ({ tasks: tasks.map((t) => ({ taskId: t.taskId, status: t.status, providerId: t.providerId, outputs: t.outputs })), providers: providers.map((p) => p.id) }),
      create: async (providerId2: string, kind2: string, prompt2: string) => {
        if (!sceneId) return { ok: false };
        const p = providers.find((x) => x.id === providerId2);
        const r = await apiClient.generationCreate(sceneId, { kind: kind2, providerId: providerId2, modelId: p?.models[0]?.modelId ?? '', prompt: prompt2, params: { seed: 7 } });
        await refresh();
        return r;
      },
    };
  });

  useEffect(() => {
    if (kinds.length > 0 && !kinds.includes(kind)) setKind(kinds[0]!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId, providers.length]);

  const create = async (): Promise<void> => {
    if (!sceneId || !prompt.trim()) return;
    setBusy(true);
    try {
      const r = await apiClient.generationCreate(sceneId, {
        kind, providerId, modelId, prompt: prompt.trim(),
        params: { seed: Number(seed) || 0 },
      });
      if (!r.ok) toast.push(`创建失败：${r.errorCode ?? ''} ${r.error ?? ''}`);
      else toast.push(r.duplicate ? '任务已存在（幂等键命中）' : '生成任务已创建');
      await refresh();
    } finally { setBusy(false); }
  };

  const place = async (assetId: string, contentHash: string): Promise<void> => {
    if (!selectedEntityId) { toast.push('先在场景中选中一个实体再放置'); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId, contentHash });
    toast.push(r ? '已放置到选中实体' : '放置失败');
  };

  if (!sceneId) return <div style={{ color: 'var(--aether-text-muted)' }}>先打开一个场景</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>AI 生成（M4）</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        生成资产一律经 staging 治理入库；许可层未核实前进入隔离区，商用导出会被拦截。测试替身产出为程序化夹具，不是真实生成。
      </div>

      <label style={{ fontSize: 12 }}>Provider
        <select value={providerId} onChange={(e) => setProviderId(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>{p.displayName} · {VERIFICATION_LABEL[p.verification] ?? p.verification}{p.credentialRef && !p.credentialConfigured ? ' · 未配置凭据' : ''}</option>
          ))}
        </select>
      </label>
      {provider && (
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>
          模型：{provider.models.map((m) => m.displayName).join('、')}
          {provider.credentialRef ? ` · 凭据引用 ${provider.credentialRef}（${provider.credentialConfigured ? '已配置' : '未配置，真实调用将报 CREDENTIALS_MISSING'}）` : ' · 无需凭据'}
          <br />能力：{provider.capabilities.map((c) => `${c.kind}(${c.formats.join('/')})`).join('、')}
        </div>
      )}
      <label style={{ fontSize: 12 }}>类型
        <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
          {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </label>
      <TextInput value={prompt} onChange={setPrompt} placeholder="生成提示词，如：mossy stone wall texture, tileable" />
      <label style={{ fontSize: 12 }}>种子
        <TextInput value={seed} onChange={setSeed} placeholder="42" />
      </label>
      <Button variant="primary" disabled={busy || mode !== 'developer' || !prompt.trim()} onClick={() => void create()}>
        {mode !== 'developer' ? '玩家模式只读' : '创建生成任务'}
      </Button>

      <SectionTitle>任务队列（{tasks.length}）</SectionTitle>
      {tasks.length === 0 && <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>暂无生成任务</div>}
      {[...tasks].reverse().map((t) => (
        <div key={t.taskId} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <Badge>{STATUS_LABEL[t.status] ?? t.status}</Badge>
            <span style={{ fontSize: 12 }}>{t.kind} · {t.providerId}/{t.modelId}</span>
            {t.testFixture && <Badge>测试夹具</Badge>}
            <span style={{ fontSize: 11, color: 'var(--aether-text-muted)' }}>尝试 {t.attempts} · Prompt 版本 {t.snapshot.versionHash.slice(0, 8)}</span>
          </div>
          <div style={{ fontSize: 12, marginTop: 4 }}>{t.snapshot.prompt}</div>
          {t.error && <div style={{ fontSize: 12, color: 'var(--aether-danger, #c0392b)' }}>{t.errorCode}: {t.error}</div>}
          {t.textOutput && <div style={{ fontSize: 12, marginTop: 4 }}>{t.textOutput}</div>}
          {t.outputs.map((o) => (
            <div key={o.assetId} style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4, fontSize: 12 }}>
              <Badge>{MENU_LABEL[o.menu] ?? o.menu}</Badge>
              <span>{o.assetId.slice(0, 12)}…</span>
              <Button disabled={mode !== 'developer'} onClick={() => void place(o.assetId, o.contentHash)}>放置到选中实体</Button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            {(t.status === 'queued' || t.status === 'running') && (
              <Button disabled={mode !== 'developer'} onClick={() => void apiClient.generationCancel(sceneId, t.taskId).then(refresh)}>取消</Button>
            )}
            {(t.status === 'failed' || t.status === 'cancelled') && (
              <Button disabled={mode !== 'developer'} onClick={() => void apiClient.generationRetry(sceneId, t.taskId).then(refresh)}>重试</Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
