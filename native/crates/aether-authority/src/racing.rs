//! G5 竞速核心移植（TS `racing.ts`）：数据库校验、固定步比赛状态机
//! （倒计时/有序检查点/圈速/暂停/重生/结算）、步寻址操作与深校验。
//! 拒绝经命令层包装为 VALIDATION_ERROR + `${RACING_CODE}: ${message}`
//! 前缀（TS throwRacing 等价），对照口径比对 code 与 message 前缀码。

use serde_json::{json, Map, Value};

use crate::commands::{
    entity_display_id, is_int_value, scene_entities, scene_settings_mut, Footprint,
};
use crate::{js_num_str, AetherError, CmdResult};

pub mod racing_err {
    pub const NOT_INITIALIZED: &str = "RACING_NOT_INITIALIZED";
    pub const NO_RACE: &str = "RACING_NO_RACE";
    pub const TRACK_NOT_FOUND: &str = "RACING_TRACK_NOT_FOUND";
    pub const VEHICLE_NOT_FOUND: &str = "RACING_VEHICLE_NOT_FOUND";
    pub const RACER_NOT_FOUND: &str = "RACING_RACER_NOT_FOUND";
    pub const CHECKPOINT_NOT_FOUND: &str = "RACING_CHECKPOINT_NOT_FOUND";
    pub const CHECKPOINT_OUT_OF_ORDER: &str = "RACING_CHECKPOINT_OUT_OF_ORDER";
    pub const RACE_NOT_RUNNING: &str = "RACING_RACE_NOT_RUNNING";
    pub const RACE_FINISHED: &str = "RACING_RACE_FINISHED";
    pub const RACER_FINISHED: &str = "RACING_RACER_FINISHED";
    pub const INVALID_TUNING: &str = "RACING_INVALID_TUNING";
    pub const INVALID_DATABASE: &str = "RACING_INVALID_DATABASE";
    pub const DUPLICATE_RACER: &str = "RACING_DUPLICATE_RACER";
    pub const TOO_MANY_RACERS: &str = "RACING_TOO_MANY_RACERS";
    pub const INVALID_LAPS: &str = "RACING_INVALID_LAPS";
    pub const INVALID_PHASE: &str = "RACING_INVALID_PHASE";
    pub const STEP_REGRESSION: &str = "RACING_STEP_REGRESSION";
    pub const RACE_ACTIVE: &str = "RACING_RACE_ACTIVE";
    pub const INVALID_ARGUMENT: &str = "RACING_INVALID_ARGUMENT";
}

pub const MAX_RACE_EVENTS: usize = 512;

/// TUNING_BOUNDS（字段序照 TS Object.keys 序）。
const TUNING_BOUNDS: [(&str, f64, f64); 14] = [
    ("mass", 200.0, 3000.0),
    ("engineForce", 0.0, 20000.0),
    ("brakeForce", 0.0, 20000.0),
    ("reverseForce", 0.0, 10000.0),
    ("maxSteerAngleDeg", 5.0, 60.0),
    ("suspensionStiffness", 1.0, 200.0),
    ("suspensionDampingRelaxation", 0.0, 20.0),
    ("suspensionDampingCompression", 0.0, 20.0),
    ("suspensionRestLength", 0.05, 2.0),
    ("wheelRadius", 0.1, 1.5),
    ("wheelBase", 1.0, 6.0),
    ("trackWidth", 0.8, 3.0),
    ("frictionSlip", 0.0, 10.0),
    ("centerOfMassY", -1.0, 1.0),
];

type RacingResult<T> = Result<T, (String, String)>;

fn rerr<T>(code: &str, message: impl Into<String>) -> RacingResult<T> {
    Err((code.to_string(), message.into()))
}

/// throwRacing 等价：VALIDATION_ERROR + `${code}: ${message}`。
fn throw_racing<T>(r: RacingResult<T>) -> CmdResult<T> {
    r.map_err(|(code, message)| AetherError::validation(format!("{code}: {message}")))
}

fn is_int(v: Option<&Value>) -> bool {
    v.map(is_int_value).unwrap_or(false)
}
fn int_of(v: Option<&Value>) -> i64 {
    v.and_then(crate::as_int).unwrap_or(0)
}
fn finite(v: Option<&Value>) -> bool {
    v.map(|x| x.is_number() && x.as_f64().map(|f| f.is_finite()).unwrap_or(false))
        .unwrap_or(false)
}
fn obj(v: &Value) -> Option<&Map<String, Value>> {
    v.as_object()
}
fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("")
}

// ---- 数据库校验 ---------------------------------------------------------------

pub fn validate_vehicle_tuning(raw: &Value) -> Vec<String> {
    let Some(t) = obj(raw) else {
        return vec!["tuning must be an object".to_string()];
    };
    let mut errors = Vec::new();
    for (field, min, max) in TUNING_BOUNDS {
        match t.get(field) {
            Some(Value::Number(n)) => {
                let v = n.as_f64().unwrap_or(f64::NAN);
                if v.is_nan() {
                    errors.push(format!("tuning.{field} must not be NaN"));
                } else if !v.is_finite() {
                    errors.push(format!("tuning.{field} must be finite"));
                } else if v < min || v > max {
                    errors.push(format!(
                        "tuning.{field} {} outside {}..{}",
                        js_num_str(v),
                        js_num_str(min),
                        js_num_str(max)
                    ));
                }
            }
            _ => errors.push(format!("tuning.{field} must be a number")),
        }
    }
    errors
}

pub fn validate_track_def(raw: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    let Some(t) = obj(raw) else {
        return vec!["track def must be an object".to_string()];
    };
    let id = t.get("id").and_then(|v| v.as_str()).unwrap_or("");
    if id.is_empty() {
        errors.push("track def missing id".to_string());
    }
    let label = if id.is_empty() {
        "track".to_string()
    } else {
        format!("track '{id}'")
    };
    if !matches!(t.get("name"), Some(Value::String(s)) if !s.is_empty()) {
        errors.push(format!("{label} missing name"));
    }
    let dl = t.get("defaultLaps");
    if !is_int(dl) || int_of(dl) < 1 || int_of(dl) > 99 {
        errors.push(format!("{label} defaultLaps must be an integer 1..99"));
    }
    let Some(cps) = t.get("checkpoints").and_then(|v| v.as_array()) else {
        errors.push(format!("{label} checkpoints must be an array"));
        return errors;
    };
    if cps.len() < 2 || cps.len() > 64 {
        errors.push(format!(
            "{label} checkpoints count {} outside 2..64",
            cps.len()
        ));
    }
    let mut cp_ids: Vec<String> = Vec::new();
    for (i, cp) in cps.iter().enumerate() {
        let cp_id = cp.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if cp_id.is_empty() {
            errors.push(format!("{label} checkpoint {i} missing id"));
            continue;
        }
        if cp_ids.iter().any(|x| x == cp_id) {
            errors.push(format!("{label} duplicate checkpoint id '{cp_id}'"));
        }
        cp_ids.push(cp_id.to_string());
        let pos_ok = cp
            .get("position")
            .and_then(|p| p.as_object())
            .map(|p| finite(p.get("x")) && finite(p.get("y")) && finite(p.get("z")))
            .unwrap_or(false);
        if !pos_ok {
            errors.push(format!(
                "{label} checkpoint '{cp_id}' position must have finite x/y/z"
            ));
        }
        let radius = cp.get("radius");
        if !finite(radius) || radius.and_then(|v| v.as_f64()).unwrap_or(0.0) <= 0.0 {
            errors.push(format!(
                "{label} checkpoint '{cp_id}' radius must be finite and > 0"
            ));
        }
        if let Some(name) = cp.get("name") {
            if !name.is_string() {
                errors.push(format!(
                    "{label} checkpoint '{cp_id}' name must be a string"
                ));
            }
        }
    }
    errors
}

