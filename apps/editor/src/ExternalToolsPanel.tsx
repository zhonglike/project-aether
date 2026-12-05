// M38 External Tools panel: tool registry/status, task creation, governed
// outputs, and M0 placement. Tool outputs enter the library only through
// the M2/M16/M36 governance chain; placement is a normal M0 command.
import { useEffect, useState } from 'react';
import {
  Badge, Button, SectionTitle, TextInput, useToast, t as tr, useI18n, StatusBadge } from '@aether/editor-ui';
import {
  apiClient, type ExternalToolInfo, type LibraryEntryInfo, type ToolTaskInfo,
} from './api.js';
import { useEditor } from './store.js';

const STATUS_LABEL: Record<string, string> = {
  available: tr('ed.externaltoolspanel.e91365'), degraded: tr('ed.externaltoolspanel.d85188'), unavailable: tr('ed.externaltoolspanel.beff4a'), incompatible: tr('ed.externaltoolspanel.8d1f21'),
  queued: tr('ed.externaltoolspanel.4dcbbc'), running: tr('ed.externaltoolspanel.594249'), succeeded: tr('ed.externaltoolspanel.e99b48'), failed: tr('ed.externaltoolspanel.3e3c80'), cancelled: tr('ed.externaltoolspanel.a5ffdc'),
};
const MENU_LABEL: Record<string, string> = {
  commercial: tr('ed.externaltoolspanel.77a83e'), noncommercial: tr('ed.externaltoolspanel.b5f841'), unverified: tr('ed.externaltoolspanel.192fbe'),
};
const EVIDENCE_LABEL: Record<string, string> = {
  'local-real': tr('ed.externaltoolspanel.e02f3b'), 'remote-real': tr('ed.externaltoolspanel.9c7c00'), recorded: tr('ed.externaltoolspanel.9983c1'), mock: 'Mock',
};

