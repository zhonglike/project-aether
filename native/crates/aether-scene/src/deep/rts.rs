//! RTS 域加载深校验（TS `rts.ts` validateRtsDatabase / findPath /
//! validateRtsMatchState / validateRtsMatchComponent 逐字镜像：
//! 账本守恒、终局不可逆、路线合法与 spawn 计划全量重算）。

use aether_core_types::{canonical_stringify, sha256_hex, Value};
use std::collections::{HashMap, HashSet};

use super::{arr, get, int_of, is_int, js_num, js_str, num, truthy};

#[derive(Clone, Debug)]
pub struct RtsIssue {
    pub code: &'static str,
    pub message: String,
}

fn issue(code: &'static str, message: String) -> RtsIssue {
    RtsIssue { code, message }
}

const INVALID_DATABASE: &str = "RTS_INVALID_DATABASE";
const NON_FINITE_VALUE: &str = "RTS_NON_FINITE_VALUE";
const OUT_OF_RANGE: &str = "RTS_OUT_OF_RANGE";
const EMPTY_COLLECTION: &str = "RTS_EMPTY_COLLECTION";
const DUPLICATE_ID: &str = "RTS_DUPLICATE_ID";
const DUPLICATE_CELL: &str = "RTS_DUPLICATE_CELL";
const CELL_OUT_OF_BOUNDS: &str = "RTS_CELL_OUT_OF_BOUNDS";
const SPAWN_ON_BLOCKED: &str = "RTS_SPAWN_ON_BLOCKED";
const BASE_ON_BLOCKED: &str = "RTS_BASE_ON_BLOCKED";
const SPAWN_EQUALS_BASE: &str = "RTS_SPAWN_EQUALS_BASE";
const UNKNOWN_ENEMY_REF: &str = "RTS_UNKNOWN_ENEMY_REF";
const UNKNOWN_TOWER_DEF: &str = "RTS_UNKNOWN_TOWER_DEF";
const UNKNOWN_ENEMY_DEF: &str = "RTS_UNKNOWN_ENEMY_DEF";
const EMPTY_WAVE: &str = "RTS_EMPTY_WAVE";
const NO_PATH: &str = "RTS_NO_PATH";
const DATABASE_MISMATCH: &str = "RTS_DATABASE_MISMATCH";
const CELL_NOT_BUILDABLE: &str = "RTS_CELL_NOT_BUILDABLE";
const CELL_OCCUPIED: &str = "RTS_CELL_OCCUPIED";
const INVALID_STATE: &str = "RTS_INVALID_STATE";
const DUPLICATE_INSTANCE: &str = "RTS_DUPLICATE_INSTANCE";
const LEDGER_MISMATCH: &str = "RTS_LEDGER_MISMATCH";
const BASE_HP_MISMATCH: &str = "RTS_BASE_HP_MISMATCH";
const TERMINAL_INCONSISTENT: &str = "RTS_TERMINAL_INCONSISTENT";
const PATH_INVALID: &str = "RTS_PATH_INVALID";
const STATE_INCONSISTENT: &str = "RTS_STATE_INCONSISTENT";

const MAX_RTS_MAP_DIM: f64 = 128.0;
const MAX_RTS_TOWER_DEFS: usize = 128;
const MAX_RTS_ENEMY_DEFS: usize = 128;
const MAX_RTS_WAVES: usize = 256;
const MAX_RTS_GROUPS_PER_WAVE: usize = 64;
const MAX_RTS_COUNT_PER_GROUP: f64 = 1000.0;
const MAX_RTS_TOWER_LEVELS: usize = 16;
const MAX_GOLD: f64 = 1_000_000_000.0;

fn is_record(v: &Value) -> bool {
    v.is_object()
}

fn is_finite_number(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Number(n)) if n.as_f64().map(|f| f.is_finite()).unwrap_or(false))
}

fn check_finite(issues: &mut Vec<RtsIssue>, label: &str, v: Option<&Value>) -> bool {
    match v {
        Some(Value::Number(n)) => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            if f.is_nan() {
                issues.push(issue(NON_FINITE_VALUE, format!("{label} must not be NaN")));
                false
            } else if !f.is_finite() {
                issues.push(issue(NON_FINITE_VALUE, format!("{label} must be finite")));
                false
            } else {
                true
            }
        }
        _ => {
            issues.push(issue(INVALID_DATABASE, format!("{label} must be a number")));
            false
        }
    }
}

fn check_int_range(
    issues: &mut Vec<RtsIssue>,
    label: &str,
    v: Option<&Value>,
    min: f64,
    max: f64,
) -> bool {
    if !check_finite(issues, label, v) {
        return false;
    }
    let f = num(v);
    if f.fract() != 0.0 || f < min || f > max {
        issues.push(issue(
            OUT_OF_RANGE,
            format!(
                "{label} must be an integer {}..{}, got {}",
                js_num(min),
                js_num(max),
                js_num(f)
            ),
        ));
        return false;
    }
    true
}

fn check_positive(issues: &mut Vec<RtsIssue>, label: &str, v: Option<&Value>, max: f64) -> bool {
    if !check_finite(issues, label, v) {
        return false;
    }
    let f = num(v);
    if f <= 0.0 || f > max {
        let max_part = if max.is_finite() {
            format!(" and <= {}", js_num(max))
        } else {
            String::new()
        };
        issues.push(issue(
            OUT_OF_RANGE,
            format!("{label} must be > 0{max_part}, got {}", js_num(f)),
        ));
        return false;
    }
    true
}

fn validate_cell_list(
    issues: &mut Vec<RtsIssue>,
    label: &str,
    raw: Option<&Value>,
    cell_count: i64,
    min_count: usize,
) -> Vec<i64> {
    let Some(Value::Array(list)) = raw else {
        issues.push(issue(INVALID_DATABASE, format!("{label} must be an array")));
        return Vec::new();
    };
    if list.len() < min_count {
        issues.push(issue(
            EMPTY_COLLECTION,
            format!("{label} must contain at least {min_count} cell(s)"),
        ));
    }
    let mut seen: HashSet<i64> = HashSet::new();
    let mut cells: Vec<i64> = Vec::new();
    for (i, c) in list.iter().enumerate() {
        if !check_finite(issues, &format!("{label}[{i}]"), Some(c)) {
            continue;
        }
        let f = num(Some(c));
        if f.fract() != 0.0 {
            issues.push(issue(
                OUT_OF_RANGE,
                format!(
                    "{label}[{i}] must be an integer cell index, got {}",
                    js_num(f)
                ),
            ));
            continue;
        }
        let cell = f as i64;
        if cell < 0 || cell >= cell_count {
            issues.push(issue(
                CELL_OUT_OF_BOUNDS,
                format!("{label}[{i}] cell {cell} outside 0..{}", cell_count - 1),
            ));
            continue;
        }
        if seen.contains(&cell) {
            issues.push(issue(
                DUPLICATE_CELL,
                format!("{label} contains duplicate cell {cell}"),
            ));
            continue;
        }
        seen.insert(cell);
        cells.push(cell);
    }
    cells
}

// ---- pathfinding (deterministic 4-direction A*, TS findPath mirror) ----

fn manhattan(width: i64, a: i64, b: i64) -> i64 {
    let ax = a % width;
    let ay = a / width;
    let bx = b % width;
    let by = b / width;
    (ax - bx).abs() + (ay - by).abs()
}