pub fn validate_racing_database(raw: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    let Some(db) = obj(raw) else {
        return vec!["racing database must be an object".to_string()];
    };
    if !matches!(db.get("tracks"), Some(Value::Array(_))) {
        errors.push("database.tracks must be an array".to_string());
    }
    if !matches!(db.get("vehicles"), Some(Value::Array(_))) {
        errors.push("database.vehicles must be an array".to_string());
    }
    if !matches!(db.get("rules"), Some(Value::Object(_))) {
        errors.push("database.rules must be an object".to_string());
    }
    if !errors.is_empty() {
        return errors;
    }
    let mut track_ids: Vec<String> = Vec::new();
    for t in db.get("tracks").and_then(|v| v.as_array()).unwrap() {
        let tid = t.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if !tid.is_empty() {
            if track_ids.iter().any(|x| x == tid) {
                errors.push(format!("duplicate track id '{tid}'"));
            }
            track_ids.push(tid.to_string());
        }
        errors.extend(validate_track_def(t));
    }
    let mut vehicle_ids: Vec<String> = Vec::new();
    for v in db.get("vehicles").and_then(|x| x.as_array()).unwrap() {
        let vid = v.get("id").and_then(|x| x.as_str()).unwrap_or("");
        if vid.is_empty() {
            errors.push("vehicle def missing id".to_string());
            continue;
        }
        if vehicle_ids.iter().any(|x| x == vid) {
            errors.push(format!("duplicate vehicle id '{vid}'"));
        }
        vehicle_ids.push(vid.to_string());
        if !matches!(v.get("name"), Some(Value::String(s)) if !s.is_empty()) {
            errors.push(format!("vehicle '{vid}' missing name"));
        }
        let tuning = v.get("tuning").cloned().unwrap_or(Value::Null);
        for e in validate_vehicle_tuning(&tuning) {
            errors.push(format!("vehicle '{vid}' {e}"));
        }
    }
    let r = db.get("rules").unwrap();
    if !is_int(r.get("defaultLaps"))
        || int_of(r.get("defaultLaps")) < 1
        || int_of(r.get("defaultLaps")) > 99
    {
        errors.push("rules.defaultLaps must be an integer 1..99".to_string());
    }
    if !is_int(r.get("countdownSteps"))
        || int_of(r.get("countdownSteps")) < 0
        || int_of(r.get("countdownSteps")) > 3600
    {
        errors.push("rules.countdownSteps must be an integer 0..3600".to_string());
    }
    if !is_int(r.get("maxRacers"))
        || int_of(r.get("maxRacers")) < 1
        || int_of(r.get("maxRacers")) > 16
    {
        errors.push("rules.maxRacers must be an integer 1..16".to_string());
    }
    errors
}

pub fn validate_racing_entry(raw: &Map<String, Value>) -> Vec<String> {
    let mut errors = Vec::new();
    if !matches!(raw.get("racerId"), Some(Value::String(s)) if !s.is_empty()) {
        errors.push("RacingEntry.racerId must be a non-empty string".to_string());
    }
    if !matches!(raw.get("vehicleId"), Some(Value::String(s)) if !s.is_empty()) {
        errors.push("RacingEntry.vehicleId must be a non-empty string".to_string());
    }
    if !matches!(raw.get("isAi"), Some(Value::Bool(_))) {
        errors.push("RacingEntry.isAi must be boolean".to_string());
    }
    errors
}

// ---- 世界访问 -----------------------------------------------------------------

pub fn empty_racing_world() -> Value {
    json!({"enabled": true, "database": null, "race": null, "raceSeq": 0})
}

fn racing_world_of_scene(state: &Value) -> Option<Value> {
    state
        .get("settings")?
        .get("racing")
        .filter(|w| w.is_object())
        .cloned()
}

fn write_racing_world(state: &mut Value, world: &Value) {
    scene_settings_mut(state).insert("racing".to_string(), world.clone());
}

fn racing_world_of(state: &Value) -> CmdResult<Value> {
    racing_world_of_scene(state).ok_or_else(|| {
        AetherError::validation(format!(
            "{}: racing is not initialized in this scene; run racing.setDatabase first",
            racing_err::NOT_INITIALIZED
        ))
    })
}

fn must_racing(state: &Value) -> CmdResult<(Value, Value)> {
    let world = racing_world_of(state)?;
    match world.get("database") {
        Some(db) if db.is_object() => Ok((world.clone(), db.clone())),
        _ => Err(AetherError::validation(format!(
            "{}: racing database is not set; run racing.setDatabase first",
            racing_err::NOT_INITIALIZED
        ))),
    }
}

fn must_race(state: &Value) -> CmdResult<(Value, Value, Value)> {
    let (world, db) = must_racing(state)?;
    match world.get("race") {
        Some(race) if race.is_object() => Ok((world.clone(), db, race.clone())),
        _ => Err(AetherError::validation(format!(
            "{}: no race has been started; run racing.startRace first",
            racing_err::NO_RACE
        ))),
    }
}

pub fn racing_footprint() -> Footprint {
    Footprint {
        read: vec![
            json!({"kind": "sceneSetting", "key": "racing"}),
            json!({"kind": "collection", "name": "scene.entities"}),
        ],
        write: vec![json!({"kind": "sceneSetting", "key": "racing"})],
    }
}

pub struct EntryConfig {
    pub racer_id: String,
    pub vehicle_id: String,
    pub is_ai: bool,
}

fn racing_entries(state: &Value) -> CmdResult<Vec<EntryConfig>> {
    let mut entries = Vec::new();
    if let Some(ents) = scene_entities(state) {
        for (key, e) in ents {
            let Some(s) = e
                .get("components")
                .and_then(|c| c.get("RacingEntry"))
                .and_then(|c| c.as_object())
            else {
                continue;
            };
            let eid = e
                .as_object()
                .map(|eo| entity_display_id(eo, key))
                .unwrap_or_else(|| key.clone());
            let racer_id = s.get("racerId").and_then(|v| v.as_str()).unwrap_or("");
            let vehicle_id = s.get("vehicleId").and_then(|v| v.as_str()).unwrap_or("");
            if racer_id.is_empty() || vehicle_id.is_empty() {
                return Err(AetherError::validation(format!(
                    "{}: RacingEntry on entity '{eid}' needs racerId and vehicleId",
                    racing_err::INVALID_ARGUMENT
                )));
            }
            let Some(is_ai) = s.get("isAi").and_then(|v| v.as_bool()) else {
                return Err(AetherError::validation(format!(
                    "{}: RacingEntry on entity '{eid}' needs boolean isAi",
                    racing_err::INVALID_ARGUMENT
                )));
            };
            entries.push(EntryConfig {
                racer_id: racer_id.to_string(),
                vehicle_id: vehicle_id.to_string(),
                is_ai,
            });
        }
    }
    entries.sort_by(|a, b| a.racer_id.cmp(&b.racer_id));
    Ok(entries)
}