export function ExternalToolsPanel() {
  useI18n(); // M35: re-render on locale change
  const sceneId = useEditor((s) => s.sceneId);
  const submit = useEditor((s) => s.submit);
  const selectedEntityId = useEditor((s) => s.selectedEntityId);
  const toast = useToast();
  const [tools, setTools] = useState<ExternalToolInfo[]>([]);
  const [tasks, setTasks] = useState<ToolTaskInfo[]>([]);
  const [entries, setEntries] = useState<LibraryEntryInfo[]>([]);
  const [toolId, setToolId] = useState('python3');
  const [operationId, setOperationId] = useState('obj-to-glb');
  const [inputAssetId, setInputAssetId] = useState('');
  const [outputName, setOutputName] = useState('');
  const [normalizeOrigin, setNormalizeOrigin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [regId, setRegId] = useState('');
  const [regName, setRegName] = useState('');
  const [regScript, setRegScript] = useState('');
  const [regOutput, setRegOutput] = useState('tool-output.glb');
  const [qualityWarnings, setQualityWarnings] = useState<Record<string, string[]>>({});

  const tool = tools.find((t) => t.definition.id === toolId);
  const operations = tool?.definition.operations ?? [];

  const refresh = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const [t, k, l] = await Promise.all([
        apiClient.externalTools(sceneId),
        apiClient.externalToolTasks(sceneId),
        apiClient.libraryList(sceneId),
      ]);
      setTools(t.tools);
      setTasks(k.tasks);
      setEntries(l.entries);
      if (t.error) toast.push(tr('ed.externaltoolspanel.e10983', { a0: t.error }));
    } catch { /* retry next poll */ }
  };

  useEffect(() => {
    void refresh();
    const iv = setInterval(() => { void refresh(); }, 2000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  useEffect(() => {
    (window as unknown as { __aetherExternalTools?: unknown }).__aetherExternalTools = {
      tools: tools.map((t) => ({ id: t.definition.id, status: t.status, version: t.version ?? null })),
      tasks: tasks.map((t) => ({ taskId: t.taskId, toolId: t.toolId, operationId: t.operationId, status: t.status, outputs: t.outputs, evidenceClass: t.evidenceClass })),
      selectTool: (id: string, op: string) => { setToolId(id); setOperationId(op); },
      setInputAsset: (id: string) => setInputAssetId(id),
      createTask: () => createTask(),
      placeOutput: (assetId: string, contentHash: string) => place(assetId, contentHash),
      refresh: () => refresh(),
    };
  }, [tools, tasks, toolId, operationId, inputAssetId, outputName, normalizeOrigin]);

  const createTask = async (): Promise<void> => {
    if (!sceneId || !tool) return;
    const input = entries.find((e) => e.assetId === inputAssetId);
    const inputName = input?.name ?? 'input';
    setBusy(true);
    try {
      const r = await apiClient.externalToolTaskCreate(sceneId, {
        toolId,
        operationId,
        params: {
          ...(outputName ? { outputName } : {}),
          ...(normalizeOrigin ? { normalizeOrigin: true } : {}),
        },
        inputs: inputAssetId ? [{ assetId: inputAssetId, role: 'input', name: inputName }] : [],
        idempotencyKey: `tools-${toolId}-${operationId}-${inputAssetId}-${outputName}-${normalizeOrigin}-${Date.now()}`,
      });
      if (!r.ok) { toast.push(tr('ed.externaltoolspanel.f27e1a', { a0: r.errorCode ?? '', a1: r.error ?? '' })); return; }
      toast.push(tr('ed.externaltoolspanel.d85170'));
      const taskId = r.task?.taskId;
      for (let i = 0; i < 60 && taskId; i++) {
        await new Promise((res) => setTimeout(res, 500));
        const t = await apiClient.externalToolTasks(sceneId);
        const task = t.tasks.find((x) => x.taskId === taskId);
        if (!task) break;
        if (task.status === 'succeeded') {
          toast.push(tr('ed.externaltoolspanel.9cfbe8', { a0: task.outputs.length }));
          for (const out of task.outputs) {
            try {
              const q = await apiClient.modelingQuality(sceneId, out.assetId);
              const warnings = (q.report?.issues ?? []).filter((x) => x.severity === 'warning' || x.waived).map((x) => `${x.type}: ${x.message}`);
              if (warnings.length > 0) setQualityWarnings((w) => ({ ...w, [out.assetId]: warnings }));
            } catch { /* non-model output */ }
          }
          break;
        }
        if (task.status === 'failed' || task.status === 'cancelled') {
          toast.push(tr('ed.externaltoolspanel.48346e', { a0: task.status === 'failed' ? tr('ed.externaltoolspanel.3e3c80') : tr('ed.externaltoolspanel.a5ffdc'), a1: task.errorCode ?? '', a2: task.error ?? '' }));
          break;
        }
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const place = async (assetId: string, contentHash: string): Promise<void> => {
    if (!selectedEntityId) { toast.push(tr('ed.externaltoolspanel.c52674')); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId, contentHash });
    toast.push(r ? tr('ed.externaltoolspanel.a0f4ed') : tr('ed.externaltoolspanel.442ff4'));
  };

  const registerCustom = async (): Promise<void> => {
    if (!sceneId || !regId || !regScript) { toast.push(tr('ed.externaltoolspanel.86e0b8')); return; }
    const r = await apiClient.externalToolsRegister(sceneId, {
      id: regId,
      displayName: regName || regId,
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      operations: [{
        id: 'run',
        description: 'Run the registered Node script (input file -> output file)',
        inputKinds: ['model'],
        outputKinds: ['model'],
        argsTemplate: [regScript, '{input}', '{output}'],
        defaultOutputName: regOutput,
      }],
    });
    toast.push(r.ok ? tr('ed.externaltoolspanel.ccd164', { a0: regId, a1: r.tool?.status ?? '' }) : tr('ed.externaltoolspanel.901013', { a0: r.error ?? '' }));
    await refresh();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>{tr('ed.externaltoolspanel.880af6')}</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        {tr('ed.externaltoolspanel.3426b0')}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button onClick={() => { if (sceneId) void apiClient.externalToolsProbe(sceneId).then(() => refresh()); }}>{tr('ed.externaltoolspanel.6fa268')}</Button>
        <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolsDiscover(sceneId).then(() => refresh()); }}>{tr('ed.externaltoolspanel.132e5d')}</Button>
      </div>

      <SectionTitle>{tr('ed.externaltoolspanel.648cf3')}</SectionTitle>
      {tools.map((t) => (
        <div key={t.definition.id} style={{ fontSize: 12, border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong>{t.definition.displayName}</strong>
            <StatusBadge status={t.status === 'succeeded' || t.status === 'available' ? 'ok' : t.status === 'failed' || t.status === 'unavailable' || t.status === 'incompatible' ? 'error' : t.status === 'degraded' || t.status === 'cancelled' ? 'warning' : 'info'}>{STATUS_LABEL[t.status] ?? t.status}</StatusBadge>
            <Badge>{t.definition.transport}</Badge>
            <Badge>{t.definition.supportLevel}</Badge>
            {t.version && <Badge>v{t.version}</Badge>}
            {!t.enabled && <Badge>{tr('ed.externaltoolspanel.0fe5a9')}</Badge>}
          </div>
          <div style={{ color: 'var(--aether-text-muted)' }}>{t.probeDetail ?? ''}</div>
          {t.definition.notes && <div style={{ color: 'var(--aether-text-muted)' }}>{t.definition.notes}</div>}
          <div>{tr('ed.externaltoolspanel.c4e69c')}{t.capabilities.length > 0 ? t.capabilities.join('、') : tr('ed.externaltoolspanel.6238bf')}</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <Button onClick={() => { setToolId(t.definition.id); setOperationId(t.definition.operations[0]?.id ?? ''); }}>{tr('ed.externaltoolspanel.70b208')}</Button>
            <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolsProbe(sceneId, t.definition.id).then(() => refresh()); }}>{tr('ed.externaltoolspanel.b5ef40')}</Button>
            <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolsSetEnabled(sceneId, t.definition.id, !t.enabled).then(() => refresh()); }}>{t.enabled ? tr('ed.externaltoolspanel.be70be') : tr('ed.externaltoolspanel.d4e9ca')}</Button>
          </div>
        </div>
      ))}

      <SectionTitle>{tr('ed.externaltoolspanel.6eefe4')}</SectionTitle>
      <label style={{ fontSize: 12 }}>{tr('ed.externaltoolspanel.a72ef1')}</label>
      <select value={toolId} onChange={(e) => { setToolId(e.target.value); const t = tools.find((x) => x.definition.id === e.target.value); setOperationId(t?.definition.operations[0]?.id ?? ''); }}>
        {tools.map((t) => <option key={t.definition.id} value={t.definition.id}>{t.definition.displayName}（{STATUS_LABEL[t.status] ?? t.status}）</option>)}
      </select>
      <label style={{ fontSize: 12 }}>{tr('ed.externaltoolspanel.f3ea6d')}</label>
      <select value={operationId} onChange={(e) => setOperationId(e.target.value)}>
        {operations.map((o) => <option key={o.id} value={o.id}>{o.id} — {o.description}</option>)}
      </select>
      <label style={{ fontSize: 12 }}>{tr('ed.externaltoolspanel.f90c86')}</label>
      <select value={inputAssetId} onChange={(e) => setInputAssetId(e.target.value)}>
        <option value="">{tr('ed.externaltoolspanel.c0b9d6')}</option>
        {entries.map((e) => <option key={e.assetId} value={e.assetId}>{e.name}（{e.format}）</option>)}
      </select>
      <label style={{ fontSize: 12 }}>{tr('ed.externaltoolspanel.5a1826')}</label>
      <TextInput value={outputName} onChange={setOutputName} placeholder={operations.find((o) => o.id === operationId)?.defaultOutputName ?? 'output.bin'} />
      <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
        <input type="checkbox" checked={normalizeOrigin} onChange={(e) => setNormalizeOrigin(e.target.checked)} />
        {tr('ed.externaltoolspanel.dda056')}
      </label>
      <Button variant="primary" disabled={busy || !tool || operations.length === 0} onClick={() => void createTask()}>
        {busy ? tr('ed.externaltoolspanel.513a35') : tr('ed.externaltoolspanel.6eefe4')}
      </Button>

      <SectionTitle>{tr('ed.externaltoolspanel.a29a2e')}</SectionTitle>
      <TextInput value={regId} onChange={setRegId} placeholder={tr('ed.externaltoolspanel.54ab87')} />
      <TextInput value={regName} onChange={setRegName} placeholder={tr('ed.externaltoolspanel.c10bbf')} />
      <TextInput value={regScript} onChange={setRegScript} placeholder={tr('ed.externaltoolspanel.d8f183')} />
      <TextInput value={regOutput} onChange={setRegOutput} placeholder={tr('ed.externaltoolspanel.c973f3')} />
      <Button onClick={() => void registerCustom()}>{tr('ed.externaltoolspanel.55d05f')}</Button>

      <SectionTitle>{tr('ed.externaltoolspanel.c3279f')}</SectionTitle>
      {tasks.slice(0, 12).map((t) => (
        <div key={t.taskId} style={{ fontSize: 12, borderBottom: '1px solid var(--aether-border)', paddingBottom: 6 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <StatusBadge status={t.status === 'succeeded' || t.status === 'available' ? 'ok' : t.status === 'failed' || t.status === 'unavailable' || t.status === 'incompatible' ? 'error' : t.status === 'degraded' || t.status === 'cancelled' ? 'warning' : 'info'}>{STATUS_LABEL[t.status] ?? t.status}</StatusBadge>
            <span>{t.toolId} / {t.operationId}</span>
            <Badge>{EVIDENCE_LABEL[t.evidenceClass] ?? t.evidenceClass}</Badge>
            <span>{tr('ed.externaltoolspanel.31d1e4')} {t.attempts}/{t.maxAttempts}</span>
            {(t.status === 'queued' || t.status === 'running') && (
              <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolTaskCancel(sceneId, t.taskId).then(() => refresh()); }}>{tr('ed.externaltoolspanel.4d0b46')}</Button>
            )}
            {(t.status === 'failed' || t.status === 'cancelled') && (
              <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolTaskRetry(sceneId, t.taskId).then(() => refresh()); }}>{tr('ed.externaltoolspanel.e2d53a')}</Button>
            )}
          </div>
          {t.error && <div style={{ color: 'var(--aether-danger, #e5534b)' }}>{t.errorCode}: {t.error}</div>}
          {t.outputs.map((o) => (
            <div key={o.assetId} style={{ marginTop: 4 }}>
              <Badge>{o.name}</Badge> <Badge>{MENU_LABEL[o.menu] ?? o.menu}</Badge>
              <Button variant="ghost" onClick={() => void place(o.assetId, o.contentHash)}>{tr('ed.externaltoolspanel.26a87f')}</Button>
              {(qualityWarnings[o.assetId] ?? []).map((w, wi) => (
                <div key={wi} style={{ color: 'var(--aether-warning, #d29922)' }}>{tr('ed.externaltoolspanel.490a51')}{w}</div>
              ))}
            </div>
          ))}
          {t.suggestedCommands.map((s, si) => (
            <div key={si} style={{ marginTop: 4 }}>
              {tr('ed.externaltoolspanel.d10521')}<code>{s.text}</code>
              {s.approved ? <Badge>{tr('ed.externaltoolspanel.3e493a')}</Badge> : (
                <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolApproveSuggestion(sceneId, t.taskId, si).then((r) => { toast.push(r.ok ? tr('ed.externaltoolspanel.eb5f90') : tr('ed.externaltoolspanel.dbd4c6', { a0: r.error ?? '' })); void refresh(); }); }}>{tr('ed.externaltoolspanel.98dd86')}</Button>
              )}
            </div>
          ))}
          {t.log && (
            <details>
              <summary>{tr('ed.externaltoolspanel.e29c90')}</summary>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{t.log}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}
