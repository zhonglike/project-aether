// G8 RTS data panel (2.3.0 U5): map / tower / wave / economy
// database display with bounded draft editing, live match state
// (phase, gold, base HP, wave, pathVersion), and match
// operations driven through M0 commands (rts.buildTower /
// rts.sellTower / rts.upgradeTower / rts.startWave / rts.pause /
// rts.resume / rts.settleMatch / rts.setDatabase). Every
// author-state change goes through M0; the panel reads the
// mirror's RtsMatch anchor and never writes match state
// directly. Placement is previewed with the core-consistent
// previewTowerPlacement (same pathfinding the core build rule
// uses): out-of-bounds / blocked / would-block / unaffordable
// placements are marked red immediately and block the build;
// core rejections surface the core error message verbatim.
// Editor authoring capability and player runtime capability are
// registered separately (bridge #41 requirement). Local RTS
// only — no networked/competitive RTS entry exists here
// (pending G13).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, NumberInput, SectionTitle, Select, t, useI18n, useToast } from '@aether/editor-ui';
import {
  maxTowerLevel, rtsAnchorOfScene, rtsCellCoords, towerDefOf, towerInvestedAtLevel,
  towerStatsAtLevel, validateRtsDatabase,
  type RtsDatabase, type RtsMatchState,
} from '@aether/engine-core';
import { previewTowerPlacement } from '@aether/rts';
import { useEditor } from './store.js';

type Authored = (type: string, params: Record<string, unknown>) => Promise<boolean>;

function starterDatabase(): RtsDatabase {
  // 10x8 starter map: spawn west, base east, one wall column
  // with a two-cell gap so the route bends through the middle.
  const blocked: number[] = [];
  for (let y = 0; y < 8; y++) {
    if (y === 3 || y === 4) continue;
    blocked.push(y * 10 + 5);
  }
  return {
    map: { width: 10, height: 8, blockedCells: blocked, spawnCells: [30], baseCells: [39] },
    towers: [{
      id: 'starter-arrow', name: 'Starter Arrow', cost: 40, range: 2.5, damage: 8,
      fireIntervalSteps: 30, projectileSpeed: 12, sellRefundRatio: 0.7,
      levels: [{ cost: 35, damage: 14, range: 2.8, fireIntervalSteps: 26 }],
    }],
    enemies: [{ id: 'starter-grunt', hp: 30, speed: 0.02, reward: 6, baseDamage: 1 }],
    waves: [{ id: 'wave-1', groups: [{ enemyId: 'starter-grunt', count: 6, intervalSteps: 45, spawnIndex: 0 }] }],
    economy: { startGold: 160, baseHp: 20, waveClearBonus: 25 },
  };
}

function fmtCells(db: RtsDatabase, cells: number[]): string {
  return cells.map((c) => {
    const { x, y } = rtsCellCoords(db.map, c);
    return `(${x},${y})`;
  }).join(' ');
}

export function RtsPanel() {
  useI18n();
  const toast = useToast();
  const mirror = useEditor((s) => s.mirror);
  const submit = useEditor((s) => s.submit);
  const [lastError, setLastError] = useState('');
  const seqRef = useRef(0);

  const anchor = useMemo(() => {
    if (!mirror) return null;
    try { return rtsAnchorOfScene(mirror); } catch { return null; }
  }, [mirror]);
  const db = anchor?.component.database ?? null;
  const match = anchor?.component.match ?? null;
  const entityId = anchor?.entityId ?? 'rts-match';

  const authored: Authored = async (type, params) => {
    const r = await submit(type, params);
    if (r.status !== 'committed') {
      const message = r.message ?? t('rts.rejected');
      toast.push(message);
      setLastError(message);
    } else {
      setLastError('');
    }
    return r.status === 'committed';
  };

  const settlementId = (kind: string): string => `editor-${kind}-${Date.now()}-${++seqRef.current}`;

  return (
    <div data-testid="rts-panel" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SectionTitle>{t('panel.rts')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={db ? 'success' : 'default'}>{db ? t('rts.enabled') : t('rts.disabled')}</Badge>
        {db && <Badge>{t('rts.mapSize')}: {db.map.width}×{db.map.height}</Badge>}
        {match && <Badge>{t('rts.phase')}: {match.phase}</Badge>}
        {match && <Badge>{t('rts.gold')}: {match.gold}</Badge>}
      </div>
      {lastError && (
        <div data-testid="rts-error" role="alert" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)', border: '1px solid currentColor', borderRadius: 6, padding: '6px 8px' }}>
          {lastError}
        </div>
      )}
      {!db || !match ? (
        <div>
          <p style={{ fontSize: 13 }}>{t('rts.noDatabase')}</p>
          <Button onClick={() => void authored('rts.setDatabase', { entityId, database: starterDatabase() })}>{t('rts.createStarter')}</Button>
        </div>
      ) : (
        <>
          <MatchSection db={db} match={match} entityId={entityId} authored={authored} settlementId={settlementId} />
          <BuildSection db={db} match={match} entityId={entityId} authored={authored} settlementId={settlementId} />
          <DatabaseSection db={db} match={match} entityId={entityId} authored={authored} />
        </>
      )}
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('rts.localOnly')}</div>
    </div>
  );
}