fn find_path(
    width: i64,
    height: i64,
    blocked: &HashSet<i64>,
    from_cell: i64,
    to_cell: i64,
) -> Option<Vec<i64>> {
    let cell_count = width * height;
    if from_cell < 0 || from_cell >= cell_count || to_cell < 0 || to_cell >= cell_count {
        return None;
    }
    if blocked.contains(&from_cell) || blocked.contains(&to_cell) {
        return None;
    }
    if from_cell == to_cell {
        return Some(vec![from_cell]);
    }
    let n = cell_count as usize;
    let mut g_score = vec![-1i64; n];
    let mut came_from = vec![-1i64; n];
    let mut closed = vec![false; n];
    let mut f_of = vec![0i64; n];
    let mut h_of = vec![0i64; n];
    // Binary heap ordered by (f, h, cell), TS mirror.
    let mut heap: Vec<i64> = Vec::new();
    let less = |f_of: &[i64], h_of: &[i64], a: i64, b: i64| -> bool {
        if f_of[a as usize] != f_of[b as usize] {
            f_of[a as usize] < f_of[b as usize]
        } else if h_of[a as usize] != h_of[b as usize] {
            h_of[a as usize] < h_of[b as usize]
        } else {
            a < b
        }
    };
    let push = |heap: &mut Vec<i64>, f_of: &[i64], h_of: &[i64], cell: i64| {
        heap.push(cell);
        let mut i = heap.len() - 1;
        while i > 0 {
            let parent = (i - 1) >> 1;
            if !less(f_of, h_of, heap[i], heap[parent]) {
                break;
            }
            heap.swap(i, parent);
            i = parent;
        }
    };
    g_score[from_cell as usize] = 0;
    h_of[from_cell as usize] = manhattan(width, from_cell, to_cell);
    f_of[from_cell as usize] = h_of[from_cell as usize];
    push(&mut heap, &f_of, &h_of, from_cell);
    while !heap.is_empty() {
        let top = heap[0];
        let last = heap.pop().expect("non-empty");
        if !heap.is_empty() {
            heap[0] = last;
            let mut i = 0usize;
            loop {
                let left = i * 2 + 1;
                let right = left + 1;
                let mut smallest = i;
                if left < heap.len() && less(&f_of, &h_of, heap[left], heap[smallest]) {
                    smallest = left;
                }
                if right < heap.len() && less(&f_of, &h_of, heap[right], heap[smallest]) {
                    smallest = right;
                }
                if smallest == i {
                    break;
                }
                heap.swap(i, smallest);
                i = smallest;
            }
        }
        let current = top;
        if closed[current as usize] {
            continue;
        }
        closed[current as usize] = true;
        if current == to_cell {
            let mut cells: Vec<i64> = Vec::new();
            let mut c = current;
            while c != -1 {
                cells.push(c);
                c = came_from[c as usize];
            }
            cells.reverse();
            return Some(cells);
        }
        let cx = current % width;
        let cy = current / width;
        for (dx, dy) in [(0i64, -1i64), (1, 0), (0, 1), (-1, 0)] {
            let nx = cx + dx;
            let ny = cy + dy;
            if nx < 0 || ny < 0 || nx >= width || ny >= height {
                continue;
            }
            let neighbor = ny * width + nx;
            if blocked.contains(&neighbor) || closed[neighbor as usize] {
                continue;
            }
            let tentative_g = g_score[current as usize] + 1;
            if g_score[neighbor as usize] == -1 || tentative_g < g_score[neighbor as usize] {
                g_score[neighbor as usize] = tentative_g;
                came_from[neighbor as usize] = current;
                h_of[neighbor as usize] = manhattan(width, neighbor, to_cell);
                f_of[neighbor as usize] = tentative_g + h_of[neighbor as usize];
                push(&mut heap, &f_of, &h_of, neighbor);
            }
        }
    }
    None
}

fn find_path_to_base_ok(
    width: i64,
    height: i64,
    blocked: &HashSet<i64>,
    bases: &[i64],
    from: i64,
) -> bool {
    bases
        .iter()
        .any(|&b| find_path(width, height, blocked, from, b).is_some())
}

// ---- database validation ----

