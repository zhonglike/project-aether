//! 加载时六域深校验（LOAD GAP 关闭，TD-050(3)）：TS `serialize.ts`
//! `validateSceneData` 的 RPG / Cards / Racing / RTS / Voxel / Rhythm
//! 六个深校验段的逐字镜像。各域校验器在 `deep_*` 子模块，错误累积
//! 顺序、消息文本与拒绝码（统一 `VALIDATION_ERROR`，域内码嵌在消息
//! 前缀）与 TS 一致：任一域失败整场景拒绝，消息取前 6 条错误以
//! `"; "` 连接（TS `errors.slice(0, 6).join('; ')`）。
//!
//! 本模块只做纯校验：输入 `&Value` 不被修改，校验通过才由调用方
//! 换入活场景（validate-then-swap，见 `crate::load_scene_into`）。

use aether_core_types::{js_number_to_string, Map, Value};

use crate::SceneError;

pub mod cards;
pub mod racing;
pub mod rhythm;
pub mod rpg;
pub mod rts;
pub mod voxel;

// ===========================================================================
// JS 语义小工具（各域共用）
// ===========================================================================

/// 取对象字段；非对象或缺字段返回 `None`（JS `undefined`）。
pub(crate) fn get<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object().and_then(|m| m.get(key))
}

/// JS 真值：null/false/0/-0/NaN/"" 为假，其余为真。
pub(crate) fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// JS `Number.isInteger(v)`（含 typeof number 检查）。
pub(crate) fn is_int(v: Option<&Value>) -> bool {
    v.and_then(|x| x.as_f64())
        .map(|f| f.fract() == 0.0 && f.is_finite())
        .unwrap_or(false)
}

/// 数值（f64）；非数字/缺失返回 NaN（JS 比较语义：与 NaN 比较恒假，
/// 与 `undefined` 参与数值比较的结果一致）。
pub(crate) fn num(v: Option<&Value>) -> f64 {
    v.and_then(|x| x.as_f64()).unwrap_or(f64::NAN)
}

/// 整数值（i64）；仅在 `is_int` 已确认后调用有意义。
pub(crate) fn int_of(v: Option<&Value>) -> i64 {
    num(v) as i64
}

/// JS `typeof v === 'number' && Number.isFinite(v)`。
pub(crate) fn finite_num(v: Option<&Value>) -> bool {
    v.and_then(|x| x.as_f64())
        .map(|f| f.is_finite())
        .unwrap_or(false)
}

/// JS `Number.isInteger(v) && v >= 0`。
pub(crate) fn non_neg_int(v: Option<&Value>) -> bool {
    is_int(v) && num(v) >= 0.0
}

/// JS `Number.isInteger(v) && v > 0`。
pub(crate) fn pos_int(v: Option<&Value>) -> bool {
    is_int(v) && num(v) > 0.0
}

/// JS `typeof v === 'string' && v.length > 0`。
pub(crate) fn non_empty_str(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::String(s)) if !s.is_empty())
}

