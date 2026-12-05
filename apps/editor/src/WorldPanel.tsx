// World Builder panel (M3): roads/rivers/bridges/buildings/town + spatial
// audit. Path tools collect points from viewport clicks (store.worldTool).
import { buildFixCommands } from './worldFix.js';
import { useState } from 'react';
import {
  Button, NumberInput, SectionTitle, Select, Slider, useToast, t, useI18n, StatusBadge } from '@aether/editor-ui';
import { auditWorld, type AuditIssue } from '@aether/engine-core';
import { useEditor, type WorldTool } from './store.js';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
      <span style={{ opacity: 0.75 }}>{label}</span>
      {children}
    </label>
  );
}

export function WorldPanel() {
  useI18n(); // M35: re-render on locale change
  const mirror = useEditor((s) => s.mirror);
  const submit = useEditor((s) => s.submit);
  const worldTool = useEditor((s) => s.worldTool);
  const setWorldTool = useEditor((s) => s.setWorldTool);
  const finishWorldPath = useEditor((s) => s.finishWorldPath);
  const toast = useToast();
  const [width, setWidth] = useState(5);
  const [surface, setSurface] = useState('dirt');
  const [townSeed, setTownSeed] = useState(3);
  const [townRadius, setTownRadius] = useState(55);
  const [townCount, setTownCount] = useState(9);
  const [issues, setIssues] = useState<AuditIssue[] | null>(null);
  const [busy, setBusy] = useState(false);

  const grid = mirror?.terrain.grid;
  const tool = worldTool.tool;
  const points = worldTool.points;

  const startTool = (t: WorldTool) => {
    setWorldTool({ tool: tool === t ? null : t, points: [], width, surface });
  };

  const finish = async () => {
    setBusy(true);
    const ok = await finishWorldPath();
    setBusy(false);
    toast.push(ok ? t('ed.worldpanel.ccae20') : t('ed.worldpanel.bf47e3'), ok ? 'success' : 'danger');
  };

  const buildTown = async () => {
    if (!grid) return;
    setBusy(true);
    const prefix = `town-${Date.now().toString(36)}`;
    const r = await submit('world.generateTown', { prefix, cx: 0, cz: 0, radius: townRadius, seed: townSeed, buildingCount: townCount });
    setBusy(false);
    toast.push(r.status === 'committed' ? t('ed.worldpanel.b93738') : t('ed.worldpanel.9d15c2', { a0: r.code }), r.status === 'committed' ? 'success' : 'danger');
  };

  const placeBuildingAtCenter = async () => {
    setBusy(true);
    const id = `house-${Date.now().toString(36)}`;
    const r = await submit('world.placeBuilding', { entityId: id, x: 15, z: 15, rotationY: 20, width: 7, depth: 6, height: 3.4 });
    setBusy(false);
    toast.push(r.status === 'committed' ? t('ed.worldpanel.7b6c5e') : t('ed.worldpanel.9d15c2', { a0: r.code }), r.status === 'committed' ? 'success' : 'danger');
  };

  const runAudit = () => {
    if (!mirror) return;
    const report = auditWorld(mirror);
    setIssues(report.issues);
    const errs = report.issues.filter((i) => i.severity === 'error').length;
    toast.push(report.issues.length === 0 ? t('ed.worldpanel.86d92a') : t('ed.worldpanel.021f22', { a0: report.issues.length, a1: errs }), errs > 0 ? 'danger' : 'success');
  };

  const fixIssue = async (issue: AuditIssue) => {
    // TD-013: one-click fix is a SINGLE transaction via buildFixCommands
    // (delete + rebuild commit atomically; one Undo restores pre-fix state).
    if (!mirror) return;
    const cmds = buildFixCommands(issue, mirror);
    if (!cmds) return;
    setBusy(true);
    if (cmds.length === 1) await submit(cmds[0]!.type, cmds[0]!.params);
    else await useEditor.getState().submitTransaction(cmds);
    setBusy(false);
  };


  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 10, overflowY: 'auto' }}>
      <SectionTitle>{t('ed.worldpanel.5a9a80')}</SectionTitle>
      {!grid && <div style={{ fontSize: 12, opacity: 0.75 }}>{t('ed.worldpanel.bc3961')}</div>}
      <Field label={t('ed.worldpanel.360ea5', { a0: width })}><Slider value={width} min={2} max={12} step={0.5} onChange={(v) => { setWidth(v); setWorldTool({ width: v }); }} /></Field>
      <Field label={t('ed.worldpanel.fd7918')}><Select value={surface} options={[{ value: 'dirt', label: t('ed.worldpanel.e41f8f') }, { value: 'stone', label: t('ed.worldpanel.f46472') }, { value: 'asphalt', label: t('ed.worldpanel.b10eb4') }]} onChange={(v) => { setSurface(v); setWorldTool({ surface: v }); }} /></Field>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant={tool === 'road' ? 'primary' : 'ghost'} onClick={() => startTool('road')} disabled={!grid}>{t('ed.worldpanel.97de3e')}</Button>
        <Button variant={tool === 'river' ? 'primary' : 'ghost'} onClick={() => startTool('river')} disabled={!grid}>{t('ed.worldpanel.de683a')}</Button>
        <Button variant={tool === 'bridge' ? 'primary' : 'ghost'} onClick={() => startTool('bridge')} disabled={!grid}>{t('ed.worldpanel.5298b5')}</Button>
        <Button variant={tool === 'lake' ? 'primary' : 'ghost'} onClick={() => startTool('lake')} disabled={!grid}>{t('ed.worldpanel.264144')}</Button>
      </div>
      {tool && (
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          {tool === 'bridge' ? t('ed.worldpanel.26a344') : tool === 'lake' ? t('ed.worldpanel.366746') : t('ed.worldpanel.27ff28')}{t('ed.worldpanel.8701b4')} {points.length} {t('ed.worldpanel.93f6e8')}
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <Button variant="primary" onClick={finish} disabled={busy || points.length < (tool === 'lake' ? 1 : 2)}>{t('ed.worldpanel.f9c7a8')}</Button>
            <Button onClick={() => setWorldTool({ points: [] })}>{t('ed.worldpanel.12b0b2')}</Button>
          </div>
        </div>
      )}

      <SectionTitle>{t('ed.worldpanel.461167')}</SectionTitle>
      <div style={{ display: 'flex', gap: 8 }}>
        <Field label={t('ed.worldpanel.49e809')}><NumberInput value={townSeed} onChange={setTownSeed} step={1} /></Field>
        <Field label={t('ed.worldpanel.b29ee1')}><NumberInput value={townRadius} onChange={setTownRadius} step={5} /></Field>
        <Field label={t('ed.worldpanel.3df4ef')}><NumberInput value={townCount} onChange={setTownCount} step={1} /></Field>
      </div>
      <Button variant="primary" onClick={buildTown} disabled={busy || !grid}>{t('ed.worldpanel.1f3058')}</Button>
      <Button onClick={placeBuildingAtCenter} disabled={busy || !grid}>{t('ed.worldpanel.42faa0')}</Button>

      <SectionTitle>{t('ed.worldpanel.7a072d')}</SectionTitle>
      <Button onClick={runAudit} disabled={!mirror}>{t('ed.worldpanel.8c97ff')}</Button>
      {issues !== null && (
        issues.length === 0
          ? <div style={{ fontSize: 12, color: 'var(--aether-success, #4caf50)' }}>{t('ed.worldpanel.9db047')}</div>
          : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {issues.map((issue, i) => (
                <div key={i} style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8, fontSize: 12 }}>
                  <div style={{ fontWeight: 600, display: 'flex', gap: 6, alignItems: 'center' }}>
                    <StatusBadge status={issue.severity === 'error' ? 'error' : 'warning'}>{issue.severity}</StatusBadge>
                    <span>{issue.type} · {issue.objectId}</span>
                  </div>
                  <div style={{ opacity: 0.8 }}>({issue.x.toFixed(1)}, {issue.z.toFixed(1)}) {issue.evidence}</div>
                  <div style={{ opacity: 0.65 }}>{t('ed.worldpanel.fe5244')}{issue.fix}</div>
                  <Button onClick={() => void fixIssue(issue)} disabled={busy}>{t('ed.worldpanel.438876')}</Button>
                </div>
              ))}
            </div>
          )
      )}
    </div>
  );
}
