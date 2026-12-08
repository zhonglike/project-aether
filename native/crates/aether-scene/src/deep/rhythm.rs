//! Rhythm 域加载深校验（TS `rhythm.ts` validateRhythmChart /
//! validateRhythmRules / validateRhythmDatabase / judgeChart /
//! validateRhythmWorld 逐字镜像）。判定与结算由输入日志全量重算。

use aether_core_types::{canonical_stringify, sha256_hex, Value};
use std::collections::{HashMap, HashSet};

use super::{arr, get, int_of, is_int, js_num, js_str, num, truthy};

const CHART_INVALID: &str = "RHY_CHART_INVALID";
const DATABASE_INVALID: &str = "RHY_DATABASE_INVALID";
const STATE_FORGED: &str = "RHY_STATE_FORGED";
const SETTLEMENT_FORGED: &str = "RHY_SETTLEMENT_FORGED";

const MAX_RHYTHM_CHARTS: usize = 64;
const MAX_RHYTHM_NOTES: usize = 4096;
const MAX_RHYTHM_LANES: i64 = 8;
const MIN_BPM_MILLI: i64 = 20000;
const MAX_BPM_MILLI: i64 = 400000;
const MAX_CALIBRATION_US: i64 = 500000;

// ---- beat -> microsecond mapping (BigInt 语义，i128 实现) ----

fn div_round_half_up(num: i128, den: i128) -> i128 {
    (2 * num + den) / (2 * den)
}

fn segment_base_us(chart: &Value) -> Vec<i64> {
    let timing = arr(get(chart, "timing"));
    let mut bases: Vec<i64> = vec![0];
    for i in 1..timing.len() {
        let prev = &timing[i - 1];
        let cur = &timing[i];
        let diff = int_of(get(cur, "beatMilli")) as i128 - int_of(get(prev, "beatMilli")) as i128;
        let seg_us = div_round_half_up(diff * 60_000_000, int_of(get(prev, "bpmMilli")) as i128);
        bases.push(bases[i - 1] + seg_us as i64);
    }
    bases
}

fn beat_to_us(chart: &Value, beat_milli: i64) -> i64 {
    let bases = segment_base_us(chart);
    let timing = arr(get(chart, "timing"));
    let mut seg = 0usize;
    for (i, t) in timing.iter().enumerate() {
        if int_of(get(t, "beatMilli")) <= beat_milli {
            seg = i;
        } else {
            break;
        }
    }
    let s = &timing[seg];
    let diff = beat_milli as i128 - int_of(get(s, "beatMilli")) as i128;
    let within = div_round_half_up(diff * 60_000_000, int_of(get(s, "bpmMilli")) as i128) as i64;
    let mut stop_us: i64 = 0;
    for st in arr(get(chart, "stops")) {
        if int_of(get(st, "beatMilli")) < beat_milli {
            stop_us += int_of(get(st, "durationUs"));
        }
    }
    bases[seg] + within + stop_us
}

fn chart_end_us(chart: &Value) -> i64 {
    beat_to_us(chart, int_of(get(chart, "lengthBeatMilli")))
}

struct TimedNote {
    id: String,
    lane: i64,
    kind_hold: bool,
    t_us: i64,
    end_us: i64,
}