pub fn validate_rts_database(raw: &Value) -> Vec<RtsIssue> {
    let mut issues: Vec<RtsIssue> = Vec::new();
    if !is_record(raw) {
        return vec![issue(
            INVALID_DATABASE,
            "rts database must be an object".to_string(),
        )];
    }
    let db = raw;
    let mut width: i64 = 0;
    let mut height: i64 = 0;
    let mut blocked: Vec<i64> = Vec::new();
    let mut spawns: Vec<i64> = Vec::new();
    let mut bases: Vec<i64> = Vec::new();
    match get(db, "map") {
        Some(m) if is_record(m) => {
            if check_int_range(
                &mut issues,
                "map.width",
                get(m, "width"),
                1.0,
                MAX_RTS_MAP_DIM,
            ) {
                width = int_of(get(m, "width"));
            }
            if check_int_range(
                &mut issues,
                "map.height",
                get(m, "height"),
                1.0,
                MAX_RTS_MAP_DIM,
            ) {
                height = int_of(get(m, "height"));
            }
            if width > 0 && height > 0 {
                let cell_count = width * height;
                blocked = validate_cell_list(
                    &mut issues,
                    "map.blockedCells",
                    get(m, "blockedCells"),
                    cell_count,
                    0,
                );
                spawns = validate_cell_list(
                    &mut issues,
                    "map.spawnCells",
                    get(m, "spawnCells"),
                    cell_count,
                    1,
                );
                bases = validate_cell_list(
                    &mut issues,
                    "map.baseCells",
                    get(m, "baseCells"),
                    cell_count,
                    1,
                );
                let blocked_set: HashSet<i64> = blocked.iter().copied().collect();
                for s in &spawns {
                    if blocked_set.contains(s) {
                        issues.push(issue(
                            SPAWN_ON_BLOCKED,
                            format!("spawn cell {s} is on a blocked cell"),
                        ));
                    }
                }
                for b in &bases {
                    if blocked_set.contains(b) {
                        issues.push(issue(
                            BASE_ON_BLOCKED,
                            format!("base cell {b} is on a blocked cell"),
                        ));
                    }
                }
                let base_set: HashSet<i64> = bases.iter().copied().collect();
                for s in &spawns {
                    if base_set.contains(s) {
                        issues.push(issue(
                            SPAWN_EQUALS_BASE,
                            format!("cell {s} is both a spawn cell and a base cell"),
                        ));
                    }
                }
            }
        }
        _ => issues.push(issue(
            INVALID_DATABASE,
            "database.map must be an object".to_string(),
        )),
    }
    // Towers.
    let mut tower_ids: HashSet<String> = HashSet::new();
    match get(db, "towers") {
        Some(Value::Array(towers)) => {
            if towers.is_empty() {
                issues.push(issue(
                    EMPTY_COLLECTION,
                    "database.towers must define at least one tower".to_string(),
                ));
            }
            if towers.len() > MAX_RTS_TOWER_DEFS {
                issues.push(issue(
                    OUT_OF_RANGE,
                    format!(
                        "database.towers count {} exceeds {MAX_RTS_TOWER_DEFS}",
                        towers.len()
                    ),
                ));
            }
            for (i, t) in towers.iter().enumerate() {
                if !is_record(t) || !matches!(get(t, "id"), Some(Value::String(s)) if !s.is_empty())
                {
                    issues.push(issue(INVALID_DATABASE, format!("towers[{i}] missing id")));
                    continue;
                }
                let tid = get(t, "id").and_then(|v| v.as_str()).expect("checked");
                let label = format!("tower '{tid}'");
                if tower_ids.contains(tid) {
                    issues.push(issue(DUPLICATE_ID, format!("duplicate tower id '{tid}'")));
                }
                tower_ids.insert(tid.to_string());
                if !matches!(get(t, "name"), Some(Value::String(s)) if !s.is_empty()) {
                    issues.push(issue(INVALID_DATABASE, format!("{label} missing name")));
                }
                check_int_range(
                    &mut issues,
                    &format!("{label} cost"),
                    get(t, "cost"),
                    1.0,
                    MAX_GOLD,
                );
                check_positive(
                    &mut issues,
                    &format!("{label} range"),
                    get(t, "range"),
                    512.0,
                );
                check_positive(
                    &mut issues,
                    &format!("{label} damage"),
                    get(t, "damage"),
                    f64::INFINITY,
                );
                check_int_range(
                    &mut issues,
                    &format!("{label} fireIntervalSteps"),
                    get(t, "fireIntervalSteps"),
                    1.0,
                    1_000_000.0,
                );
                check_positive(
                    &mut issues,
                    &format!("{label} projectileSpeed"),
                    get(t, "projectileSpeed"),
                    f64::INFINITY,
                );
                if check_finite(
                    &mut issues,
                    &format!("{label} sellRefundRatio"),
                    get(t, "sellRefundRatio"),
                ) {
                    let r = num(get(t, "sellRefundRatio"));
                    if r < 0.0 || r > 1.0 {
                        issues.push(issue(
                            OUT_OF_RANGE,
                            format!("{label} sellRefundRatio must be 0..1, got {}", js_num(r)),
                        ));
                    }
                }
                if let Some(levels) = get(t, "levels") {
                    if !matches!(levels, Value::Array(_)) {
                        issues.push(issue(
                            INVALID_DATABASE,
                            format!("{label} levels must be an array"),
                        ));
                    } else {
                        let levels = arr(Some(levels));
                        if levels.len() > MAX_RTS_TOWER_LEVELS {
                            issues.push(issue(
                                OUT_OF_RANGE,
                                format!(
                                    "{label} levels count {} exceeds {MAX_RTS_TOWER_LEVELS}",
                                    levels.len()
                                ),
                            ));
                        }
                        for (li, lv) in levels.iter().enumerate() {
                            let ll = format!("{label} levels[{li}]");
                            if !is_record(lv) {
                                issues.push(issue(
                                    INVALID_DATABASE,
                                    format!("{ll} must be an object"),
                                ));
                                continue;
                            }
                            check_int_range(
                                &mut issues,
                                &format!("{ll} cost"),
                                get(lv, "cost"),
                                1.0,
                                MAX_GOLD,
                            );
                            check_positive(
                                &mut issues,
                                &format!("{ll} damage"),
                                get(lv, "damage"),
                                f64::INFINITY,
                            );
                            check_positive(
                                &mut issues,
                                &format!("{ll} range"),
                                get(lv, "range"),
                                512.0,
                            );
                            check_int_range(
                                &mut issues,
                                &format!("{ll} fireIntervalSteps"),
                                get(lv, "fireIntervalSteps"),
                                1.0,
                                1_000_000.0,
                            );
                            if let Some(ps) = get(lv, "projectileSpeed") {
                                check_positive(
                                    &mut issues,
                                    &format!("{ll} projectileSpeed"),
                                    Some(ps),
                                    f64::INFINITY,
                                );
                            }
                        }
                    }
                }
            }
        }
        _ => issues.push(issue(
            INVALID_DATABASE,
            "database.towers must be an array".to_string(),
        )),
    }
    // Enemies.
    let mut enemy_ids: HashSet<String> = HashSet::new();
    match get(db, "enemies") {
        Some(Value::Array(enemies)) => {
            if enemies.is_empty() {
                issues.push(issue(
                    EMPTY_COLLECTION,
                    "database.enemies must define at least one enemy".to_string(),
                ));
            }
            if enemies.len() > MAX_RTS_ENEMY_DEFS {
                issues.push(issue(
                    OUT_OF_RANGE,
                    format!(
                        "database.enemies count {} exceeds {MAX_RTS_ENEMY_DEFS}",
                        enemies.len()
                    ),
                ));
            }
            for (i, e) in enemies.iter().enumerate() {
                if !is_record(e) || !matches!(get(e, "id"), Some(Value::String(s)) if !s.is_empty())
                {
                    issues.push(issue(INVALID_DATABASE, format!("enemies[{i}] missing id")));
                    continue;
                }
                let eid = get(e, "id").and_then(|v| v.as_str()).expect("checked");
                let label = format!("enemy '{eid}'");
                if enemy_ids.contains(eid) {
                    issues.push(issue(DUPLICATE_ID, format!("duplicate enemy id '{eid}'")));
                }
                enemy_ids.insert(eid.to_string());
                check_positive(
                    &mut issues,
                    &format!("{label} hp"),
                    get(e, "hp"),
                    f64::INFINITY,
                );
                check_positive(
                    &mut issues,
                    &format!("{label} speed"),
                    get(e, "speed"),
                    f64::INFINITY,
                );
                check_int_range(
                    &mut issues,
                    &format!("{label} reward"),
                    get(e, "reward"),
                    0.0,
                    MAX_GOLD,
                );
                check_int_range(
                    &mut issues,
                    &format!("{label} baseDamage"),
                    get(e, "baseDamage"),
                    1.0,
                    MAX_GOLD,
                );
            }
        }
        _ => issues.push(issue(
            INVALID_DATABASE,
            "database.enemies must be an array".to_string(),
        )),
    }
    // Waves.
    match get(db, "waves") {
        Some(Value::Array(waves)) => {
            if waves.is_empty() {
                issues.push(issue(
                    EMPTY_COLLECTION,
                    "database.waves must define at least one wave".to_string(),
                ));
            }
            if waves.len() > MAX_RTS_WAVES {
                issues.push(issue(
                    OUT_OF_RANGE,
                    format!(
                        "database.waves count {} exceeds {MAX_RTS_WAVES}",
                        waves.len()
                    ),
                ));
            }
            let mut wave_ids: HashSet<String> = HashSet::new();
            for (wi, w) in waves.iter().enumerate() {
                let label = format!("waves[{wi}]");
                if !is_record(w) {
                    issues.push(issue(
                        INVALID_DATABASE,
                        format!("{label} must be an object"),
                    ));
                    continue;
                }
                if let Some(wid) = get(w, "id") {
                    if !matches!(wid, Value::String(s) if !s.is_empty()) {
                        issues.push(issue(
                            INVALID_DATABASE,
                            format!("{label} id must be a non-empty string"),
                        ));
                    } else {
                        let wid = wid.as_str().expect("checked");
                        if wave_ids.contains(wid) {
                            issues.push(issue(DUPLICATE_ID, format!("duplicate wave id '{wid}'")));
                        } else {
                            wave_ids.insert(wid.to_string());
                        }
                    }
                }
                if !matches!(get(w, "groups"), Some(Value::Array(_))) {
                    issues.push(issue(
                        INVALID_DATABASE,
                        format!("{label} groups must be an array"),
                    ));
                    continue;
                }
                let groups = arr(get(w, "groups"));
                if groups.is_empty() {
                    issues.push(issue(
                        EMPTY_WAVE,
                        format!("{label} has no groups (empty wave)"),
                    ));
                    continue;
                }
                if groups.len() > MAX_RTS_GROUPS_PER_WAVE {
                    issues.push(issue(
                        OUT_OF_RANGE,
                        format!(
                            "{label} groups count {} exceeds {MAX_RTS_GROUPS_PER_WAVE}",
                            groups.len()
                        ),
                    ));
                }
                for (gi, g) in groups.iter().enumerate() {
                    let gl = format!("{label} groups[{gi}]");
                    if !is_record(g) {
                        issues.push(issue(INVALID_DATABASE, format!("{gl} must be an object")));
                        continue;
                    }
                    if !matches!(get(g, "enemyId"), Some(Value::String(s)) if !s.is_empty()) {
                        issues.push(issue(INVALID_DATABASE, format!("{gl} missing enemyId")));
                    } else {
                        let eid = get(g, "enemyId").and_then(|v| v.as_str()).expect("checked");
                        if !enemy_ids.contains(eid) {
                            issues.push(issue(
                                UNKNOWN_ENEMY_REF,
                                format!("{gl} references unknown enemy '{eid}'"),
                            ));
                        }
                    }
                    check_int_range(
                        &mut issues,
                        &format!("{gl} count"),
                        get(g, "count"),
                        1.0,
                        MAX_RTS_COUNT_PER_GROUP,
                    );
                    check_int_range(
                        &mut issues,
                        &format!("{gl} intervalSteps"),
                        get(g, "intervalSteps"),
                        0.0,
                        1_000_000.0,
                    );
                    let spawn_bound: f64 = if !spawns.is_empty() {
                        spawns.len() as f64
                    } else if let Some(m) = get(db, "map").filter(|m| is_record(m)) {
                        match get(m, "spawnCells") {
                            Some(Value::Array(a)) => a.len() as f64,
                            _ => 0.0,
                        }
                    } else {
                        0.0
                    };
                    if spawn_bound > 0.0 {
                        check_int_range(
                            &mut issues,
                            &format!("{gl} spawnIndex"),
                            get(g, "spawnIndex"),
                            0.0,
                            spawn_bound - 1.0,
                        );
                    } else {
                        check_int_range(
                            &mut issues,
                            &format!("{gl} spawnIndex"),
                            get(g, "spawnIndex"),
                            0.0,
                            9007199254740991.0,
                        );
                    }
                    if let Some(ds) = get(g, "delaySteps") {
                        check_int_range(
                            &mut issues,
                            &format!("{gl} delaySteps"),
                            Some(ds),
                            0.0,
                            1_000_000.0,
                        );
                    }
                }
            }
        }
        _ => issues.push(issue(
            INVALID_DATABASE,
            "database.waves must be an array".to_string(),
        )),
    }
    // Economy.
    match get(db, "economy") {
        Some(e) if is_record(e) => {
            check_int_range(
                &mut issues,
                "economy.startGold",
                get(e, "startGold"),
                0.0,
                MAX_GOLD,
            );
            check_int_range(
                &mut issues,
                "economy.waveClearBonus",
                get(e, "waveClearBonus"),
                0.0,
                MAX_GOLD,
            );
            check_int_range(
                &mut issues,
                "economy.baseHp",
                get(e, "baseHp"),
                1.0,
                MAX_GOLD,
            );
        }
        _ => issues.push(issue(
            INVALID_DATABASE,
            "database.economy must be an object".to_string(),
        )),
    }
    // Static reachability.
    if width > 0
        && height > 0
        && !spawns.is_empty()
        && !bases.is_empty()
        && !issues
            .iter()
            .any(|i| i.code == SPAWN_ON_BLOCKED || i.code == BASE_ON_BLOCKED)
    {
        let blocked_set: HashSet<i64> = blocked.iter().copied().collect();
        for s in &spawns {
            if !find_path_to_base_ok(width, height, &blocked_set, &bases, *s) {
                issues.push(issue(
                    NO_PATH,
                    format!("spawn cell {s} cannot reach any base cell on the static map"),
                ));
            }
        }
    }
    issues
}

fn hash_rts_database(db: &Value) -> String {
    sha256_hex(canonical_stringify(db).as_bytes())
}

fn tower_def_of<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    arr(get(db, "towers"))
        .iter()
        .find(|t| get(t, "id").and_then(|v| v.as_str()) == Some(id))
}

fn enemy_def_of<'a>(db: &'a Value, id: &str) -> Option<&'a Value> {
    arr(get(db, "enemies"))
        .iter()
        .find(|e| get(e, "id").and_then(|v| v.as_str()) == Some(id))
}

fn max_tower_level(def: &Value) -> f64 {
    match get(def, "levels") {
        Some(Value::Array(a)) => a.len() as f64,
        _ => 0.0,
    }
}