fn at_step_param(params: &Map<String, Value>) -> CmdResult<i64> {
    match params.get("atStep") {
        Some(v) if is_int_value(v) && int_of(Some(v)) >= 0 => Ok(int_of(Some(v))),
        _ => Err(AetherError::validation(
            "param atStep must be a non-negative integer",
        )),
    }
}

fn track_def<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    db.get("tracks")?
        .as_array()?
        .iter()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id))
}
fn vehicle_exists(db: &Value, id: &str) -> bool {
    db.get("vehicles")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .any(|v| v.get("id").and_then(|x| x.as_str()) == Some(id))
        })
        .unwrap_or(false)
}

// ---- 比赛操作 -----------------------------------------------------------------

fn push_event(state: &mut Value, event: Value) {
    let Some(obj) = state.as_object_mut() else {
        return;
    };
    let log = obj
        .entry("eventLog".to_string())
        .or_insert_with(|| json!([]));
    if let Some(arr) = log.as_array_mut() {
        arr.push(event);
        if arr.len() > MAX_RACE_EVENTS {
            let drop = arr.len() - MAX_RACE_EVENTS;
            arr.drain(0..drop);
            let pruned = obj.get("prunedEvents").and_then(crate::as_int).unwrap_or(0) + drop as i64;
            obj.insert("prunedEvents".to_string(), json!(pruned));
        }
    }
}

pub fn create_race(
    db: &Value,
    race_seq: i64,
    track_id: &str,
    entries: &[EntryConfig],
    laps: Option<&Value>,
) -> RacingResult<Value> {
    let db_errors = validate_racing_database(db);
    if !db_errors.is_empty() {
        return rerr(
            racing_err::INVALID_DATABASE,
            format!("invalid racing database: {}", db_errors.join("; ")),
        );
    }
    if race_seq < 0 {
        return rerr(
            racing_err::INVALID_ARGUMENT,
            "raceSeq must be a non-negative integer",
        );
    }
    let Some(track) = track_def(db, track_id) else {
        return rerr(
            racing_err::TRACK_NOT_FOUND,
            format!("unknown track '{track_id}'"),
        );
    };
    let laps_required: i64 = match laps {
        None => int_of(track.get("defaultLaps")),
        Some(v) => {
            if !is_int_value(v) {
                let shown = v
                    .as_f64()
                    .map(js_num_str)
                    .unwrap_or_else(|| "NaN".to_string());
                return rerr(
                    racing_err::INVALID_LAPS,
                    format!("laps must be an integer 1..99, got {shown}"),
                );
            }
            int_of(Some(v))
        }
    };
    if !(1..=99).contains(&laps_required) {
        return rerr(
            racing_err::INVALID_LAPS,
            format!(
                "laps must be an integer 1..99, got {}",
                js_num_str(laps_required as f64)
            ),
        );
    }
    if entries.is_empty() {
        return rerr(
            racing_err::INVALID_ARGUMENT,
            "at least one racer entry is required",
        );
    }
    let max_racers = int_of(db.get("rules").and_then(|r| r.get("maxRacers")));
    if entries.len() as i64 > max_racers {
        return rerr(
            racing_err::TOO_MANY_RACERS,
            format!("{} entries exceed maxRacers {}", entries.len(), max_racers),
        );
    }
    let mut seen: Vec<String> = Vec::new();
    for e in entries {
        if e.racer_id.is_empty() {
            return rerr(
                racing_err::INVALID_ARGUMENT,
                "entry racerId must be a non-empty string",
            );
        }
        if seen.contains(&e.racer_id) {
            return rerr(
                racing_err::DUPLICATE_RACER,
                format!("duplicate racer '{}'", e.racer_id),
            );
        }
        seen.push(e.racer_id.clone());
        if !vehicle_exists(db, &e.vehicle_id) {
            return rerr(
                racing_err::VEHICLE_NOT_FOUND,
                format!("unknown vehicle '{}'", e.vehicle_id),
            );
        }
    }
    let countdown = int_of(db.get("rules").and_then(|r| r.get("countdownSteps")));
    let checkpoint_ids: Vec<Value> = track
        .get("checkpoints")
        .and_then(|c| c.as_array())
        .map(|arr| {
            arr.iter()
                .map(|c| c.get("id").cloned().unwrap_or(Value::Null))
                .collect()
        })
        .unwrap_or_default();
    let racers: Vec<Value> = entries
        .iter()
        .map(|e| {
            json!({
                "racerId": e.racer_id, "vehicleId": e.vehicle_id, "isAi": e.is_ai,
                "lap": 1, "nextCheckpoint": 1, "lapTimesSteps": [], "lapStartStep": 0,
                "bestLapSteps": null, "totalSteps": null, "finished": false,
                "finishPosition": null, "respawnCount": 0, "lastCheckpointStep": 0
            })
        })
        .collect();
    let mut state = json!({
        "raceSeq": race_seq, "trackId": track_id, "lapsRequired": laps_required,
        "phase": if countdown > 0 { "countdown" } else { "running" },
        "step": 0, "countdownLeft": countdown, "pausedFrom": null,
        "checkpointIds": checkpoint_ids, "racers": racers,
        "results": null, "eventLog": [], "prunedEvents": 0
    });
    if countdown == 0 {
        push_event(&mut state, json!({"step": 0, "kind": "start"}));
    }
    Ok(state)
}

fn advance_race(state: &mut Value, steps: i64) -> RacingResult<()> {
    if steps < 0 {
        return rerr(
            racing_err::INVALID_ARGUMENT,
            format!("steps must be a non-negative integer, got {steps}"),
        );
    }
    let phase = str_of(state, "phase").to_string();
    let obj = state.as_object_mut().expect("race state object");
    if phase == "countdown" {
        let left = int_of(obj.get("countdownLeft"));
        if steps < left {
            obj.insert("countdownLeft".to_string(), json!(left - steps));
        } else {
            let leftover = steps - left;
            obj.insert("countdownLeft".to_string(), json!(0));
            obj.insert("phase".to_string(), json!("running"));
            push_event(state, json!({"step": 0, "kind": "start"}));
            let step = int_of(state.get("step")) + leftover;
            state
                .as_object_mut()
                .unwrap()
                .insert("step".to_string(), json!(step));
        }
    } else if phase == "running" {
        let step = int_of(obj.get("step")) + steps;
        obj.insert("step".to_string(), json!(step));
    }
    Ok(())
}

fn racer_index(state: &Value, racer_id: &str) -> Option<usize> {
    state
        .get("racers")?
        .as_array()?
        .iter()
        .position(|r| r.get("racerId").and_then(|v| v.as_str()) == Some(racer_id))
}

