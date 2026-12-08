import { describe, expect, it } from 'vitest';
import {
  judgeChart, chartEndUs, validateRhythmDatabase, validateRhythmWorld,
  emptyRhythmWorld, setRhythmDatabase, startRhythmPlay, applyRhythmSessionStep,
  rhythmPlayHash, canonicalStringify, sha256Hex,
} from '@aether/engine-core';
import {
  rhythmSampleDatabase, emberBeatChart, frostWaltzChart,
  musicSchedule, musicPcmHash, renderMusicPcm,
  botInputs, buildRhythmView,
  encodeRhythmSaveSlice, decodeRhythmSaveSlice, type RhythmSnapshotData,
} from '../src/index.js';

describe('sample charts', () => {
  it('both samples validate and share no ids', () => {
    const db = rhythmSampleDatabase();
    expect(validateRhythmDatabase(db)).toEqual([]);
    const emberIds = new Set(emberBeatChart().notes.map((n) => n.id));
    for (const n of frostWaltzChart().notes) expect(emberIds.has(n.id)).toBe(false);
    expect(emberBeatChart().id).not.toBe(frostWaltzChart().id);
  });
  it('bot clears both samples (perfect-ish jitter)', () => {
    const db = rhythmSampleDatabase();
    for (const chart of db.charts) {
      const inputs = botInputs(chart, { seed: 7, jitterUs: 20000 });
      const o = judgeChart(chart, db.rules, inputs, 0, chartEndUs(chart) + db.rules.goodUs + 1);
      expect(o.status, chart.id).toBe('cleared');
      expect(o.counts.miss, chart.id).toBe(0);
    }
  });
  it('sloppy bot still clears with greats/goods', () => {
    const db = rhythmSampleDatabase();
    const chart = emberBeatChart();
    const o = judgeChart(chart, db.rules, botInputs(chart, { seed: 3, jitterUs: 120000 }), 0, chartEndUs(chart) + db.rules.goodUs + 1);
    expect(o.status).toBe('cleared');
    expect(o.counts.good + o.counts.great).toBeGreaterThan(0);
  });
  it('frost waltz stop segment shifts later notes', () => {
    const chart = frostWaltzChart();
    const before = chart.notes.filter((n) => n.beatMilli < 24000).length;
    expect(before).toBeGreaterThan(0);
    const o = judgeChart(chart, rhythmSampleDatabase().rules, botInputs(chart, { seed: 5, jitterUs: 10000 }), 0, chartEndUs(chart) + 200000);
    expect(o.status).toBe('cleared');
  });
});

describe('procedural music', () => {
  it('schedule is deterministic and covers melody+bass+hat', () => {
    const a = musicSchedule(emberBeatChart());
    const b = musicSchedule(emberBeatChart());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.some((e) => e.kind === 'melody')).toBe(true);
    expect(a.some((e) => e.kind === 'bass')).toBe(true);
    expect(a.some((e) => e.kind === 'hat')).toBe(true);
  });
  it('PCM render is non-silent and hash-stable', () => {
    const pcm = renderMusicPcm(frostWaltzChart());
    expect(pcm.length).toBeGreaterThan(22050 * 10);
    expect(pcm.some((v) => Math.abs(v) > 1000)).toBe(true);
    expect(musicPcmHash(frostWaltzChart())).toBe(musicPcmHash(frostWaltzChart()));
  });
});

describe('view model', () => {
  it('view carries no authoritative internals', () => {
    const db = rhythmSampleDatabase();
    const world = emptyRhythmWorld();
    setRhythmDatabase(world, db, true);
    startRhythmPlay(world, 'ember-beat', 0);
    const inputs = botInputs(db.charts[0]!, { seed: 7, jitterUs: 10000 }).slice(0, 8);
    applyRhythmSessionStep(world, { step: 1, horizonUs: 3000000, inputs });
    const view = buildRhythmView(db.charts[0]!, world.play, 3000000, db.rules.health.max);
    const json = JSON.stringify(view);
    expect(json).not.toContain('inputHash');
    expect(json).not.toContain('judgementHash');
    expect(json).not.toContain('settlementId');
    expect(view.score).toBe(world.play!.score);
    expect(view.notes.length).toBeGreaterThan(0);
  });
});

describe('save slice', () => {
  function snapshot(): RhythmSnapshotData {
    const db = rhythmSampleDatabase();
    const world = emptyRhythmWorld();
    setRhythmDatabase(world, db, true);
    startRhythmPlay(world, 'frost-waltz', 0);
    const inputs = botInputs(db.charts[1]!, { seed: 9, jitterUs: 10000 }).filter((i) => i.tUs <= 3000000).slice(0, 6);
    const stepped = applyRhythmSessionStep(world, { step: 1, horizonUs: 3000000, inputs });
    if (!stepped.ok) throw new Error(`${stepped.code}: ${stepped.message}`);
    const payload = {
      version: 1 as const,
      world: structuredClone(world),
      playHash: rhythmPlayHash(world.play!),
      session: {
        step: 1, cmdSeq: 2, timeUs: 2500000,
        inputLog: [{ step: 1, horizonUs: 2500000, inputs }],
      },
    };
    return { ...payload, hash: sha256Hex(canonicalStringify(payload)) };
  }
  it('round-trips and validates', () => {
    const db = rhythmSampleDatabase();
    const slice = encodeRhythmSaveSlice(snapshot());
    const decoded = decodeRhythmSaveSlice(JSON.stringify(slice), db);
    expect(decoded.ok).toBe(true);
  });
  it('tampered slice refused by name', () => {
    const db = rhythmSampleDatabase();
    const slice = encodeRhythmSaveSlice(snapshot());
    const tampered = structuredClone(slice);
    tampered.snapshot.world.play!.score = 999999;
    const decoded = decodeRhythmSaveSlice(tampered, db);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error).toContain('RHY_SAVE_');
  });
  it('wrong-database slice refused', () => {
    const slice = encodeRhythmSaveSlice(snapshot());
    const other = rhythmSampleDatabase();
    other.charts[0]!.title = 'Changed';
    const decoded = decodeRhythmSaveSlice(slice, other);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error).toContain('RHY_SAVE_DATABASE_MISMATCH');
  });
  it('world in slice deep-validates', () => {
    const snap = snapshot();
    expect(validateRhythmWorld(snap.world)).toEqual([]);
  });
});