fn timed_notes(chart: &Value) -> Vec<TimedNote> {
    let mut notes: Vec<TimedNote> = arr(get(chart, "notes"))
        .iter()
        .map(|def| {
            let t = beat_to_us(chart, int_of(get(def, "beatMilli")));
            let hold = get(def, "kind").and_then(|v| v.as_str()) == Some("hold");
            let end = if hold {
                beat_to_us(chart, int_of(get(def, "endBeatMilli")))
            } else {
                t
            };
            TimedNote {
                id: get(def, "id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                lane: int_of(get(def, "lane")),
                kind_hold: hold,
                t_us: t,
                end_us: end,
            }
        })
        .collect();
    notes.sort_by(|a, b| a.t_us.cmp(&b.t_us).then_with(|| a.id.cmp(&b.id)));
    notes
}

// ---- validation ----

pub fn validate_rhythm_chart(raw: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if !truthy(raw) || !raw.is_object() {
        // TS: !raw || typeof raw !== 'object'（数组 typeof 亦为 object，
        // TS 对数组继续读字段；Rust 同：数组走字段读取路径）
        if !raw.is_array() {
            return vec![format!("{CHART_INVALID}: chart must be an object")];
        }
    }
    let c = raw;
    if !matches!(get(c, "id"), Some(Value::String(s)) if !s.is_empty()) {
        errors.push(format!(
            "{CHART_INVALID}: chart.id must be a non-empty string"
        ));
    }
    if !matches!(get(c, "title"), Some(Value::String(_))) {
        errors.push(format!("{CHART_INVALID}: chart.title must be a string"));
    }
    if !is_int(get(c, "lanes"))
        || int_of(get(c, "lanes")) < 1
        || int_of(get(c, "lanes")) > MAX_RHYTHM_LANES
    {
        errors.push(format!(
            "{CHART_INVALID}: chart.lanes must be an integer in 1..{MAX_RHYTHM_LANES}"
        ));
    }
    let lanes = if is_int(get(c, "lanes")) {
        int_of(get(c, "lanes"))
    } else {
        0
    };
    if !is_int(get(c, "lengthBeatMilli")) || int_of(get(c, "lengthBeatMilli")) <= 0 {
        errors.push(format!(
            "{CHART_INVALID}: chart.lengthBeatMilli must be a positive integer"
        ));
    }
    let length = if is_int(get(c, "lengthBeatMilli")) {
        int_of(get(c, "lengthBeatMilli"))
    } else {
        0
    };
    if get(c, "musicKind").and_then(|v| v.as_str()) != Some("procedural-synth") {
        errors.push(format!(
            "{CHART_INVALID}: chart.musicKind must be 'procedural-synth'"
        ));
    }
    if !is_int(get(c, "musicSeed"))
        || int_of(get(c, "musicSeed")) < 0
        || num(get(c, "musicSeed")) > 4294967295.0
    {
        errors.push(format!("{CHART_INVALID}: chart.musicSeed must be a uint32"));
    }
    match get(c, "timing") {
        Some(Value::Array(timing)) if !timing.is_empty() => {
            let mut prev_beat: i64 = -1;
            for (i, seg) in timing.iter().enumerate() {
                if !is_int(get(seg, "beatMilli")) || !is_int(get(seg, "bpmMilli")) {
                    errors.push(format!(
                        "{CHART_INVALID}: timing[{i}] needs integer beatMilli/bpmMilli"
                    ));
                    continue;
                }
                let beat = int_of(get(seg, "beatMilli"));
                let bpm = int_of(get(seg, "bpmMilli"));
                if i == 0 && beat != 0 {
                    errors.push(format!("{CHART_INVALID}: timing[0].beatMilli must be 0"));
                }
                if beat <= prev_beat {
                    errors.push(format!(
                        "{CHART_INVALID}: timing segments must strictly increase (index {i})"
                    ));
                }
                prev_beat = beat;
                if !(MIN_BPM_MILLI..=MAX_BPM_MILLI).contains(&bpm) {
                    errors.push(format!(
                        "{CHART_INVALID}: timing[{i}].bpmMilli out of range {MIN_BPM_MILLI}..{MAX_BPM_MILLI}"
                    ));
                }
                if beat > length {
                    errors.push(format!("{CHART_INVALID}: timing[{i}] beyond chart length"));
                }
            }
        }
        _ => errors.push(format!(
            "{CHART_INVALID}: chart.timing must be a non-empty array"
        )),
    }
    match get(c, "stops") {
        Some(Value::Array(stops)) => {
            let mut prev_beat: i64 = -1;
            for (i, st) in stops.iter().enumerate() {
                if !is_int(get(st, "beatMilli")) || !is_int(get(st, "durationUs")) {
                    errors.push(format!(
                        "{CHART_INVALID}: stops[{i}] needs integer beatMilli/durationUs"
                    ));
                    continue;
                }
                let beat = int_of(get(st, "beatMilli"));
                let dur = int_of(get(st, "durationUs"));
                if beat <= prev_beat {
                    errors.push(format!(
                        "{CHART_INVALID}: stops must strictly increase (index {i})"
                    ));
                }
                prev_beat = beat;
                if dur <= 0 || dur > 60000000 {
                    errors.push(format!(
                        "{CHART_INVALID}: stops[{i}].durationUs out of range"
                    ));
                }
                if beat < 0 || beat > length {
                    errors.push(format!("{CHART_INVALID}: stops[{i}] outside chart"));
                }
            }
        }
        _ => errors.push(format!("{CHART_INVALID}: chart.stops must be an array")),
    }
    match get(c, "notes") {
        Some(Value::Array(notes)) => {
            if notes.len() > MAX_RHYTHM_NOTES {
                errors.push(format!(
                    "{CHART_INVALID}: too many notes ({} > {MAX_RHYTHM_NOTES})",
                    notes.len()
                ));
            }
            let mut ids: HashSet<String> = HashSet::new();
            let mut lane_spans: Vec<(i64, i64, i64, String)> = Vec::new();
            for (i, n) in notes.iter().enumerate() {
                let id = get(n, "id").and_then(|v| v.as_str());
                if !matches!(id, Some(s) if !s.is_empty()) {
                    errors.push(format!(
                        "{CHART_INVALID}: notes[{i}].id must be a non-empty string"
                    ));
                    continue;
                }
                let id = id.expect("checked").to_string();
                if ids.contains(&id) {
                    errors.push(format!("{CHART_INVALID}: duplicate note id '{id}'"));
                }
                ids.insert(id.clone());
                if !is_int(get(n, "lane"))
                    || int_of(get(n, "lane")) < 0
                    || int_of(get(n, "lane")) >= lanes
                {
                    errors.push(format!("{CHART_INVALID}: notes[{i}].lane out of range"));
                }
                if !is_int(get(n, "beatMilli"))
                    || int_of(get(n, "beatMilli")) < 0
                    || int_of(get(n, "beatMilli")) > length
                {
                    errors.push(format!(
                        "{CHART_INVALID}: notes[{i}].beatMilli outside chart"
                    ));
                }
                let kind = get(n, "kind").and_then(|v| v.as_str());
                if kind != Some("tap") && kind != Some("hold") {
                    errors.push(format!("{CHART_INVALID}: notes[{i}].kind must be tap|hold"));
                } else if kind == Some("hold") {
                    if !is_int(get(n, "endBeatMilli"))
                        || int_of(get(n, "endBeatMilli")) <= int_of(get(n, "beatMilli"))
                        || int_of(get(n, "endBeatMilli")) > length
                    {
                        errors.push(format!(
                            "{CHART_INVALID}: notes[{i}] hold needs endBeatMilli in (beatMilli, length]"
                        ));
                    } else {
                        lane_spans.push((
                            int_of(get(n, "lane")),
                            int_of(get(n, "beatMilli")),
                            int_of(get(n, "endBeatMilli")),
                            id,
                        ));
                    }
                } else {
                    lane_spans.push((
                        int_of(get(n, "lane")),
                        int_of(get(n, "beatMilli")),
                        int_of(get(n, "beatMilli")),
                        id,
                    ));
                }
            }
            lane_spans.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
            for i in 1..lane_spans.len() {
                let a = &lane_spans[i - 1];
                let b = &lane_spans[i];
                if a.0 == b.0
                    && b.1 <= a.2
                    && !(a.1 == a.2 && b.1 == b.2 && a.1 != b.1)
                    && (a.1 == b.1 || b.1 < a.2 || (a.2 > a.1 && b.1 == a.2))
                {
                    errors.push(format!(
                        "{CHART_INVALID}: notes '{}' and '{}' overlap in lane {}",
                        a.3, b.3, a.0
                    ));
                }
            }
        }
        _ => errors.push(format!("{CHART_INVALID}: chart.notes must be an array")),
    }
    errors
}

pub fn validate_rhythm_rules(raw: Option<&Value>) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    let Some(r) = raw.filter(|v| truthy(v) && (v.is_object() || v.is_array())) else {
        return vec![format!("{DATABASE_INVALID}: rules must be an object")];
    };
    let (p, g, gd) = (get(r, "perfectUs"), get(r, "greatUs"), get(r, "goodUs"));
    if !is_int(p)
        || !is_int(g)
        || !is_int(gd)
        || int_of(p) <= 0
        || int_of(g) <= int_of(p)
        || int_of(gd) <= int_of(g)
        || int_of(gd) > 1000000
    {
        errors.push(format!(
            "{DATABASE_INVALID}: judgement windows must satisfy 0 < perfect < great < good <= 1000000"
        ));
    }
    let scores = get(r, "scores");
    let score_ok = scores.map(|s| {
        is_int(get(s, "perfect"))
            && is_int(get(s, "great"))
            && is_int(get(s, "good"))
            && int_of(get(s, "perfect")) >= 0
            && int_of(get(s, "great")) >= 0
            && int_of(get(s, "good")) >= 0
    });
    if score_ok != Some(true) {
        errors.push(format!(
            "{DATABASE_INVALID}: scores must be non-negative integers"
        ));
    }
    let health = get(r, "health");
    let health_ok = health.map(|h| {
        is_int(get(h, "start"))
            && is_int(get(h, "max"))
            && is_int(get(h, "missPenalty"))
            && is_int(get(h, "perfectGain"))
            && is_int(get(h, "greatGain"))
            && is_int(get(h, "goodGain"))
            && int_of(get(h, "start")) > 0
            && int_of(get(h, "max")) >= int_of(get(h, "start"))
            && int_of(get(h, "missPenalty")) >= 0
    });
    if health_ok != Some(true) {
        errors.push(format!("{DATABASE_INVALID}: health config invalid"));
    }
    errors
}

