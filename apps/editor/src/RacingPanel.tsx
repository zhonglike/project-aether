// G5 racing data panel (2.3.0 U5): racing database editing
// (tracks/checkpoints, vehicles/tuning, rules), racer entry
// assignment, and a read-only race preview driven through M0
// commands (racing.setDatabase / component.set /
// racing.startRace / racing.pause / racing.resume /
// racing.settle). Every author-state change goes through M0; the
// panel reads the mirror (settings.racing) and never writes race
// state directly. Tuning inputs are bounded by the engine-core
// TUNING_BOUNDS: out-of-range values are marked red immediately
// and block the save; core rejections surface the core error
// message verbatim. Editor authoring capability and player
// runtime capability are registered separately (bridge #35
// requirement). Local racing only — no networked/competitive
// racing entry exists here (pending G13).
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Checkbox, NumberInput, SectionTitle, Select, TextInput, t, useI18n, useToast } from '@aether/editor-ui';
import {
  TUNING_BOUNDS, TUNING_FIELDS, progressKey, racingEntryList, validateRacingDatabase,
  type RacingDatabase, type RacingEntryInfo, type RacingWorldState, type VehicleTuning,
} from '@aether/engine-core';
import { useEditor } from './store.js';

type Authored = (type: string, params: Record<string, unknown>) => Promise<boolean>;

