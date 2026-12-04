// M38 External Tools panel: tool registry/status, task creation, governed
// outputs, and M0 placement. Tool outputs enter the library only through
// the M2/M16/M36 governance chain; placement is a normal M0 command.
import { useEffect, useState } from 'react';
import { Badge, Button, SectionTitle, TextInput, useToast } from '@aether/editor-ui';
import {
  apiClient, type ExternalToolInfo, type LibraryEntryInfo, type ToolTaskInfo,
} from './api.js';
import { useEditor } from './store.js';

const STATUS_LABEL: Record<string, string> = {
  available: '可用', degraded: '降级', unavailable: '不可用', incompatible: '不兼容',
  queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
};
const MENU_LABEL: Record<string, string> = {
  commercial: '可商用', noncommercial: '不可商用', unverified: '待核验（隔离区）',
};
const EVIDENCE_LABEL: Record<string, string> = {
  'local-real': '本地真实执行', 'remote-real': '远程真实调用', recorded: '录制响应', mock: 'Mock',
};

export function ExternalToolsPanel() {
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
      if (t.error) toast.push(`外部工具服务不可用：${t.error}`);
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
      if (!r.ok) { toast.push(`工具任务创建失败：${r.errorCode ?? ''} ${r.error ?? ''}`); return; }
      toast.push('工具任务已提交（产物将经治理链入库）');
      const taskId = r.task?.taskId;
      for (let i = 0; i < 60 && taskId; i++) {
        await new Promise((res) => setTimeout(res, 500));
        const t = await apiClient.externalToolTasks(sceneId);
        const task = t.tasks.find((x) => x.taskId === taskId);
        if (!task) break;
        if (task.status === 'succeeded') {
          toast.push(`工具任务完成：${task.outputs.length} 个产物已治理入库`);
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
          toast.push(`工具任务${task.status === 'failed' ? '失败' : '已取消'}：${task.errorCode ?? ''} ${task.error ?? ''}`);
          break;
        }
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const place = async (assetId: string, contentHash: string): Promise<void> => {
    if (!selectedEntityId) { toast.push('先在场景中选中一个实体再放置'); return; }
    const r = await submit('asset.place', { entityId: selectedEntityId, assetId, contentHash });
    toast.push(r ? '已通过 M0 放置到选中实体' : '放置失败');
  };

  const registerCustom = async (): Promise<void> => {
    if (!sceneId || !regId || !regScript) { toast.push('填写工具 ID 与脚本路径'); return; }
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
    toast.push(r.ok ? `工具 ${regId} 已注册（状态 ${r.tool?.status ?? ''}）` : `注册失败：${r.error ?? ''}`);
    await refresh();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>外部工具（M38）</SectionTitle>
      <div style={{ color: 'var(--aether-text-muted)', fontSize: 12 }}>
        外部工具只能提出资产；权威写入、许可登记与发布留在 Aether 治理体系（M2 格式验证 → M36 质量门 → M16 许可 → M0 放置）。工具产物许可默认未核实进入隔离区；工具建议的命令永不自动执行。
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button onClick={() => { if (sceneId) void apiClient.externalToolsProbe(sceneId).then(() => refresh()); }}>重新探测</Button>
        <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolsDiscover(sceneId).then(() => refresh()); }}>发现配置工具</Button>
      </div>

      <SectionTitle>工具注册表</SectionTitle>
      {tools.map((t) => (
        <div key={t.definition.id} style={{ fontSize: 12, border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong>{t.definition.displayName}</strong>
            <Badge>{STATUS_LABEL[t.status] ?? t.status}</Badge>
            <Badge>{t.definition.transport}</Badge>
            <Badge>{t.definition.supportLevel}</Badge>
            {t.version && <Badge>v{t.version}</Badge>}
            {!t.enabled && <Badge>已禁用</Badge>}
          </div>
          <div style={{ color: 'var(--aether-text-muted)' }}>{t.probeDetail ?? ''}</div>
          {t.definition.notes && <div style={{ color: 'var(--aether-text-muted)' }}>{t.definition.notes}</div>}
          <div>能力：{t.capabilities.length > 0 ? t.capabilities.join('、') : '（无）'}</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <Button onClick={() => { setToolId(t.definition.id); setOperationId(t.definition.operations[0]?.id ?? ''); }}>选择</Button>
            <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolsProbe(sceneId, t.definition.id).then(() => refresh()); }}>探测</Button>
            <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolsSetEnabled(sceneId, t.definition.id, !t.enabled).then(() => refresh()); }}>{t.enabled ? '禁用' : '启用'}</Button>
          </div>
        </div>
      ))}

      <SectionTitle>运行工具任务</SectionTitle>
      <label style={{ fontSize: 12 }}>工具</label>
      <select value={toolId} onChange={(e) => { setToolId(e.target.value); const t = tools.find((x) => x.definition.id === e.target.value); setOperationId(t?.definition.operations[0]?.id ?? ''); }}>
        {tools.map((t) => <option key={t.definition.id} value={t.definition.id}>{t.definition.displayName}（{STATUS_LABEL[t.status] ?? t.status}）</option>)}
      </select>
      <label style={{ fontSize: 12 }}>操作</label>
      <select value={operationId} onChange={(e) => setOperationId(e.target.value)}>
        {operations.map((o) => <option key={o.id} value={o.id}>{o.id} — {o.description}</option>)}
      </select>
      <label style={{ fontSize: 12 }}>输入资产（可选）</label>
      <select value={inputAssetId} onChange={(e) => setInputAssetId(e.target.value)}>
        <option value="">（无输入）</option>
        {entries.map((e) => <option key={e.assetId} value={e.assetId}>{e.name}（{e.format}）</option>)}
      </select>
      <label style={{ fontSize: 12 }}>输出文件名（可选）</label>
      <TextInput value={outputName} onChange={setOutputName} placeholder={operations.find((o) => o.id === operationId)?.defaultOutputName ?? 'output.bin'} />
      <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
        <input type="checkbox" checked={normalizeOrigin} onChange={(e) => setNormalizeOrigin(e.target.checked)} />
        原点规范化（底部中心，显式变换并记录）
      </label>
      <Button variant="primary" disabled={busy || !tool || operations.length === 0} onClick={() => void createTask()}>
        {busy ? '运行中…' : '运行工具任务'}
      </Button>

      <SectionTitle>注册自定义 Node 工具</SectionTitle>
      <TextInput value={regId} onChange={setRegId} placeholder="工具 ID（如 my-converter）" />
      <TextInput value={regName} onChange={setRegName} placeholder="显示名" />
      <TextInput value={regScript} onChange={setRegScript} placeholder="脚本绝对路径（.mjs，argv: 输入 输出）" />
      <TextInput value={regOutput} onChange={setRegOutput} placeholder="默认输出文件名" />
      <Button onClick={() => void registerCustom()}>注册工具</Button>

      <SectionTitle>工具任务</SectionTitle>
      {tasks.slice(0, 12).map((t) => (
        <div key={t.taskId} style={{ fontSize: 12, borderBottom: '1px solid var(--aether-border)', paddingBottom: 6 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <Badge>{STATUS_LABEL[t.status] ?? t.status}</Badge>
            <span>{t.toolId} / {t.operationId}</span>
            <Badge>{EVIDENCE_LABEL[t.evidenceClass] ?? t.evidenceClass}</Badge>
            <span>尝试 {t.attempts}/{t.maxAttempts}</span>
            {(t.status === 'queued' || t.status === 'running') && (
              <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolTaskCancel(sceneId, t.taskId).then(() => refresh()); }}>取消</Button>
            )}
            {(t.status === 'failed' || t.status === 'cancelled') && (
              <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolTaskRetry(sceneId, t.taskId).then(() => refresh()); }}>重试</Button>
            )}
          </div>
          {t.error && <div style={{ color: 'var(--aether-danger, #e5534b)' }}>{t.errorCode}: {t.error}</div>}
          {t.outputs.map((o) => (
            <div key={o.assetId} style={{ marginTop: 4 }}>
              <Badge>{o.name}</Badge> <Badge>{MENU_LABEL[o.menu] ?? o.menu}</Badge>
              <Button variant="ghost" onClick={() => void place(o.assetId, o.contentHash)}>放置到选中实体</Button>
              {(qualityWarnings[o.assetId] ?? []).map((w, wi) => (
                <div key={wi} style={{ color: 'var(--aether-warning, #d29922)' }}>质量警告：{w}</div>
              ))}
            </div>
          ))}
          {t.suggestedCommands.map((s, si) => (
            <div key={si} style={{ marginTop: 4 }}>
              工具建议命令（未执行）：<code>{s.text}</code>
              {s.approved ? <Badge>已批准为意图</Badge> : (
                <Button variant="ghost" onClick={() => { if (sceneId) void apiClient.externalToolApproveSuggestion(sceneId, t.taskId, si).then((r) => { toast.push(r.ok ? '已批准为意图（不会作为 shell 执行）' : `批准失败：${r.error ?? ''}`); void refresh(); }); }}>批准为意图</Button>
              )}
            </div>
          ))}
          {t.log && (
            <details>
              <summary>任务日志</summary>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{t.log}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}
