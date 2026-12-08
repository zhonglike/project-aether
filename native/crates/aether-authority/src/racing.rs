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

// MAX_RACE_EVENTS / TUNING_BOUNDS 随校验实现下沉 aether-scene（见下方 re-export）。

type RacingResult<T> = Result<T, (String, String)>;

fn rerr<T>(code: &str, message: impl Into<String>) -> RacingResult<T> {
    Err((code.to_string(), message.into()))
}

/// throwRacing 等价：VALIDATION_ERROR + `${code}: ${message}`。
fn throw_racing<T>(r: RacingResult<T>) -> CmdResult<T> {
    r.map_err(|(code, message)| AetherError::validation(format!("{code}: {message}")))
}

fn int_of(v: Option<&Value>) -> i64 {
    v.and_then(crate::as_int).unwrap_or(0)
}
fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("")
}

// ---- 数据库校验 ---------------------------------------------------------------

// ---- 数据库/比赛深校验：实现下沉 aether-scene（A4 LOAD GAP），此处 re-export ----
pub use aether_scene::deep::racing::{
    compute_results, passed_in_lap, total_passed, track_def, validate_race_state,
    validate_racing_database, validate_racing_world, validate_track_def, validate_vehicle_tuning,
    vehicle_exists, MAX_RACE_EVENTS,
};

pub fn validate_racing_entry(raw: &Map<String, Value>) -> Vec<String> {
    aether_scene::deep::racing::validate_racing_entry(&Value::Object(raw.clone()))
}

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

pub fn progress_key(racer: &Value) -> i64 {
    let next = int_of(racer.get("nextCheckpoint"));
    int_of(racer.get("lap")) * 128 + if next == 0 { 127 } else { next }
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
