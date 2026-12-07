// M28 disaster-recovery panel: project backups (create/verify/drill/
// restore/prune) on M18 mechanisms. Restore always saves the current
// state as a recovery point first (server-side contract) and keeps
// post-backup permission revocations revoked; the panel surfaces the
// recovery point, per-scene outcomes, and any unfinished-restore
// journal so an interrupted restore is explicit, never silent.
import { useEffect, useState } from 'react';
import {
  Badge, Button, SectionTitle, StatusBadge, TextInput, t, useI18n, useToast,
} from '@aether/editor-ui';
import {
  apiClient, type BackupDrillInfo, type BackupListEntryInfo,
  type BackupRestoreInfo, type BackupVerifyInfo, type RestoreJournalInfo,
} from './api.js';
import { useEditor } from './store.js';

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}

export function BackupPanel() {
  useI18n();
  const toast = useToast();
  const projectId = useEditor((s) => s.projectId);
  const revision = useEditor((s) => s.revision);
  const [backups, setBackups] = useState<BackupListEntryInfo[]>([]);
  const [journal, setJournal] = useState<RestoreJournalInfo | null>(null);
  const [label, setLabel] = useState('');
  const [keepLast, setKeepLast] = useState('3');
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);
  const [confirmPrune, setConfirmPrune] = useState(false);
  const [verifyResult, setVerifyResult] = useState<BackupVerifyInfo | null>(null);
  const [drillResult, setDrillResult] = useState<BackupDrillInfo | null>(null);
  const [restoreResult, setRestoreResult] = useState<BackupRestoreInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    if (!projectId) return;
    try {
      const r = await apiClient.backups(projectId);
      setBackups(r.backups);
      setJournal(r.journal);
      setError('');
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => { void load(); }, [projectId, revision]);

  useEffect(() => {
    (window as unknown as Record<string, unknown>)['__aetherBackups'] = {
      backups: () => backups,
      journal: () => journal,
      restoreResult: () => restoreResult,
      verifyResult: () => verifyResult,
      drillResult: () => drillResult,
      error: () => error,
      reload: () => load(),
    };
  }, [backups, journal, restoreResult, verifyResult, drillResult, error]);

  const run = async (fn: () => Promise<void>) => {
    if (!projectId || busy) return;
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const create = () => run(async () => {
    const r = await apiClient.backupCreate(projectId!, label || 'backup');
    toast.push(t('bak.createDone', { backupId: r.manifest.backupId }));
    setLabel('');
  });

  const verify = (backupId: string) => run(async () => {
    const r = await apiClient.backupVerify(projectId!, backupId);
    setVerifyResult(r.verify);
    toast.push(r.ok ? t('bak.verifyOk') : t('bak.verifyFailed'));
  });

  const drill = (backupId: string) => run(async () => {
    const r = await apiClient.backupDrill(projectId!, backupId);
    setDrillResult(r.result);
    toast.push(r.ok ? t('bak.drillOk') : t('bak.drillFailed'));
  });

  const restore = (backupId: string) => run(async () => {
    const r = await apiClient.backupRestore(projectId!, backupId);
    setRestoreResult(r.result);
    setConfirmRestore(null);
    toast.push(r.ok ? t('bak.restoreDone') : t('bak.restorePartial'));
  });

  const rollbackRestore = () => run(async () => {
    const r = await apiClient.backupRollbackRestore(projectId!);
    toast.push(r.result.message);
  });

  const prune = () => run(async () => {
    const n = Number.parseInt(keepLast, 10);
    const r = await apiClient.backupPrune(projectId!, Number.isFinite(n) ? n : 0);
    setConfirmPrune(false);
    toast.push(r.ok
      ? t('bak.pruneDone', { deleted: r.result.deletedBackups.length, bytes: fmtBytes(r.result.freedBytes) })
      : r.result.message);
  });

  if (!projectId) return <div style={{ padding: 12, fontSize: 12 }}>{t('bak.noProject')}</div>;

  return (
    <div style={{ marginTop: 12, padding: '0 4px' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <SectionTitle>{t('bak.title')}</SectionTitle>
        <Button onClick={() => void load()}>{t('bak.refresh')}</Button>
      </div>
      {error && <div style={{ color: 'var(--aether-danger)', fontSize: 12 }}>{error}</div>}
      {journal && (
        <div style={{ border: '1px solid var(--aether-warning)', padding: 8, margin: '8px 0', fontSize: 12 }}>
          <strong>{t('bak.journalTitle')}</strong>
          <div>{t('bak.journalBody', { restoreId: journal.restoreId, backupId: journal.backupId })}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <Button disabled={busy} onClick={() => void restore(journal.backupId)}>{t('bak.resumeRestore')}</Button>
            <Button disabled={busy} onClick={() => void rollbackRestore()}>{t('bak.rollbackRestore')}</Button>
          </div>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <TextInput value={label} placeholder={t('bak.labelPlaceholder')} onChange={(v) => setLabel(v)} />
        <Button disabled={busy} onClick={() => void create()}>{t('bak.create')}</Button>
      </div>
      {backups.length === 0 && <div style={{ fontSize: 12 }}>{t('bak.empty')}</div>}
      {[...backups].reverse().map((b) => (
        <div key={b.backupId} style={{ borderTop: '1px solid var(--aether-border)', padding: '6px 0', fontSize: 12 }}>
          {b.manifest ? (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <strong>{b.backupId}</strong>
                <Badge>{b.manifest.kind}</Badge>
                <span>{b.manifest.label}</span>
                <span style={{ color: 'var(--aether-text-muted)' }}>{b.manifest.createdAt.slice(0, 19).replace('T', ' ')} · {b.manifest.actor}</span>
                {b.manifest.partial && <StatusBadge status="warning">{t('bak.partial')}</StatusBadge>}
              </div>
              <div style={{ color: 'var(--aether-text-muted)' }}>
                {b.manifest.scenes.length} {t('bak.scenes')}
                {b.manifest.versionRef && <> · {t('bak.anchoredVersion')} v{b.manifest.versionRef.version}</>}
                {' '}· {t('bak.stored')} {fmtBytes(b.manifest.storedBytes)}
                {b.manifest.dedupedBytes > 0 && <> · {t('bak.deduped')} {fmtBytes(b.manifest.dedupedBytes)}</>}
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                <Button disabled={busy} onClick={() => void verify(b.backupId)}>{t('bak.verify')}</Button>
                <Button disabled={busy} onClick={() => void drill(b.backupId)}>{t('bak.drill')}</Button>
                {confirmRestore === b.backupId ? (
                  <>
                    <span>{t('bak.restoreConfirm', { backupId: b.backupId })}</span>
                    <Button disabled={busy} onClick={() => void restore(b.backupId)}>{t('bak.restoreYes')}</Button>
                    <Button onClick={() => setConfirmRestore(null)}>{t('bak.cancel')}</Button>
                  </>
                ) : (
                  <Button disabled={busy} onClick={() => setConfirmRestore(b.backupId)}>{t('bak.restore')}</Button>
                )}
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <strong>{b.backupId}</strong>
              <StatusBadge status="error">{t('bak.corrupt')}</StatusBadge>
              <span style={{ color: 'var(--aether-text-muted)' }}>{b.corrupt}</span>
            </div>
          )}
        </div>
      ))}
      {verifyResult && (
        <div style={{ marginTop: 10, fontSize: 12, borderTop: '1px solid var(--aether-border)', paddingTop: 8 }}>
          <SectionTitle>{t('bak.verify')}: {verifyResult.backupId}</SectionTitle>
          <div>{verifyResult.ok
            ? <StatusBadge status="ok">{t('bak.verifyOk')}</StatusBadge>
            : <StatusBadge status="error">{t('bak.verifyFailed')}</StatusBadge>}
            {verifyResult.compat && <> · {t('bak.compat')}: {verifyResult.compat.verdict}</>}
          </div>
          {verifyResult.scenes.map((s) => (
            <div key={s.sceneId}>{s.sceneId}: {s.ok ? `ok r${s.revision} ${s.stateHash?.slice(0, 12)}` : s.errors.join('; ')}</div>
          ))}
          {verifyResult.errors.length > 0 && (
            <div style={{ color: 'var(--aether-danger)' }}>{t('bak.errors')}: {verifyResult.errors.join('; ')}</div>
          )}
        </div>
      )}
      {drillResult && (
        <div style={{ marginTop: 10, fontSize: 12, borderTop: '1px solid var(--aether-border)', paddingTop: 8 }}>
          <SectionTitle>{t('bak.drill')}: {drillResult.backupId}</SectionTitle>
          <div>{drillResult.ok
            ? <StatusBadge status="ok">{t('bak.drillOk')}</StatusBadge>
            : <StatusBadge status="error">{t('bak.drillFailed')}</StatusBadge>}
          </div>
          {drillResult.scenes.map((s) => (
            <div key={s.sceneId}>{s.sceneId}: {s.ok ? `ok r${s.revision} ${s.stateHash?.slice(0, 12)}` : s.error}</div>
          ))}
        </div>
      )}
      {restoreResult && (
        <div style={{ marginTop: 10, fontSize: 12, borderTop: '1px solid var(--aether-border)', paddingTop: 8 }}>
          <SectionTitle>{t('bak.restore')}: {restoreResult.backupId}</SectionTitle>
          <div>{restoreResult.ok
            ? <StatusBadge status="ok">{t('bak.restoreDone')}</StatusBadge>
            : <StatusBadge status="warning">{t('bak.restorePartial')}</StatusBadge>}
          </div>
          {restoreResult.recoveryPointBackupId && (
            <div>{t('bak.recoveryPoint')}: {restoreResult.recoveryPointBackupId}</div>
          )}
          {restoreResult.scenes.map((s) => (
            <div key={s.sceneId}>
              {s.sceneId}: {s.status === 'restored' ? t('bak.sceneRestored') : s.status === 'failed' ? t('bak.sceneFailed') : t('bak.sceneSkipped')}
              {s.tombstonesApplied.length > 0 && <> · {s.tombstonesApplied.length} {t('bak.tombstones')}</>}
              {s.grantsAfterBackupNotRestored.length > 0 && <> · {s.grantsAfterBackupNotRestored.length} {t('bak.notRestoredGrants')}</>}
              {s.error && <> · {s.error}</>}
            </div>
          ))}
          {restoreResult.scenesNotInBackup.length > 0 && (
            <div>{restoreResult.scenesNotInBackup.length} {t('bak.notInBackup')}: {restoreResult.scenesNotInBackup.join(', ')}</div>
          )}
        </div>
      )}
      <div style={{ marginTop: 10, fontSize: 12, borderTop: '1px solid var(--aether-border)', paddingTop: 8 }}>
        <SectionTitle>{t('bak.pruneTitle')}</SectionTitle>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span>{t('bak.keepLast')}</span>
          <TextInput value={keepLast} onChange={(v) => setKeepLast(v)} />
          {confirmPrune ? (
            <>
              <span>{t('bak.pruneConfirm', { count: keepLast })}</span>
              <Button disabled={busy} onClick={() => void prune()}>{t('bak.pruneYes')}</Button>
              <Button onClick={() => setConfirmPrune(false)}>{t('bak.cancel')}</Button>
            </>
          ) : (
            <Button disabled={busy} onClick={() => setConfirmPrune(true)}>{t('bak.prune')}</Button>
          )}
        </div>
      </div>
    </div>
  );
}
