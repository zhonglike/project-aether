// Non-intrusive "update available" notice. Reads GET /api/update-status
// (written by `aether update-check` at engine startup). Shows nothing when
// up to date, when the check was skipped, or when the endpoint is absent
// (static preview). Dismissal is remembered per latest-version in memory
// only — the next startup check decides again.
import { useEffect, useState } from 'react';
import { Button, useI18n } from '@aether/editor-ui';

interface UpdateStatus {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  url: string | null;
}

let dismissedFor: string | null = null;

export function UpdateBanner() {
  const { t } = useI18n();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/update-status')
      .then(async (r) => (r.ok ? (await r.json()) as { available?: boolean; status?: UpdateStatus | null } : null))
      .then((body) => {
        if (!alive || !body?.status) return;
        if (body.status.updateAvailable && dismissedFor !== body.status.latest) setStatus(body.status);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  if (!status || dismissed) return null;
  const detail = t('update.detail')
    .replace('{current}', status.current)
    .replace('{latest}', status.latest ?? status.current);
  return (
    <div
      data-testid="update-banner"
      style={{
        display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px',
        borderBottom: '1px solid var(--aether-border)', background: 'var(--aether-bg-active)',
        fontSize: 13,
      }}
    >
      <strong>{t('update.available')}</strong>
      <span style={{ color: 'var(--aether-text-muted)' }}>{detail}</span>
      <span style={{ flex: 1 }} />
      {status.url ? (
        <a href={status.url} target="_blank" rel="noreferrer" style={{ color: 'var(--aether-accent, inherit)' }}>
          {t('update.view')}
        </a>
      ) : null}
      <Button
        onClick={() => {
          dismissedFor = status.latest;
          setDismissed(true);
        }}
      >
        {t('update.dismiss')}
      </Button>
    </div>
  );
}