pub fn validate_rhythm_database(raw: Option<&Value>) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    let Some(db) = raw.filter(|v| truthy(v) && (v.is_object() || v.is_array())) else {
        return vec![format!("{DATABASE_INVALID}: database must be an object")];
    };
    match get(db, "charts") {
        Some(Value::Array(charts)) => {
            if charts.len() > MAX_RHYTHM_CHARTS {
                errors.push(format!("{DATABASE_INVALID}: too many charts"));
            }
            let mut ids: HashSet<String> = HashSet::new();
            for ch in charts {
                errors.extend(validate_rhythm_chart(ch));
                if let Some(Value::String(id)) = get(ch, "id") {
                    if ids.contains(id) {
                        errors.push(format!("{DATABASE_INVALID}: duplicate chart id '{id}'"));
                    }
                    ids.insert(id.clone());
                }
            }
        }
        _ => errors.push(format!(
            "{DATABASE_INVALID}: database.charts must be an array"
        )),
    }
    errors.extend(validate_rhythm_rules(get(db, "rules")));
    errors
}

// ---- judgement engine ----

#[derive(Clone)]
struct Judgement {
    note_id: String,
    part: &'static str,
    grade: &'static str,
    delta_us: Option<i64>,
    judge_time_us: i64,
    combo_after: i64,
    score_after: i64,
    health_after: i64,
}

