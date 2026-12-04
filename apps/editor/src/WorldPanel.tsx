// World Builder panel (M3): roads/rivers/bridges/buildings/town + spatial
// audit. Path tools collect points from viewport clicks (store.worldTool).
import { useState } from 'react';
import { Button, NumberInput, SectionTitle, Select, Slider, useToast } from '@aether/editor-ui';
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
    toast.push(ok ? '已建造' : '建造失败（检查地形与点数）', ok ? 'success' : 'danger');
  };

  const buildTown = async () => {
    if (!grid) return;
    setBusy(true);
    const prefix = `town-${Date.now().toString(36)}`;
    const r = await submit('world.generateTown', { prefix, cx: 0, cz: 0, radius: townRadius, seed: townSeed, buildingCount: townCount });
    setBusy(false);
    toast.push(r.status === 'committed' ? '城镇已生成' : `被拒：${r.code}`, r.status === 'committed' ? 'success' : 'danger');
  };

  const placeBuildingAtCenter = async () => {
    setBusy(true);
    const id = `house-${Date.now().toString(36)}`;
    const r = await submit('world.placeBuilding', { entityId: id, x: 15, z: 15, rotationY: 20, width: 7, depth: 6, height: 3.4 });
    setBusy(false);
    toast.push(r.status === 'committed' ? '建筑已放置（15,15）' : `被拒：${r.code}`, r.status === 'committed' ? 'success' : 'danger');
  };

  const runAudit = () => {
    if (!mirror) return;
    const report = auditWorld(mirror);
    setIssues(report.issues);
    const errs = report.issues.filter((i) => i.severity === 'error').length;
    toast.push(report.issues.length === 0 ? '空间检测：无问题' : `检测到 ${report.issues.length} 个问题（${errs} 个错误）`, errs > 0 ? 'danger' : 'success');
  };

  const fixIssue = async (issue: AuditIssue) => {
    // TD-013: one-click fix is a SINGLE transaction (delete + rebuild commit
    // atomically; a failed rebuild leaves the original entity untouched and
    // one Undo restores the pre-fix state).
    const e = mirror?.entities[issue.objectId];
    if (!e) return;
    setBusy(true);
    const tx = useEditor.getState().submitTransaction;
    if (e.components['Road'] && (issue.type === 'ROAD_PIERCED' || issue.type === 'ROAD_STEEP' || issue.type === 'ROAD_TILT')) {
      const road = e.components['Road'];
      await tx([
        { type: 'entity.delete', params: { entityId: e.id } },
        { type: 'world.buildRoad', params: { entityId: e.id, points: road['points'], width: road['width'], surface: road['surface'] } },
      ]);
    } else if (e.components['River']) {
      const river = e.components['River'];
      await tx([
        { type: 'entity.delete', params: { entityId: e.id } },
        { type: 'world.buildRiver', params: { entityId: e.id, points: river['points'], width: river['width'] } },
      ]);
    } else if (e.components['Bridge']) {
      const bridge = e.components['Bridge'];
      await tx([
        { type: 'entity.delete', params: { entityId: e.id } },
        { type: 'world.buildBridge', params: { entityId: e.id, from: bridge['from'], to: bridge['to'], width: bridge['width'] } },
      ]);
    } else if (e.components['Building']) {
      const b = e.components['Building'];
      const pos = (e.components['Transform']?.['position'] ?? { x: 0, z: 0 }) as { x: number; z: number };
      const rot = ((e.components['Transform']?.['rotation'] as { y: number } | undefined)?.y ?? 0);
      await tx([
        { type: 'entity.delete', params: { entityId: e.id } },
        { type: 'world.placeBuilding', params: {
          entityId: e.id, x: pos.x, z: pos.z, rotationY: rot,
          width: b['width'], depth: b['depth'], height: b['height'],
          roofStyle: b['roofStyle'], wallColor: b['wallColor'], roofColor: b['roofColor'],
        } },
      ]);
    } else {
      const pos = (e.components['Transform']?.['position'] ?? { x: 0, z: 0 }) as { x: number; z: number };
      await submit('entity.placeOnTerrain', { entityId: e.id, x: pos.x, z: pos.z });
    }
    setBusy(false);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 10, overflowY: 'auto' }}>
      <SectionTitle>世界建造</SectionTitle>
      {!grid && <div style={{ fontSize: 12, opacity: 0.75 }}>先在「地形」页生成地形。</div>}
      <Field label={`宽度 ${width}m`}><Slider value={width} min={2} max={12} step={0.5} onChange={(v) => { setWidth(v); setWorldTool({ width: v }); }} /></Field>
      <Field label="路面"><Select value={surface} options={[{ value: 'dirt', label: '土路' }, { value: 'stone', label: '石路' }, { value: 'asphalt', label: '沥青' }]} onChange={(v) => { setSurface(v); setWorldTool({ surface: v }); }} /></Field>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant={tool === 'road' ? 'primary' : 'ghost'} onClick={() => startTool('road')} disabled={!grid}>修路</Button>
        <Button variant={tool === 'river' ? 'primary' : 'ghost'} onClick={() => startTool('river')} disabled={!grid}>开河</Button>
        <Button variant={tool === 'bridge' ? 'primary' : 'ghost'} onClick={() => startTool('bridge')} disabled={!grid}>架桥</Button>
        <Button variant={tool === 'lake' ? 'primary' : 'ghost'} onClick={() => startTool('lake')} disabled={!grid}>挖湖</Button>
      </div>
      {tool && (
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          {tool === 'bridge' ? '在视口点击桥的两端（2 个点）' : tool === 'lake' ? '在视口点击湖心（1 个点）' : '在视口依次点击路径点'}，已选 {points.length} 点。
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <Button variant="primary" onClick={finish} disabled={busy || points.length < (tool === 'lake' ? 1 : 2)}>完成建造</Button>
            <Button onClick={() => setWorldTool({ points: [] })}>清除点</Button>
          </div>
        </div>
      )}

      <SectionTitle>城镇生成</SectionTitle>
      <div style={{ display: 'flex', gap: 8 }}>
        <Field label="种子"><NumberInput value={townSeed} onChange={setTownSeed} step={1} /></Field>
        <Field label="半径"><NumberInput value={townRadius} onChange={setTownRadius} step={5} /></Field>
        <Field label="建筑数"><NumberInput value={townCount} onChange={setTownCount} step={1} /></Field>
      </div>
      <Button variant="primary" onClick={buildTown} disabled={busy || !grid}>生成城镇</Button>
      <Button onClick={placeBuildingAtCenter} disabled={busy || !grid}>在 (15,15) 放一栋建筑</Button>

      <SectionTitle>空间质量检测</SectionTitle>
      <Button onClick={runAudit} disabled={!mirror}>运行检测</Button>
      {issues !== null && (
        issues.length === 0
          ? <div style={{ fontSize: 12, color: 'var(--aether-success, #4caf50)' }}>无问题：建筑接地、道路贴地、桥端连接、河流不溢出。</div>
          : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {issues.map((issue, i) => (
                <div key={i} style={{ border: '1px solid var(--aether-border)', borderRadius: 8, padding: 8, fontSize: 12 }}>
                  <div style={{ fontWeight: 600, color: issue.severity === 'error' ? 'var(--aether-danger, #e57373)' : 'var(--aether-warning, #ffb74d)' }}>
                    {issue.type} · {issue.objectId}
                  </div>
                  <div style={{ opacity: 0.8 }}>({issue.x.toFixed(1)}, {issue.z.toFixed(1)}) {issue.evidence}</div>
                  <div style={{ opacity: 0.65 }}>修复建议：{issue.fix}</div>
                  <Button onClick={() => void fixIssue(issue)} disabled={busy}>一键修复</Button>
                </div>
              ))}
            </div>
          )
      )}
    </div>
  );
}