fn record_checkpoint_pass(
    state: &mut Value,
    racer_id: &str,
    checkpoint_id: &str,
) -> RacingResult<Value> {
    let phase = str_of(state, "phase").to_string();
    if phase == "finished" {
        return rerr(racing_err::RACE_FINISHED, "race is finished");
    }
    if phase != "running" {
        return rerr(
            racing_err::RACE_NOT_RUNNING,
            format!("race is not running (phase {phase})"),
        );
    }
    let Some(ri) = racer_index(state, racer_id) else {
        return rerr(
            racing_err::RACER_NOT_FOUND,
            format!("unknown racer '{racer_id}'"),
        );
    };
    let checkpoint_ids: Vec<String> = state
        .get("checkpointIds")
        .and_then(|c| c.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let n = checkpoint_ids.len() as i64;
    let (finished_flag, next_cp, lap) = {
        let r = &state.get("racers").and_then(|a| a.as_array()).unwrap()[ri];
        (
            r.get("finished").and_then(|v| v.as_bool()).unwrap_or(false),
            int_of(r.get("nextCheckpoint")),
            int_of(r.get("lap")),
        )
    };
    if finished_flag {
        return rerr(
            racing_err::RACER_FINISHED,
            format!("racer '{racer_id}' has already finished"),
        );
    }
    let Some(idx) = checkpoint_ids.iter().position(|c| c == checkpoint_id) else {
        return rerr(
            racing_err::CHECKPOINT_NOT_FOUND,
            format!("unknown checkpoint '{checkpoint_id}'"),
        );
    };
    let idx = idx as i64;
    if idx != next_cp {
        if idx == (next_cp - 1 + n) % n {
            return Ok(
                json!({"duplicate": true, "lapCompleted": false, "lapTimeSteps": null, "finished": false}),
            );
        }
        return rerr(
            racing_err::CHECKPOINT_OUT_OF_ORDER,
            format!(
                "racer '{racer_id}' must pass '{}' next, got '{checkpoint_id}'",
                checkpoint_ids
                    .get(next_cp as usize)
                    .cloned()
                    .unwrap_or_default()
            ),
        );
    }
    let step = int_of(state.get("step"));
    let laps_required = int_of(state.get("lapsRequired"));
    push_event(
        state,
        json!({"step": step, "kind": "checkpoint", "racerId": racer_id, "checkpointId": checkpoint_id, "lap": lap}),
    );
    let mut lap_completed = false;
    let mut lap_time: Option<i64> = None;
    let mut finished_now = false;
    {
        let racers = state
            .as_object_mut()
            .unwrap()
            .get_mut("racers")
            .and_then(|v| v.as_array_mut())
            .unwrap();
        let r = racers[ri].as_object_mut().unwrap();
        r.insert("lastCheckpointStep".to_string(), json!(step));
        if idx == 0 {
            let lap_start = int_of(r.get("lapStartStep"));
            let lt = step - lap_start;
            lap_time = Some(lt);
            if let Some(times) = r.get_mut("lapTimesSteps").and_then(|v| v.as_array_mut()) {
                times.push(json!(lt));
            }
            let best = match r.get("bestLapSteps").and_then(crate::as_int) {
                None => lt,
                Some(b) => b.min(lt),
            };
            r.insert("bestLapSteps".to_string(), json!(best));
            lap_completed = true;
        }
    }
    if idx == 0 {
        push_event(
            state,
            json!({"step": step, "kind": "lap", "racerId": racer_id, "checkpointId": checkpoint_id, "lap": lap, "lapTimeSteps": lap_time}),
        );
        let finished_before = state
            .get("racers")
            .and_then(|a| a.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|r| r.get("finished").and_then(|v| v.as_bool()).unwrap_or(false))
                    .count()
            })
            .unwrap_or(0) as i64;
        let racers = state
            .as_object_mut()
            .unwrap()
            .get_mut("racers")
            .and_then(|v| v.as_array_mut())
            .unwrap();
        let r = racers[ri].as_object_mut().unwrap();
        let new_lap = lap + 1;
        r.insert("lap".to_string(), json!(new_lap));
        r.insert("lapStartStep".to_string(), json!(step));
        if new_lap > laps_required {
            r.insert("finished".to_string(), json!(true));
            r.insert("totalSteps".to_string(), json!(step));
            r.insert("finishPosition".to_string(), json!(finished_before + 1));
            finished_now = true;
        }
    }
    if finished_now {
        push_event(
            state,
            json!({"step": step, "kind": "finish", "racerId": racer_id, "checkpointId": checkpoint_id, "lap": lap}),
        );
    }
    let racers = state
        .as_object_mut()
        .unwrap()
        .get_mut("racers")
        .and_then(|v| v.as_array_mut())
        .unwrap();
    racers[ri]
        .as_object_mut()
        .unwrap()
        .insert("nextCheckpoint".to_string(), json!((idx + 1) % n));
    Ok(
        json!({"duplicate": false, "lapCompleted": lap_completed, "lapTimeSteps": lap_time, "finished": finished_now}),
    )
}

fn pause_race(state: &mut Value) -> RacingResult<()> {
    let phase = str_of(state, "phase").to_string();
    if phase != "countdown" && phase != "running" {
        return rerr(
            racing_err::INVALID_PHASE,
            format!("cannot pause from phase {phase}"),
        );
    }
    let step = int_of(state.get("step"));
    let obj = state.as_object_mut().unwrap();
    obj.insert("pausedFrom".to_string(), json!(phase));
    obj.insert("phase".to_string(), json!("paused"));
    push_event(state, json!({"step": step, "kind": "pause"}));
    Ok(())
}

fn resume_race(state: &mut Value) -> RacingResult<()> {
    let phase = str_of(state, "phase").to_string();
    let paused_from = state
        .get("pausedFrom")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if phase != "paused" || paused_from.is_none() {
        return rerr(
            racing_err::INVALID_PHASE,
            format!("cannot resume from phase {phase}"),
        );
    }
    let step = int_of(state.get("step"));
    let obj = state.as_object_mut().unwrap();
    obj.insert("phase".to_string(), json!(paused_from.unwrap()));
    obj.insert("pausedFrom".to_string(), Value::Null);
    push_event(state, json!({"step": step, "kind": "resume"}));
    Ok(())
}