struct JudgeOutcome {
    judgements: Vec<Judgement>,
    score: i64,
    combo: i64,
    max_combo: i64,
    health: i64,
    counts: [i64; 4], // perfect, great, good, miss
    status: &'static str,
    total_judgements: i64,
}

fn grade_for(rules: &Value, abs_delta: i64) -> &'static str {
    if abs_delta <= int_of(get(rules, "perfectUs")) {
        "perfect"
    } else if abs_delta <= int_of(get(rules, "greatUs")) {
        "great"
    } else {
        "good"
    }
}

#[derive(Clone)]
struct AdjInput {
    t: i64,
    lane: i64,
    kind_down: bool,
    idx: usize,
}

fn judge_chart(
    chart: &Value,
    rules: &Value,
    inputs: &[Value],
    calibration_us: i64,
    horizon_us: i64,
) -> JudgeOutcome {
    let notes = timed_notes(chart);
    let good = int_of(get(rules, "goodUs"));
    let adj: Vec<AdjInput> = inputs
        .iter()
        .enumerate()
        .map(|(idx, inp)| AdjInput {
            t: int_of(get(inp, "tUs")) + calibration_us,
            lane: int_of(get(inp, "lane")),
            kind_down: get(inp, "kind").and_then(|v| v.as_str()) == Some("down"),
            idx,
        })
        .collect();
    let mut downs_by_lane: HashMap<i64, Vec<AdjInput>> = HashMap::new();
    let mut ups_by_lane: HashMap<i64, Vec<AdjInput>> = HashMap::new();
    for a in &adj {
        let map = if a.kind_down {
            &mut downs_by_lane
        } else {
            &mut ups_by_lane
        };
        map.entry(a.lane).or_default().push(a.clone());
    }
    for list in downs_by_lane.values_mut().chain(ups_by_lane.values_mut()) {
        list.sort_by(|x, y| x.t.cmp(&y.t).then(x.idx.cmp(&y.idx)));
    }
    let mut used_down: HashSet<usize> = HashSet::new();
    let mut used_up: HashSet<usize> = HashSet::new();
    #[derive(Clone)]
    struct RawJ {
        note_id: String,
        part: &'static str,
        grade: &'static str,
        delta_us: Option<i64>,
        judge_time_us: i64,
    }
    let mut raw: Vec<RawJ> = Vec::new();
    let mut total_judgements: i64 = 0;

    for note in &notes {
        let downs: Vec<AdjInput> = downs_by_lane.get(&note.lane).cloned().unwrap_or_default();
        let mut best: Option<AdjInput> = None;
        let mut best_abs: i64 = i64::MAX;
        for d in &downs {
            if used_down.contains(&d.idx) {
                continue;
            }
            if d.t < note.t_us - good {
                continue;
            }
            if d.t > note.t_us + good {
                break;
            }
            let abs = (d.t - note.t_us).abs();
            if abs < best_abs
                || (abs == best_abs && best.as_ref().map(|b| d.t < b.t).unwrap_or(false))
            {
                best = Some(d.clone());
                best_abs = abs;
            }
        }
        let head_part: &'static str = if note.kind_hold { "head" } else { "tap" };
        total_judgements += if note.kind_hold { 2 } else { 1 };
        let mut head_hit = false;
        let mut head_down_t: i64 = 0;
        if let Some(best) = &best {
            used_down.insert(best.idx);
            head_hit = true;
            head_down_t = best.t;
            if horizon_us >= note.t_us + good {
                raw.push(RawJ {
                    note_id: note.id.clone(),
                    part: head_part,
                    grade: grade_for(rules, best_abs),
                    delta_us: Some(best.t - note.t_us),
                    judge_time_us: best.t,
                });
            }
        } else if horizon_us >= note.t_us + good {
            raw.push(RawJ {
                note_id: note.id.clone(),
                part: head_part,
                grade: "miss",
                delta_us: None,
                judge_time_us: note.t_us + good,
            });
        }
        if note.kind_hold {
            let end_t = note.end_us;
            if !head_hit {
                if horizon_us >= note.t_us + good && horizon_us >= end_t + good {
                    raw.push(RawJ {
                        note_id: note.id.clone(),
                        part: "tail",
                        grade: "miss",
                        delta_us: None,
                        judge_time_us: end_t + good,
                    });
                }
            } else {
                let ups: Vec<AdjInput> = ups_by_lane.get(&note.lane).cloned().unwrap_or_default();
                let up = ups
                    .iter()
                    .find(|u| !used_up.contains(&u.idx) && u.t > head_down_t)
                    .cloned();
                if let Some(up) = up.filter(|u| u.t <= horizon_us) {
                    if up.t < end_t - good {
                        used_up.insert(up.idx);
                        raw.push(RawJ {
                            note_id: note.id.clone(),
                            part: "tail",
                            grade: "miss",
                            delta_us: None,
                            judge_time_us: up.t,
                        });
                    } else if up.t <= end_t + good {
                        used_up.insert(up.idx);
                        raw.push(RawJ {
                            note_id: note.id.clone(),
                            part: "tail",
                            grade: grade_for(rules, (up.t - end_t).abs()),
                            delta_us: Some(up.t - end_t),
                            judge_time_us: up.t,
                        });
                    } else if horizon_us >= end_t + good {
                        used_up.insert(up.idx);
                        raw.push(RawJ {
                            note_id: note.id.clone(),
                            part: "tail",
                            grade: "perfect",
                            delta_us: Some(0),
                            judge_time_us: end_t,
                        });
                    }
                } else if horizon_us >= end_t + good {
                    raw.push(RawJ {
                        note_id: note.id.clone(),
                        part: "tail",
                        grade: "perfect",
                        delta_us: Some(0),
                        judge_time_us: end_t,
                    });
                }
            }
        }
    }

    raw.sort_by(|a, b| {
        a.judge_time_us
            .cmp(&b.judge_time_us)
            .then_with(|| a.note_id.cmp(&b.note_id))
            .then_with(|| {
                if a.part == b.part {
                    std::cmp::Ordering::Equal
                } else if a.part == "head" {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Greater
                }
            })
    });

    let scores = get(rules, "scores").cloned().unwrap_or(Value::Null);
    let health_cfg = get(rules, "health").cloned().unwrap_or(Value::Null);
    let mut judgements: Vec<Judgement> = Vec::new();
    let mut score: i64 = 0;
    let mut combo: i64 = 0;
    let mut max_combo: i64 = 0;
    let mut health: i64 = int_of(get(&health_cfg, "start"));
    let mut counts = [0i64; 4];
    let mut status: &'static str = "playing";
    for r in &raw {
        let ci = match r.grade {
            "perfect" => 0,
            "great" => 1,
            "good" => 2,
            _ => 3,
        };
        counts[ci] += 1;
        if r.grade == "miss" {
            combo = 0;
            health -= int_of(get(&health_cfg, "missPenalty"));
        } else {
            combo += 1;
            max_combo = max_combo.max(combo);
            score += int_of(get(&scores, r.grade));
            let gain = match r.grade {
                "perfect" => int_of(get(&health_cfg, "perfectGain")),
                "great" => int_of(get(&health_cfg, "greatGain")),
                _ => int_of(get(&health_cfg, "goodGain")),
            };
            health = int_of(get(&health_cfg, "max")).min(health + gain);
        }
        judgements.push(Judgement {
            note_id: r.note_id.clone(),
            part: r.part,
            grade: r.grade,
            delta_us: r.delta_us,
            judge_time_us: r.judge_time_us,
            combo_after: combo,
            score_after: score,
            health_after: health,
        });
        if health <= 0 {
            status = "failed";
            break;
        }
    }
    if status != "failed"
        && judgements.len() as i64 == total_judgements
        && horizon_us >= chart_end_us(chart) + good
    {
        status = "cleared";
    }
    JudgeOutcome {
        judgements,
        score,
        combo,
        max_combo,
        health,
        counts,
        status,
        total_judgements,
    }
}

