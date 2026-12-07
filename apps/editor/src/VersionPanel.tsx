// M18 version panel: project version snapshots, diffs, audit trail and
// non-destructive rollback. Rollback always preserves the current state
// as a new version first (server-side contract); the panel surfaces the
// preserved version so newer work is never silently lost.
import { useEffect, useState } from 'react';
import {
  Badge, Button, SectionTitle, StatusBadge, TextInput, t, useI18n, useToast,
} from '@aether/editor-ui';
import {
  apiClient, type ProjectDiffInfo, type ProjectOpenAssessmentInfo,
  type VersionAuditRecord, type VersionInfoResult, type VersionManifestInfo,
} from './api.js';
import { useEditor } from './store.js';

export function VersionPanel() {
  useI18n();
  const toast = useToast();
  const projectId = useEditor((s) => s.projectId);
  const revision = useEditor((s) => s.revision);
  const [info, setInfo] = useState<VersionInfoResult | null>(null);
  const [versions, setVersions] = useState<VersionManifestInfo[]>([]);
  const [projectOpen, setProjectOpen] = useState<ProjectOpenAssessmentInfo | null>(null);
  const [audit, setAudit] = useState<{ ok: boolean; count: number } | null>(null);
  const [records, setRecords] = useState<VersionAuditRecord[]>([]);
  const [diff, setDiff] = useState<ProjectDiffInfo | null>(null);
  const [diffFrom, setDiffFrom] = useState<number | null>(null);
  const [label, setLabel] = useState('');
  const [confirmRollback, setConfirmRollback] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    if (!projectId) return;
    try {
      const [vi, vs, au] = await Promise.all([
        apiClient.versionInfo(),
        apiClient.versions(projectId),
        apiClient.versionAudit(projectId),
      ]);
      setInfo(vi);
      setVersions(vs.versions);
      setProjectOpen(vs.projectOpen);
      setAudit(au.verify);
      setRecords([...au.records].reverse().slice(0, 12));
      setError('');
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => { void load(); }, [projectId, revision]);

  useEffect(() => {
    (window as unknown as Record<string, unknown>)['__aetherVersions'] = {
      versions: () => versions,
      info: () => info,
      projectOpen: () => projectOpen,
      reload: () => load(),
    };
  }, [versions, info, projectOpen]);

  const snapshot = async () => {
    if (!projectId || busy) return;
    setBusy(true);
    try {
      const r = await apiClient.versionSnapshot(projectId, label || 'snapshot');
      toast.push(t('ver.snapshotDone', { version: r.manifest.version }));
      setLabel('');
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const rollback = async (target: number) => {
    if (!projectId || busy) return;
    setBusy(true);
    try {
      const r = await apiClient.versionRollback(projectId, target);
      toast.push(r.result.message);
      setConfirmRollback(null);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const showDiff = async (to: number) => {
    if (!projectId) return;
    const from = diffFrom ?? versions.filter((v) => v.version < to).at(-1)?.version;
    if (from === undefined) return;
    try {
      const r = await apiClient.versionDiff(projectId, from, to);
      setDiff(r.diff);
    } catch (e) {
      setError(String(e));
    }
  };

  if (!projectId) return <div style={{ padding: 12, fontSize: 12 }}>{t('ver.noProject')}</div>;

  return (
    <div style={{ marginTop: 12, padding: '0 4px' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <SectionTitle>{t('ver.title')}</SectionTitle>
        <Button onClick={() => void load()}>{t('ver.refresh')}</Button>
      </div>
      {error && <div style={{ color: 'var(--aether-danger)', fontSize: 12 }}>{error}</div>}
      {info && (
        <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', margin: '4px 0 8px' }}>
          <div>
            {t('ver.engine')} {info.engine} · SDK {info.sdk} · {t('ver.dbSchema')} v{info.dbSchema.version}
            {audit && <> · {t('ver.audit')}: {audit.ok
              ? <StatusBadge status="ok">{t('ver.auditOk')} ({audit.count})</StatusBadge>
              : <StatusBadge status="error">{t('ver.auditBroken')}</StatusBadge>}</>}
          </div>
          <div>
            {t('ver.nextFeature')} {info.versionRule.nextFeature} · {t('ver.nextPatch')} {info.versionRule.nextPatch}
            {projectOpen && <> · {t('ver.openVerdict')}: <StatusBadge status={projectOpen.verdict === 'COMPATIBLE' ? 'ok' : projectOpen.verdict === 'MIGRATION_REQUIRED' ? 'warning' : 'error'}>{
              projectOpen.verdict === 'COMPATIBLE' ? t('ver.verdictCompatible')
                : projectOpen.verdict === 'MIGRATION_REQUIRED' ? t('ver.verdictMigration')
                  : projectOpen.verdict === 'UNKNOWN_FORMAT' ? t('ver.verdictUnknown')
                    : t('ver.verdictIncompatible')
            }</StatusBadge></>}
          </div>
          {projectOpen && projectOpen.verdict !== 'COMPATIBLE' && (
            <div>{projectOpen.reason}</div>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <TextInput value={label} placeholder={t('ver.labelPlaceholder')} onChange={(v) => setLabel(v)} />
        <Button disabled={busy} onClick={() => void snapshot()}>{t('ver.snapshot')}</Button>
      </div>
      {versions.length === 0 && <div style={{ fontSize: 12 }}>{t('ver.empty')}</div>}
      {[...versions].reverse().map((v) => (
        <div key={v.version} style={{ borderTop: '1px solid var(--aether-border)', padding: '6px 0', fontSize: 12 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <strong>v{v.version}</strong>
            <Badge>{v.kind}</Badge>
            <span>{v.label}</span>
            <span style={{ color: 'var(--aether-text-muted)' }}>{v.createdAt.slice(0, 19).replace('T', ' ')} · {v.actor}</span>
          </div>
          <div style={{ color: 'var(--aether-text-muted)' }}>
            {v.scenes.length} {t('ver.scenes')} · {v.assetCount} {t('ver.assets')} · {t('ver.engine')} {v.engineVersion}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <Button onClick={() => { setDiffFrom(null); void showDiff(v.version); }}>{t('ver.diffPrev')}</Button>
            {confirmRollback === v.version ? (
              <>
                <span>{t('ver.rollbackConfirm', { version: v.version })}</span>
                <Button disabled={busy} onClick={() => void rollback(v.version)}>{t('ver.rollbackYes')}</Button>
                <Button onClick={() => setConfirmRollback(null)}>{t('ver.cancel')}</Button>
              </>
            ) : (
              <Button onClick={() => setConfirmRollback(v.version)}>{t('ver.rollback')}</Button>
            )}
          </div>
        </div>
      ))}
      {diff && (
        <div style={{ marginTop: 10, fontSize: 12, borderTop: '1px solid var(--aether-border)', paddingTop: 8 }}>
          <SectionTitle>{t('ver.diffTitle', { from: diff.fromVersion, to: diff.toVersion })}</SectionTitle>
          {diff.identical && <div>{t('ver.identical')}</div>}
          {diff.scenesAdded.map((id) => <div key={`a${id}`}>+ {id}</div>)}
          {diff.scenesRemoved.map((id) => <div key={`r${id}`}>− {id}</div>)}
          {diff.scenesChanged.map((d) => (
            <div key={d.sceneId}>
              ~ {d.sceneId}: +{d.entitiesAdded.length} −{d.entitiesRemoved.length} ~{d.entitiesChanged.length}
              {d.settingsChanged.length > 0 && <> · {t('ver.settings')}: {d.settingsChanged.join(', ')}</>}
              {d.terrainChanged && <> · {t('ver.terrain')}</>}
            </div>
          ))}
          {diff.assetsChanged.map((a) => (
            <div key={a.logicalName}>~ {a.logicalName}: v{a.from.version} → v{a.to.version}</div>
          ))}
        </div>
      )}
      {records.length > 0 && (
        <div style={{ marginTop: 10, fontSize: 12 }}>
          <SectionTitle>{t('ver.auditTitle')}</SectionTitle>
          {records.map((r) => (
            <div key={r.seq} style={{ color: 'var(--aether-text-muted)' }}>
              #{r.seq} {r.ts.slice(0, 19).replace('T', ' ')} {r.actor} {r.action} {r.subject} {String(r.fromVersion)} → {String(r.toVersion)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