fn tower_invested_at_level(def: &Value, level: f64) -> f64 {
    let mut total = num(get(def, "cost"));
    if let Some(Value::Array(levels)) = get(def, "levels") {
        let n = (level as usize).min(levels.len());
        for lv in &levels[..n] {
            total += num(get(lv, "cost"));
        }
    }
    total
}

fn instance_seq_of(instance_id: &str) -> Option<f64> {
    let rest = instance_id
        .strip_prefix("tower-")
        .or_else(|| instance_id.strip_prefix("enemy-"))?;
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    rest.parse::<f64>().ok()
}

struct SpawnEntry {
    at_step: f64,
    enemy_def_id: String,
    spawn_index: f64,
}

fn build_spawn_plan(db: &Value, wave_index: usize, start_step: f64) -> Vec<SpawnEntry> {
    let waves = arr(get(db, "waves"));
    let wave = &waves[wave_index];
    let mut entries: Vec<SpawnEntry> = Vec::new();
    let mut cursor = start_step;
    for group in arr(get(wave, "groups")) {
        // TS: cursor += group.delaySteps ?? 0
        if get(group, "delaySteps").is_some() {
            cursor += num(get(group, "delaySteps"));
        }
        let count = int_of(get(group, "count"));
        let interval = num(get(group, "intervalSteps"));
        for i in 0..count {
            entries.push(SpawnEntry {
                at_step: cursor + i as f64 * interval,
                enemy_def_id: get(group, "enemyId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                spawn_index: num(get(group, "spawnIndex")),
            });
        }
        cursor += count as f64 * interval;
    }
    entries
}

// ---- match state validation ----

const SETTLEMENT_KINDS: [&str; 5] = ["build", "sell", "upgrade", "kill-reward", "wave-bonus"];

pub fn validate_rts_match_state(state: &Value, db: &Value) -> Vec<RtsIssue> {
    let mut issues: Vec<RtsIssue> = Vec::new();
    let db_issues = validate_rts_database(db);
    if !db_issues.is_empty() {
        return db_issues;
    }
    if !is_record(state) {
        return vec![issue(
            INVALID_STATE,
            "rts match state must be an object".to_string(),
        )];
    }
    if get(state, "databaseHash").and_then(|v| v.as_str()) != Some(hash_rts_database(db).as_str()) {
        issues.push(issue(
            DATABASE_MISMATCH,
            "state.databaseHash does not match the database".to_string(),
        ));
    }
    let map = get(db, "map").expect("db valid");
    let width = int_of(get(map, "width"));
    let height = int_of(get(map, "height"));
    let cell_count = width * height;
    let blocked_set: HashSet<i64> = arr(get(map, "blockedCells"))
        .iter()
        .map(|c| int_of(Some(c)))
        .collect();
    let spawn_cells: Vec<i64> = arr(get(map, "spawnCells"))
        .iter()
        .map(|c| int_of(Some(c)))
        .collect();
    let spawn_set: HashSet<i64> = spawn_cells.iter().copied().collect();
    let base_set: HashSet<i64> = arr(get(map, "baseCells"))
        .iter()
        .map(|c| int_of(Some(c)))
        .collect();
    let waves_len = arr(get(db, "waves")).len() as f64;
    let economy = get(db, "economy").expect("db valid");

    // Scalars.
    if !is_int(get(state, "step")) || num(get(state, "step")) < 0.0 {
        issues.push(issue(
            INVALID_STATE,
            "step must be a non-negative integer".to_string(),
        ));
    }
    if !is_int(get(state, "pathVersion")) || num(get(state, "pathVersion")) < 1.0 {
        issues.push(issue(
            INVALID_STATE,
            "pathVersion must be an integer >= 1".to_string(),
        ));
    }
    if !is_int(get(state, "nextInstanceSeq")) || num(get(state, "nextInstanceSeq")) < 1.0 {
        issues.push(issue(
            INVALID_STATE,
            "nextInstanceSeq must be an integer >= 1".to_string(),
        ));
    }
    if !is_int(get(state, "gold")) || num(get(state, "gold")) < 0.0 {
        issues.push(issue(
            LEDGER_MISMATCH,
            "gold must be a non-negative integer".to_string(),
        ));
    }
    if !is_int(get(state, "baseHp")) {
        issues.push(issue(
            BASE_HP_MISMATCH,
            "baseHp must be an integer".to_string(),
        ));
    }
    if !is_int(get(state, "waveIndex"))
        || num(get(state, "waveIndex")) < 0.0
        || num(get(state, "waveIndex")) > waves_len
    {
        issues.push(issue(
            STATE_INCONSISTENT,
            format!(
                "waveIndex {} outside 0..{}",
                js_str(get(state, "waveIndex")),
                js_num(waves_len)
            ),
        ));
    }
    if !is_int(get(state, "spawnPlanExecuted")) || num(get(state, "spawnPlanExecuted")) < 0.0 {
        issues.push(issue(
            INVALID_STATE,
            "spawnPlanExecuted must be a non-negative integer".to_string(),
        ));
    }
    if !is_int(get(state, "waveEnemiesRemaining")) || num(get(state, "waveEnemiesRemaining")) < 0.0
    {
        issues.push(issue(
            INVALID_STATE,
            "waveEnemiesRemaining must be a non-negative integer".to_string(),
        ));
    }
    if !matches!(get(state, "towers"), Some(Value::Array(_)))
        || !matches!(get(state, "enemies"), Some(Value::Array(_)))
        || !matches!(get(state, "settlements"), Some(Value::Array(_)))
        || !matches!(get(state, "leakRecords"), Some(Value::Array(_)))
    {
        issues.push(issue(
            INVALID_STATE,
            "towers/enemies/settlements/leakRecords must be arrays".to_string(),
        ));
        return issues;
    }
    // Phase coherence.
    let phase = get(state, "phase").and_then(|v| v.as_str());
    if !matches!(phase, Some("build" | "wave" | "paused" | "won" | "lost")) {
        issues.push(issue(
            STATE_INCONSISTENT,
            format!(
                "phase '{}' is not an rts phase",
                js_str(get(state, "phase"))
            ),
        ));
    }
    let paused_from = get(state, "pausedFrom").and_then(|v| v.as_str());
    if phase == Some("paused") {
        if paused_from != Some("build") && paused_from != Some("wave") {
            issues.push(issue(
                STATE_INCONSISTENT,
                "paused phase must record pausedFrom build|wave".to_string(),
            ));
        }
    } else if get(state, "pausedFrom") != Some(&Value::Null) {
        issues.push(issue(
            STATE_INCONSISTENT,
            "pausedFrom must be null outside paused phase".to_string(),
        ));
    }
    let wave_active =
        phase == Some("wave") || (phase == Some("paused") && paused_from == Some("wave"));
    if wave_active || phase == Some("lost") {
        if !matches!(get(state, "spawnPlan"), Some(Value::Array(_))) {
            issues.push(issue(
                STATE_INCONSISTENT,
                "active wave must carry a spawnPlan".to_string(),
            ));
        }
        if !is_int(get(state, "waveStartStep"))
            || num(get(state, "waveStartStep")) < 0.0
            || (is_int(get(state, "step"))
                && num(get(state, "waveStartStep")) > num(get(state, "step")))
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                "waveStartStep must be an integer 0..step during a wave".to_string(),
            ));
        }
        if is_int(get(state, "waveIndex")) && num(get(state, "waveIndex")) >= waves_len {
            issues.push(issue(
                STATE_INCONSISTENT,
                "waveIndex must be < waves.length during a wave".to_string(),
            ));
        }
    } else {
        if get(state, "spawnPlan") != Some(&Value::Null) {
            issues.push(issue(
                STATE_INCONSISTENT,
                "spawnPlan must be null outside a wave".to_string(),
            ));
        }
        if get(state, "waveStartStep") != Some(&Value::Null) {
            issues.push(issue(
                STATE_INCONSISTENT,
                "waveStartStep must be null outside a wave".to_string(),
            ));
        }
        // TS: state.spawnPlanExecuted !== 0（undefined/非数字亦不等）
        if !(matches!(get(state, "spawnPlanExecuted"), Some(Value::Number(_)))
            && num(get(state, "spawnPlanExecuted")) == 0.0)
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                "spawnPlanExecuted must be 0 outside a wave".to_string(),
            ));
        }
        if !(matches!(get(state, "waveEnemiesRemaining"), Some(Value::Number(_)))
            && num(get(state, "waveEnemiesRemaining")) == 0.0)
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                "waveEnemiesRemaining must be 0 outside a wave".to_string(),
            ));
        }
    }
    if phase == Some("build")
        && is_int(get(state, "waveIndex"))
        && num(get(state, "waveIndex")) >= waves_len
    {
        issues.push(issue(
            STATE_INCONSISTENT,
            "build phase with all waves cleared must be won".to_string(),
        ));
    }
    if phase == Some("won") {
        if num(get(state, "waveIndex")) != waves_len
            || !matches!(get(state, "waveIndex"), Some(Value::Number(_)))
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                "won phase requires waveIndex == waves.length".to_string(),
            ));
        }
        if arr(get(state, "enemies"))
            .iter()
            .any(|e| get(e, "state").and_then(|v| v.as_str()) == Some("alive"))
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                "won phase cannot have living enemies".to_string(),
            ));
        }
        if is_int(get(state, "baseHp")) && num(get(state, "baseHp")) <= 0.0 {
            issues.push(issue(
                STATE_INCONSISTENT,
                "won phase requires baseHp > 0".to_string(),
            ));
        }
    }
    if phase == Some("lost") && is_int(get(state, "baseHp")) && num(get(state, "baseHp")) > 0.0 {
        issues.push(issue(
            STATE_INCONSISTENT,
            "lost phase requires baseHp <= 0".to_string(),
        ));
    }
    if phase != Some("lost") && is_int(get(state, "baseHp")) && num(get(state, "baseHp")) <= 0.0 {
        issues.push(issue(
            STATE_INCONSISTENT,
            "baseHp <= 0 requires lost phase".to_string(),
        ));
    }

    // Settlements & ledger conservation.
    let mut settlement_ids: HashSet<String> = HashSet::new();
    let mut running_gold = num(get(economy, "startGold"));
    let mut prev_settlement_step: f64 = 0.0;
    let mut build_count: f64 = 0.0;
    let mut sell_count: f64 = 0.0;
    let mut build_by_ref: Vec<(String, &Value)> = Vec::new();
    let mut sell_by_ref: Vec<(String, &Value)> = Vec::new();
    let mut upgrades_by_ref: Vec<(String, Vec<&Value>)> = Vec::new();
    let mut kills_by_ref: Vec<(String, Vec<&Value>)> = Vec::new();
    let mut wave_bonuses: Vec<&Value> = Vec::new();
    fn map_get<'a>(m: &[(String, &'a Value)], k: &str) -> Option<&'a Value> {
        m.iter().find(|(key, _)| key == k).map(|(_, v)| *v)
    }
    fn map_set<'a>(m: &mut Vec<(String, &'a Value)>, k: String, v: &'a Value) {
        if let Some(slot) = m.iter_mut().find(|(key, _)| *key == k) {
            slot.1 = v;
        } else {
            m.push((k, v));
        }
    }
    fn map_list_get<'a>(m: &[(String, Vec<&'a Value>)], k: &str) -> Vec<&'a Value> {
        m.iter()
            .find(|(key, _)| key == k)
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    }
    fn map_list_push<'a>(m: &mut Vec<(String, Vec<&'a Value>)>, k: String, v: &'a Value) {
        if let Some(slot) = m.iter_mut().find(|(key, _)| *key == k) {
            slot.1.push(v);
        } else {
            m.push((k, vec![v]));
        }
    }
    for (i, s) in arr(get(state, "settlements")).iter().enumerate() {
        if !is_record(s)
            || !matches!(get(s, "settlementId"), Some(Value::String(x)) if !x.is_empty())
        {
            issues.push(issue(
                INVALID_STATE,
                format!("settlements[{i}] missing settlementId"),
            ));
            continue;
        }
        let sid = get(s, "settlementId")
            .and_then(|v| v.as_str())
            .expect("checked")
            .to_string();
        if settlement_ids.contains(&sid) {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("duplicate settlementId '{sid}'"),
            ));
        }
        settlement_ids.insert(sid.clone());
        let kind = get(s, "kind").and_then(|v| v.as_str());
        if !matches!(kind, Some(k) if SETTLEMENT_KINDS.contains(&k)) {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!(
                    "settlement '{sid}' has unknown kind '{}'",
                    js_str(get(s, "kind"))
                ),
            ));
            continue;
        }
        let kind = kind.expect("checked");
        if !is_int(get(s, "amount")) {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("settlement '{sid}' amount must be an integer"),
            ));
        }
        if !matches!(get(s, "refId"), Some(Value::String(x)) if !x.is_empty()) {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("settlement '{sid}' missing refId"),
            ));
        }
        if !is_int(get(s, "step")) || num(get(s, "step")) < 0.0 {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("settlement '{sid}' step must be a non-negative integer"),
            ));
        } else {
            if is_int(get(state, "step")) && num(get(s, "step")) > num(get(state, "step")) {
                issues.push(issue(
                    LEDGER_MISMATCH,
                    format!("settlement '{sid}' step exceeds match step"),
                ));
            }
            if num(get(s, "step")) < prev_settlement_step {
                issues.push(issue(
                    LEDGER_MISMATCH,
                    format!("settlement '{sid}' step goes backwards"),
                ));
            }
            prev_settlement_step = num(get(s, "step"));
        }
        if is_int(get(s, "amount")) {
            running_gold += num(get(s, "amount"));
            if running_gold < 0.0 {
                issues.push(issue(
                    LEDGER_MISMATCH,
                    format!("gold balance goes negative at settlement '{sid}'"),
                ));
            }
        }
        let ref_id = js_str(get(s, "refId"));
        match kind {
            "build" => {
                build_count += 1.0;
                if is_int(get(s, "amount")) && num(get(s, "amount")) >= 0.0 {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!("build settlement '{sid}' amount must be < 0"),
                    ));
                }
                if map_get(&build_by_ref, &ref_id).is_some() {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!("multiple build settlements for '{ref_id}'"),
                    ));
                }
                map_set(&mut build_by_ref, ref_id, s);
            }
            "sell" => {
                sell_count += 1.0;
                if is_int(get(s, "amount")) && num(get(s, "amount")) < 0.0 {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!("sell settlement '{sid}' amount must be >= 0"),
                    ));
                }
                if map_get(&sell_by_ref, &ref_id).is_some() {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!("multiple sell settlements for '{ref_id}'"),
                    ));
                }
                map_set(&mut sell_by_ref, ref_id, s);
            }
            "upgrade" => {
                if is_int(get(s, "amount")) && num(get(s, "amount")) >= 0.0 {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!("upgrade settlement '{sid}' amount must be < 0"),
                    ));
                }
                map_list_push(&mut upgrades_by_ref, ref_id, s);
            }
            "kill-reward" => {
                map_list_push(&mut kills_by_ref, ref_id, s);
            }
            _ => {
                wave_bonuses.push(s);
            }
        }
    }
    if is_int(get(state, "gold")) && running_gold != num(get(state, "gold")) {
        issues.push(issue(
            LEDGER_MISMATCH,
            format!(
                "gold {} != startGold + settlements {}",
                js_str(get(state, "gold")),
                js_num(running_gold)
            ),
        ));
    }
    if is_int(get(state, "pathVersion"))
        && num(get(state, "pathVersion")) != 1.0 + build_count + sell_count
    {
        issues.push(issue(
            STATE_INCONSISTENT,
            format!(
                "pathVersion {} != 1 + builds {} + sells {}",
                js_str(get(state, "pathVersion")),
                js_num(build_count),
                js_num(sell_count)
            ),
        ));
    }
    if is_int(get(state, "waveIndex")) && wave_bonuses.len() as f64 != num(get(state, "waveIndex"))
    {
        issues.push(issue(
            LEDGER_MISMATCH,
            format!(
                "wave-bonus count {} != cleared waves {}",
                wave_bonuses.len(),
                js_str(get(state, "waveIndex"))
            ),
        ));
    }
    for (i, s) in wave_bonuses.iter().enumerate() {
        if js_str(get(s, "refId")) != format!("wave:{i}") {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!(
                    "wave-bonus {i} refId '{}' != 'wave:{i}'",
                    js_str(get(s, "refId"))
                ),
            ));
        }
        if num(get(s, "amount")) != num(get(economy, "waveClearBonus"))
            || !matches!(get(s, "amount"), Some(Value::Number(_)))
        {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!(
                    "wave-bonus '{}' amount {} != waveClearBonus {}",
                    js_str(get(s, "settlementId")),
                    js_str(get(s, "amount")),
                    js_str(get(economy, "waveClearBonus"))
                ),
            ));
        }
    }
    for (ref_id, s) in &sell_by_ref {
        if map_get(&build_by_ref, ref_id).is_none() {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!(
                    "sell settlement '{}' has no build for '{ref_id}'",
                    js_str(get(s, "settlementId"))
                ),
            ));
        }
    }
    for (ref_id, _) in &upgrades_by_ref {
        if map_get(&build_by_ref, ref_id).is_none() {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("upgrade settlements reference unbuilt tower '{ref_id}'"),
            ));
        }
    }

    // Leak records & baseHp conservation.
    let mut leaks_by_ref: Vec<(String, Vec<&Value>)> = Vec::new();
    let mut leak_damage_sum: f64 = 0.0;
    let mut prev_leak_step: f64 = 0.0;
    for (i, l) in arr(get(state, "leakRecords")).iter().enumerate() {
        if !is_record(l)
            || !matches!(get(l, "settlementId"), Some(Value::String(x)) if !x.is_empty())
        {
            issues.push(issue(
                INVALID_STATE,
                format!("leakRecords[{i}] missing settlementId"),
            ));
            continue;
        }
        let sid = get(l, "settlementId")
            .and_then(|v| v.as_str())
            .expect("checked")
            .to_string();
        if settlement_ids.contains(&sid) {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("settlementId '{sid}' reused across ledger and leak records"),
            ));
        }
        settlement_ids.insert(sid.clone());
        if !is_int(get(l, "baseDamage")) || num(get(l, "baseDamage")) < 1.0 {
            issues.push(issue(
                BASE_HP_MISMATCH,
                format!("leak record '{sid}' baseDamage must be an integer >= 1"),
            ));
        } else {
            leak_damage_sum += num(get(l, "baseDamage"));
        }
        if !is_int(get(l, "step")) || num(get(l, "step")) < 0.0 {
            issues.push(issue(
                BASE_HP_MISMATCH,
                format!("leak record '{sid}' step must be a non-negative integer"),
            ));
        } else {
            if is_int(get(state, "step")) && num(get(l, "step")) > num(get(state, "step")) {
                issues.push(issue(
                    BASE_HP_MISMATCH,
                    format!("leak record '{sid}' step exceeds match step"),
                ));
            }
            if num(get(l, "step")) < prev_leak_step {
                issues.push(issue(
                    BASE_HP_MISMATCH,
                    format!("leak record '{sid}' step goes backwards"),
                ));
            }
            prev_leak_step = num(get(l, "step"));
        }
        map_list_push(&mut leaks_by_ref, js_str(get(l, "instanceId")), l);
    }
    if is_int(get(state, "baseHp"))
        && num(get(state, "baseHp")) != num(get(economy, "baseHp")) - leak_damage_sum
    {
        issues.push(issue(
            BASE_HP_MISMATCH,
            format!(
                "baseHp {} != economy.baseHp {} - leak damage {}",
                js_str(get(state, "baseHp")),
                js_str(get(economy, "baseHp")),
                js_num(leak_damage_sum)
            ),
        ));
    }

    // Instance registry uniqueness.
    let mut instance_ids: HashSet<String> = HashSet::new();
    let mut used_seqs: HashSet<i64> = HashSet::new();
    let mut max_seq_used: f64 = 0.0;
    let register = |issues: &mut Vec<RtsIssue>,
                    instance_ids: &mut HashSet<String>,
                    used_seqs: &mut HashSet<i64>,
                    max_seq_used: &mut f64,
                    id: Option<&Value>,
                    kind: &str| {
        let id_str = id.and_then(|v| v.as_str());
        if !matches!(id_str, Some(s) if s.starts_with(&format!("{kind}-"))) {
            issues.push(issue(
                DUPLICATE_INSTANCE,
                format!(
                    "instanceId '{}' must have the {kind}-<seq> form",
                    js_str(id)
                ),
            ));
            return;
        }
        let id_str = id_str.expect("checked");
        let seq = instance_seq_of(id_str);
        if seq.map(|s| s < 1.0).unwrap_or(true) {
            issues.push(issue(
                DUPLICATE_INSTANCE,
                format!("instanceId '{id_str}' has an invalid sequence"),
            ));
            return;
        }
        let seq = seq.expect("checked");
        if instance_ids.contains(id_str) {
            issues.push(issue(
                DUPLICATE_INSTANCE,
                format!("duplicate instanceId '{id_str}'"),
            ));
        }
        instance_ids.insert(id_str.to_string());
        let seq_key = seq as i64;
        if used_seqs.contains(&seq_key) {
            issues.push(issue(
                DUPLICATE_INSTANCE,
                format!("instance sequence {} is used more than once", js_num(seq)),
            ));
        }
        used_seqs.insert(seq_key);
        if seq > *max_seq_used {
            *max_seq_used = seq;
        }
        if is_int(get(state, "nextInstanceSeq")) && seq >= num(get(state, "nextInstanceSeq")) {
            issues.push(issue(
                DUPLICATE_INSTANCE,
                format!("instanceId '{id_str}' seq is not below nextInstanceSeq"),
            ));
        }
    };

    // Towers.
    let mut tower_cell_set: HashSet<i64> = HashSet::new();
    let mut tower_by_id: HashMap<String, &Value> = HashMap::new();
    for t in arr(get(state, "towers")) {
        if !is_record(t) {
            issues.push(issue(
                INVALID_STATE,
                "tower instance must be an object".to_string(),
            ));
            continue;
        }
        register(
            &mut issues,
            &mut instance_ids,
            &mut used_seqs,
            &mut max_seq_used,
            get(t, "instanceId"),
            "tower",
        );
        if let Some(iid) = get(t, "instanceId").and_then(|v| v.as_str()) {
            tower_by_id.insert(iid.to_string(), t);
        }
        let tid = js_str(get(t, "instanceId"));
        let def = get(t, "defId")
            .and_then(|v| v.as_str())
            .and_then(|id| tower_def_of(db, id));
        let Some(def) = def else {
            issues.push(issue(
                UNKNOWN_TOWER_DEF,
                format!(
                    "tower '{tid}' references unknown def '{}'",
                    js_str(get(t, "defId"))
                ),
            ));
            continue;
        };
        if !is_int(get(t, "cell"))
            || num(get(t, "cell")) < 0.0
            || num(get(t, "cell")) >= cell_count as f64
        {
            issues.push(issue(
                CELL_OUT_OF_BOUNDS,
                format!(
                    "tower '{tid}' cell {} outside the map",
                    js_str(get(t, "cell"))
                ),
            ));
        } else {
            let cell = int_of(get(t, "cell"));
            if blocked_set.contains(&cell) {
                issues.push(issue(
                    CELL_NOT_BUILDABLE,
                    format!("tower '{tid}' stands on blocked cell {cell}"),
                ));
            }
            if spawn_set.contains(&cell) {
                issues.push(issue(
                    CELL_NOT_BUILDABLE,
                    format!("tower '{tid}' stands on spawn cell {cell}"),
                ));
            }
            if base_set.contains(&cell) {
                issues.push(issue(
                    CELL_NOT_BUILDABLE,
                    format!("tower '{tid}' stands on base cell {cell}"),
                ));
            }
            if tower_cell_set.contains(&cell) {
                issues.push(issue(
                    CELL_OCCUPIED,
                    format!("two towers share cell {cell}"),
                ));
            }
            tower_cell_set.insert(cell);
        }
        let max_level = max_tower_level(def);
        if !is_int(get(t, "level"))
            || num(get(t, "level")) < 0.0
            || num(get(t, "level")) > max_level
        {
            issues.push(issue(
                OUT_OF_RANGE,
                format!(
                    "tower '{tid}' level {} outside 0..{}",
                    js_str(get(t, "level")),
                    js_num(max_level)
                ),
            ));
        } else if num(get(t, "investedGold")) != tower_invested_at_level(def, num(get(t, "level")))
            || !matches!(get(t, "investedGold"), Some(Value::Number(_)))
        {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!(
                    "tower '{tid}' investedGold {} != recomputed {}",
                    js_str(get(t, "investedGold")),
                    js_num(tower_invested_at_level(def, num(get(t, "level"))))
                ),
            ));
        }
        if !is_int(get(t, "cooldownSteps")) || num(get(t, "cooldownSteps")) < 0.0 {
            issues.push(issue(
                INVALID_STATE,
                format!("tower '{tid}' cooldownSteps must be a non-negative integer"),
            ));
        }
        match map_get(&build_by_ref, &tid) {
            None => issues.push(issue(
                LEDGER_MISMATCH,
                format!("tower '{tid}' has no build settlement"),
            )),
            Some(build) => {
                if num(get(build, "amount")) != -num(get(def, "cost"))
                    || !matches!(get(build, "amount"), Some(Value::Number(_)))
                {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!(
                            "tower '{tid}' build amount {} != -cost {}",
                            js_str(get(build, "amount")),
                            js_num(-num(get(def, "cost")))
                        ),
                    ));
                }
            }
        }
        if map_get(&sell_by_ref, &tid).is_some() {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("tower '{tid}' has a sell settlement but still stands"),
            ));
        }
        let upgrades = map_list_get(&upgrades_by_ref, &tid);
        if is_int(get(t, "level")) && upgrades.len() as f64 != num(get(t, "level")) {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!(
                    "tower '{tid}' level {} != upgrade settlements {}",
                    js_str(get(t, "level")),
                    upgrades.len()
                ),
            ));
        }
        for (i, s) in upgrades.iter().enumerate() {
            let expected = arr(get(def, "levels"))
                .get(i)
                .and_then(|lv| get(lv, "cost"));
            if let Some(expected) = expected {
                if num(get(s, "amount")) != -num(Some(expected))
                    || !matches!(get(s, "amount"), Some(Value::Number(_)))
                {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!(
                            "tower '{tid}' upgrade {i} amount {} != {}",
                            js_str(get(s, "amount")),
                            js_num(-num(Some(expected)))
                        ),
                    ));
                }
            }
        }
    }
    for (ref_id, build) in &build_by_ref {
        if !tower_by_id.contains_key(ref_id) && map_get(&sell_by_ref, ref_id).is_none() {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!(
                    "build settlement '{}' tower '{ref_id}' neither stands nor was sold",
                    js_str(get(build, "settlementId"))
                ),
            ));
        }
    }

    // Enemies.
    let mut enemy_by_id: HashMap<String, &Value> = HashMap::new();
    for e in arr(get(state, "enemies")) {
        if !is_record(e) {
            issues.push(issue(
                INVALID_STATE,
                "enemy instance must be an object".to_string(),
            ));
            continue;
        }
        register(
            &mut issues,
            &mut instance_ids,
            &mut used_seqs,
            &mut max_seq_used,
            get(e, "instanceId"),
            "enemy",
        );
        if let Some(iid) = get(e, "instanceId").and_then(|v| v.as_str()) {
            enemy_by_id.insert(iid.to_string(), e);
        }
        let eid = js_str(get(e, "instanceId"));
        let def = get(e, "defId")
            .and_then(|v| v.as_str())
            .and_then(|id| enemy_def_of(db, id));
        let Some(def) = def else {
            issues.push(issue(
                UNKNOWN_ENEMY_DEF,
                format!(
                    "enemy '{eid}' references unknown def '{}'",
                    js_str(get(e, "defId"))
                ),
            ));
            continue;
        };
        if num(get(e, "maxHp")) != num(get(def, "hp"))
            || !matches!(get(e, "maxHp"), Some(Value::Number(_)))
        {
            issues.push(issue(
                TERMINAL_INCONSISTENT,
                format!(
                    "enemy '{eid}' maxHp {} != def hp {}",
                    js_str(get(e, "maxHp")),
                    js_str(get(def, "hp"))
                ),
            ));
        }
        if !is_finite_number(get(e, "hp"))
            || num(get(e, "hp")) < 0.0
            || (is_finite_number(get(e, "maxHp")) && num(get(e, "hp")) > num(get(e, "maxHp")))
        {
            issues.push(issue(
                TERMINAL_INCONSISTENT,
                format!("enemy '{eid}' hp {} outside 0..maxHp", js_str(get(e, "hp"))),
            ));
        }
        let estate = get(e, "state").and_then(|v| v.as_str());
        if !matches!(estate, Some("alive" | "killed" | "leaked")) {
            issues.push(issue(
                TERMINAL_INCONSISTENT,
                format!(
                    "enemy '{eid}' state '{}' is not a lifecycle state",
                    js_str(get(e, "state"))
                ),
            ));
            continue;
        }
        let kills = map_list_get(&kills_by_ref, &eid);
        let leaks = map_list_get(&leaks_by_ref, &eid);
        match estate {
            Some("killed") => {
                if num(get(e, "hp")) != 0.0 || !matches!(get(e, "hp"), Some(Value::Number(_))) {
                    issues.push(issue(
                        TERMINAL_INCONSISTENT,
                        format!("killed enemy '{eid}' must have hp 0"),
                    ));
                }
                if kills.len() != 1 {
                    issues.push(issue(
                        TERMINAL_INCONSISTENT,
                        format!("killed enemy '{eid}' must have exactly one kill settlement"),
                    ));
                }
                if !leaks.is_empty() {
                    issues.push(issue(
                        TERMINAL_INCONSISTENT,
                        format!("killed enemy '{eid}' must not have a leak record"),
                    ));
                }
                if kills.len() == 1
                    && (num(get(kills[0], "amount")) != num(get(def, "reward"))
                        || !matches!(get(kills[0], "amount"), Some(Value::Number(_))))
                {
                    issues.push(issue(
                        LEDGER_MISMATCH,
                        format!(
                            "kill reward for '{eid}' {} != def reward {}",
                            js_str(get(kills[0], "amount")),
                            js_str(get(def, "reward"))
                        ),
                    ));
                }
            }
            Some("leaked") => {
                if is_finite_number(get(e, "hp")) && num(get(e, "hp")) <= 0.0 {
                    issues.push(issue(
                        TERMINAL_INCONSISTENT,
                        format!("leaked enemy '{eid}' must have hp > 0"),
                    ));
                }
                if leaks.len() != 1 {
                    issues.push(issue(
                        TERMINAL_INCONSISTENT,
                        format!("leaked enemy '{eid}' must have exactly one leak record"),
                    ));
                }
                if !kills.is_empty() {
                    issues.push(issue(
                        TERMINAL_INCONSISTENT,
                        format!("leaked enemy '{eid}' must not have a kill settlement"),
                    ));
                }
                if leaks.len() == 1
                    && (num(get(leaks[0], "baseDamage")) != num(get(def, "baseDamage"))
                        || !matches!(get(leaks[0], "baseDamage"), Some(Value::Number(_))))
                {
                    issues.push(issue(
                        BASE_HP_MISMATCH,
                        format!(
                            "leak damage for '{eid}' {} != def baseDamage {}",
                            js_str(get(leaks[0], "baseDamage")),
                            js_str(get(def, "baseDamage"))
                        ),
                    ));
                }
            }
            _ => {
                if !kills.is_empty() || !leaks.is_empty() {
                    issues.push(issue(
                        TERMINAL_INCONSISTENT,
                        format!("living enemy '{eid}' must not have terminal settlements"),
                    ));
                }
            }
        }
        if !is_int(get(e, "waveIndex"))
            || num(get(e, "waveIndex")) < 0.0
            || (is_int(get(state, "waveIndex"))
                && num(get(e, "waveIndex")) > num(get(state, "waveIndex")))
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                format!(
                    "enemy '{eid}' waveIndex {} outside 0..{}",
                    js_str(get(e, "waveIndex")),
                    js_str(get(state, "waveIndex"))
                ),
            ));
        } else if is_int(get(state, "waveIndex"))
            && num(get(e, "waveIndex")) < num(get(state, "waveIndex"))
            && estate == Some("alive")
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                format!(
                    "enemy '{eid}' of cleared wave {} is still alive",
                    js_str(get(e, "waveIndex"))
                ),
            ));
        }
        if !is_int(get(e, "spawnIndex"))
            || num(get(e, "spawnIndex")) < 0.0
            || num(get(e, "spawnIndex")) >= spawn_cells.len() as f64
        {
            issues.push(issue(
                OUT_OF_RANGE,
                format!(
                    "enemy '{eid}' spawnIndex {} outside the spawn list",
                    js_str(get(e, "spawnIndex"))
                ),
            ));
        } else if num(get(e, "spawnCell"))
            != spawn_cells[int_of(get(e, "spawnIndex")) as usize] as f64
            || !matches!(get(e, "spawnCell"), Some(Value::Number(_)))
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                format!("enemy '{eid}' spawnCell does not match spawnIndex"),
            ));
        }
        if !is_int(get(e, "spawnStep"))
            || num(get(e, "spawnStep")) < 0.0
            || (is_int(get(state, "step")) && num(get(e, "spawnStep")) > num(get(state, "step")))
        {
            issues.push(issue(
                STATE_INCONSISTENT,
                format!("enemy '{eid}' spawnStep must be an integer 0..step"),
            ));
        }
        // Route validity.
        let path = get(e, "path");
        if !matches!(path, Some(Value::Array(a)) if !a.is_empty()) {
            issues.push(issue(
                PATH_INVALID,
                format!("enemy '{eid}' path must be a non-empty array"),
            ));
            continue;
        }
        let path = arr(path);
        let mut path_ok = true;
        for (pi, cellv) in path.iter().enumerate() {
            if !is_int(Some(cellv))
                || num(Some(cellv)) < 0.0
                || num(Some(cellv)) >= cell_count as f64
            {
                issues.push(issue(
                    PATH_INVALID,
                    format!(
                        "enemy '{eid}' path[{pi}] {} outside the map",
                        js_str(Some(cellv))
                    ),
                ));
                path_ok = false;
                break;
            }
            let cell = int_of(Some(cellv));
            if blocked_set.contains(&cell) {
                issues.push(issue(
                    PATH_INVALID,
                    format!("enemy '{eid}' path crosses blocked cell {cell}"),
                ));
                path_ok = false;
                break;
            }
            if pi > 0 && manhattan(width, int_of(Some(&path[pi - 1])), cell) != 1 {
                issues.push(issue(
                    PATH_INVALID,
                    format!("enemy '{eid}' path step {pi} is not adjacent"),
                ));
                path_ok = false;
                break;
            }
        }
        if path_ok && !base_set.contains(&int_of(Some(path.last().expect("non-empty")))) {
            issues.push(issue(
                PATH_INVALID,
                format!("enemy '{eid}' path does not end on a base cell"),
            ));
        }
        if !is_int(get(e, "pathVersion"))
            || num(get(e, "pathVersion")) < 1.0
            || (is_int(get(state, "pathVersion"))
                && num(get(e, "pathVersion")) > num(get(state, "pathVersion")))
        {
            issues.push(issue(
                PATH_INVALID,
                format!(
                    "enemy '{eid}' pathVersion {} outside 1..{}",
                    js_str(get(e, "pathVersion")),
                    js_str(get(state, "pathVersion"))
                ),
            ));
        } else if num(get(e, "pathVersion")) == num(get(state, "pathVersion"))
            && path
                .iter()
                .any(|c| is_int(Some(c)) && tower_cell_set.contains(&int_of(Some(c))))
        {
            issues.push(issue(
                PATH_INVALID,
                format!("enemy '{eid}' current-version path crosses a tower cell"),
            ));
        }
        if !is_finite_number(get(e, "pathProgress"))
            || num(get(e, "pathProgress")) < 0.0
            || num(get(e, "pathProgress")) > (path.len() - 1) as f64
        {
            issues.push(issue(
                PATH_INVALID,
                format!(
                    "enemy '{eid}' pathProgress {} outside 0..{}",
                    js_str(get(e, "pathProgress")),
                    path.len() - 1
                ),
            ));
        } else {
            let expected_index =
                (num(get(e, "pathProgress")).floor() as i64).min(path.len() as i64 - 1);
            if num(get(e, "pathIndex")) != expected_index as f64
                || !matches!(get(e, "pathIndex"), Some(Value::Number(_)))
            {
                issues.push(issue(
                    PATH_INVALID,
                    format!(
                        "enemy '{eid}' pathIndex {} != {expected_index}",
                        js_str(get(e, "pathIndex"))
                    ),
                ));
            } else if num(get(e, "cell")) != num(Some(&path[expected_index as usize]))
                || !matches!(get(e, "cell"), Some(Value::Number(_)))
            {
                issues.push(issue(
                    PATH_INVALID,
                    format!(
                        "enemy '{eid}' cell {} != path cell {}",
                        js_str(get(e, "cell")),
                        js_str(Some(&path[expected_index as usize]))
                    ),
                ));
            }
        }
        if estate == Some("alive")
            && is_int(get(e, "cell"))
            && tower_cell_set.contains(&int_of(get(e, "cell")))
        {
            issues.push(issue(
                PATH_INVALID,
                format!("living enemy '{eid}' stands on a tower cell"),
            ));
        }
    }
    for (ref_id, _) in &kills_by_ref {
        if !enemy_by_id.contains_key(ref_id) {
            issues.push(issue(
                LEDGER_MISMATCH,
                format!("kill settlement references unknown enemy '{ref_id}'"),
            ));
        }
    }
    for (ref_id, _) in &leaks_by_ref {
        if !enemy_by_id.contains_key(ref_id) {
            issues.push(issue(
                BASE_HP_MISMATCH,
                format!("leak record references unknown enemy '{ref_id}'"),
            ));
        }
    }

    // Spawn-plan coherence.
    if matches!(get(state, "spawnPlan"), Some(Value::Array(_)))
        && is_int(get(state, "waveIndex"))
        && num(get(state, "waveIndex")) < waves_len
        && is_int(get(state, "waveStartStep"))
    {
        let expected = build_spawn_plan(
            db,
            int_of(get(state, "waveIndex")) as usize,
            num(get(state, "waveStartStep")),
        );
        let plan = arr(get(state, "spawnPlan"));
        if plan.len() != expected.len() {
            issues.push(issue(
                STATE_INCONSISTENT,
                format!(
                    "spawnPlan length {} != wave {} expansion {}",
                    plan.len(),
                    js_str(get(state, "waveIndex")),
                    expected.len()
                ),
            ));
        } else {
            let mut prev_seq: f64 = 0.0;
            let mut executed: f64 = 0.0;
            for (i, entry) in plan.iter().enumerate() {
                let exp = &expected[i];
                if !is_record(entry) {
                    issues.push(issue(
                        INVALID_STATE,
                        format!("spawnPlan[{i}] must be an object"),
                    ));
                    continue;
                }
                let entry_match = num(get(entry, "atStep")) == exp.at_step
                    && matches!(get(entry, "atStep"), Some(Value::Number(_)))
                    && get(entry, "enemyDefId").and_then(|v| v.as_str())
                        == Some(exp.enemy_def_id.as_str())
                    && num(get(entry, "spawnIndex")) == exp.spawn_index
                    && matches!(get(entry, "spawnIndex"), Some(Value::Number(_)));
                if !entry_match {
                    issues.push(issue(
                        STATE_INCONSISTENT,
                        format!("spawnPlan[{i}] does not match the wave expansion"),
                    ));
                }
                let already_spawned = matches!(get(entry, "instanceId"), Some(Value::String(s)) if enemy_by_id.contains_key(s));
                if !already_spawned {
                    register(
                        &mut issues,
                        &mut instance_ids,
                        &mut used_seqs,
                        &mut max_seq_used,
                        get(entry, "instanceId"),
                        "enemy",
                    );
                }
                let seq = get(entry, "instanceId")
                    .and_then(|v| v.as_str())
                    .and_then(instance_seq_of);
                if let Some(seq) = seq {
                    if seq <= prev_seq {
                        issues.push(issue(
                            STATE_INCONSISTENT,
                            "spawnPlan instance sequences must strictly increase".to_string(),
                        ));
                    }
                    prev_seq = seq;
                }
                let enemy = get(entry, "instanceId")
                    .and_then(|v| v.as_str())
                    .and_then(|id| enemy_by_id.get(id).copied());
                if let Some(enemy) = enemy {
                    executed += 1.0;
                    let mismatch = get(enemy, "defId") != get(entry, "enemyDefId")
                        || num(get(enemy, "spawnIndex")) != num(get(entry, "spawnIndex"))
                        || num(get(enemy, "waveIndex")) != num(get(state, "waveIndex"))
                        || num(get(enemy, "spawnStep")) < num(get(entry, "atStep"));
                    if mismatch {
                        issues.push(issue(
                            STATE_INCONSISTENT,
                            format!(
                                "enemy '{}' does not match its spawn-plan entry",
                                js_str(get(entry, "instanceId"))
                            ),
                        ));
                    }
                }
            }
            if num(get(state, "spawnPlanExecuted")) != executed
                || !matches!(get(state, "spawnPlanExecuted"), Some(Value::Number(_)))
            {
                issues.push(issue(
                    STATE_INCONSISTENT,
                    format!(
                        "spawnPlanExecuted {} != registered spawns {}",
                        js_str(get(state, "spawnPlanExecuted")),
                        js_num(executed)
                    ),
                ));
            }
            let alive_this_wave = arr(get(state, "enemies"))
                .iter()
                .filter(|e| {
                    num(get(e, "waveIndex")) == num(get(state, "waveIndex"))
                        && matches!(get(e, "waveIndex"), Some(Value::Number(_)))
                        && get(e, "state").and_then(|v| v.as_str()) == Some("alive")
                })
                .count() as f64;
            let expected_remaining = plan.len() as f64 - executed + alive_this_wave;
            if num(get(state, "waveEnemiesRemaining")) != expected_remaining
                || !matches!(get(state, "waveEnemiesRemaining"), Some(Value::Number(_)))
            {
                issues.push(issue(
                    STATE_INCONSISTENT,
                    format!(
                        "waveEnemiesRemaining {} != recomputed {}",
                        js_str(get(state, "waveEnemiesRemaining")),
                        js_num(expected_remaining)
                    ),
                ));
            }
            for e in arr(get(state, "enemies")) {
                if num(get(e, "waveIndex")) == num(get(state, "waveIndex"))
                    && matches!(get(e, "waveIndex"), Some(Value::Number(_)))
                    && !plan
                        .iter()
                        .any(|p| get(p, "instanceId") == get(e, "instanceId"))
                {
                    issues.push(issue(
                        STATE_INCONSISTENT,
                        format!(
                            "enemy '{}' is not in the active spawn plan",
                            js_str(get(e, "instanceId"))
                        ),
                    ));
                }
            }
        }
    }
    if is_int(get(state, "nextInstanceSeq")) && num(get(state, "nextInstanceSeq")) <= max_seq_used {
        issues.push(issue(
            DUPLICATE_INSTANCE,
            "nextInstanceSeq must exceed every used instance sequence".to_string(),
        ));
    }
    let _ = truthy;
    issues
}

pub fn validate_rts_match_component(raw: &Value) -> Vec<RtsIssue> {
    if !is_record(raw) {
        return vec![issue(
            INVALID_STATE,
            "RtsMatch component must be an object".to_string(),
        )];
    }
    let mut issues: Vec<RtsIssue> = Vec::new();
    if let Some(enabled) = get(raw, "enabled") {
        if !matches!(enabled, Value::Bool(_)) {
            issues.push(issue(
                INVALID_STATE,
                "RtsMatch.enabled must be a boolean".to_string(),
            ));
        }
    }
    let database = get(raw, "database").filter(|d| !d.is_null());
    let match_state = get(raw, "match").filter(|m| !m.is_null());
    if let Some(db) = database {
        issues.extend(validate_rts_database(db));
    }
    if let Some(m) = match_state {
        match database {
            None => issues.push(issue(
                DATABASE_MISMATCH,
                "RtsMatch carries a match state without a database".to_string(),
            )),
            Some(db) => {
                if validate_rts_database(db).is_empty() {
                    issues.extend(validate_rts_match_state(m, db));
                }
            }
        }
    }
    issues
}