fn record_respawn(state: &mut Value, racer_id: &str) -> RacingResult<String> {
    let phase = str_of(state, "phase").to_string();
    if phase == "finished" {
        return rerr(racing_err::RACE_FINISHED, "race is finished");
    }
    if phase != "running" {
        return rerr(
            racing_err::RACE_NOT_RUNNING,
            format!("race is not running (phase {phase})"),
        );
    }
    let Some(ri) = racer_index(state, racer_id) else {
        return rerr(
            racing_err::RACER_NOT_FOUND,
            format!("unknown racer '{racer_id}'"),
        );
    };
    let checkpoint_ids: Vec<String> = state
        .get("checkpointIds")
        .and_then(|c| c.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let n = checkpoint_ids.len() as i64;
    let (finished_flag, next_cp) = {
        let r = &state.get("racers").and_then(|a| a.as_array()).unwrap()[ri];
        (
            r.get("finished").and_then(|v| v.as_bool()).unwrap_or(false),
            int_of(r.get("nextCheckpoint")),
        )
    };
    if finished_flag {
        return rerr(
            racing_err::RACER_FINISHED,
            format!("racer '{racer_id}' has already finished"),
        );
    }
    let target = checkpoint_ids
        .get(((next_cp - 1 + n) % n) as usize)
        .cloned()
        .unwrap_or_default();
    let step = int_of(state.get("step"));
    {
        let racers = state
            .as_object_mut()
            .unwrap()
            .get_mut("racers")
            .and_then(|v| v.as_array_mut())
            .unwrap();
        let r = racers[ri].as_object_mut().unwrap();
        let count = int_of(r.get("respawnCount")) + 1;
        r.insert("respawnCount".to_string(), json!(count));
    }
    push_event(
        state,
        json!({"step": step, "kind": "respawn", "racerId": racer_id, "checkpointId": target}),
    );
    Ok(target)
}

fn passed_in_lap(racer: &Value, checkpoint_count: i64) -> i64 {
    let next = int_of(racer.get("nextCheckpoint"));
    if next == 0 {
        checkpoint_count - 1
    } else {
        next - 1
    }
}

fn total_passed(racer: &Value, checkpoint_count: i64) -> i64 {
    (int_of(racer.get("lap")) - 1) * checkpoint_count + passed_in_lap(racer, checkpoint_count)
}

pub fn progress_key(racer: &Value) -> i64 {
    let next = int_of(racer.get("nextCheckpoint"));
    int_of(racer.get("lap")) * 128 + if next == 0 { 127 } else { next }
}

fn compute_results(state: &Value) -> Vec<Value> {
    let n = state
        .get("checkpointIds")
        .and_then(|c| c.as_array())
        .map(|a| a.len())
        .unwrap_or(0) as i64;
    let racers: Vec<Value> = state
        .get("racers")
        .and_then(|a| a.as_array())
        .cloned()
        .unwrap_or_default();
    let mut finishers: Vec<Value> = racers
        .iter()
        .filter(|r| r.get("finished").and_then(|v| v.as_bool()).unwrap_or(false))
        .cloned()
        .collect();
    let mut unfinished: Vec<Value> = racers
        .iter()
        .filter(|r| !r.get("finished").and_then(|v| v.as_bool()).unwrap_or(false))
        .cloned()
        .collect();
    let key_i = |r: &Value, k: &str| r.get(k).and_then(crate::as_int).unwrap_or(i64::MAX);
    finishers.sort_by(|a, b| {
        key_i(a, "totalSteps")
            .cmp(&key_i(b, "totalSteps"))
            .then(key_i(a, "bestLapSteps").cmp(&key_i(b, "bestLapSteps")))
            .then(str_of(a, "racerId").cmp(str_of(b, "racerId")))
    });
    unfinished.sort_by(|a, b| {
        total_passed(b, n)
            .cmp(&total_passed(a, n))
            .then(int_of(a.get("lastCheckpointStep")).cmp(&int_of(b.get("lastCheckpointStep"))))
            .then(str_of(a, "racerId").cmp(str_of(b, "racerId")))
    });
    finishers
        .into_iter()
        .chain(unfinished)
        .enumerate()
        .map(|(i, r)| {
            json!({
                "position": i as i64 + 1,
                "racerId": r.get("racerId").cloned().unwrap_or(Value::Null),
                "finished": r.get("finished").cloned().unwrap_or(json!(false)),
                "totalSteps": r.get("totalSteps").cloned().unwrap_or(Value::Null),
                "bestLapSteps": r.get("bestLapSteps").cloned().unwrap_or(Value::Null),
                "lapTimesSteps": r.get("lapTimesSteps").cloned().unwrap_or(json!([])),
                "respawnCount": r.get("respawnCount").cloned().unwrap_or(json!(0))
            })
        })
        .collect()
}

fn settle_race(state: &mut Value) -> RacingResult<Vec<Value>> {
    if let Some(results) = state.get("results").filter(|r| !r.is_null()) {
        return Ok(results.as_array().cloned().unwrap_or_default());
    }
    let results = compute_results(state);
    let step = int_of(state.get("step"));
    {
        let obj = state.as_object_mut().unwrap();
        obj.insert("results".to_string(), Value::Array(results.clone()));
        if let Some(racers) = obj.get_mut("racers").and_then(|v| v.as_array_mut()) {
            for res in &results {
                if res
                    .get("finished")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    let rid = str_of(res, "racerId").to_string();
                    let pos = res.get("position").cloned().unwrap_or(Value::Null);
                    for r in racers.iter_mut() {
                        if str_of(r, "racerId") == rid {
                            r.as_object_mut()
                                .unwrap()
                                .insert("finishPosition".to_string(), pos.clone());
                        }
                    }
                }
            }
        }
        obj.insert("phase".to_string(), json!("finished"));
        obj.insert("pausedFrom".to_string(), Value::Null);
        obj.insert("countdownLeft".to_string(), json!(0));
    }
    push_event(state, json!({"step": step, "kind": "settle"}));
    Ok(results)
}

fn advance_to_step(state: &mut Value, at_step: i64) -> RacingResult<()> {
    if at_step < 0 {
        return rerr(
            racing_err::INVALID_ARGUMENT,
            format!("atStep must be a non-negative integer, got {at_step}"),
        );
    }
    let step = int_of(state.get("step"));
    if at_step < step {
        return rerr(
            racing_err::STEP_REGRESSION,
            format!("atStep {at_step} precedes current race step {step}"),
        );
    }
    match str_of(state, "phase") {
        "countdown" => {
            let left = int_of(state.get("countdownLeft"));
            advance_race(state, left + at_step)
        }
        "running" => advance_race(state, at_step - step),
        "paused" => {
            if at_step != step {
                rerr(
                    racing_err::INVALID_PHASE,
                    format!("cannot advance to step {at_step} while paused at step {step}"),
                )
            } else {
                Ok(())
            }
        }
        _ => Ok(()),
    }
}

fn at_step_op<T>(
    state: &mut Value,
    at_step: i64,
    op: impl FnOnce(&mut Value) -> RacingResult<T>,
) -> RacingResult<T> {
    let mut trial = state.clone();
    advance_to_step(&mut trial, at_step)?;
    let r = op(&mut trial)?;
    *state = trial;
    Ok(r)
}

pub fn record_checkpoint_pass_at(
    state: &mut Value,
    racer_id: &str,
    checkpoint_id: &str,
    at_step: i64,
) -> RacingResult<Value> {
    at_step_op(state, at_step, |t| {
        record_checkpoint_pass(t, racer_id, checkpoint_id)
    })
}
pub fn pause_race_at(state: &mut Value, at_step: i64) -> RacingResult<()> {
    at_step_op(state, at_step, pause_race)
}
pub fn resume_race_at(state: &mut Value, at_step: i64) -> RacingResult<()> {
    at_step_op(state, at_step, resume_race)
}
pub fn settle_race_at(state: &mut Value, at_step: i64) -> RacingResult<Vec<Value>> {
    at_step_op(state, at_step, settle_race)
}

// ---- 深校验（validateRaceState / validateRacingWorld） -------------------------

const RACE_EVENT_KINDS: [&str; 8] = [
    "checkpoint",
    "lap",
    "finish",
    "respawn",
    "start",
    "pause",
    "resume",
    "settle",
];

