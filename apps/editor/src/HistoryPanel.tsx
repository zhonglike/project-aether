// F2 Undo history timeline: read-only audit view over persisted
// command records (WAL). Viewing never mutates scene state.
import { useEffect, useState } from 'react';
import {
  Badge, Button, SectionTitle, StatusBadge, t, useI18n,
} from '@aether/editor-ui';
import { apiClient, type HistoryTimelineEntry } from './api.js';
import { useEditor } from './store.js';

function statusBadge(e: HistoryTimelineEntry) {
  if (e.status === 'rejected') return <StatusBadge status="error">{t('ed.historypanel.4c7c52')}</StatusBadge>;
  if (e.status === 'undone') return <StatusBadge status="warning">{t('ed.historypanel.61063b')}</StatusBadge>;
  return <StatusBadge status="ok">{t('ed.historypanel.612157')}</StatusBadge>;
}

function entryTitle(e: HistoryTimelineEntry): string {
  if (e.kind === 'permission') return t('ed.historypanel.7ffad5', { a0: e.permission?.action === 'grant' ? t('ed.historypanel.afc60b') : t('ed.historypanel.6eda62'), a1: e.permission?.capability ?? '' });
  if (e.kind === 'transaction') return t('ed.historypanel.14266e', { a0: (e.commandTypes ?? []).join(', ') });
  if (e.type === '__undo') return t('ed.historypanel.9fcefd');
  if (e.type === '__redo') return t('ed.historypanel.1238f0');
  return e.type ?? e.kind;
}

export function HistoryPanel() {
  useI18n(); // M35: re-render on locale change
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
        <SectionTitle>{t('ed.historypanel.46658c')}</SectionTitle>
        <span style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.historypanel.3b6ef8')} {total} {t('ed.historypanel.714eac')}</span>
        <Button onClick={() => void load()}>{t('ed.historypanel.38108e')}</Button>
      </div>
      {error && <div style={{ color: 'var(--aether-danger)', fontSize: 12 }}>{error}</div>}
      <div data-testid="history-timeline" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8, maxHeight: 560, overflowY: 'auto' }}>
        {entries.map((e) => (
          <div key={e.seq} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
            {statusBadge(e)}
            <span>{entryTitle(e)}</span>
            {e.revision !== undefined && <span style={{ color: 'var(--aether-text-muted)' }}>{t('ed.historypanel.b977cd')} {e.revision}</span>}
            <span style={{ color: 'var(--aether-text-muted)' }}>{e.actor}</span>
            <span style={{ color: 'var(--aether-text-muted)' }}>
              {e.ts !== null ? new Date(e.ts).toLocaleTimeString() : t('ed.historypanel.86d602')}
            </span>
            {e.replayed && <Badge>{t('ed.historypanel.489339')}</Badge>}
            {e.status === 'rejected' && <span style={{ color: 'var(--aether-danger)' }}>{e.code} {e.message}</span>}
            {e.undoOf && <span style={{ color: 'var(--aether-text-muted)' }}>{t('ed.historypanel.c4ca19')} {e.undoOf.slice(0, 12)}…</span>}
            {e.redoOf && <span style={{ color: 'var(--aether-text-muted)' }}>{t('ed.historypanel.975e18')} {e.redoOf.slice(0, 12)}…</span>}
            <span style={{ color: 'var(--aether-text-faint)' }}>{(e.commandId ?? e.transactionId ?? '').slice(0, 12)}</span>
          </div>
        ))}
        {entries.length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.historypanel.b733de')}</div>}
      </div>
    </div>
  );
}