/// JS `String(v)` / 模板字符串插值语义。
pub(crate) fn js_str(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => js_number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|e| match e {
                Value::Null => String::new(),
                other => js_str(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

/// f64 的 JS 模板插值（`${x}`，x 为 number）。
pub(crate) fn js_num(f: f64) -> String {
    js_number_to_string(f)
}

/// JS `Object.entries` 迭代序：整数索引键（0..2^32-2 的规范十进制
/// 串）按数值升序在前，其余字符串键按插入序。
pub(crate) fn js_entries(m: &Map<String, Value>) -> Vec<(&String, &Value)> {
    fn int_index(k: &str) -> Option<u32> {
        if k.is_empty() || (k.len() > 1 && k.starts_with('0')) {
            return None;
        }
        if !k.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let n: u64 = k.parse().ok()?;
        if n <= 4_294_967_294 {
            Some(n as u32)
        } else {
            None
        }
    }
    let mut indexed: Vec<(u32, &String, &Value)> = Vec::new();
    let mut rest: Vec<(&String, &Value)> = Vec::new();
    for (k, v) in m.iter() {
        match int_index(k) {
            Some(i) => indexed.push((i, k, v)),
            None => rest.push((k, v)),
        }
    }
    indexed.sort_by_key(|(i, _, _)| *i);
    indexed
        .into_iter()
        .map(|(_, k, v)| (k, v))
        .chain(rest)
        .collect()
}

/// 数组视图：非数组返回空切片（调用方须先做 Array.isArray 检查）。
pub(crate) fn arr(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Array(a)) => a,
        _ => &[],
    }
}

/// TS `errors.slice(0, 6).join('; ')`。
pub(crate) fn join_first6(errors: &[String]) -> String {
    errors[..errors.len().min(6)].join("; ")
}

// ===========================================================================
// 六域编排（serialize.ts validateSceneData 深校验段，逐段镜像）
// ===========================================================================

fn has_component(entities: &Map<String, Value>, names: &[&str]) -> bool {
    entities.values().any(|e| {
        let comps = get(e, "components");
        names
            .iter()
            .any(|n| comps.and_then(|c| get(c, n)).map(truthy).unwrap_or(false))
    })
}

/// 六域深校验总入口：按 TS 顺序 RPG → Cards → Racing → RTS →
/// Voxel → Rhythm；任一域失败即返回其具名拒绝（VALIDATION_ERROR）。
pub fn validate_deep_domains(
    settings: &Map<String, Value>,
    entities: &Map<String, Value>,
) -> Result<(), SceneError> {
    validate_rpg_domain(settings, entities)?;
    validate_cards_domain(settings, entities)?;
    validate_racing_domain(settings, entities)?;
    validate_rts_domain(entities)?;
    validate_voxel_domain(entities)?;
    validate_rhythm_domain(settings)?;
    Ok(())
}

fn validate_rpg_domain(
    settings: &Map<String, Value>,
    entities: &Map<String, Value>,
) -> Result<(), SceneError> {
    let rpg_settings = settings.get("rpg");
    let has = has_component(entities, &["RpgActor", "RpgBattle", "RpgNpc", "RpgEnemy"]);
    if rpg_settings.is_none() && !has {
        return Ok(());
    }
    let mut errors: Vec<String> = Vec::new();
    // TS: world = rpgSettings ?? null; if (world) validateRpgWorld
    let world = rpg_settings.filter(|w| truthy(w));
    if let Some(w) = world {
        errors.extend(rpg::validate_rpg_world(w));
    }
    let db = world.and_then(|w| get(w, "database")).filter(|d| truthy(d));
    for (id, e) in js_entries(entities) {
        let comps = get(e, "components");
        if let Some(c) = comps.and_then(|c| get(c, "RpgActor")).filter(|c| truthy(c)) {
            errors.extend(rpg::validate_rpg_actor(db, world, id, c));
        }
        if let Some(c) = comps
            .and_then(|c| get(c, "RpgBattle"))
            .filter(|c| truthy(c))
        {
            errors.extend(rpg::validate_rpg_battle(db, c));
        }
        if let Some(c) = comps.and_then(|c| get(c, "RpgNpc")).filter(|c| truthy(c)) {
            errors.extend(rpg::validate_rpg_npc(c));
        }
        if let Some(c) = comps.and_then(|c| get(c, "RpgEnemy")).filter(|c| truthy(c)) {
            errors.extend(rpg::validate_rpg_enemy(db, c));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SceneError::validation(format!(
            "invalid RPG state: {}",
            join_first6(&errors)
        )))
    }
}

fn validate_cards_domain(
    settings: &Map<String, Value>,
    entities: &Map<String, Value>,
) -> Result<(), SceneError> {
    let cards_settings = settings.get("cards");
    let has = has_component(entities, &["CardsSeat"]);
    if cards_settings.is_none() && !has {
        return Ok(());
    }
    let mut errors: Vec<String> = Vec::new();
    let world = cards_settings.filter(|w| truthy(w));
    if let Some(w) = world {
        errors.extend(cards::validate_cards_world(w));
    }
    for (id, e) in js_entries(entities) {
        let comps = get(e, "components");
        if let Some(seat) = comps
            .and_then(|c| get(c, "CardsSeat"))
            .filter(|c| truthy(c))
        {
            for m in cards::validate_cards_seat(seat) {
                errors.push(format!("entity {id}: {m}"));
            }
            let deck_id = get(seat, "deckId");
            let db = world.and_then(|w| get(w, "database")).filter(|d| truthy(d));
            if let (Some(db), Some(Value::String(did))) = (db, deck_id) {
                if !did.is_empty() && cards::deck_def(db, did).is_none() {
                    errors.push(format!(
                        "entity {id}: CardsSeat deck '{did}' not in cards database"
                    ));
                }
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SceneError::validation(format!(
            "invalid cards state: {}",
            join_first6(&errors)
        )))
    }
}

fn validate_racing_domain(
    settings: &Map<String, Value>,
    entities: &Map<String, Value>,
) -> Result<(), SceneError> {
    let racing_settings = settings.get("racing");
    let has = has_component(entities, &["RacingEntry"]);
    if racing_settings.is_none() && !has {
        return Ok(());
    }
    let mut errors: Vec<String> = Vec::new();
    let world = racing_settings.filter(|w| truthy(w));
    if let Some(w) = world {
        errors.extend(racing::validate_racing_world(w));
    }
    for (id, e) in js_entries(entities) {
        let comps = get(e, "components");
        if let Some(entry) = comps
            .and_then(|c| get(c, "RacingEntry"))
            .filter(|c| truthy(c))
        {
            // TS validateRacingEntry(raw: Record) 直接读字段；非对象
            // 真值在 TS 读字段得 undefined → 三条错误。Rust 同。
            for m in racing::validate_racing_entry(entry) {
                errors.push(format!("entity {id}: {m}"));
            }
            let vehicle_id = get(entry, "vehicleId");
            let db = world.and_then(|w| get(w, "database")).filter(|d| truthy(d));
            if let (Some(db), Some(Value::String(vid))) = (db, vehicle_id) {
                if !vid.is_empty() && racing::vehicle_def(db, vid).is_none() {
                    errors.push(format!(
                        "entity {id}: RacingEntry vehicle '{vid}' not in racing database"
                    ));
                }
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SceneError::validation(format!(
            "invalid racing state: {}",
            join_first6(&errors)
        )))
    }
}

fn validate_rts_domain(entities: &Map<String, Value>) -> Result<(), SceneError> {
    let anchor_ids: Vec<&String> = js_entries(entities)
        .into_iter()
        .filter(|(_, e)| {
            get(e, "components")
                .and_then(|c| get(c, "RtsMatch"))
                .map(truthy)
                .unwrap_or(false)
        })
        .map(|(id, _)| id)
        .collect();
    if anchor_ids.is_empty() {
        return Ok(());
    }
    let mut errors: Vec<String> = Vec::new();
    if anchor_ids.len() > 1 {
        let joined = anchor_ids
            .iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        errors.push(format!(
            "RTS_DUPLICATE_MATCH: scene carries {} RtsMatch components ({joined}); exactly one match authority is allowed",
            anchor_ids.len()
        ));
    }
    for id in &anchor_ids {
        let comp = get(&entities[*id], "components")
            .and_then(|c| get(c, "RtsMatch"))
            .expect("anchor filtered");
        for iss in rts::validate_rts_match_component(comp) {
            errors.push(format!("entity {id}: {}: {}", iss.code, iss.message));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SceneError::validation(format!(
            "invalid rts state: {}",
            join_first6(&errors)
        )))
    }
}

fn validate_voxel_domain(entities: &Map<String, Value>) -> Result<(), SceneError> {
    let anchor_ids: Vec<&String> = js_entries(entities)
        .into_iter()
        .filter(|(_, e)| {
            get(e, "components")
                .and_then(|c| get(c, "VoxelWorld"))
                .map(truthy)
                .unwrap_or(false)
        })
        .map(|(id, _)| id)
        .collect();
    if anchor_ids.is_empty() {
        return Ok(());
    }
    let mut errors: Vec<String> = Vec::new();
    if anchor_ids.len() > 1 {
        let joined = anchor_ids
            .iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        errors.push(format!(
            "VOX_DUPLICATE_WORLD: scene carries {} VoxelWorld components ({joined}); exactly one voxel authority is allowed",
            anchor_ids.len()
        ));
    }
    for id in &anchor_ids {
        let comp = get(&entities[*id], "components")
            .and_then(|c| get(c, "VoxelWorld"))
            .expect("anchor filtered");
        for iss in voxel::validate_voxel_world_component(comp) {
            errors.push(format!("entity {id}: {}: {}", iss.code, iss.message));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SceneError::validation(format!(
            "invalid voxel state: {}",
            join_first6(&errors)
        )))
    }
}

fn validate_rhythm_domain(settings: &Map<String, Value>) -> Result<(), SceneError> {
    let Some(rhythm) = settings.get("rhythm") else {
        return Ok(());
    };
    let errors = rhythm::validate_rhythm_world(rhythm);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SceneError::validation(format!(
            "invalid rhythm state: {}",
            join_first6(&errors)
        )))
    }
}