pub fn validate_race_state(state: &Value, db: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    if !state.is_object() {
        return vec!["race state must be an object".to_string()];
    }
    if !is_int(state.get("raceSeq")) || int_of(state.get("raceSeq")) < 0 {
        errors.push("raceSeq must be a non-negative integer".to_string());
    }
    if !is_int(state.get("lapsRequired"))
        || int_of(state.get("lapsRequired")) < 1
        || int_of(state.get("lapsRequired")) > 99
    {
        errors.push("lapsRequired must be an integer 1..99".to_string());
    }
    if !is_int(state.get("step")) || int_of(state.get("step")) < 0 {
        errors.push("step must be a non-negative integer".to_string());
    }
    if !is_int(state.get("countdownLeft")) || int_of(state.get("countdownLeft")) < 0 {
        errors.push("countdownLeft must be a non-negative integer".to_string());
    }
    if !is_int(state.get("prunedEvents")) || int_of(state.get("prunedEvents")) < 0 {
        errors.push("prunedEvents must be a non-negative integer".to_string());
    }
    let track = track_def(db, str_of(state, "trackId"));
    if track.is_none() {
        errors.push(format!(
            "track '{}' not in database",
            str_of(state, "trackId")
        ));
    }
    let checkpoint_ids: Vec<String> = state
        .get("checkpointIds")
        .and_then(|c| c.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    if let Some(track) = track {
        let expected: Vec<String> = track
            .get("checkpoints")
            .and_then(|c| c.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|c| c.get("id").and_then(|x| x.as_str()).map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        if checkpoint_ids != expected {
            errors.push("checkpointIds do not match the track checkpoints".to_string());
        }
    }
    let n = checkpoint_ids.len();
    if !(2..=64).contains(&n) {
        errors.push(format!("checkpointIds count {n} outside 2..64"));
    }
    {
        let mut uniq = checkpoint_ids.clone();
        uniq.sort();
        uniq.dedup();
        if uniq.len() != n {
            errors.push("checkpointIds contain duplicates".to_string());
        }
    }
    let max_racers = {
        let v = db.get("rules").and_then(|r| r.get("maxRacers"));
        if is_int(v) {
            int_of(v)
        } else {
            16
        }
    };
    let countdown_steps = {
        let v = db.get("rules").and_then(|r| r.get("countdownSteps"));
        if is_int(v) {
            int_of(v)
        } else {
            3600
        }
    };
    let phase = str_of(state, "phase");
    let step = int_of(state.get("step"));
    let countdown_left = int_of(state.get("countdownLeft"));
    let paused_from = state.get("pausedFrom").and_then(|v| v.as_str());
    if !matches!(phase, "countdown" | "running" | "paused" | "finished") {
        errors.push(format!("phase '{phase}' is not a race phase"));
    }
    if phase == "countdown" {
        if step != 0 {
            errors.push("countdown phase must have step 0".to_string());
        }
        if countdown_left < 1 {
            errors.push("countdown phase must have countdownLeft >= 1".to_string());
        }
        if countdown_left > countdown_steps {
            errors.push("countdownLeft exceeds rules.countdownSteps".to_string());
        }
        if paused_from.is_some() {
            errors.push("pausedFrom must be null outside paused phase".to_string());
        }
    }
    if phase == "running" {
        if countdown_left != 0 {
            errors.push("running phase must have countdownLeft 0".to_string());
        }
        if paused_from.is_some() {
            errors.push("pausedFrom must be null outside paused phase".to_string());
        }
    }
    if phase == "paused" {
        match paused_from {
            Some("countdown") => {
                if step != 0 {
                    errors.push("paused-from-countdown must have step 0".to_string());
                }
                if countdown_left < 1 {
                    errors.push("paused-from-countdown must have countdownLeft >= 1".to_string());
                }
                if countdown_left > countdown_steps {
                    errors.push("countdownLeft exceeds rules.countdownSteps".to_string());
                }
            }
            Some("running") => {
                if countdown_left != 0 {
                    errors.push("paused-from-running must have countdownLeft 0".to_string());
                }
            }
            _ => errors.push("paused phase must record pausedFrom countdown|running".to_string()),
        }
    }
    if phase == "finished" {
        if paused_from.is_some() {
            errors.push("pausedFrom must be null outside paused phase".to_string());
        }
        if countdown_left != 0 {
            errors.push("finished phase must have countdownLeft 0".to_string());
        }
        if !matches!(state.get("results"), Some(Value::Array(_))) {
            errors.push("finished phase must carry results".to_string());
        }
    }
    if !matches!(state.get("results"), None | Some(Value::Null)) && phase != "finished" {
        errors.push("results present but phase is not finished".to_string());
    }
    let Some(racers) = state.get("racers").and_then(|v| v.as_array()) else {
        errors.push(format!("racers count must be 1..{max_racers}"));
        return errors;
    };
    if racers.is_empty() || racers.len() as i64 > max_racers {
        errors.push(format!("racers count must be 1..{max_racers}"));
        return errors;
    }
    let laps_required = int_of(state.get("lapsRequired"));
    let mut racer_ids: Vec<String> = Vec::new();
    let mut finish_positions: Vec<i64> = Vec::new();
    for r in racers {
        let rid = str_of(r, "racerId");
        if rid.is_empty() {
            errors.push("racer missing racerId".to_string());
            continue;
        }
        if racer_ids.iter().any(|x| x == rid) {
            errors.push(format!("duplicate racer '{rid}'"));
        }
        racer_ids.push(rid.to_string());
        if !vehicle_exists(db, str_of(r, "vehicleId")) {
            errors.push(format!(
                "racer '{rid}' vehicle '{}' not in database",
                str_of(r, "vehicleId")
            ));
        }
        if !matches!(r.get("isAi"), Some(Value::Bool(_))) {
            errors.push(format!("racer '{rid}' isAi must be boolean"));
        }
        let lap = int_of(r.get("lap"));
        if !is_int(r.get("lap")) || lap < 1 {
            errors.push(format!("racer '{rid}' lap must be an integer >= 1"));
        }
        let next = int_of(r.get("nextCheckpoint"));
        if !is_int(r.get("nextCheckpoint")) || next < 0 || next >= (n as i64).max(1) {
            errors.push(format!(
                "racer '{rid}' nextCheckpoint {next} outside 0..{}",
                n as i64 - 1
            ));
        }
        let lap_times: Vec<i64> = r
            .get("lapTimesSteps")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(|x| int_of(Some(x))).collect())
            .unwrap_or_default();
        let lap_times_valid = matches!(r.get("lapTimesSteps"), Some(Value::Array(a)) if a.iter().all(|v| is_int_value(v) && int_of(Some(v)) >= 0));
        if !lap_times_valid {
            errors.push(format!(
                "racer '{rid}' lapTimesSteps must be non-negative integers"
            ));
            continue;
        }
        if is_int(r.get("lap")) && lap - 1 != lap_times.len() as i64 {
            errors.push(format!(
                "racer '{rid}' lap {lap} inconsistent with {} lap times",
                lap_times.len()
            ));
        }
        let lap_sum: i64 = lap_times.iter().sum();
        let lap_start = int_of(r.get("lapStartStep"));
        if !is_int(r.get("lapStartStep")) || lap_start < 0 {
            errors.push(format!(
                "racer '{rid}' lapStartStep must be a non-negative integer"
            ));
        } else if lap_start != lap_sum {
            errors.push(format!(
                "racer '{rid}' lapStartStep {lap_start} != sum of lap times {lap_sum}"
            ));
        }
        let last_cp = int_of(r.get("lastCheckpointStep"));
        if !is_int(r.get("lastCheckpointStep")) || last_cp < 0 {
            errors.push(format!(
                "racer '{rid}' lastCheckpointStep must be a non-negative integer"
            ));
        } else {
            if is_int(state.get("step")) && last_cp > step {
                errors.push(format!(
                    "racer '{rid}' lastCheckpointStep {last_cp} exceeds race step {step}"
                ));
            }
            if is_int(r.get("lapStartStep")) && last_cp < lap_start {
                errors.push(format!(
                    "racer '{rid}' lastCheckpointStep precedes lapStartStep"
                ));
            }
        }
        if is_int(r.get("lapStartStep")) && is_int(state.get("step")) && lap_start > step {
            errors.push(format!("racer '{rid}' lapStartStep exceeds race step"));
        }
        let expected_best: Option<i64> = lap_times.iter().min().copied();
        let best = r.get("bestLapSteps").and_then(crate::as_int);
        let best_ok = match (expected_best, r.get("bestLapSteps")) {
            (None, Some(Value::Null)) => true,
            (Some(e), _) => best == Some(e),
            _ => false,
        };
        if !best_ok {
            errors.push(format!(
                "racer '{rid}' bestLapSteps {} != min lap time {}",
                r.get("bestLapSteps")
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "null".to_string()),
                expected_best
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "null".to_string())
            ));
        }
        if !is_int(r.get("respawnCount")) || int_of(r.get("respawnCount")) < 0 {
            errors.push(format!(
                "racer '{rid}' respawnCount must be a non-negative integer"
            ));
        }
        let Some(finished) = r.get("finished").and_then(|v| v.as_bool()) else {
            errors.push(format!("racer '{rid}' finished must be boolean"));
            continue;
        };
        if finished {
            if lap_times.len() as i64 != laps_required {
                errors.push(format!(
                    "finished racer '{rid}' must have exactly lapsRequired lap times"
                ));
            }
            if lap != laps_required + 1 {
                errors.push(format!("finished racer '{rid}' lap must be lapsRequired+1"));
            }
            let total = r.get("totalSteps").and_then(crate::as_int);
            if !is_int(r.get("totalSteps")) || total.unwrap_or(-1) < 0 {
                errors.push(format!(
                    "finished racer '{rid}' totalSteps must be a non-negative integer"
                ));
            } else if total != Some(lap_start) {
                errors.push(format!(
                    "finished racer '{rid}' totalSteps {} != lapStartStep {lap_start}",
                    total.unwrap_or(0)
                ));
            }
            let fp = r.get("finishPosition").and_then(crate::as_int);
            if !is_int(r.get("finishPosition")) || fp.unwrap_or(0) < 1 {
                errors.push(format!(
                    "finished racer '{rid}' finishPosition must be a positive integer"
                ));
            } else {
                finish_positions.push(fp.unwrap());
            }
            if next != 1 {
                errors.push(format!(
                    "finished racer '{rid}' nextCheckpoint must be 1 (just crossed the start line)"
                ));
            }
            if Some(last_cp) != total {
                errors.push(format!(
                    "finished racer '{rid}' lastCheckpointStep must equal totalSteps"
                ));
            }
        } else {
            if !matches!(r.get("totalSteps"), Some(Value::Null)) {
                errors.push(format!("unfinished racer '{rid}' totalSteps must be null"));
            }
            if !matches!(r.get("finishPosition"), Some(Value::Null)) {
                errors.push(format!(
                    "unfinished racer '{rid}' finishPosition must be null"
                ));
            }
            if lap_times.len() as i64 >= laps_required {
                errors.push(format!(
                    "unfinished racer '{rid}' has lapsRequired lap times but is not finished"
                ));
            }
        }
    }
    let mut sorted_positions = finish_positions.clone();
    sorted_positions.sort();
    if sorted_positions
        .iter()
        .enumerate()
        .any(|(i, p)| *p != i as i64 + 1)
    {
        errors.push(format!(
            "finishPositions must be unique and contiguous 1..{}",
            finish_positions.len()
        ));
    }
    let mut by_position: Vec<&Value> = racers
        .iter()
        .filter(|r| {
            r.get("finished").and_then(|v| v.as_bool()).unwrap_or(false)
                && is_int(r.get("finishPosition"))
        })
        .collect();
    by_position.sort_by_key(|r| int_of(r.get("finishPosition")));
    for w in by_position.windows(2) {
        if int_of(w[1].get("totalSteps")) < int_of(w[0].get("totalSteps")) {
            errors.push("finishPosition order contradicts totalSteps order".to_string());
            break;
        }
    }
    match state.get("eventLog").and_then(|v| v.as_array()) {
        None => errors.push("eventLog must be an array".to_string()),
        Some(log) => {
            if log.len() > MAX_RACE_EVENTS {
                errors.push(format!("eventLog exceeds {MAX_RACE_EVENTS} entries"));
            }
            let mut prev_step = 0i64;
            for (i, e) in log.iter().enumerate() {
                let kind = str_of(e, "kind");
                if !RACE_EVENT_KINDS.contains(&kind) {
                    errors.push(format!("event {i} has unknown kind"));
                    continue;
                }
                if !is_int(e.get("step")) || int_of(e.get("step")) < 0 {
                    errors.push(format!("event {i} step must be a non-negative integer"));
                } else {
                    let es = int_of(e.get("step"));
                    if is_int(state.get("step")) && es > step {
                        errors.push(format!("event {i} step exceeds race step"));
                    }
                    if es < prev_step {
                        errors.push(format!("event {i} step goes backwards"));
                    }
                    prev_step = es;
                }
                if let Some(rid) = e.get("racerId").and_then(|v| v.as_str()) {
                    if !racer_ids.iter().any(|x| x == rid) {
                        errors.push(format!("event {i} references unknown racer '{rid}'"));
                    }
                }
                if let Some(cid) = e.get("checkpointId").and_then(|v| v.as_str()) {
                    if !checkpoint_ids.iter().any(|x| x == cid) {
                        errors.push(format!("event {i} references unknown checkpoint '{cid}'"));
                    }
                }
                if let Some(l) = e.get("lap") {
                    if !is_int_value(l) || int_of(Some(l)) < 1 {
                        errors.push(format!("event {i} lap must be a positive integer"));
                    }
                }
                if let Some(l) = e.get("lapTimeSteps") {
                    if !is_int_value(l) || int_of(Some(l)) < 0 {
                        errors.push(format!(
                            "event {i} lapTimeSteps must be a non-negative integer"
                        ));
                    }
                }
            }
        }
    }
    if let Some(results) = state.get("results").and_then(|v| v.as_array()) {
        if results.len() != racers.len() {
            errors.push("results length must equal racers length".to_string());
        } else {
            let expected = compute_results(state);
            for (i, res) in results.iter().enumerate() {
                let exp = &expected[i];
                if int_of(res.get("position")) != i as i64 + 1 {
                    errors.push(format!("result {i} position must be {}", i + 1));
                    continue;
                }
                if str_of(res, "racerId") != str_of(exp, "racerId") {
                    errors.push(format!(
                        "result {i} racer '{}' contradicts settlement ordering (expected '{}')",
                        str_of(res, "racerId"),
                        str_of(exp, "racerId")
                    ));
                    continue;
                }
                let matches = res.get("finished") == exp.get("finished")
                    && res.get("totalSteps") == exp.get("totalSteps")
                    && res.get("bestLapSteps") == exp.get("bestLapSteps")
                    && res.get("respawnCount") == exp.get("respawnCount")
                    && res.get("lapTimesSteps") == exp.get("lapTimesSteps");
                if !matches {
                    errors.push(format!(
                        "result {i} for '{}' does not match racer state",
                        str_of(res, "racerId")
                    ));
                }
                if let Some(racer) = racers
                    .iter()
                    .find(|r| str_of(r, "racerId") == str_of(res, "racerId"))
                {
                    if racer
                        .get("finished")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                        && racer.get("finishPosition") != res.get("position")
                    {
                        errors.push(format!(
                            "finished racer '{}' finishPosition contradicts settled position",
                            str_of(res, "racerId")
                        ));
                    }
                }
            }
        }
    }
    errors
}

