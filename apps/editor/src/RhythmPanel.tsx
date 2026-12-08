// G10 rhythm chart panel (2.3.0 U5): chart list with bounded
// draft editing (title / difficulty / lanes / BPM timing
// segments / stop segments / length / music seed), a
// click-to-place note grid (click toggles a tap, shift+click
// toggles a 2-beat hold), live validation by the core
// validateRhythmChart (illegal drafts are marked and block
// the save; core rejections surface verbatim), rules display
// with judgement-window editing, and a WebAudio preview of
// the chart's procedural synth music. Every author-state
// change goes through M0 commands (rhythm.setDatabase /
// rhythm.upsertChart / rhythm.deleteChart); the panel reads
// the mirror's settings.rhythm and never writes scene objects
// directly. Music is procedurally synthesized and labelled
// as such. Editor authoring capability and player runtime
// capability are registered separately (bridge #43
// requirement). Local rhythm only — no networked/competitive
// rhythm entry exists here (G13 rhythm integration NOT
// VERIFIED).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, NumberInput, SectionTitle, Select, TextInput, t, useI18n, useToast } from '@aether/editor-ui';
import {
  rhythmWorldOfScene, validateRhythmChart, validateRhythmDatabase,
  type RhythmChart, type RhythmDatabase,
} from '@aether/engine-core';
import { musicSchedule, rhythmSampleDatabase } from '@aether/rhythm';
import { useEditor } from './store.js';

type Authored = (type: string, params: Record<string, unknown>) => Promise<boolean>;

const GRID_STEP_MILLI = 500;
const MAX_GRID_ROWS = 512;
const DIFFICULTIES = ['Easy', 'Normal', 'Hard', 'Expert'];

function blankChart(id: string): RhythmChart {
  return {
    id, title: 'New Chart', lanes: 4,
    timing: [{ beatMilli: 0, bpmMilli: 120000 }],
    stops: [], notes: [], lengthBeatMilli: 64000,
    difficulty: 'Normal', musicKind: 'procedural-synth', musicSeed: 1,
  };
}

