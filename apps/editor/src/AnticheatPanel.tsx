// G13 anti-cheat panel (2.3.0): server-authoritative validation,
// input integrity, anomaly detection and auditable disposition for
// the M34 session host. Shows health (DEGRADED fails competitive
// closed), active rule-set version, per-identity disposition
// ladder state, and the hash-chained evidence log. Admin actions:
// confirm a pending-review ban, overturn a ban on appeal, export
// a player's evidence package for independent replay. Rules are
// supplied at session start (Multiplayer panel / mpStart body);
// this panel never edits live rules silently — a rule change is a
// new versioned rule set applied on restart, so evidence always
// binds the version that produced it.
import { useEffect, useState } from 'react';
import { Badge, Button, SectionTitle, useToast, t, useI18n } from '@aether/editor-ui';
import {
  apiClient, type AnticheatEvidenceEntry, type AnticheatStatus,
} from './api.js';
import { useEditor } from './store.js';

const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace', fontSize: 11, wordBreak: 'break-all' };
const row: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0',
  borderBottom: '1px solid rgba(128,128,128,0.15)', fontSize: 12,
};

function levelTone(level: string): 'success' | 'warning' | 'danger' | 'default' {
  if (level === 'ban' || level === 'ban-pending-review') return 'danger';
  if (level === 'kick' || level === 'warn') return 'warning';
  if (level === 'rate-limit') return 'default';
  return 'success';
}

export function AnticheatPanel(): React.JSX.Element {
  useI18n();
  const sceneId = useEditor((s) => s.sceneId);
  const toast = useToast();
  const [status, setStatus] = useState<AnticheatStatus | null>(null);
  const [entries, setEntries] = useState<AnticheatEvidenceEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    if (!sceneId) return;
    try {
      const r = await apiClient.mpAnticheat(sceneId);
      setStatus(r.anticheat);
      if (r.anticheat.enabled) {
        const ev = await apiClient.mpAnticheatEvidence(sceneId, 40);
        setEntries(ev.entries);
      } else {
        setEntries([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  const act = async (fn: () => Promise<unknown>, okMsg: string): Promise<void> => {
    if (!sceneId) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast.push(okMsg, 'success');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportEvidence = (acId: string): Promise<void> => act(async () => {
    const r = await apiClient.mpAnticheatExport(sceneId!, acId);
    const blob = new Blob([JSON.stringify(r.package, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anticheat-evidence-${acId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, t('ac.exported'));

  if (!sceneId) return <div style={{ padding: 12, fontSize: 12 }}>{t('ac.noScene')}</div>;

  return (
    <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
      <SectionTitle>{t('panel.anticheat')}</SectionTitle>
      <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 8 }}>{t('ac.intro')}</div>
      {error && <div style={{ color: '#e5534b', fontSize: 12, marginBottom: 8 }}>{error}</div>}
      {!status?.enabled ? (
        <div style={{ fontSize: 12 }}>{t('ac.disabled')}</div>
      ) : (
        <>
          <div style={row}>
            <span>{t('ac.health')}</span>
            <Badge tone={status.health === 'HEALTHY' ? 'success' : 'danger'}>{status.health}</Badge>
            <span>{t('ac.competitive')}</span>
            <Badge tone={status.competitiveAllowed ? 'success' : 'danger'}>
              {status.competitiveAllowed ? t('ac.allowed') : t('ac.closed')}
            </Badge>
            {status.competitive && <Badge>{t('ac.competitiveMode')}</Badge>}
          </div>
          <div style={row}>
            <span>{t('ac.rules')}</span>
            <span style={mono}>{status.ruleSetVersion ?? '—'}</span>
            <span>{t('ac.evidence')}</span>
            <span>{status.evidenceRecords ?? 0}</span>
            <Badge tone={status.evidenceChainOk ? 'success' : 'danger'}>
              {status.evidenceChainOk ? t('ac.chainOk') : t('ac.chainBroken')}
            </Badge>
          </div>
          {(status.errors ?? []).length > 0 && (
            <div style={{ color: '#e5534b', fontSize: 12, margin: '6px 0' }}>
              {(status.errors ?? []).join('; ')}
            </div>
          )}
          <SectionTitle>{t('ac.dispositions')}</SectionTitle>
          {(status.dispositions ?? []).length === 0 && (
            <div style={{ fontSize: 12, opacity: 0.7 }}>{t('ac.noDispositions')}</div>
          )}
          {(status.dispositions ?? []).map((d) => (
            <div key={d.acId} style={row}>
              <span style={{ minWidth: 90 }}>{d.name}</span>
              <Badge tone={levelTone(d.level)}>{d.level}</Badge>
              {d.online ? <Badge>{t('ac.online')}</Badge> : <Badge>{t('ac.offline')}</Badge>}
              {d.pendingReview && (
                <Button disabled={busy} onClick={() => void act(
                  () => apiClient.mpAnticheatConfirmBan(sceneId, d.acId), t('ac.banConfirmed'),
                )}>{t('ac.confirmBan')}</Button>
              )}
              {d.banned && (
                <Button disabled={busy} onClick={() => void act(
                  () => apiClient.mpAnticheatOverturn(sceneId, d.acId), t('ac.overturned'),
                )}>{t('ac.overturn')}</Button>
              )}
              <Button disabled={busy} onClick={() => void exportEvidence(d.acId)}>{t('ac.export')}</Button>
            </div>
          ))}
          <SectionTitle>{t('ac.evidenceLog')}</SectionTitle>
          {entries.length === 0 && <div style={{ fontSize: 12, opacity: 0.7 }}>{t('ac.noEvidence')}</div>}
          {[...entries].reverse().map((e) => (
            <div key={e.id} style={row}>
              <span style={mono}>{e.id}</span>
              <span>{new Date(e.atMs).toLocaleTimeString()}</span>
              <span>{e.playerId.replace(/^name:/, '')}</span>
              <span>{e.kind}</span>
              <Badge tone={e.verdict.startsWith('AC_') ? 'warning' : 'default'}>{e.verdict}</Badge>
              <span style={{ ...mono, opacity: 0.7 }}>{e.ruleSetVersion}</span>
            </div>
          ))}
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 10 }}>{t('ac.rulesNote')}</div>
        </>
      )}
    </div>
  );
}