pub fn validate_racing_world(world: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    if !world.is_object() {
        return vec!["racing world must be an object".to_string()];
    }
    if !matches!(world.get("enabled"), Some(Value::Bool(_))) {
        errors.push("enabled must be boolean".to_string());
    }
    let db = world.get("database").filter(|d| !d.is_null());
    if let Some(db) = db {
        errors.extend(validate_racing_database(db));
    }
    if let Some(race) = world.get("race").filter(|r| !r.is_null()) {
        match db {
            None => errors.push("race present without database".to_string()),
            Some(db) => errors.extend(validate_race_state(race, db)),
        }
    }
    if !is_int(world.get("raceSeq")) || int_of(world.get("raceSeq")) < 0 {
        errors.push("raceSeq invalid".to_string());
    }
    errors
}

// ---- 命令层（commands.ts racing.* 7 条） ---------------------------------------

pub fn validate_command(
    cmd_type: &str,
    params: &Map<String, Value>,
    state: &Value,
) -> CmdResult<()> {
    match cmd_type {
        "racing.setDatabase" => {
            let db = params.get("database").cloned().unwrap_or(Value::Null);
            let errors = validate_racing_database(&db);
            if !errors.is_empty() {
                return Err(AetherError::validation(errors.join("; ")));
            }
            if let Some(world) = racing_world_of_scene(state) {
                if let Some(race) = world.get("race").filter(|r| r.is_object()) {
                    if str_of(race, "phase") != "finished" {
                        return Err(AetherError::validation(format!(
                            "{}: cannot replace the racing database during an active race",
                            racing_err::RACE_ACTIVE
                        )));
                    }
                }
            }
            if let Some(ents) = scene_entities(state) {
                for (key, e) in ents {
                    let Some(s) = e.get("components").and_then(|c| c.get("RacingEntry")) else {
                        continue;
                    };
                    if let Some(vid) = s.get("vehicleId").and_then(|v| v.as_str()) {
                        if !vid.is_empty() && !vehicle_exists(&db, vid) {
                            let eid = e
                                .as_object()
                                .map(|eo| entity_display_id(eo, key))
                                .unwrap_or_else(|| key.clone());
                            return Err(AetherError::validation(format!(
                                "RacingEntry on '{eid}' references vehicle '{vid}' missing from the new database"
                            )));
                        }
                    }
                }
            }
            Ok(())
        }
        "racing.startRace" => {
            let (world, db) = must_racing(state)?;
            if let Some(laps) = params.get("laps") {
                if !laps.is_number() {
                    return Err(AetherError::validation("param laps must be a number"));
                }
            }
            let track_id = crate::commands::str_param(params, "trackId")?;
            let entries = racing_entries(state)?;
            throw_racing(create_race(
                &db,
                int_of(world.get("raceSeq")) + 1,
                &track_id,
                &entries,
                params.get("laps"),
            ))?;
            Ok(())
        }
        "racing.checkpointPass" => {
            let (_, _, race) = must_race(state)?;
            let mut trial = race.clone();
            throw_racing(record_checkpoint_pass_at(
                &mut trial,
                &crate::commands::str_param(params, "racerId")?,
                &crate::commands::str_param(params, "checkpointId")?,
                at_step_param(params)?,
            ))?;
            Ok(())
        }
        "racing.pause" => {
            let (_, _, race) = must_race(state)?;
            let mut trial = race.clone();
            throw_racing(pause_race_at(&mut trial, at_step_param(params)?))?;
            Ok(())
        }
        "racing.resume" => {
            let (_, _, race) = must_race(state)?;
            let mut trial = race.clone();
            throw_racing(resume_race_at(&mut trial, at_step_param(params)?))?;
            Ok(())
        }
        "racing.respawn" => {
            let (_, _, race) = must_race(state)?;
            let mut trial = race.clone();
            throw_racing(record_respawn(
                &mut trial,
                &crate::commands::str_param(params, "racerId")?,
            ))?;
            Ok(())
        }
        "racing.settle" => {
            let (_, _, race) = must_race(state)?;
            let mut trial = race.clone();
            throw_racing(settle_race_at(&mut trial, at_step_param(params)?))?;
            Ok(())
        }
        _ => Err(AetherError::new(
            crate::err::UNKNOWN_COMMAND,
            format!("unknown command type {cmd_type}"),
        )),
    }
}

