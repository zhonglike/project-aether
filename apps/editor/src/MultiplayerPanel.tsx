// M34 multiplayer panel: start/stop the authoritative session host
// (embedded in the Core Host), show join addresses, connected clients
// with roles, kick/revoke/role controls, and the session audit log.
// All scene writes by clients go through M0 on the server; this panel
// only administers sessions.
import { useEffect, useState } from 'react';
import {
  Badge, Button, Checkbox, SectionTitle, useToast, t, useI18n,
} from '@aether/editor-ui';
import { apiClient, type MpAuditEntry, type MpStatus } from './api.js';
import { useEditor } from './store.js';

const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace', fontSize: 11, wordBreak: 'break-all' };
const selectStyle: React.CSSProperties = {
  background: 'var(--surface-2, #1c1c1c)', color: 'inherit', border: '1px solid #333',
  borderRadius: 6, padding: '4px 8px', fontSize: 12,
};
const inputStyle: React.CSSProperties = { ...selectStyle, width: 160 };

export function MultiplayerPanel(): React.JSX.Element {
  useI18n(); // M35: re-render on locale change
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const [status, setStatus] = useState<MpStatus | null>(null);
  const [entries, setEntries] = useState<MpAuditEntry[]>([]);
  const [hostName, setHostName] = useState('Host');
  const [lan, setLan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const r = await apiClient.mpStatus(sceneId);
      setStatus(r.status);
      if (r.status.running) {
        const log = await apiClient.mpLog(sceneId, 60);
        setEntries(log.entries);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
    const t = setInterval(() => { void refresh(); }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  const act = async (fn: () => Promise<unknown>, okMsg?: string): Promise<void> => {
    if (!sceneId) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (okMsg) toast.push(okMsg, 'success');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const start = (): Promise<void> => act(async () => {
    const r = await apiClient.mpStart(sceneId!, {
      hostPlayerName: hostName.trim() || 'Host',
      host: lan ? '0.0.0.0' : '127.0.0.1',
    });
    setStatus(r.status);
  }, t('ed.multiplayerpanel.5b26a6'));

  const stop = (): Promise<void> => act(async () => {
    const r = await apiClient.mpStop(sceneId!);
    setStatus(r.status);
    setEntries([]);
  }, t('ed.multiplayerpanel.d08ab7'));

  if (!sceneId) return <div style={{ color: 'var(--aether-text-muted)' }}>{t('ed.multiplayerpanel.638da0')}</div>;

  return (
    <div style={{ overflowY: 'auto', height: '100%', paddingRight: 4 }}>
      <SectionTitle>{t('ed.multiplayerpanel.2b71ad')}</SectionTitle>
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginBottom: 8 }}>
        {t('ed.multiplayerpanel.b2beeb')}
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 12, marginBottom: 8 }}>{error}</div>}

      {!status?.running ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ fontSize: 12 }}>
            {t('ed.multiplayerpanel.a281a1')}
            <input style={{ ...inputStyle, marginLeft: 8 }} value={hostName} onChange={(e) => setHostName(e.target.value)} />
          </label>
          <Checkbox checked={lan} onChange={setLan} label={t('ed.multiplayerpanel.8d6061')} />
          <div>
            <Button variant="primary" disabled={busy} onClick={() => void start()}>{t('ed.multiplayerpanel.d98eeb')}</Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Badge>{t('ed.multiplayerpanel.594249')}</Badge>
            <Badge>tick {status.tick ?? 0}</Badge>
            <Badge>revision {status.revision ?? 0}</Badge>
            <Badge>epoch {status.fencingEpoch ?? 0}</Badge>
            <Badge>{t('ed.multiplayerpanel.25e268')} {status.intentsApplied ?? 0} {t('ed.multiplayerpanel.ccc7b3')} {status.intentsRejected ?? 0} {t('ed.multiplayerpanel.03e210')}</Badge>
            <Badge>tick p95 {status.tickMsP95 ?? 0}ms</Badge>
            {status.win && <Badge>{t('ed.multiplayerpanel.ddeabb')}</Badge>}
            <Button variant="danger" disabled={busy} onClick={() => void stop()}>{t('ed.multiplayerpanel.399049')}</Button>
          </div>
          <div style={mono}>
            {status.addresses?.tcp && <div>{t('ed.multiplayerpanel.2ed814')}{status.addresses.tcp}</div>}
            {status.addresses?.ws && <div>{t('ed.multiplayerpanel.cf4632')}{status.addresses.ws}</div>}
          </div>

          <SectionTitle>{t('ed.multiplayerpanel.ce3289')}</SectionTitle>
          {(status.players ?? []).length === 0 && <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('ed.multiplayerpanel.7c956f')}</div>}
          {(status.players ?? []).map((p) => (
            <div key={p.sessionId} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
              <span style={{ minWidth: 120 }}>{p.name}</span>
              <Badge>{p.connected ? t('ed.multiplayerpanel.0373ff') : t('ed.multiplayerpanel.211357')}</Badge>
              <select
                style={selectStyle}
                value={p.role}
                onChange={(e) => void act(() => apiClient.mpSetRole(sceneId, p.sessionId, e.target.value), t('ed.multiplayerpanel.b1d552'))}
              >
                <option value="host">host</option>
                <option value="player">player</option>
                <option value="spectator">spectator</option>
              </select>
              <Button disabled={busy} onClick={() => void act(() => apiClient.mpRevoke(sceneId, p.sessionId), t('ed.multiplayerpanel.c42e5b'))}>{t('ed.multiplayerpanel.49e6c6')}</Button>
              <Button variant="danger" disabled={busy} onClick={() => void act(() => apiClient.mpKick(sceneId, p.sessionId, 'kicked by host'), t('ed.multiplayerpanel.017a48'))}>{t('ed.multiplayerpanel.392c60')}</Button>
              <span style={mono}>{p.playerId}</span>
            </div>
          ))}

          <SectionTitle>{t('ed.multiplayerpanel.f18325')}</SectionTitle>
          <div style={{ ...mono, maxHeight: 220, overflowY: 'auto', border: '1px solid var(--aether-border, #333)', borderRadius: 6, padding: 8 }}>
            {entries.length === 0 && <div>{t('ed.multiplayerpanel.c6db27')}</div>}
            {entries.slice().reverse().map((e, i) => (
              <div key={i}>{e.at.slice(11, 19)} [{e.kind}] {e.detail} → {e.result}{e.revision !== undefined ? ` @r${e.revision}` : ''}{e.playerId ? ` (${e.playerId.slice(-6)})` : ''}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
