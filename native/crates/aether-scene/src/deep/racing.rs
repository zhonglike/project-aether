//! Racing 域加载深校验（TS `racing.ts` validateVehicleTuning /
//! validateTrackDef / validateRacingDatabase / validateRacingEntry /
//! validateRaceState / validateRacingWorld 逐字镜像）。
//! A4 LOAD GAP：校验实现自 aether-authority 下沉至本 crate，
//! authority 命令层经 re-export 复用同一实现（单一事实源）。

use aether_core_types::{Map, Value};

pub const MAX_RACE_EVENTS: usize = 512;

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

fn is_int(v: Option<&Value>) -> bool {
    super::is_int(v)
}
fn int_of(v: Option<&Value>) -> i64 {
    super::int_of(v)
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
fn as_int(v: &Value) -> Option<i64> {
    if super::is_int(Some(v)) {
        Some(super::int_of(Some(v)))
    } else {
        None
    }
}

pub fn vehicle_def<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    db.get("vehicles")?
        .as_array()?
        .iter()
        .find(|v| v.get("id").and_then(|x| x.as_str()) == Some(id))
}

pub fn track_def<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    db.get("tracks")?
        .as_array()?
        .iter()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id))
}
pub fn vehicle_exists(db: &Value, id: &str) -> bool {
    db.get("vehicles")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .any(|v| v.get("id").and_then(|x| x.as_str()) == Some(id))
        })
        .unwrap_or(false)
}

pub fn passed_in_lap(racer: &Value, checkpoint_count: i64) -> i64 {
    let next = int_of(racer.get("nextCheckpoint"));
    if next == 0 {
        checkpoint_count - 1
    } else {
        next - 1
    }
}

pub fn total_passed(racer: &Value, checkpoint_count: i64) -> i64 {
    (int_of(racer.get("lap")) - 1) * checkpoint_count + passed_in_lap(racer, checkpoint_count)
}

pub fn progress_key(racer: &Value) -> i64 {
    let next = int_of(racer.get("nextCheckpoint"));
    int_of(racer.get("lap")) * 128 + if next == 0 { 127 } else { next }
}

pub fn compute_results(state: &Value) -> Vec<Value> {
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
    let key_i = |r: &Value, k: &str| r.get(k).and_then(as_int).unwrap_or(i64::MAX);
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
            let mut m = Map::new();
            m.insert("position".to_string(), Value::Number((i as i64 + 1).into()));
            m.insert(
                "racerId".to_string(),
                r.get("racerId").cloned().unwrap_or(Value::Null),
            );
            m.insert(
                "finished".to_string(),
                r.get("finished").cloned().unwrap_or(Value::Bool(false)),
            );
            m.insert(
                "totalSteps".to_string(),
                r.get("totalSteps").cloned().unwrap_or(Value::Null),
            );
            m.insert(
                "bestLapSteps".to_string(),
                r.get("bestLapSteps").cloned().unwrap_or(Value::Null),
            );
            m.insert(
                "lapTimesSteps".to_string(),
                r.get("lapTimesSteps")
                    .cloned()
                    .unwrap_or(Value::Array(Vec::new())),
            );
            m.insert(
                "respawnCount".to_string(),
                r.get("respawnCount")
                    .cloned()
                    .unwrap_or(Value::Number(0.into())),
            );
            Value::Object(m)
        })
        .collect()
}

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
                        super::js_num(v),
                        super::js_num(min),
                        super::js_num(max)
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

pub fn validate_racing_entry(raw: &Value) -> Vec<String> {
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
        let lap_times_valid = matches!(r.get("lapTimesSteps"), Some(Value::Array(a)) if a.iter().all(|v| is_int(Some(v)) && int_of(Some(v)) >= 0));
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
        let best = r.get("bestLapSteps").and_then(as_int);
        let best_ok = match (expected_best, r.get("bestLapSteps")) {
            (None, Some(Value::Null)) => true,
            (Some(e), _) => best == Some(e),
            _ => false,
        };
        if !best_ok {
            errors.push(format!(
                "racer '{rid}' bestLapSteps {} != min lap time {}",
                super::js_str(r.get("bestLapSteps")),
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
            let total = r.get("totalSteps").and_then(as_int);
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
            let fp = r.get("finishPosition").and_then(as_int);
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
                    if !is_int(Some(l)) || int_of(Some(l)) < 1 {
                        errors.push(format!("event {i} lap must be a positive integer"));
                    }
                }
                if let Some(l) = e.get("lapTimeSteps") {
                    if !is_int(Some(l)) || int_of(Some(l)) < 0 {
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