pub fn apply_command(
    cmd_type: &str,
    params: &Map<String, Value>,
    state: &mut Value,
) -> CmdResult<()> {
    match cmd_type {
        "racing.setDatabase" => {
            let mut world = racing_world_of_scene(state).unwrap_or_else(empty_racing_world);
            let obj = world.as_object_mut().expect("racing world object");
            let enabled = params.get("enabled") != Some(&Value::Bool(false));
            obj.insert("enabled".to_string(), json!(enabled));
            obj.insert(
                "database".to_string(),
                params.get("database").cloned().unwrap_or(Value::Null),
            );
            obj.insert("race".to_string(), Value::Null);
            write_racing_world(state, &world);
            Ok(())
        }
        "racing.startRace" => {
            let (mut world, db) = must_racing(state)?;
            let track_id = crate::commands::str_param(params, "trackId")?;
            let entries = racing_entries(state)?;
            let race = throw_racing(create_race(
                &db,
                int_of(world.get("raceSeq")) + 1,
                &track_id,
                &entries,
                params.get("laps"),
            ))?;
            let seq = int_of(race.get("raceSeq"));
            let obj = world.as_object_mut().unwrap();
            obj.insert("race".to_string(), race);
            obj.insert("raceSeq".to_string(), json!(seq));
            write_racing_world(state, &world);
            Ok(())
        }
        "racing.checkpointPass"
        | "racing.pause"
        | "racing.resume"
        | "racing.respawn"
        | "racing.settle" => {
            let (mut world, _, mut race) = must_race(state)?;
            match cmd_type {
                "racing.checkpointPass" => {
                    throw_racing(record_checkpoint_pass_at(
                        &mut race,
                        &crate::commands::str_param(params, "racerId")?,
                        &crate::commands::str_param(params, "checkpointId")?,
                        at_step_param(params)?,
                    ))?;
                }
                "racing.pause" => {
                    throw_racing(pause_race_at(&mut race, at_step_param(params)?))?;
                }
                "racing.resume" => {
                    throw_racing(resume_race_at(&mut race, at_step_param(params)?))?;
                }
                "racing.respawn" => {
                    throw_racing(record_respawn(
                        &mut race,
                        &crate::commands::str_param(params, "racerId")?,
                    ))?;
                }
                _ => {
                    throw_racing(settle_race_at(&mut race, at_step_param(params)?))?;
                }
            }
            world
                .as_object_mut()
                .unwrap()
                .insert("race".to_string(), race);
            write_racing_world(state, &world);
            Ok(())
        }
        _ => Err(AetherError::new(
            crate::err::UNKNOWN_COMMAND,
            format!("unknown command type {cmd_type}"),
        )),
    }
}