export function RhythmPanel() {
  useI18n();
  const toast = useToast();
  const mirror = useEditor((s) => s.mirror);
  const revision = useEditor((s) => s.revision);
  const submit = useEditor((s) => s.submit);
  const [lastError, setLastError] = useState('');
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<RhythmChart | null>(null);
  const [rulesDraft, setRulesDraft] = useState<{ perfectMs: number; greatMs: number; goodMs: number } | null>(null);
  const audioRef = useRef<{ ctx: AudioContext; nodes: AudioScheduledSourceNode[] } | null>(null);

  const world = useMemo(() => {
    if (!mirror) return null;
    try { return rhythmWorldOfScene(mirror); } catch { return null; }
  }, [mirror]);
  const db: RhythmDatabase | null = world?.database ?? null;

  useEffect(() => {
    if (!db) return;
    if (!selectedId || !db.charts.some((c) => c.id === selectedId)) {
      setSelectedId(db.charts[0]?.id ?? '');
    }
  }, [db, selectedId]);

  useEffect(() => {
    if (!db || !selectedId) { setDraft(null); return; }
    const chart = db.charts.find((c) => c.id === selectedId);
    setDraft(chart ? structuredClone(chart) : null);
  }, [db, selectedId]);

  useEffect(() => {
    if (!db) { setRulesDraft(null); return; }
    setRulesDraft({
      perfectMs: db.rules.perfectUs / 1000,
      greatMs: db.rules.greatUs / 1000,
      goodMs: db.rules.goodUs / 1000,
    });
  }, [db]);

  useEffect(() => () => {
    if (audioRef.current) {
      for (const n of audioRef.current.nodes) { try { n.stop(); } catch { /* stopped */ } }
      void audioRef.current.ctx.close().catch(() => undefined);
    }
  }, []);

  const authored: Authored = async (type, params) => {
    const r = await submit(type, params);
    if (r.status !== 'committed') {
      const message = r.message ?? t('rhythm.rejected');
      toast.push(message);
      setLastError(message);
    } else {
      setLastError('');
    }
    return r.status === 'committed';
  };

  const draftErrors = draft ? validateRhythmChart(draft) : [];
  const rulesErrors = db && rulesDraft
    ? validateRhythmDatabase({
      charts: db.charts,
      rules: {
        ...db.rules,
        perfectUs: Math.round(rulesDraft.perfectMs * 1000),
        greatUs: Math.round(rulesDraft.greatMs * 1000),
        goodUs: Math.round(rulesDraft.goodMs * 1000),
      },
    })
    : [];

  const toggleNote = (beatMilli: number, lane: number, hold: boolean): void => {
    if (!draft) return;
    const existing = draft.notes.find((n) => n.beatMilli === beatMilli && n.lane === lane);
    let notes = draft.notes.filter((n) => n !== existing);
    if (!existing) {
      notes = [...notes, {
        id: `n-${beatMilli}-${lane}`, lane, beatMilli,
        kind: hold ? 'hold' as const : 'tap' as const,
        ...(hold ? { endBeatMilli: beatMilli + 2000 } : {}),
      }];
    }
    notes.sort((a, b) => a.beatMilli - b.beatMilli || a.lane - b.lane);
    setDraft({ ...draft, notes });
  };

  const preview = (): void => {
    if (!draft) return;
    if (audioRef.current) {
      for (const n of audioRef.current.nodes) { try { n.stop(); } catch { /* stopped */ } }
      void audioRef.current.ctx.close().catch(() => undefined);
      audioRef.current = null;
      return;
    }
    try {
      const ctx = new AudioContext();
      const master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
      const t0 = ctx.currentTime + 0.08;
      const nodes: AudioScheduledSourceNode[] = [];
      for (const ev of musicSchedule(draft)) {
        const at = t0 + ev.tUs / 1000000;
        const dur = Math.max(0.03, ev.durUs / 1000000);
        const osc = ctx.createOscillator();
        osc.type = ev.kind === 'bass' ? 'triangle' : 'sine';
        osc.frequency.value = 440 * Math.pow(2, (ev.midi - 69) / 12);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(ev.velocity * 0.35, at + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, at + dur);
        osc.connect(g).connect(master);
        osc.start(at);
        osc.stop(at + dur + 0.05);
        nodes.push(osc);
      }
      audioRef.current = { ctx, nodes };
    } catch {
      toast.push(t('rhythm.previewUnavailable'));
    }
  };

  const rows = draft ? Math.min(MAX_GRID_ROWS, Math.floor(draft.lengthBeatMilli / GRID_STEP_MILLI)) : 0;
  const noteAt = (beatMilli: number, lane: number) => draft?.notes.find((n) => n.beatMilli === beatMilli && n.lane === lane);
  const play = world?.play ?? null;

  return (
    <div data-testid="rhythm-panel" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SectionTitle>{t('panel.rhythm')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={db ? 'success' : 'default'}>{db ? t('rhythm.enabled') : t('rhythm.disabled')}</Badge>
        <Badge>{t('rhythm.revision')}: {revision}</Badge>
        {db && <Badge>{t('rhythm.charts')}: {db.charts.length}</Badge>}
        {world && <Badge>{t('rhythm.settlements')}: {world.settlements.length}</Badge>}
      </div>
      {lastError && (
        <div data-testid="rhythm-error" role="alert" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)', border: '1px solid currentColor', borderRadius: 6, padding: '6px 8px' }}>
          {lastError}
        </div>
      )}
      {!db ? (
        <div>
          <p style={{ fontSize: 13 }}>{t('rhythm.noDatabase')}</p>
          <Button onClick={() => void authored('rhythm.setDatabase', { database: rhythmSampleDatabase() })}>{t('rhythm.createSamples')}</Button>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Select
              value={selectedId}
              onChange={(v) => setSelectedId(v)}
              options={db.charts.map((c) => ({ value: c.id, label: `${c.title} (${c.difficulty})` }))}
            />
            <Button onClick={() => {
              const id = `chart-${Date.now().toString(36)}`;
              setDraft(blankChart(id));
              setSelectedId(id);
            }}>{t('rhythm.newChart')}</Button>
            {draft && db.charts.some((c) => c.id === draft.id) && (
              <Button onClick={() => void authored('rhythm.deleteChart', { chartId: draft.id })}>{t('rhythm.deleteChart')}</Button>
            )}
          </div>

          {draft && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label style={{ fontSize: 12 }}>{t('rhythm.title')}
                  <TextInput value={draft.title} onChange={(v) => setDraft({ ...draft, title: v })} />
                </label>
                <label style={{ fontSize: 12 }}>{t('rhythm.difficulty')}
                  <Select value={draft.difficulty} onChange={(v) => setDraft({ ...draft, difficulty: v })} options={DIFFICULTIES.map((d) => ({ value: d, label: d }))} />
                </label>
                <label style={{ fontSize: 12 }}>{t('rhythm.lanes')}
                  <NumberInput value={draft.lanes} min={1} max={8} step={1} onChange={(v) => setDraft({ ...draft, lanes: Math.max(1, Math.min(8, Math.round(v))) })} />
                </label>
                <label style={{ fontSize: 12 }}>{t('rhythm.lengthBeats')}
                  <NumberInput value={draft.lengthBeatMilli / 1000} min={4} max={4096} step={1} onChange={(v) => setDraft({ ...draft, lengthBeatMilli: Math.round(v * 1000) })} />
                </label>
                <label style={{ fontSize: 12 }}>{t('rhythm.musicSeed')}
                  <NumberInput value={draft.musicSeed} min={0} step={1} onChange={(v) => setDraft({ ...draft, musicSeed: Math.max(0, Math.round(v)) })} />
                </label>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{t('rhythm.timing')}</div>
                {draft.timing.map((seg, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 12 }}>{t('rhythm.beat')}</span>
                    <NumberInput value={seg.beatMilli / 1000} min={0} step={0.5} onChange={(v) => {
                      const timing = draft.timing.map((s, j) => (j === i ? { ...s, beatMilli: Math.round(v * 1000) } : s));
                      setDraft({ ...draft, timing });
                    }} />
                    <span style={{ fontSize: 12 }}>BPM</span>
                    <NumberInput value={seg.bpmMilli / 1000} min={20} max={400} step={1} onChange={(v) => {
                      const timing = draft.timing.map((s, j) => (j === i ? { ...s, bpmMilli: Math.round(v * 1000) } : s));
                      setDraft({ ...draft, timing });
                    }} />
                    {i > 0 && (
                      <Button onClick={() => setDraft({ ...draft, timing: draft.timing.filter((_, j) => j !== i) })}>{t('rhythm.remove')}</Button>
                    )}
                  </div>
                ))}
                <Button onClick={() => setDraft({
                  ...draft,
                  timing: [...draft.timing, { beatMilli: (draft.timing[draft.timing.length - 1]?.beatMilli ?? 0) + 16000, bpmMilli: 140000 }],
                })}>{t('rhythm.addTiming')}</Button>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{t('rhythm.stops')}</div>
                {draft.stops.map((stop, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 12 }}>{t('rhythm.beat')}</span>
                    <NumberInput value={stop.beatMilli / 1000} min={0} step={0.5} onChange={(v) => {
                      const stops = draft.stops.map((s, j) => (j === i ? { ...s, beatMilli: Math.round(v * 1000) } : s));
                      setDraft({ ...draft, stops });
                    }} />
                    <span style={{ fontSize: 12 }}>{t('rhythm.stopSeconds')}</span>
                    <NumberInput value={stop.durationUs / 1000000} min={0.1} step={0.1} onChange={(v) => {
                      const stops = draft.stops.map((s, j) => (j === i ? { ...s, durationUs: Math.round(v * 1000000) } : s));
                      setDraft({ ...draft, stops });
                    }} />
                    <Button onClick={() => setDraft({ ...draft, stops: draft.stops.filter((_, j) => j !== i) })}>{t('rhythm.remove')}</Button>
                  </div>
                ))}
                <Button onClick={() => setDraft({ ...draft, stops: [...draft.stops, { beatMilli: 32000, durationUs: 1000000 }] })}>{t('rhythm.addStop')}</Button>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  {t('rhythm.noteGrid')} · {draft.notes.length} {t('rhythm.notes')}
                </div>
                <div style={{ fontSize: 11, color: 'var(--aether-text-muted)', marginBottom: 4 }}>{t('rhythm.gridHint')}</div>
                <div data-testid="rhythm-grid" style={{ maxHeight: 320, overflowY: 'auto', border: '1px solid var(--aether-border, #3a3a40)', borderRadius: 8 }}>
                  {Array.from({ length: rows }, (_, r) => {
                    const beatMilli = r * GRID_STEP_MILLI;
                    return (
                      <div key={r} style={{ display: 'flex', alignItems: 'stretch' }}>
                        <div style={{ width: 44, fontSize: 10, color: 'var(--aether-text-muted)', textAlign: 'right', paddingRight: 6, lineHeight: '18px' }}>
                          {beatMilli / 1000}
                        </div>
                        {Array.from({ length: draft.lanes }, (_, lane) => {
                          const note = noteAt(beatMilli, lane);
                          const inHold = !note && draft.notes.some((n) => n.kind === 'hold' && n.lane === lane && beatMilli > n.beatMilli && beatMilli < (n.endBeatMilli ?? 0));
                          return (
                            <button
                              key={lane}
                              data-testid={`rhythm-cell-${beatMilli}-${lane}`}
                              onClick={(e) => toggleNote(beatMilli, lane, e.shiftKey)}
                              style={{
                                flex: 1, height: 18, border: '1px solid rgba(127,127,127,.18)', cursor: 'pointer',
                                background: note ? (note.kind === 'hold' ? '#b48cf2' : '#6db3f2') : inHold ? 'rgba(180,140,242,.35)' : (beatMilli % 4000 === 0 ? 'rgba(127,127,127,.10)' : 'transparent'),
                              }}
                            />
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>

              {draftErrors.length > 0 && (
                <div data-testid="rhythm-draft-errors" style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)' }}>
                  {draftErrors.map((e, i) => <div key={i}>{e}</div>)}
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button disabled={draftErrors.length > 0} onClick={() => void authored('rhythm.upsertChart', { chart: draft })}>{t('rhythm.saveChart')}</Button>
                <Button onClick={preview}>{t('rhythm.preview')}</Button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--aether-text-muted)' }}>{t('rhythm.synthMusic')}</div>
            </>
          )}

          {rulesDraft && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{t('rhythm.rules')}</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ fontSize: 12 }}>Perfect ms
                  <NumberInput value={rulesDraft.perfectMs} min={1} step={1} onChange={(v) => setRulesDraft({ ...rulesDraft, perfectMs: v })} />
                </label>
                <label style={{ fontSize: 12 }}>Great ms
                  <NumberInput value={rulesDraft.greatMs} min={1} step={1} onChange={(v) => setRulesDraft({ ...rulesDraft, greatMs: v })} />
                </label>
                <label style={{ fontSize: 12 }}>Good ms
                  <NumberInput value={rulesDraft.goodMs} min={1} step={1} onChange={(v) => setRulesDraft({ ...rulesDraft, goodMs: v })} />
                </label>
                <Button disabled={rulesErrors.length > 0} onClick={() => void authored('rhythm.setDatabase', {
                  database: {
                    charts: db.charts,
                    rules: {
                      ...db.rules,
                      perfectUs: Math.round(rulesDraft.perfectMs * 1000),
                      greatUs: Math.round(rulesDraft.greatMs * 1000),
                      goodUs: Math.round(rulesDraft.goodMs * 1000),
                    },
                  },
                })}>{t('rhythm.saveRules')}</Button>
              </div>
              {rulesErrors.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--aether-danger, #ff8a8a)' }}>{rulesErrors[0]}</div>
              )}
            </div>
          )}

          <div style={{ fontSize: 12 }}>
            {play
              ? `${t('rhythm.playState')}: ${play.chartId} · ${play.status} · ${t('rhythm.score')} ${play.score}`
              : t('rhythm.noPlay')}
          </div>
        </>
      )}
      <div style={{ fontSize: 12, color: 'var(--aether-text-muted)' }}>{t('rhythm.localOnly')}</div>
    </div>
  );
}