fn input_log_hash(inputs: &[Value]) -> String {
    let rows: Vec<Value> = inputs
        .iter()
        .map(|i| {
            Value::Array(vec![
                get(i, "tUs").cloned().unwrap_or(Value::Null),
                get(i, "lane").cloned().unwrap_or(Value::Null),
                get(i, "kind").cloned().unwrap_or(Value::Null),
            ])
        })
        .collect();
    sha256_hex(canonical_stringify(&Value::Array(rows)).as_bytes())
}

fn judgement_rows_from_values(judgements: &[Value]) -> Value {
    Value::Array(
        judgements
            .iter()
            .map(|j| {
                Value::Array(vec![
                    get(j, "noteId").cloned().unwrap_or(Value::Null),
                    get(j, "part").cloned().unwrap_or(Value::Null),
                    get(j, "grade").cloned().unwrap_or(Value::Null),
                    get(j, "deltaUs").cloned().unwrap_or(Value::Null),
                    get(j, "judgeTimeUs").cloned().unwrap_or(Value::Null),
                    get(j, "comboAfter").cloned().unwrap_or(Value::Null),
                    get(j, "scoreAfter").cloned().unwrap_or(Value::Null),
                    get(j, "healthAfter").cloned().unwrap_or(Value::Null),
                ])
            })
            .collect(),
    )
}