function NumField({ label, value, onChange, step = 1, invalid = false, testId }: {
  label: string; value: number; onChange: (v: number) => void; step?: number; invalid?: boolean; testId?: string;
}) {
  return (
    <label
      data-invalid={invalid ? 'true' : undefined}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12,
        ...(invalid ? { color: 'var(--aether-danger, #ff8a8a)', outline: '1px solid var(--aether-danger, #ff8a8a)', borderRadius: 6, padding: '2px 4px' } : {}),
      }}
    >
      <span>{label}{invalid ? ` · ${t('rts.outOfBounds')}` : ''}</span>
      <span data-testid={testId}><NumberInput value={value} onChange={onChange} step={step} /></span>
    </label>
  );
}

function MatchSection({ db, match, entityId, authored, settlementId }: {
  db: RtsDatabase; match: RtsMatchState; entityId: string; authored: Authored;
  settlementId: (kind: string) => string;
}) {
  void settlementId;
  const [selTower, setSelTower] = useState('');
  const tower = match.towers.find((tw) => tw.instanceId === selTower) ?? match.towers[0];
  const towerDef = tower ? towerDefOf(db, tower.defId) : undefined;
  const upgradeCost = tower && towerDef && tower.level < maxTowerLevel(towerDef)
    ? towerDef.levels![tower.level]!.cost
    : null;
  const sellRefund = tower && towerDef
    ? Math.floor(towerInvestedAtLevel(towerDef, tower.level) * towerDef.sellRefundRatio + 1e-9)
    : 0;
  const canOperate = match.phase === 'build' || match.phase === 'wave';

  return (
    <div>
      <SectionTitle>{t('rts.matchState')}</SectionTitle>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div>{t('rts.phase')}: {match.phase} · {t('rts.gold')}: {match.gold} · {t('rts.baseHp')}: {match.baseHp}/{db.economy.baseHp}</div>
        <div>{t('rts.wave')}: {Math.min(match.waveIndex + 1, db.waves.length)}/{db.waves.length} · {t('rts.step')}: {match.step} · {t('rts.pathVersion')}: {match.pathVersion}</div>
        <div>{t('rts.towersStanding')}: {match.towers.length} · {t('rts.enemiesAlive')}: {match.enemies.filter((e) => e.state === 'alive').length}</div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0' }}>
        <Button onClick={() => void authored('rts.startWave', { entityId, step: match.step })}
          disabled={match.phase !== 'build'}>{t('rts.startWave')}</Button>
        <Button onClick={() => void authored('rts.pause', { entityId, step: match.step })}
          disabled={match.phase !== 'wave' && match.phase !== 'build'}>{t('rts.pause')}</Button>
        <Button onClick={() => void authored('rts.resume', { entityId, step: match.step })}
          disabled={match.phase !== 'paused'}>{t('rts.resume')}</Button>
        <Button onClick={() => void authored('rts.settleMatch', { entityId, step: match.step })}
          disabled={match.phase !== 'won' && match.phase !== 'lost'}>{t('rts.settle')}</Button>
        <Button onClick={() => void authored('rts.setDatabase', { entityId, database: db })}>{t('rts.resetDatabase')}</Button>
      </div>
      <div style={{ fontSize: 12 }}>{t('rts.towerInstances')}</div>
      {match.towers.length === 0 ? (
        <div style={{ fontSize: 12 }}>{t('rts.noTowers')}</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Select
            value={tower?.instanceId ?? ''}
            onChange={setSelTower}
            options={match.towers.map((tw) => {
              const c = rtsCellCoords(db.map, tw.cell);
              return { value: tw.instanceId, label: `${tw.instanceId} · ${tw.defId} · (${c.x},${c.y}) · Lv${tw.level}` };
            })}
            ariaLabel={t('rts.towerInstances')}
          />
          {tower && towerDef && (
            <div style={{ fontSize: 12 }}>
              {t('rts.damage')} {towerStatsAtLevel(towerDef, tower.level).damage} · {t('rts.range')} {towerStatsAtLevel(towerDef, tower.level).range}
              {' · '}{t('rts.upgradeCost')}: {upgradeCost ?? t('rts.maxLevel')} · {t('rts.refund')}: {sellRefund}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <Button
              disabled={!tower || !canOperate || upgradeCost === null || match.gold < upgradeCost}
              onClick={() => tower && void authored('rts.upgradeTower', {
                entityId, instanceId: tower.instanceId, settlementId: settlementId('upgrade'), step: match.step,
              })}
            >{t('rts.upgrade')}</Button>
            <Button
              disabled={!tower || !canOperate}
              onClick={() => tower && void authored('rts.sellTower', {
                entityId, instanceId: tower.instanceId, settlementId: settlementId('sell'), step: match.step,
              })}
            >{t('rts.sell')}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function BuildSection({ db, match, entityId, authored, settlementId }: {
  db: RtsDatabase; match: RtsMatchState; entityId: string; authored: Authored;
  settlementId: (kind: string) => string;
}) {
  const [defId, setDefId] = useState('');
  const [cellX, setCellX] = useState(0);
  const [cellY, setCellY] = useState(0);
  const currentDefId = defId && db.towers.some((x) => x.id === defId) ? defId : db.towers[0]?.id ?? '';
  const cell = cellY * db.map.width + cellX;
  const inBounds = Number.isInteger(cellX) && Number.isInteger(cellY)
    && cellX >= 0 && cellY >= 0 && cellX < db.map.width && cellY < db.map.height;
  const preview = useMemo(
    () => (currentDefId ? previewTowerPlacement(db, match, currentDefId, cell) : null),
    [db, match, currentDefId, cell],
  );
  const canOperate = match.phase === 'build' || match.phase === 'wave';
  const invalid = !inBounds || !preview || !preview.buildable || !preview.affordable || !canOperate;
  const invalidReason = !canOperate
    ? t('rts.phaseBlocksBuild')
    : !preview
      ? ''
      : !preview.buildable
        ? (preview.blockedReason ?? t('rts.previewBlocked'))
        : !preview.affordable
          ? t('rts.unaffordable')
          : '';

  const blocked = new Set(db.map.blockedCells);
  const spawns = new Set(db.map.spawnCells);
  const bases = new Set(db.map.baseCells);
  const towerCells = new Set(match.towers.map((tw) => tw.cell));
  const rangeCells = new Set(preview?.cells ?? []);
  const cellPx = Math.max(10, Math.min(22, Math.floor(320 / db.map.width)));

  return (
    <div>
      <SectionTitle>{t('rts.buildTower')}</SectionTitle>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <Select
          value={currentDefId}
          onChange={setDefId}
          options={db.towers.map((x) => ({ value: x.id, label: `${x.id} · ${t('rts.cost')} ${x.cost}` }))}
          ariaLabel={t('rts.towerDef')}
        />
        <div
          data-testid="rts-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${db.map.width}, ${cellPx}px)`,
            gap: 1,
            width: 'fit-content',
          }}
        >
          {Array.from({ length: db.map.width * db.map.height }, (_, c) => {
            const cx = c % db.map.width;
            const cy = Math.floor(c / db.map.width);
            let bg = (cx + cy) % 2 === 0 ? '#26262c' : '#1e1e24';
            if (rangeCells.has(c)) bg = preview?.buildable && preview?.affordable ? '#2c5c38' : '#6b2c2c';
            if (blocked.has(c)) bg = '#0c0c0f';
            if (spawns.has(c)) bg = '#2e6b3e';
            if (bases.has(c)) bg = '#8a6d1f';
            if (towerCells.has(c)) bg = '#d9a441';
            return (
              <button
                key={c}
                type="button"
                data-cell={c}
                aria-label={`(${cx},${cy})`}
                onClick={() => { setCellX(cx); setCellY(cy); }}
                style={{
                  width: cellPx, height: cellPx, padding: 0, border: c === cell ? '2px solid #ffd34d' : '1px solid rgba(255,255,255,.08)',
                  background: bg, cursor: 'pointer', borderRadius: 2,
                }}
              />
            );
          })}
        </div>
        <NumField label={t('rts.cellX')} value={cellX} step={1} invalid={!inBounds} testId="rts-cell-x" onChange={setCellX} />
        <NumField label={t('rts.cellY')} value={cellY} step={1} invalid={!inBounds} testId="rts-cell-y" onChange={setCellY} />
        <div
          data-testid="rts-preview"
          style={{ fontSize: 12, color: invalid ? 'var(--aether-danger, #ff8a8a)' : '#9fe8ae' }}
        >
          {invalid ? invalidReason : `${t('rts.previewLegal')} · ${t('rts.range')} ${preview?.range}`}
        </div>
        <Button
          variant="primary"
          disabled={invalid}
          onClick={() => void authored('rts.buildTower', {
            entityId, defId: currentDefId, cell, settlementId: settlementId('build'), step: match.step,
          })}
        >{t('rts.build')}</Button>
      </div>
    </div>
  );
}

function DatabaseSection({ db, match, entityId, authored }: {
  db: RtsDatabase; match: RtsMatchState; entityId: string; authored: Authored;
}) {
  const [draft, setDraft] = useState<RtsDatabase>(() => structuredClone(db));
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setDraft(structuredClone(db)); setDirty(false); }, [db]);

  const patch = (fn: (d: RtsDatabase) => void) => {
    setDraft((prev) => { const next = structuredClone(prev); fn(next); return next; });
    setDirty(true);
  };
  const errors = useMemo(() => validateRtsDatabase(draft), [draft]);

  return (
    <div>
      <SectionTitle>{t('rts.database')}</SectionTitle>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div>{t('rts.mapSize')}: {db.map.width}×{db.map.height} · {t('rts.blockedCells')}: {db.map.blockedCells.length}</div>
        <div>{t('rts.spawnCells')}: {fmtCells(db, db.map.spawnCells)}</div>
        <div>{t('rts.baseCells')}: {fmtCells(db, db.map.baseCells)}</div>
      </div>

      <div style={{ fontSize: 12, marginTop: 8 }}>{t('rts.towerDefs')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {draft.towers.map((tw, i) => (
          <div key={tw.id} style={{ border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontSize: 12 }}>{tw.id} · {tw.name} · {t('rts.levels')}: {maxTowerLevel(tw) + 1}</div>
            <NumField label={t('rts.cost')} value={tw.cost} step={5}
              invalid={!Number.isInteger(tw.cost) || tw.cost < 0}
              onChange={(v) => patch((d) => { d.towers[i]!.cost = v; })} />
            <NumField label={t('rts.range')} value={tw.range} step={0.1}
              invalid={!Number.isFinite(tw.range) || tw.range <= 0}
              onChange={(v) => patch((d) => { d.towers[i]!.range = v; })} />
            <NumField label={t('rts.damage')} value={tw.damage} step={1}
              invalid={!Number.isFinite(tw.damage) || tw.damage < 0}
              onChange={(v) => patch((d) => { d.towers[i]!.damage = v; })} />
            <NumField label={t('rts.fireInterval')} value={tw.fireIntervalSteps} step={1}
              invalid={!Number.isInteger(tw.fireIntervalSteps) || tw.fireIntervalSteps < 1}
              onChange={(v) => patch((d) => { d.towers[i]!.fireIntervalSteps = v; })} />
          </div>
        ))}
      </div>

      <div style={{ fontSize: 12, marginTop: 8 }}>{t('rts.waves')}</div>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
        {db.waves.map((w, i) => (
          <div key={w.id ?? i}>
            #{i + 1} {w.id ?? ''}: {w.groups.map((g) => `${g.enemyId} ×${g.count} @${g.spawnIndex}`).join(' · ')}
          </div>
        ))}
      </div>

      <div style={{ fontSize: 12, marginTop: 8 }}>{t('rts.economy')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <NumField label={t('rts.startGold')} value={draft.economy.startGold} step={10}
          invalid={!Number.isInteger(draft.economy.startGold) || draft.economy.startGold < 0}
          onChange={(v) => patch((d) => { d.economy.startGold = v; })} />
        <NumField label={t('rts.baseHp')} value={draft.economy.baseHp} step={1}
          invalid={!Number.isInteger(draft.economy.baseHp) || draft.economy.baseHp < 1}
          onChange={(v) => patch((d) => { d.economy.baseHp = v; })} />
        <NumField label={t('rts.waveClearBonus')} value={draft.economy.waveClearBonus} step={5}
          invalid={!Number.isInteger(draft.economy.waveClearBonus) || draft.economy.waveClearBonus < 0}
          onChange={(v) => patch((d) => { d.economy.waveClearBonus = v; })} />
      </div>

      {dirty && errors.length > 0 && (
        <div data-testid="rts-db-errors" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)', marginTop: 8 }}>
          {t('rts.invalidDatabase')}
          {errors.slice(0, 5).map((e, i) => <div key={i}>{e.code}: {e.message}</div>)}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <Button variant="primary" disabled={!dirty || errors.length > 0}
          onClick={() => void authored('rts.setDatabase', { entityId, database: draft })}>{t('rts.saveDatabase')}</Button>
        <Button disabled={!dirty} onClick={() => { setDraft(structuredClone(db)); setDirty(false); }}>{t('rts.revert')}</Button>
      </div>
      <div style={{ fontSize: 11, color: 'var(--aether-text-muted)', marginTop: 4 }}>
        {t('rts.step')}: {match.step}
      </div>
    </div>
  );
}