const STARTER_TUNING: VehicleTuning = {
  mass: 1200, engineForce: 2600, brakeForce: 6000, reverseForce: 2000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

function starterDatabase(): RacingDatabase {
  return {
    tracks: [{
      id: 'starter-loop', name: 'Starter Loop', defaultLaps: 3,
      checkpoints: [
        { id: 'cp0', position: { x: 0, y: 0, z: -40 }, radius: 8 },
        { id: 'cp1', position: { x: 40, y: 0, z: -40 }, radius: 8 },
        { id: 'cp2', position: { x: 40, y: 0, z: 40 }, radius: 8 },
        { id: 'cp3', position: { x: -40, y: 0, z: 40 }, radius: 8 },
        { id: 'cp4', position: { x: -40, y: 0, z: -40 }, radius: 8 },
      ],
    }],
    vehicles: [{ id: 'starter-car', name: 'Starter Car', tuning: { ...STARTER_TUNING } }],
    rules: { defaultLaps: 3, countdownSteps: 180, maxRacers: 8 },
  };
}

function fmtSteps(steps: number | null): string {
  if (steps === null) return '—';
  const totalMs = Math.round((steps / 60) * 1000);
  const m = Math.floor(totalMs / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return m > 0
    ? `${m}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
    : `${s}.${String(ms).padStart(3, '0')}`;
}

export function RacingPanel() {
  useI18n();
  const toast = useToast();
  const mirror = useEditor((s) => s.mirror);
  const submit = useEditor((s) => s.submit);
  const [lastError, setLastError] = useState('');

  const world = mirror?.settings?.['racing'] as RacingWorldState | undefined;
  const db = world?.database ?? null;
  const enabled = world?.enabled === true;

  const authored: Authored = async (type, params) => {
    const r = await submit(type, params);
    if (r.status !== 'committed') {
      const message = r.message ?? t('racing.rejected');
      toast.push(message);
      setLastError(message);
    } else {
      setLastError('');
    }
    return r.status === 'committed';
  };

  return (
    <div data-testid="racing-panel" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SectionTitle>{t('panel.racing')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={enabled ? 'success' : 'default'}>{enabled ? t('racing.enabled') : t('racing.disabled')}</Badge>
        {db && <Badge>{t('racing.tracksCount')}: {db.tracks.length}</Badge>}
        {db && <Badge>{t('racing.vehiclesCount')}: {db.vehicles.length}</Badge>}
        {world?.race && <Badge>{t('racing.phase')}: {world.race.phase}</Badge>}
      </div>
      {lastError && (
        <div data-testid="racing-error" role="alert" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)', border: '1px solid currentColor', borderRadius: 6, padding: '6px 8px' }}>
          {lastError}
        </div>
      )}
      {!db ? (
        <div>
          <p style={{ fontSize: 13 }}>{t('racing.noDatabase')}</p>
          <Button onClick={() => void authored('racing.setDatabase', { database: starterDatabase() })}>{t('racing.createStarter')}</Button>
        </div>
      ) : (
        <>
          <DatabaseSection db={db} authored={authored} />
          <EntrySection db={db} authored={authored} />
          <PreviewSection db={db} world={world!} authored={authored} />
        </>
      )}
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('racing.localOnly')}</div>
    </div>
  );
}

function NumField({ label, value, onChange, step = 1, invalid = false, field }: {
  label: string; value: number; onChange: (v: number) => void; step?: number; invalid?: boolean; field?: string;
}) {
  return (
    <label
      data-tuning-field={field}
      data-invalid={invalid ? 'true' : undefined}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12,
        ...(invalid ? { color: 'var(--aether-danger, #ff8a8a)', outline: '1px solid var(--aether-danger, #ff8a8a)', borderRadius: 6, padding: '2px 4px' } : {}),
      }}
    >
      <span>{label}{invalid ? ` · ${t('racing.outOfBounds')}` : ''}</span>
      <NumberInput value={value} onChange={onChange} step={step} />
    </label>
  );
}

function tuningInvalid(field: keyof VehicleTuning, value: number): boolean {
  const { min, max } = TUNING_BOUNDS[field];
  return !Number.isFinite(value) || value < min || value > max;
}

function DatabaseSection({ db, authored }: { db: RacingDatabase; authored: Authored }) {
  const [draft, setDraft] = useState<RacingDatabase>(() => structuredClone(db));
  const [section, setSection] = useState<'tracks' | 'vehicles' | 'rules'>('tracks');
  const [selTrack, setSelTrack] = useState('');
  const [selVehicle, setSelVehicle] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setDraft(structuredClone(db)); setDirty(false); }, [db]);

  const patch = (fn: (d: RacingDatabase) => void) => {
    setDraft((prev) => { const next = structuredClone(prev); fn(next); return next; });
    setDirty(true);
  };
  const errors = useMemo(() => validateRacingDatabase(draft), [draft]);

  const trackIds = draft.tracks.map((x) => x.id);
  const currentTrackId = selTrack && trackIds.includes(selTrack) ? selTrack : trackIds[0] ?? '';
  const track = draft.tracks.find((x) => x.id === currentTrackId);
  const vehicleIds = draft.vehicles.map((x) => x.id);
  const currentVehicleId = selVehicle && vehicleIds.includes(selVehicle) ? selVehicle : vehicleIds[0] ?? '';
  const vehicle = draft.vehicles.find((x) => x.id === currentVehicleId);

  const uniqueId = (base: string, taken: string[]): string => {
    let id = base; let n = 1;
    while (taken.includes(id)) { n++; id = `${base}-${n}`; }
    return id;
  };
  const addTrack = () => {
    const id = uniqueId('new-track', trackIds);
    patch((d) => {
      d.tracks.push({
        id, name: id, defaultLaps: 3,
        checkpoints: [
          { id: 'cp0', position: { x: 0, y: 0, z: -40 }, radius: 8 },
          { id: 'cp1', position: { x: 40, y: 0, z: 40 }, radius: 8 },
        ],
      });
    });
    setSelTrack(id);
  };
  const addVehicle = () => {
    const id = uniqueId('new-vehicle', vehicleIds);
    patch((d) => { d.vehicles.push({ id, name: id, tuning: { ...STARTER_TUNING } }); });
    setSelVehicle(id);
  };

  return (
    <div>
      <SectionTitle>{t('racing.database')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
        {(['tracks', 'vehicles', 'rules'] as const).map((s) => (
          <Button key={s} variant={section === s ? 'primary' : 'default'} onClick={() => setSection(s)}>{t(`racing.section.${s}`)}</Button>
        ))}
      </div>

      {section === 'tracks' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {draft.tracks.map((x) => (
              <button key={x.id} type="button" onClick={() => setSelTrack(x.id)}
                style={{ textAlign: 'left', background: x.id === currentTrackId ? 'var(--aether-bg-active)' : 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 12, padding: '3px 6px', borderRadius: 4 }}>
                {x.id} · {x.name} · {t('racing.defaultLaps')} {x.defaultLaps} · {t('racing.checkpoints')} {x.checkpoints.length}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <Button onClick={addTrack}>{t('racing.addTrack')}</Button>
            <Button disabled={!track} onClick={() => { patch((d) => { d.tracks = d.tracks.filter((x) => x.id !== currentTrackId); }); setSelTrack(''); }}>{t('racing.delete')}</Button>
          </div>
          {track && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <TextInput value={track.name} onChange={(v) => patch((d) => { d.tracks.find((x) => x.id === currentTrackId)!.name = v; })} ariaLabel={t('racing.name')} />
              <NumField label={t('racing.defaultLaps')} value={track.defaultLaps} step={1}
                invalid={!Number.isInteger(track.defaultLaps) || track.defaultLaps < 1 || track.defaultLaps > 99}
                onChange={(v) => patch((d) => { d.tracks.find((x) => x.id === currentTrackId)!.defaultLaps = v; })} />
              <div style={{ fontSize: 12 }}>{t('racing.checkpoints')}: {track.checkpoints.length}</div>
              {track.checkpoints.map((cp, i) => (
                <div key={cp.id} style={{ display: 'flex', flexDirection: 'column', gap: 4, border: '1px solid var(--aether-border)', borderRadius: 6, padding: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                    <span>#{i} {cp.id}</span>
                    <Button disabled={track.checkpoints.length <= 2}
                      onClick={() => patch((d) => { d.tracks.find((x) => x.id === currentTrackId)!.checkpoints.splice(i, 1); })}>{t('racing.delete')}</Button>
                  </div>
                  <NumField label={t('racing.checkpointRadius')} value={cp.radius} step={0.5}
                    invalid={!Number.isFinite(cp.radius) || cp.radius <= 0}
                    onChange={(v) => patch((d) => { d.tracks.find((x) => x.id === currentTrackId)!.checkpoints[i]!.radius = v; })} />
                  <NumField label="X" value={cp.position.x} step={1}
                    onChange={(v) => patch((d) => { d.tracks.find((x) => x.id === currentTrackId)!.checkpoints[i]!.position.x = v; })} />
                  <NumField label="Y" value={cp.position.y} step={1}
                    onChange={(v) => patch((d) => { d.tracks.find((x) => x.id === currentTrackId)!.checkpoints[i]!.position.y = v; })} />
                  <NumField label="Z" value={cp.position.z} step={1}
                    onChange={(v) => patch((d) => { d.tracks.find((x) => x.id === currentTrackId)!.checkpoints[i]!.position.z = v; })} />
                </div>
              ))}
              <Button onClick={() => patch((d) => {
                const tr = d.tracks.find((x) => x.id === currentTrackId)!;
                const id = uniqueId(`cp${tr.checkpoints.length}`, tr.checkpoints.map((c) => c.id));
                const last = tr.checkpoints[tr.checkpoints.length - 1]!;
                tr.checkpoints.push({ id, position: { x: last.position.x + 10, y: last.position.y, z: last.position.z }, radius: 8 });
              })}>{t('racing.addCheckpoint')}</Button>
            </div>
          )}
        </div>
      )}

      {section === 'vehicles' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {draft.vehicles.map((x) => (
              <button key={x.id} type="button" onClick={() => setSelVehicle(x.id)}
                style={{ textAlign: 'left', background: x.id === currentVehicleId ? 'var(--aether-bg-active)' : 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 12, padding: '3px 6px', borderRadius: 4 }}>
                {x.id} · {x.name}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <Select value={currentVehicleId} onChange={setSelVehicle} options={vehicleIds.map((id) => ({ value: id, label: id }))} ariaLabel={t('racing.vehicle')} />
            <Button onClick={addVehicle}>{t('racing.addVehicle')}</Button>
            <Button disabled={!vehicle} onClick={() => { patch((d) => { d.vehicles = d.vehicles.filter((x) => x.id !== currentVehicleId); }); setSelVehicle(''); }}>{t('racing.delete')}</Button>
          </div>
          {vehicle && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <TextInput value={vehicle.name} onChange={(v) => patch((d) => { d.vehicles.find((x) => x.id === currentVehicleId)!.name = v; })} ariaLabel={t('racing.name')} />
              <div style={{ fontSize: 12 }}>{t('racing.tuning')}</div>
              {TUNING_FIELDS.map((field) => {
                const { min, max } = TUNING_BOUNDS[field];
                const value = vehicle.tuning[field];
                return (
                  <NumField key={field} field={field} label={`${field} (${min}..${max})`} value={value}
                    step={max - min >= 100 ? 10 : max - min >= 10 ? 0.5 : 0.05}
                    invalid={tuningInvalid(field, value)}
                    onChange={(v) => patch((d) => { d.vehicles.find((x) => x.id === currentVehicleId)!.tuning[field] = v; })} />
                );
              })}
            </div>
          )}
        </div>
      )}

      {section === 'rules' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <NumField label="defaultLaps" value={draft.rules.defaultLaps} step={1}
            onChange={(v) => patch((d) => { d.rules.defaultLaps = v; })} />
          <NumField label="countdownSteps" value={draft.rules.countdownSteps} step={10}
            onChange={(v) => patch((d) => { d.rules.countdownSteps = v; })} />
          <NumField label="maxRacers" value={draft.rules.maxRacers} step={1}
            onChange={(v) => patch((d) => { d.rules.maxRacers = v; })} />
        </div>
      )}

      {dirty && errors.length > 0 && (
        <div data-testid="racing-db-errors" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)', marginTop: 8 }}>
          {t('racing.invalidDatabase')}
          {errors.slice(0, 5).map((e, i) => <div key={i}>{e}</div>)}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <Button variant="primary" disabled={!dirty || errors.length > 0}
          onClick={() => void authored('racing.setDatabase', { database: draft })}>{t('racing.saveDatabase')}</Button>
        <Button disabled={!dirty} onClick={() => { setDraft(structuredClone(db)); setDirty(false); }}>{t('racing.revert')}</Button>
      </div>
    </div>
  );
}

function EntryRow({ entry, db, authored }: { entry: RacingEntryInfo; db: RacingDatabase; authored: Authored }) {
  const [racerId, setRacerId] = useState(entry.racerId);
  const [vehicleId, setVehicleId] = useState(entry.vehicleId);
  const [isAi, setIsAi] = useState(entry.isAi);
  const [displayName, setDisplayName] = useState(entry.displayName);
  useEffect(() => {
    setRacerId(entry.racerId);
    setVehicleId(entry.vehicleId);
    setIsAi(entry.isAi);
    setDisplayName(entry.displayName);
  }, [entry.entityId, entry.racerId, entry.vehicleId, entry.isAi, entry.displayName]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, border: '1px solid var(--aether-border)', borderRadius: 6, padding: 8 }}>
      <div style={{ fontSize: 12 }}>{entry.entityId} · {entry.racerId} · {entry.vehicleId} · {entry.isAi ? 'AI' : t('racing.human')}</div>
      <TextInput value={racerId} onChange={setRacerId} ariaLabel={t('racing.racerId')} />
      <Select value={vehicleId} onChange={setVehicleId} options={db.vehicles.map((v) => ({ value: v.id, label: v.id }))} ariaLabel={t('racing.vehicle')} />
      <TextInput value={displayName} onChange={setDisplayName} ariaLabel={t('racing.displayName')} />
      <Checkbox checked={isAi} onChange={setIsAi} label={t('racing.isAi')} />
      <Button onClick={() => void authored('component.set', {
        entityId: entry.entityId, componentType: 'RacingEntry',
        fields: { racerId, vehicleId, isAi, displayName },
      })}>{t('racing.saveEntry')}</Button>
    </div>
  );
}

function EntrySection({ db, authored }: { db: RacingDatabase; authored: Authored }) {
  const mirror = useEditor((s) => s.mirror);
  const entries = useMemo(() => (mirror ? racingEntryList(mirror) : []), [mirror]);
  const [racerId, setRacerId] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [isAi, setIsAi] = useState(true);
  const [displayName, setDisplayName] = useState('');
  useEffect(() => {
    if (!vehicleId && db.vehicles[0]) setVehicleId(db.vehicles[0].id);
  }, [db, vehicleId]);

  const createRacer = async () => {
    const rid = racerId.trim();
    if (!rid || !vehicleId) return;
    let entityId = `entry-${rid}`;
    let n = 1;
    while (mirror?.entities[entityId]) { n++; entityId = `entry-${rid}-${n}`; }
    const name = displayName.trim() || rid;
    if (!await authored('entity.create', { entityId, name })) return;
    await authored('component.set', {
      entityId, componentType: 'RacingEntry',
      fields: { racerId: rid, vehicleId, isAi, displayName: name },
    });
    setRacerId('');
    setDisplayName('');
  };

  return (
    <div>
      <SectionTitle>{t('racing.entries')}</SectionTitle>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {entries.map((e) => <EntryRow key={e.entityId} entry={e} db={db} authored={authored} />)}
        {entries.length === 0 && <div style={{ fontSize: 12 }}>{t('racing.noEntries')}</div>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
        <div style={{ fontSize: 12 }}>{t('racing.newRacer')}</div>
        <TextInput value={racerId} onChange={setRacerId} ariaLabel={t('racing.racerId')} />
        <Select value={vehicleId} onChange={setVehicleId} options={db.vehicles.map((v) => ({ value: v.id, label: v.id }))} ariaLabel={t('racing.vehicle')} />
        <TextInput value={displayName} onChange={setDisplayName} ariaLabel={t('racing.displayName')} />
        <Checkbox checked={isAi} onChange={setIsAi} label={t('racing.isAi')} />
        <Button onClick={() => void createRacer()} disabled={!racerId.trim() || !vehicleId}>{t('racing.createRacer')}</Button>
      </div>
    </div>
  );
}

function PreviewSection({ db, world, authored }: { db: RacingDatabase; world: RacingWorldState; authored: Authored }) {
  const mirror = useEditor((s) => s.mirror);
  const race = world.race;
  const [trackId, setTrackId] = useState('');
  const [laps, setLaps] = useState(3);
  useEffect(() => {
    const first = db.tracks[0];
    if (first && !db.tracks.some((x) => x.id === trackId)) {
      setTrackId(first.id);
      setLaps(first.defaultLaps);
    }
  }, [db, trackId]);

  const names = useMemo(() => {
    const map: Record<string, string> = {};
    if (mirror) for (const e of racingEntryList(mirror)) map[e.racerId] = e.displayName;
    return map;
  }, [mirror]);

  const standings = useMemo(() => {
    if (!race) return [];
    return [...race.racers].sort((a, b) => {
      if (a.finished && b.finished) return (a.finishPosition ?? 99) - (b.finishPosition ?? 99);
      if (a.finished) return -1;
      if (b.finished) return 1;
      return (progressKey(b) - progressKey(a)) || (a.lastCheckpointStep - b.lastCheckpointStep);
    });
  }, [race]);

  return (
    <div>
      <SectionTitle>{t('racing.preview')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', margin: '6px 0' }}>
        <Select value={trackId} onChange={(v) => {
          setTrackId(v);
          const tr = db.tracks.find((x) => x.id === v);
          if (tr) setLaps(tr.defaultLaps);
        }} options={db.tracks.map((x) => ({ value: x.id, label: x.id }))} ariaLabel={t('racing.track')} />
        <NumField label={t('racing.laps')} value={laps} step={1} onChange={setLaps} />
        <Button onClick={() => void authored('racing.startRace', { trackId, laps })} disabled={!trackId}>{t('racing.startRace')}</Button>
        <Button onClick={() => race && void authored('racing.pause', { atStep: race.step })}
          disabled={!race || (race.phase !== 'countdown' && race.phase !== 'running')}>{t('racing.pause')}</Button>
        <Button onClick={() => race && void authored('racing.resume', { atStep: race.step })}
          disabled={!race || race.phase !== 'paused'}>{t('racing.resume')}</Button>
        <Button onClick={() => race && void authored('racing.settle', { atStep: race.step })}
          disabled={!race || race.phase === 'finished'}>{t('racing.settle')}</Button>
      </div>
      {!race ? (
        <div style={{ fontSize: 12 }}>{t('racing.noRace')}</div>
      ) : (
        <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div>{t('racing.track')}: {race.trackId} · {t('racing.phase')}: {race.phase} · {t('racing.step')}: {race.step} · {t('racing.laps')}: {race.lapsRequired}</div>
          <div>{t('racing.standings')}</div>
          {standings.map((r, i) => (
            <div key={r.racerId}>
              P{i + 1} {names[r.racerId] ?? r.racerId} · {t('racing.lap')} {Math.min(r.lap, race.lapsRequired)}/{race.lapsRequired} · {t('racing.bestLap')} {fmtSteps(r.bestLapSteps)} · {r.finished ? t('racing.finished') : t('racing.racing')}
            </div>
          ))}
          {race.results && (
            <>
              <div>{t('racing.results')}</div>
              {race.results.map((r) => (
                <div key={r.racerId}>P{r.position} {names[r.racerId] ?? r.racerId} · {fmtSteps(r.totalSteps)} · {t('racing.bestLap')} {fmtSteps(r.bestLapSteps)}</div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