fn judgement_hash_values(judgements: &[Value]) -> String {
    sha256_hex(canonical_stringify(&judgement_rows_from_values(judgements)).as_bytes())
}

fn judgement_hash_outcome(outcome: &JudgeOutcome) -> String {
    let rows: Vec<Value> = outcome
        .judgements
        .iter()
        .map(|j| {
            Value::Array(vec![
                Value::String(j.note_id.clone()),
                Value::String(j.part.to_string()),
                Value::String(j.grade.to_string()),
                j.delta_us
                    .map(|d| Value::Number(aether_core_types::Number::from(d)))
                    .unwrap_or(Value::Null),
                Value::Number(aether_core_types::Number::from(j.judge_time_us)),
                Value::Number(aether_core_types::Number::from(j.combo_after)),
                Value::Number(aether_core_types::Number::from(j.score_after)),
                Value::Number(aether_core_types::Number::from(j.health_after)),
            ])
        })
        .collect();
    sha256_hex(canonical_stringify(&Value::Array(rows)).as_bytes())
}

fn grade_of(accuracy_permille: i64, cleared: bool) -> &'static str {
    if !cleared {
        return "F";
    }
    if accuracy_permille >= 950 {
        "S"
    } else if accuracy_permille >= 900 {
        "A"
    } else if accuracy_permille >= 800 {
        "B"
    } else if accuracy_permille >= 700 {
        "C"
    } else {
        "D"
    }
}

