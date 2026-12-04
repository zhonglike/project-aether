// F2 Undo history timeline: read-only audit view over persisted
// command records (WAL). Viewing never mutates scene state.
import { useEffect, useState } from 'react';
import { Badge, Button, SectionTitle } from '@aether/editor-ui';
import { apiClient, type HistoryTimelineEntry } from './api.js';
import { useEditor } from './store.js';

function statusBadge(e: HistoryTimelineEntry) {
  if (e.status === 'rejected') return <Badge tone="danger">已拒绝</Badge>;
  if (e.status === 'undone') return <Badge tone="warning">已撤销</Badge>;
  return <Badge tone="success">已提交</Badge>;
}

function entryTitle(e: HistoryTimelineEntry): string {
  if (e.kind === 'permission') return `权限 ${e.permission?.action === 'grant' ? '授予' : '回收'} ${e.permission?.capability ?? ''}`;
  if (e.kind === 'transaction') return `事务（${(e.commandTypes ?? []).join(', ')}）`;
  if (e.type === '__undo') return '撤销';
  if (e.type === '__redo') return '重做';
  return e.type ?? e.kind;
}

export function HistoryPanel() {
  const sceneId = useEditor((s) => s.sceneId);
  const revision = useEditor((s) => s.revision);
  const [entries, setEntries] = useState<HistoryTimelineEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');

  const load = async () => {
    if (!sceneId) return;
    try {
      const r = await apiClient.history(sceneId, 200);
      setEntries([...r.entries].reverse());
      setTotal(r.total);
      setError('');
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => { void load(); }, [sceneId, revision]);

  useEffect(() => {
    (window as unknown as Record<string, unknown>)['__aetherHistory'] = {
      entries: () => entries,
      reload: () => load(),
    };
  }, [entries]);

  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <SectionTitle>命令历史（只读审计）</SectionTitle>
        <span style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>共 {total} 条持久化记录</span>
        <Button onClick={() => void load()}>刷新</Button>
      </div>
      {error && <div style={{ color: 'var(--aether-danger)', fontSize: 12 }}>{error}</div>}
      <div data-testid="history-timeline" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8, maxHeight: 560, overflowY: 'auto' }}>
        {entries.map((e) => (
          <div key={e.seq} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
            {statusBadge(e)}
            <span>{entryTitle(e)}</span>
            {e.revision !== undefined && <span style={{ color: 'var(--aether-text-muted)' }}>修订 {e.revision}</span>}
            <span style={{ color: 'var(--aether-text-muted)' }}>{e.actor}</span>
            <span style={{ color: 'var(--aether-text-muted)' }}>
              {e.ts !== null ? new Date(e.ts).toLocaleTimeString() : '时间未知（旧记录）'}
            </span>
            {e.replayed && <Badge>恢复重放</Badge>}
            {e.status === 'rejected' && <span style={{ color: 'var(--aether-danger)' }}>{e.code} {e.message}</span>}
            {e.undoOf && <span style={{ color: 'var(--aether-text-muted)' }}>撤销了 {e.undoOf.slice(0, 12)}…</span>}
            {e.redoOf && <span style={{ color: 'var(--aether-text-muted)' }}>重做了 {e.redoOf.slice(0, 12)}…</span>}
            <span style={{ color: 'var(--aether-text-faint)' }}>{(e.commandId ?? e.transactionId ?? '').slice(0, 12)}</span>
          </div>
        ))}
        {entries.length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>暂无命令记录</div>}
      </div>
    </div>
  );
}
