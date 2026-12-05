// M4 AI Generation panel: create generation tasks, watch the queue,
// cancel/retry, inspect results with their license judgement, and place
// generated assets into the scene via M0. Provider verification labels
// are shown honestly (test double / agent-mediated / unverified API);
// generated assets land in License Unverified quarantine until their
// license layers are verified.
import { useEffect, useState } from 'react';
import {
  Badge, Button, SectionTitle, TextInput, useToast, t as tr, useI18n, StatusBadge } from '@aether/editor-ui';
import { apiClient, type GenerationTaskInfo, type ProviderInfo } from './api.js';
import { useEditor } from './store.js';

const STATUS_LABEL: Record<string, string> = {
  queued: tr('ed.generationpanel.4dcbbc'), running: tr('ed.generationpanel.57c08c'), succeeded: tr('ed.generationpanel.e99b48'), failed: tr('ed.generationpanel.3e3c80'), cancelled: tr('ed.generationpanel.a5ffdc'),
};
const VERIFICATION_LABEL: Record<string, string> = {
  TEST_DOUBLE: tr('ed.generationpanel.bbb59a'),
  PARTIALLY_VERIFIED: tr('ed.generationpanel.d4d864'),
  UNVERIFIED: tr('ed.generationpanel.8e5f74'),
  VERIFIED: tr('ed.generationpanel.b2a8bb'),
};
const MENU_LABEL: Record<string, string> = {
  commercial: tr('ed.generationpanel.77a83e'), noncommercial: tr('ed.generationpanel.b5f841'), unverified: tr('ed.generationpanel.192fbe'),
};

export function GenerationPanel() {
  useI18n(); // M35: re-render on locale change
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
      if (!r.ok) toast.push(tr('ed.generationpanel.7070b4', { a0: r.errorCode ?? '', a1: r.error ?? '' }));
      else toast.push(r.duplicate ? tr('ed.generationpanel.c2733b') : tr('ed.generationpanel.ea58e1'));
      await refresh();
    } finally { setBusy(false); }
  };

  const place = async (assetId: string, contentHash: string): Promise<void> => {
    if (!selectedEntityId) { toast.push(tr('ed.generationpanel.c52674')); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId, contentHash });
    toast.push(r ? tr('ed.generationpanel.f32735') : tr('ed.generationpanel.442ff4'));
  };

  if (!sceneId) return <div style={{ color: 'var(--aether-text-muted)' }}>{tr('ed.generationpanel.638da0')}</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>{tr('ed.generationpanel.1da29b')}</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        {tr('ed.generationpanel.a21bf9')}
      </div>

      <label style={{ fontSize: 12 }}>Provider
        <select value={providerId} onChange={(e) => setProviderId(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>{p.displayName} · {VERIFICATION_LABEL[p.verification] ?? p.verification}{p.credentialRef && !p.credentialConfigured ? tr('ed.generationpanel.7abb6f') : ''}</option>
          ))}
        </select>
      </label>
      {provider && (
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>
          {tr('ed.generationpanel.7ac64a')}{provider.models.map((m) => m.displayName).join('、')}
          {provider.credentialRef ? tr('ed.generationpanel.f1cde1', { a0: provider.credentialRef, a1: provider.credentialConfigured ? tr('ed.generationpanel.dc7cd2') : tr('ed.generationpanel.f3f1be') }) : tr('ed.generationpanel.7c9a66')}
          <br />{tr('ed.generationpanel.c4e69c')}{provider.capabilities.map((c) => `${c.kind}(${c.formats.join('/')})`).join('、')}
        </div>
      )}
      <label style={{ fontSize: 12 }}>{tr('ed.generationpanel.e4e46c')}
        <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
          {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </label>
      <TextInput value={prompt} onChange={setPrompt} placeholder={tr('ed.generationpanel.2a51ed')} />
      <label style={{ fontSize: 12 }}>{tr('ed.generationpanel.49e809')}
        <TextInput value={seed} onChange={setSeed} placeholder="42" />
      </label>
      <Button variant="primary" disabled={busy || mode !== 'developer' || !prompt.trim()} onClick={() => void create()}>
        {mode !== 'developer' ? tr('ed.generationpanel.05255a') : tr('ed.generationpanel.016e63')}
      </Button>

      <SectionTitle>{tr('ed.generationpanel.b17230')}{tasks.length}）</SectionTitle>
      {tasks.length === 0 && <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>{tr('ed.generationpanel.b766b2')}</div>}
      {[...tasks].reverse().map((t) => (
        <div key={t.taskId} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <StatusBadge status={t.status === 'succeeded' || t.status === 'available' ? 'ok' : t.status === 'failed' || t.status === 'unavailable' || t.status === 'incompatible' ? 'error' : t.status === 'degraded' || t.status === 'cancelled' ? 'warning' : 'info'}>{STATUS_LABEL[t.status] ?? t.status}</StatusBadge>
            <span style={{ fontSize: 12 }}>{t.kind} · {t.providerId}/{t.modelId}</span>
            {t.testFixture && <Badge>{tr('ed.generationpanel.ee7cce')}</Badge>}
            <span style={{ fontSize: 11, color: 'var(--aether-text-muted)' }}>{tr('ed.generationpanel.31d1e4')} {t.attempts} {tr('ed.generationpanel.f7cac4')} {t.snapshot.versionHash.slice(0, 8)}</span>
          </div>
          <div style={{ fontSize: 12, marginTop: 4 }}>{t.snapshot.prompt}</div>
          {t.error && <div style={{ fontSize: 12, color: 'var(--aether-danger, #c0392b)' }}>{t.errorCode}: {t.error}</div>}
          {t.textOutput && <div style={{ fontSize: 12, marginTop: 4 }}>{t.textOutput}</div>}
          {t.outputs.map((o) => (
            <div key={o.assetId} style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4, fontSize: 12 }}>
              <Badge>{MENU_LABEL[o.menu] ?? o.menu}</Badge>
              <span>{o.assetId.slice(0, 12)}…</span>
              <Button disabled={mode !== 'developer'} onClick={() => void place(o.assetId, o.contentHash)}>{tr('ed.generationpanel.26a87f')}</Button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            {(t.status === 'queued' || t.status === 'running') && (
              <Button disabled={mode !== 'developer'} onClick={() => void apiClient.generationCancel(sceneId, t.taskId).then(refresh)}>{tr('ed.generationpanel.4d0b46')}</Button>
            )}
            {(t.status === 'failed' || t.status === 'cancelled') && (
              <Button disabled={mode !== 'developer'} onClick={() => void apiClient.generationRetry(sceneId, t.taskId).then(refresh)}>{tr('ed.generationpanel.e2d53a')}</Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