fn build_settlement(play: &Value, outcome: &JudgeOutcome) -> Value {
    let total = outcome.total_judgements;
    let weighted = outcome.counts[0] * 1000 + outcome.counts[1] * 700 + outcome.counts[2] * 400;
    let accuracy = if total == 0 { 1000 } else { weighted / total };
    let cleared = outcome.status == "cleared";
    let inputs = arr(get(play, "inputs"));
    let ih = input_log_hash(inputs);
    let chart_id = js_str(get(play, "chartId"));
    let play_seq = js_str(get(play, "playSeq"));
    let mut counts = aether_core_types::Map::new();
    counts.insert(
        "perfect".to_string(),
        Value::Number(aether_core_types::Number::from(outcome.counts[0])),
    );
    counts.insert(
        "great".to_string(),
        Value::Number(aether_core_types::Number::from(outcome.counts[1])),
    );
    counts.insert(
        "good".to_string(),
        Value::Number(aether_core_types::Number::from(outcome.counts[2])),
    );
    counts.insert(
        "miss".to_string(),
        Value::Number(aether_core_types::Number::from(outcome.counts[3])),
    );
    let mut m = aether_core_types::Map::new();
    m.insert(
        "settlementId".to_string(),
        Value::String(sha256_hex(format!("{chart_id}|{play_seq}|{ih}").as_bytes())),
    );
    m.insert(
        "chartId".to_string(),
        get(play, "chartId").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "playSeq".to_string(),
        get(play, "playSeq").cloned().unwrap_or(Value::Null),
    );
    m.insert("cleared".to_string(), Value::Bool(cleared));
    m.insert(
        "score".to_string(),
        Value::Number(aether_core_types::Number::from(outcome.score)),
    );
    m.insert(
        "maxCombo".to_string(),
        Value::Number(aether_core_types::Number::from(outcome.max_combo)),
    );
    m.insert("counts".to_string(), Value::Object(counts));
    m.insert(
        "accuracyPermille".to_string(),
        Value::Number(aether_core_types::Number::from(accuracy)),
    );
    m.insert(
        "grade".to_string(),
        Value::String(grade_of(accuracy, cleared).to_string()),
    );
    m.insert("inputHash".to_string(), Value::String(ih));
    m.insert(
        "judgementHash".to_string(),
        Value::String(judgement_hash_outcome(outcome)),
    );
    Value::Object(m)
}

// ---- deep validation (scene load, fail-closed) ----

pub fn validate_rhythm_world(world: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if !matches!(get(world, "enabled"), Some(Value::Bool(_))) {
        errors.push(format!("{STATE_FORGED}: enabled must be boolean"));
    }
    if !is_int(get(world, "playSeq")) || int_of(get(world, "playSeq")) < 0 {
        errors.push(format!("{STATE_FORGED}: playSeq invalid"));
    }
    if !matches!(get(world, "settlements"), Some(Value::Array(_))) {
        errors.push(format!("{STATE_FORGED}: settlements must be an array"));
    }
    // TS: world.database === null（缺失为 undefined，不走此分支）
    if matches!(get(world, "database"), Some(Value::Null)) {
        if !matches!(get(world, "play"), Some(Value::Null)) {
            errors.push(format!("{STATE_FORGED}: play present without database"));
        }
        return errors;
    }
    errors.extend(validate_rhythm_database(get(world, "database")));
    if !errors.is_empty() {
        return errors;
    }
    let db = get(world, "database").expect("database validated").clone();
    let settlements = arr(get(world, "settlements")).to_vec();
    let mut seen: HashSet<String> = HashSet::new();
    for s in &settlements {
        let sid = js_str(get(s, "settlementId"));
        if seen.contains(&sid) {
            errors.push(format!("{SETTLEMENT_FORGED}: duplicate settlement '{sid}'"));
        }
        seen.insert(sid.clone());
        let expected = sha256_hex(
            format!(
                "{}|{}|{}",
                js_str(get(s, "chartId")),
                js_str(get(s, "playSeq")),
                js_str(get(s, "inputHash"))
            )
            .as_bytes(),
        );
        if sid != expected {
            errors.push(format!(
                "{SETTLEMENT_FORGED}: settlement '{sid}' id does not bind chart/playSeq/inputHash"
            ));
        }
    }
    let play = get(world, "play").filter(|p| truthy(p));
    if let Some(play) = play {
        let chart = arr(get(&db, "charts"))
            .iter()
            .find(|c| get(c, "id") == get(play, "chartId"))
            .cloned();
        let Some(chart) = chart else {
            errors.push(format!(
                "{STATE_FORGED}: play references missing chart '{}'",
                js_str(get(play, "chartId"))
            ));
            return errors;
        };
        if !is_int(get(play, "calibrationUs"))
            || int_of(get(play, "calibrationUs")).abs() > MAX_CALIBRATION_US
        {
            errors.push(format!("{STATE_FORGED}: play calibrationUs invalid"));
        }
        let inputs = arr(get(play, "inputs")).to_vec();
        let horizon = num(get(play, "horizonUs"));
        let lanes = num(get(&chart, "lanes"));
        let mut prev_t: f64 = -1.0;
        for inp in &inputs {
            let t = num(get(inp, "tUs"));
            let lane = num(get(inp, "lane"));
            if !is_int(get(inp, "tUs")) || t < prev_t || t > horizon || lane < 0.0 || lane >= lanes
            {
                errors.push(format!(
                    "{STATE_FORGED}: play input log invalid at tUs={}",
                    js_num(t)
                ));
                break;
            }
            prev_t = t;
        }
        let rules = get(&db, "rules").cloned().unwrap_or(Value::Null);
        let outcome = judge_chart(
            &chart,
            &rules,
            &inputs,
            int_of(get(play, "calibrationUs")),
            int_of(get(play, "horizonUs")),
        );
        let play_status = get(play, "status").and_then(|v| v.as_str()).unwrap_or("");
        let expected_status = if play_status == "abandoned" {
            "playing"
        } else {
            outcome.status
        };
        if play_status != "abandoned" && play_status != expected_status {
            errors.push(format!(
                "{STATE_FORGED}: play status '{}' != recomputed '{}'",
                js_str(get(play, "status")),
                outcome.status
            ));
        }
        let judgements = arr(get(play, "judgements"));
        let counts = get(play, "counts");
        let recompute_ok = judgement_hash_values(judgements) == judgement_hash_outcome(&outcome)
            && num(get(play, "score")) == outcome.score as f64
            && num(get(play, "combo")) == outcome.combo as f64
            && num(get(play, "maxCombo")) == outcome.max_combo as f64
            && num(get(play, "health")) == outcome.health as f64
            && num(counts.and_then(|c| get(c, "perfect"))) == outcome.counts[0] as f64
            && num(counts.and_then(|c| get(c, "great"))) == outcome.counts[1] as f64
            && num(counts.and_then(|c| get(c, "good"))) == outcome.counts[2] as f64
            && num(counts.and_then(|c| get(c, "miss"))) == outcome.counts[3] as f64;
        if !recompute_ok {
            errors.push(format!(
                "{STATE_FORGED}: play judgements/score do not recompute from the input log"
            ));
        }
        if play_status == "cleared" || play_status == "failed" {
            match get(play, "settlement").filter(|s| truthy(s)) {
                None => errors.push(format!(
                    "{SETTLEMENT_FORGED}: finished play has no settlement"
                )),
                Some(settlement) => {
                    let expected = build_settlement(play, &outcome);
                    if canonical_stringify(settlement) != canonical_stringify(&expected) {
                        errors.push(format!(
                            "{SETTLEMENT_FORGED}: settlement does not recompute from the input log"
                        ));
                    }
                    let sid = get(settlement, "settlementId");
                    if !settlements.iter().any(|s| get(s, "settlementId") == sid) {
                        errors.push(format!(
                            "{SETTLEMENT_FORGED}: settlement missing from world settlements"
                        ));
                    }
                }
            }
        } else if !matches!(get(play, "settlement"), Some(Value::Null)) {
            errors.push(format!(
                "{SETTLEMENT_FORGED}: unfinished play carries a settlement"
            ));
        }
    }
    errors
}
