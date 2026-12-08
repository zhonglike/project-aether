//! 命令子集移植（A2 边界共 21 条）：足迹/校验/应用逐字对照 TS
//! `commands.ts` 对应条目；组件注册表对照 `scene.ts` builtinRegistry；
//! Animator 深校验对照 `animation.ts` validateAnimatorComponent /
//! validateStateMachine。未移植命令由执行器以 UNKNOWN_COMMAND 终局拒绝。
//!
//! 矩阵限制（登记）：RpgActor/RpgBattle/RpgNpc/RpgEnemy/SpriteRenderer/
//! Camera2D/Collider2D/Tilemap 的深校验未移植，component.set 与
//! entity.create 命中时具名拒绝 VALIDATION_ERROR；scene.setSetting 的
//! key=rpg/cards 深校验同样具名拒绝。A2 金标不覆盖这些路径。

use serde_json::{json, Map, Value};

use crate::racing;
use crate::{
    err, is_integer_number, js_json_equal, js_num_str, js_string_coerce, num_value, AetherError,
    CmdResult,
};

/// A2 移植命令清单（21 条）。
pub const PORTED_COMMANDS: [&str; 21] = [
    "entity.create",
    "entity.delete",
    "entity.rename",
    "entity.setParent",
    "entity.setTags",
    "entity.setFlags",
    "component.set",
    "component.remove",
    "scene.setSetting",
    "scene.incrementCounter",
    "terrain.setHeight",
    "animation.setState",
    "animation.setParameter",
    "animation.setPlayback",
    "racing.setDatabase",
    "racing.startRace",
    "racing.checkpointPass",
    "racing.pause",
    "racing.resume",
    "racing.respawn",
    "racing.settle",
];

pub fn is_ported(cmd_type: &str) -> bool {
    PORTED_COMMANDS.contains(&cmd_type)
}

/// 子集命令的 capability（TS 中 21 条均为 scene.edit）。
pub fn capability_of(_cmd_type: &str) -> &'static str {
    "scene.edit"
}

/// TS 中带 revalidate 的命令只有 entity.placeOnTerrain（不在 A2 子集），
/// 故子集内重基成功路径 = 旧 base 且足迹与介入写入不重叠 -> rebased。
pub fn has_revalidate(_cmd_type: &str) -> bool {
    false
}

// ---- 参数/实体小工具（对照 commands.ts str/num/mustEntity/mustUnlocked） ----

pub(crate) fn str_param(params: &Map<String, Value>, key: &str) -> CmdResult<String> {
    match params.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Ok(s.clone()),
        _ => Err(AetherError::validation(format!(
            "param {key} must be a non-empty string"
        ))),
    }
}

pub(crate) fn num_param(params: &Map<String, Value>, key: &str) -> CmdResult<f64> {
    match params.get(key) {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f.is_finite() => Ok(f),
            _ => Err(AetherError::validation(format!(
                "param {key} must be a finite number"
            ))),
        },
        _ => Err(AetherError::validation(format!(
            "param {key} must be a finite number"
        ))),
    }
}

fn entities(state: &Value) -> Option<&Map<String, Value>> {
    state.as_object()?.get("entities")?.as_object()
}

fn entities_mut(state: &mut Value) -> &mut Map<String, Value> {
    let root = state
        .as_object_mut()
        .expect("scene state must be an object");
    root.entry("entities".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    root.get_mut("entities")
        .and_then(|v| v.as_object_mut())
        .expect("entities must be an object")
}

fn settings_mut(state: &mut Value) -> &mut Map<String, Value> {
    let root = state
        .as_object_mut()
        .expect("scene state must be an object");
    root.entry("settings".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    root.get_mut("settings")
        .and_then(|v| v.as_object_mut())
        .expect("settings must be an object")
}

fn entity_ref<'a>(state: &'a Value, id: &str) -> Option<&'a Map<String, Value>> {
    entities(state)?.get(id)?.as_object()
}

fn must_entity(state: &Value, id: &str) -> CmdResult<()> {
    if entity_ref(state, id).is_none()
        && !entities(state).map(|e| e.contains_key(id)).unwrap_or(false)
    {
        return Err(AetherError::new(
            err::UNKNOWN_ENTITY,
            format!("entity {id} does not exist"),
        ));
    }
    Ok(())
}

fn must_unlocked(state: &Value, id: &str) -> CmdResult<()> {
    must_entity(state, id)?;
    if entity_ref(state, id).and_then(|e| e.get("locked")) == Some(&Value::Bool(true)) {
        return Err(AetherError::validation(format!("entity {id} is locked")));
    }
    Ok(())
}

fn entity_id_of(e: &Map<String, Value>, key: &str) -> String {
    e.get("id")
        .and_then(|v| v.as_str())
        .unwrap_or(key)
        .to_string()
}

// ---- 组件注册表（scene.ts ComponentRegistry + builtinRegistry） -------------

#[derive(Clone, Copy, PartialEq)]
enum FieldType {
    Number,
    Str,
    Boolean,
    Vec3,
    Color,
    AssetRef,
    Any,
}

struct FieldSchema {
    ty: FieldType,
    default: Value,
    min: Option<f64>,
    max: Option<f64>,
}

fn fs(ty: FieldType, default: Value) -> FieldSchema {
    FieldSchema {
        ty,
        default,
        min: None,
        max: None,
    }
}
fn fs_min(ty: FieldType, default: Value, min: f64) -> FieldSchema {
    FieldSchema {
        ty,
        default,
        min: Some(min),
        max: None,
    }
}
fn fs_range(ty: FieldType, default: Value, min: f64, max: f64) -> FieldSchema {
    FieldSchema {
        ty,
        default,
        min: Some(min),
        max: Some(max),
    }
}

fn vec3(x: f64, y: f64, z: f64) -> Value {
    json!({"x": num_value(x), "y": num_value(y), "z": num_value(z)})
}

/// builtinRegistry 的 schema 表（字段序与默认值逐字照 scene.ts）。
fn component_schema(type_name: &str) -> Option<Vec<(&'static str, FieldSchema)>> {
    use FieldType::*;
    let fields: Vec<(&'static str, FieldSchema)> = match type_name {
        "Transform" => vec![
            ("position", fs(Vec3, vec3(0.0, 0.0, 0.0))),
            ("rotation", fs(Vec3, vec3(0.0, 0.0, 0.0))),
            ("scale", fs(Vec3, vec3(1.0, 1.0, 1.0))),
        ],
        "MeshRenderer" => vec![
            ("mesh", fs(AssetRef, json!({"assetId": ""}))),
            ("primitive", fs(Str, json!(""))),
            ("material", fs(Str, json!("default"))),
            ("castShadow", fs(Boolean, json!(true))),
            ("receiveShadow", fs(Boolean, json!(true))),
        ],
        "Light" => vec![
            ("kind", fs(Str, json!("point"))),
            ("color", fs(Color, json!("#ffffff"))),
            ("intensity", fs_min(Number, json!(1), 0.0)),
        ],
        "Camera" => vec![
            ("fov", fs_range(Number, json!(60), 1.0, 179.0)),
            ("near", fs_min(Number, json!(0.1), 0.001)),
            ("far", fs_min(Number, json!(1000), 0.01)),
        ],
        "Collider" => vec![
            ("shape", fs(Str, json!("box"))),
            ("size", fs(Vec3, vec3(1.0, 1.0, 1.0))),
            ("offset", fs(Vec3, vec3(0.0, 0.0, 0.0))),
            ("isTrigger", fs(Boolean, json!(false))),
        ],
        "Rigidbody" => vec![
            ("mass", fs_min(Number, json!(1), 0.0)),
            ("kinematic", fs(Boolean, json!(false))),
        ],
        "PrefabInstance" => vec![
            ("prefabId", fs(Str, json!(""))),
            ("version", fs_min(Number, json!(1), 1.0)),
            ("members", fs(Any, json!({}))),
            ("overrides", fs(Any, json!({}))),
        ],
        "PrefabMember" => vec![
            ("instanceId", fs(Str, json!(""))),
            ("localId", fs(Str, json!(""))),
        ],
        "Road" => vec![
            ("points", fs(Any, json!([]))),
            ("width", fs_min(Number, json!(4), 0.5)),
            ("surface", fs(Str, json!("dirt"))),
        ],
        "River" => vec![
            ("points", fs(Any, json!([]))),
            ("width", fs_min(Number, json!(5), 0.5)),
            ("waterLevel", fs(Number, json!(0))),
        ],
        "Bridge" => vec![
            ("from", fs(Any, json!({"x": 0, "z": 0}))),
            ("to", fs(Any, json!({"x": 10, "z": 0}))),
            ("width", fs_min(Number, json!(4), 0.5)),
            ("deckHeight", fs(Number, json!(0))),
            ("pierSpacing", fs_min(Number, json!(8), 2.0)),
        ],
        "Building" => vec![
            ("width", fs_min(Number, json!(6), 1.0)),
            ("depth", fs_min(Number, json!(5), 1.0)),
            ("height", fs_min(Number, json!(3.2), 1.0)),
            ("foundationDepth", fs_min(Number, json!(0.6), 0.0)),
            ("roofStyle", fs(Str, json!("gable"))),
            ("wallColor", fs(Color, json!("#cbb59a"))),
            ("roofColor", fs(Color, json!("#7a4a35"))),
        ],
        "WaterBody" => vec![
            ("radius", fs_min(Number, json!(10), 1.0)),
            ("waterLevel", fs(Number, json!(0))),
        ],
        "PlayerStart" => vec![("yaw", fs(Number, json!(0)))],
        "Interactable" => vec![
            ("kind", fs(Str, json!("pickup"))),
            ("itemId", fs(Str, json!(""))),
            ("prompt", fs(Str, json!("Interact"))),
            ("range", fs_min(Number, json!(2.5), 0.1)),
            ("once", fs(Boolean, json!(true))),
        ],
        "Item" => vec![
            ("itemId", fs(Str, json!(""))),
            ("displayName", fs(Str, json!("Item"))),
        ],
        "Npc" => vec![
            ("behavior", fs(Str, json!("patrol"))),
            ("speed", fs_min(Number, json!(2), 0.0)),
            ("senseRange", fs_min(Number, json!(12), 0.0)),
            ("patrolPoints", fs(Any, json!([]))),
            ("displayName", fs(Str, json!("NPC"))),
        ],
        "Quest" => vec![
            ("questId", fs(Str, json!(""))),
            ("title", fs(Str, json!("Quest"))),
            ("objectiveKind", fs(Str, json!("collect"))),
            ("targetId", fs(Str, json!(""))),
            ("count", fs_min(Number, json!(1), 1.0)),
            ("rewardItemId", fs(Str, json!(""))),
        ],
        "Trigger" => vec![
            ("action", fs(Str, json!("message"))),
            ("message", fs(Str, json!(""))),
            ("questId", fs(Str, json!(""))),
            ("targetScene", fs(Str, json!(""))),
            ("radius", fs_min(Number, json!(3), 0.1)),
            ("once", fs(Boolean, json!(true))),
        ],
        "Animator" => vec![
            ("stateMachine", fs(Any, Value::Null)),
            ("clip", fs(Str, json!(""))),
            ("currentState", fs(Str, json!(""))),
            ("parameters", fs(Any, json!({}))),
            ("playing", fs(Boolean, json!(true))),
            ("speed", fs_min(Number, json!(1), 0.0)),
            ("rootMotion", fs(Boolean, json!(false))),
        ],
        "SpriteRenderer" => vec![
            ("texture", fs(AssetRef, json!({"assetId": ""}))),
            ("sheet", fs(Any, Value::Null)),
            ("animation", fs(Str, json!(""))),
            ("frame", fs_min(Number, json!(0), 0.0)),
            ("flipX", fs(Boolean, json!(false))),
            ("flipY", fs(Boolean, json!(false))),
            ("layer", fs(Str, json!("Default"))),
            ("orderInLayer", fs(Number, json!(0))),
            ("ySort", fs(Boolean, json!(false))),
            ("pivotX", fs_range(Number, json!(0.5), 0.0, 1.0)),
            ("pivotY", fs_range(Number, json!(0.5), 0.0, 1.0)),
            ("playing", fs(Boolean, json!(true))),
            ("speed", fs_min(Number, json!(1), 0.0)),
            ("color", fs(Color, json!("#ffffff"))),
        ],
        "Tilemap" => vec![
            ("tileset", fs(Any, Value::Null)),
            ("texture", fs(AssetRef, json!({"assetId": ""}))),
            ("width", fs_min(Number, json!(1), 1.0)),
            ("height", fs_min(Number, json!(1), 1.0)),
            ("tileSize", fs_min(Number, json!(1), 0.01)),
            (
                "layers",
                fs(
                    Any,
                    json!([{"name": "ground", "collision": true, "tiles": [0]}]),
                ),
            ),
        ],
        "Camera2D" => vec![
            ("zoom", fs_min(Number, json!(1), 0.01)),
            ("viewHeight", fs_min(Number, json!(12), 0.1)),
            ("followEntityId", fs(Str, json!(""))),
            ("smoothing", fs_range(Number, json!(0.12), 0.0, 1.0)),
            ("bounds", fs(Any, Value::Null)),
            ("offsetX", fs(Number, json!(0))),
            ("offsetY", fs(Number, json!(0))),
        ],
        "Collider2D" => vec![
            ("shape", fs(Str, json!("aabb"))),
            ("sizeX", fs_min(Number, json!(1), 0.01)),
            ("sizeY", fs_min(Number, json!(1), 0.01)),
            ("radius", fs_min(Number, json!(0.5), 0.01)),
            ("offsetX", fs(Number, json!(0))),
            ("offsetY", fs(Number, json!(0))),
            ("isTrigger", fs(Boolean, json!(false))),
        ],
        "CharacterController2D" => vec![
            ("moveSpeed", fs_min(Number, json!(6), 0.0)),
            ("jumpSpeed", fs_min(Number, json!(13), 0.0)),
            ("gravity", fs_min(Number, json!(30), 0.0)),
            ("maxFallSpeed", fs_min(Number, json!(22), 0.0)),
            ("coyoteTime", fs_min(Number, json!(0.1), 0.0)),
            ("jumpBufferTime", fs_min(Number, json!(0.12), 0.0)),
        ],
        "MovingPlatform2D" => vec![
            ("points", fs(Any, json!([]))),
            ("speed", fs_min(Number, json!(2), 0.0)),
            ("pingpong", fs(Boolean, json!(true))),
        ],
        "RpgActor" => vec![
            ("classId", fs(Str, json!(""))),
            ("level", fs_min(Number, json!(1), 1.0)),
            ("xp", fs_min(Number, json!(0), 0.0)),
            ("hp", fs_min(Number, json!(1), 0.0)),
            ("mp", fs_min(Number, json!(0), 0.0)),
            ("gold", fs_min(Number, json!(0), 0.0)),
            ("capacity", fs_min(Number, json!(20), 1.0)),
            ("storageCapacity", fs_min(Number, json!(50), 0.0)),
            ("skillPoints", fs_min(Number, json!(0), 0.0)),
            ("learnedSkills", fs(Any, json!([]))),
            ("quests", fs(Any, json!({}))),
            ("flags", fs(Any, json!({}))),
            ("statusEffects", fs(Any, json!([]))),
            ("battleSeq", fs_min(Number, json!(0), 0.0)),
        ],
        "RpgBattle" => vec![
            ("active", fs(Boolean, json!(false))),
            ("encounterId", fs(Str, json!(""))),
            ("seed", fs_min(Number, json!(0), 0.0)),
            ("rngState", fs_min(Number, json!(0), 0.0)),
            ("round", fs_min(Number, json!(1), 1.0)),
            ("turnIndex", fs_min(Number, json!(0), 0.0)),
            ("turnOrder", fs(Any, json!([]))),
            ("combatants", fs(Any, json!([]))),
            ("phase", fs(Str, json!("idle"))),
            ("settled", fs(Boolean, json!(false))),
            ("settleTxId", fs(Str, json!(""))),
            ("kills", fs(Any, json!([]))),
            ("enemyEntityIds", fs(Any, json!([]))),
            ("fleeAllowed", fs(Boolean, json!(true))),
            ("log", fs(Any, json!([]))),
        ],
        "RpgNpc" => vec![
            ("dialogueId", fs(Str, json!(""))),
            ("shopId", fs(Str, json!(""))),
            ("displayName", fs(Str, json!("NPC"))),
            ("innCost", fs_min(Number, json!(0), 0.0)),
        ],
        "RpgEnemy" => vec![
            ("enemyDefId", fs(Str, json!(""))),
            ("groupId", fs(Str, json!(""))),
            ("behavior", fs(Str, json!("patrol"))),
            ("senseRange", fs_min(Number, json!(5), 0.0)),
            ("speed", fs_min(Number, json!(1.2), 0.0)),
            ("patrolPoints", fs(Any, json!([]))),
            ("respawn", fs(Boolean, json!(false))),
            ("fleeAllowed", fs(Boolean, json!(true))),
        ],
        "CardsSeat" => vec![
            ("playerId", fs(Str, json!(""))),
            ("deckId", fs(Str, json!(""))),
            ("isAi", fs(Boolean, json!(false))),
            ("displayName", fs(Str, json!("Player"))),
        ],
        "RacingEntry" => vec![
            ("racerId", fs(Str, json!(""))),
            ("vehicleId", fs(Str, json!(""))),
            ("isAi", fs(Boolean, json!(false))),
            ("displayName", fs(Str, json!("Racer"))),
        ],
        "RtsMatch" => vec![
            ("database", fs(Any, Value::Null)),
            ("match", fs(Any, Value::Null)),
            ("enabled", fs(Boolean, json!(true))),
        ],
        "VoxelWorld" => vec![
            ("world", fs(Any, Value::Null)),
            ("enabled", fs(Boolean, json!(true))),
        ],
        _ => return None,
    };
    Some(fields)
}

/// ComponentRegistry.create：schema 默认值 + provided 覆盖（未知字段保留）。
pub fn registry_create(type_name: &str, provided: &Value) -> Value {
    let mut out = Map::new();
    if let Some(schema) = component_schema(type_name) {
        for (field, f) in schema {
            out.insert(field.to_string(), f.default);
        }
    }
    if let Some(obj) = provided.as_object() {
        for (k, v) in obj {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}

fn is_color(v: &Value) -> bool {
    let Some(s) = v.as_str() else { return false };
    let Some(hex) = s.strip_prefix('#') else {
        return false;
    };
    (hex.len() == 6 || hex.len() == 8) && hex.chars().all(|c| c.is_ascii_hexdigit())
}

/// ComponentRegistry.validate：已知字段类型/范围校验，未知类型/字段放行。
pub fn registry_validate(type_name: &str, data: &Map<String, Value>) -> Vec<String> {
    let Some(schema) = component_schema(type_name) else {
        return Vec::new();
    };
    let mut errors = Vec::new();
    for (field, f) in &schema {
        let Some(v) = data.get(*field) else { continue };
        match f.ty {
            FieldType::Number => match v.as_f64() {
                Some(n) if v.is_number() && n.is_finite() => {
                    if let Some(min) = f.min {
                        if n < min {
                            errors
                                .push(format!("{type_name}.{field} below min {}", js_num_str(min)));
                        }
                    }
                    if let Some(max) = f.max {
                        if n > max {
                            errors
                                .push(format!("{type_name}.{field} above max {}", js_num_str(max)));
                        }
                    }
                }
                _ => errors.push(format!("{type_name}.{field} must be a finite number")),
            },
            FieldType::Str => {
                if !v.is_string() {
                    errors.push(format!("{type_name}.{field} must be a string"));
                }
            }
            FieldType::Boolean => {
                if !v.is_boolean() {
                    errors.push(format!("{type_name}.{field} must be a boolean"));
                }
            }
            FieldType::Vec3 => {
                let ok = v
                    .as_object()
                    .map(|o| {
                        ["x", "y", "z"]
                            .iter()
                            .all(|k| o.get(*k).map(|c| c.is_number()).unwrap_or(false))
                    })
                    .unwrap_or(false);
                if !ok {
                    errors.push(format!("{type_name}.{field} must be a vec3 {{x,y,z}}"));
                }
            }
            FieldType::Color => {
                if !is_color(v) {
                    errors.push(format!("{type_name}.{field} must be a #rrggbb color"));
                }
            }
            FieldType::AssetRef => {
                let ok = v
                    .as_object()
                    .map(|o| o.get("assetId").map(|a| a.is_string()).unwrap_or(false))
                    .unwrap_or(false);
                if !ok {
                    errors.push(format!(
                        "{type_name}.{field} must be an assetRef {{assetId, contentHash?}}"
                    ));
                }
            }
            FieldType::Any => {}
        }
    }
    errors
}

/// 深校验未移植组件（矩阵限制）：component.set/entity.create 命中即具名拒绝。
const DEEP_NOT_PORTED: [&str; 8] = [
    "RpgActor",
    "RpgBattle",
    "RpgNpc",
    "RpgEnemy",
    "SpriteRenderer",
    "Camera2D",
    "Collider2D",
    "Tilemap",
];

fn deep_not_ported_error(type_name: &str) -> AetherError {
    AetherError::validation(format!(
        "{type_name} deep validation is not ported in A2 (matrix limitation)"
    ))
}

// ---- 足迹（footprints.ts 移植；Scope 以 JSON Value 表示） ---------------------

pub struct Footprint {
    pub read: Vec<Value>,
    pub write: Vec<Value>,
}

impl Footprint {
    pub fn to_json(&self) -> Value {
        json!({"read": self.read, "write": self.write})
    }
}

fn scope_component(id: &str, ct: &str) -> Value {
    json!({"kind": "component", "entityId": id, "componentType": ct})
}
fn scope_field(id: &str, ct: &str, field: &str) -> Value {
    json!({"kind": "field", "entityId": id, "componentType": ct, "field": field})
}
fn scope_existence(id: &str) -> Value {
    json!({"kind": "existence", "entityId": id})
}
fn scope_hierarchy(id: &str) -> Value {
    json!({"kind": "hierarchy", "entityId": id})
}
fn scope_collection(name: &str) -> Value {
    json!({"kind": "collection", "name": name})
}
fn scope_setting(key: &str) -> Value {
    json!({"kind": "sceneSetting", "key": key})
}
fn scope_terrain(rect: &Value) -> Value {
    json!({"kind": "terrainRegion", "rect": rect})
}

fn s_kind(s: &Value) -> &str {
    s.get("kind").and_then(|v| v.as_str()).unwrap_or("")
}
fn s_entity(s: &Value) -> Option<&str> {
    s.get("entityId").and_then(|v| v.as_str())
}
fn s_str<'a>(s: &'a Value, key: &str) -> &'a str {
    s.get(key).and_then(|v| v.as_str()).unwrap_or("")
}
fn s_rect(s: &Value) -> Option<(f64, f64, f64, f64)> {
    let r = s.get("rect")?;
    Some((
        r.get("x0")?.as_f64()?,
        r.get("z0")?.as_f64()?,
        r.get("x1")?.as_f64()?,
        r.get("z1")?.as_f64()?,
    ))
}

fn rects_intersect(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> bool {
    a.0 <= b.2 && b.0 <= a.2 && a.1 <= b.3 && b.1 <= a.3
}
fn point_in_rect(x: f64, z: f64, r: (f64, f64, f64, f64)) -> bool {
    x >= r.0 && x <= r.2 && z >= r.1 && z <= r.3
}

fn scope_entity_id(s: &Value) -> Option<&str> {
    match s_kind(s) {
        "entity" | "component" | "field" | "existence" | "hierarchy" => s_entity(s),
        _ => None,
    }
}

/// 重叠上下文：由当前状态派生（executor.overlapCtx 等价）。
pub struct OverlapCtx<'a> {
    state: &'a Value,
}

impl<'a> OverlapCtx<'a> {
    pub fn new(state: &'a Value) -> Self {
        Self { state }
    }
    fn entity_tags(&self, id: &str) -> Option<Vec<String>> {
        let e = entity_ref(self.state, id)?;
        let tags = e.get("tags")?.as_array()?;
        Some(
            tags.iter()
                .filter_map(|t| t.as_str().map(|s| s.to_string()))
                .collect(),
        )
    }
    fn entity_position(&self, id: &str) -> Option<(f64, f64)> {
        let e = entity_ref(self.state, id)?;
        let pos = e.get("components")?.get("Transform")?.get("position")?;
        Some((pos.get("x")?.as_f64()?, pos.get("z")?.as_f64()?))
    }
}

/// footprints.ts scopesOverlap 逐字移植。
pub fn scopes_overlap(w: &Value, r: &Value, ctx: &OverlapCtx) -> bool {
    if s_kind(r) == "query" {
        return write_affects_query(w, r.get("predicate").unwrap_or(&Value::Null), ctx);
    }
    if s_kind(w) == "query" {
        return write_affects_query(r, w.get("predicate").unwrap_or(&Value::Null), ctx);
    }
    if s_kind(w) == "sceneSetting" || s_kind(r) == "sceneSetting" {
        return s_kind(w) == "sceneSetting"
            && s_kind(r) == "sceneSetting"
            && s_str(w, "key") == s_str(r, "key");
    }
    if s_kind(w) == "terrainRegion" || s_kind(r) == "terrainRegion" {
        return s_kind(w) == "terrainRegion"
            && s_kind(r) == "terrainRegion"
            && match (s_rect(w), s_rect(r)) {
                (Some(a), Some(b)) => rects_intersect(a, b),
                _ => false,
            };
    }
    if s_kind(w) == "spatial" || s_kind(r) == "spatial" {
        return false;
    }
    if s_kind(w) == "collection" || s_kind(r) == "collection" {
        let (c, other) = if s_kind(w) == "collection" {
            (w, r)
        } else {
            (r, w)
        };
        let name = s_str(c, "name");
        if name == "scene.entities" {
            return s_kind(other) == "existence";
        }
        if let Some(tag) = name.strip_prefix("tag:") {
            if s_kind(other) == "existence" {
                return match s_entity(other).and_then(|id| ctx.entity_tags(id)) {
                    None => true,
                    Some(tags) => tags.iter().any(|t| t == tag),
                };
            }
            if s_kind(other) == "field"
                && s_str(other, "componentType") == "@entity"
                && s_str(other, "field") == "tags"
            {
                return true;
            }
            if s_kind(other) == "entity" {
                return true;
            }
            return false;
        }
        return s_kind(other) == "collection" && s_str(other, "name") == name;
    }
    let (Some(wid), Some(rid)) = (scope_entity_id(w), scope_entity_id(r)) else {
        return false;
    };
    if wid != rid {
        return false;
    }
    if s_kind(w) == "entity" || s_kind(r) == "entity" {
        return true;
    }
    if s_kind(w) == "existence" || s_kind(r) == "existence" {
        return true;
    }
    if s_kind(w) == "hierarchy" || s_kind(r) == "hierarchy" {
        let other = if s_kind(w) == "hierarchy" { r } else { w };
        if s_kind(other) == "hierarchy" {
            return true;
        }
        if s_kind(other) == "field"
            && s_str(other, "componentType") == "@entity"
            && s_str(other, "field") == "parentId"
        {
            return true;
        }
        return false;
    }
    match (s_kind(w), s_kind(r)) {
        ("component", "component") => s_str(w, "componentType") == s_str(r, "componentType"),
        ("component", "field") | ("field", "component") => {
            s_str(w, "componentType") == s_str(r, "componentType")
        }
        ("field", "field") => {
            s_str(w, "componentType") == s_str(r, "componentType")
                && s_str(w, "field") == s_str(r, "field")
        }
        _ => false,
    }
}

fn write_affects_query(w: &Value, pred: &Value, ctx: &OverlapCtx) -> bool {
    let pred_tag = pred.get("tag").and_then(|v| v.as_str());
    let pred_region = pred.get("region").and_then(|rg| {
        Some((
            rg.get("x0")?.as_f64()?,
            rg.get("z0")?.as_f64()?,
            rg.get("x1")?.as_f64()?,
            rg.get("z1")?.as_f64()?,
        ))
    });
    match s_kind(w) {
        "existence" => {
            if let Some(tag) = pred_tag {
                match s_entity(w).and_then(|id| ctx.entity_tags(id)) {
                    Some(tags) if tags.iter().any(|t| t == tag) => return true,
                    Some(_) => {}
                    None => return true,
                }
            }
            if let Some(region) = pred_region {
                match s_entity(w).and_then(|id| ctx.entity_position(id)) {
                    None => return pred_tag.is_none(),
                    Some((x, z)) => {
                        if point_in_rect(x, z, region) {
                            return true;
                        }
                    }
                }
            }
            pred_tag.is_none() && pred_region.is_none()
        }
        "field" if s_str(w, "componentType") == "@entity" && s_str(w, "field") == "tags" => {
            pred_tag.is_some()
        }
        "spatial" => match (pred_region, s_rect(w)) {
            (Some(region), Some(rect)) => rects_intersect(rect, region),
            _ => false,
        },
        "entity" => true,
        "collection" => {
            let name = s_str(w, "name");
            if let Some(tag) = name.strip_prefix("tag:") {
                pred_tag == Some(tag)
            } else {
                false
            }
        }
        _ => false,
    }
}

/// footprintOverlaps：a 中与 b 任一重叠的 scope 列表。
pub fn footprint_overlaps(a: &[Value], b: &[Value], ctx: &OverlapCtx) -> Vec<Value> {
    let mut hits = Vec::new();
    for x in a {
        for y in b {
            if scopes_overlap(x, y, ctx) {
                hits.push(x.clone());
                break;
            }
        }
    }
    hits
}

/// scopeCovers 逐字移植（末项 JSON.stringify 等值：preserve_order 下键序敏感）。
pub fn scope_covers(outer: &Value, inner: &Value) -> bool {
    if s_kind(outer) == "entity" && scope_entity_id(inner) == s_entity(outer) {
        return true;
    }
    if s_kind(outer) == "component"
        && s_kind(inner) == "field"
        && s_entity(outer) == s_entity(inner)
        && s_str(outer, "componentType") == s_str(inner, "componentType")
    {
        return true;
    }
    if s_kind(outer) == "terrainRegion" && s_kind(inner) == "terrainRegion" {
        if let (Some(o), Some(i)) = (s_rect(outer), s_rect(inner)) {
            return o.0 <= i.0 && o.1 <= i.1 && o.2 >= i.2 && o.3 >= i.3;
        }
        return false;
    }
    if s_kind(outer) == "spatial" && s_kind(inner) == "spatial" {
        if let (Some(o), Some(i)) = (s_rect(outer), s_rect(inner)) {
            return o.0 <= i.0 && o.1 <= i.1 && o.2 >= i.2 && o.3 >= i.3;
        }
        return false;
    }
    serde_json::to_string(outer).unwrap_or_default()
        == serde_json::to_string(inner).unwrap_or_default()
}

/// isSuperset：declared 覆盖全部 canonical scope。
pub fn is_superset(declared: &[Value], canonical: &[Value]) -> bool {
    canonical
        .iter()
        .all(|c| declared.iter().any(|d| scope_covers(d, c)))
}

/// scopeToString 逐字移植。
pub fn scope_to_string(s: &Value) -> String {
    match s_kind(s) {
        "entity" => format!("entity({})", s_str(s, "entityId")),
        "component" => format!(
            "component({}.{})",
            s_str(s, "entityId"),
            s_str(s, "componentType")
        ),
        "field" => format!(
            "field({}.{}.{})",
            s_str(s, "entityId"),
            s_str(s, "componentType"),
            s_str(s, "field")
        ),
        "existence" => format!("existence({})", s_str(s, "entityId")),
        "hierarchy" => format!("hierarchy({})", s_str(s, "entityId")),
        "collection" => format!("collection({})", s_str(s, "name")),
        "sceneSetting" => format!("sceneSetting({})", s_str(s, "key")),
        "terrainRegion" => {
            let r = s_rect(s).unwrap_or((0.0, 0.0, 0.0, 0.0));
            format!(
                "terrain[{},{}..{},{}]",
                js_num_str(r.0),
                js_num_str(r.1),
                js_num_str(r.2),
                js_num_str(r.3)
            )
        }
        "spatial" => {
            let r = s_rect(s).unwrap_or((0.0, 0.0, 0.0, 0.0));
            format!(
                "spatial[{},{}..{},{}]",
                js_num_str(r.0),
                js_num_str(r.1),
                js_num_str(r.2),
                js_num_str(r.3)
            )
        }
        "query" => format!(
            "query({})",
            serde_json::to_string(s.get("predicate").unwrap_or(&Value::Null)).unwrap_or_default()
        ),
        _ => serde_json::to_string(s).unwrap_or_default(),
    }
}

// ---- 前置条件与地形高度（commands.ts checkPrecondition / terrain.ts） --------

/// terrainHeightAt：grid 双线性采样，否则稀疏 heights。
pub fn terrain_height(state: &Value, wx: f64, wz: f64) -> f64 {
    let Some(terrain) = state.get("terrain") else {
        return 0.0;
    };
    if let Some(grid) = terrain.get("grid").filter(|g| g.is_object()) {
        return sample_height(grid, wx, wz);
    }
    let key = format!("{},{}", wx.floor() as i64, wz.floor() as i64);
    terrain
        .get("heights")
        .and_then(|h| h.get(&key))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0)
}

fn grid_num(grid: &Value, key: &str) -> f64 {
    grid.get(key).and_then(|v| v.as_f64()).unwrap_or(0.0)
}

fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

fn get_vertex(grid: &Value, x: f64, z: f64) -> f64 {
    let width = grid_num(grid, "width");
    let depth = grid_num(grid, "depth");
    let tile_size = grid_num(grid, "tileSize");
    if tile_size == 0.0 {
        return 0.0;
    }
    let cx = js_round(x).clamp(0.0, width - 1.0);
    let cz = js_round(z).clamp(0.0, depth - 1.0);
    let tx = (cx / tile_size).floor();
    let tz = (cz / tile_size).floor();
    let key = format!("{},{}", tx as i64, tz as i64);
    let Some(tile) = grid
        .get("tiles")
        .and_then(|t| t.get(&key))
        .and_then(|t| t.as_array())
    else {
        return 0.0;
    };
    let w = tile_size.min(width - tx * tile_size);
    let idx = ((cz - tz * tile_size) * w + (cx - tx * tile_size)) as usize;
    tile.get(idx).and_then(|v| v.as_f64()).unwrap_or(0.0)
}

fn sample_height(grid: &Value, wx: f64, wz: f64) -> f64 {
    let cell = grid_num(grid, "cellSize");
    if cell == 0.0 {
        return 0.0;
    }
    let x = (wx - grid_num(grid, "originX")) / cell;
    let z = (wz - grid_num(grid, "originZ")) / cell;
    let x0 = x.floor();
    let z0 = z.floor();
    let fx = x - x0;
    let fz = z - z0;
    let h00 = get_vertex(grid, x0, z0);
    let h10 = get_vertex(grid, x0 + 1.0, z0);
    let h01 = get_vertex(grid, x0, z0 + 1.0);
    let h11 = get_vertex(grid, x0 + 1.0, z0 + 1.0);
    (h00 * (1.0 - fx) + h10 * fx) * (1.0 - fz) + (h01 * (1.0 - fx) + h11 * fx) * fz
}

fn set_vertex(grid: &mut Value, x: i64, z: i64, h: f64) {
    let width = grid_num(grid, "width");
    let depth = grid_num(grid, "depth");
    let tile_size = grid_num(grid, "tileSize");
    if tile_size == 0.0 || x < 0 || z < 0 || (x as f64) >= width || (z as f64) >= depth {
        return;
    }
    let tx = (x as f64 / tile_size).floor() as i64;
    let tz = (z as f64 / tile_size).floor() as i64;
    let w = tile_size.min(width - tx as f64 * tile_size) as i64;
    let idx = ((z - tz * tile_size as i64) * w + (x - tx * tile_size as i64)) as usize;
    let key = format!("{tx},{tz}");
    if let Some(tile) = grid
        .as_object_mut()
        .and_then(|g| g.get_mut("tiles"))
        .and_then(|t| t.as_object_mut())
        .and_then(|t| t.get_mut(&key))
        .and_then(|t| t.as_array_mut())
    {
        if idx < tile.len() {
            tile[idx] = num_value(h);
        }
    }
}

/// checkPrecondition 逐字移植（未知 kind -> false）。
pub fn check_precondition(p: &Value, state: &Value) -> bool {
    match p.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
        "entityExists" => {
            let id = p.get("entityId").and_then(|v| v.as_str()).unwrap_or("");
            entities(state).map(|e| e.contains_key(id)).unwrap_or(false)
        }
        "entityAbsent" => {
            let id = p.get("entityId").and_then(|v| v.as_str()).unwrap_or("");
            !entities(state).map(|e| e.contains_key(id)).unwrap_or(false)
        }
        "settingEquals" => {
            let key = p.get("key").and_then(|v| v.as_str()).unwrap_or("");
            let cur = state.get("settings").and_then(|s| s.get(key));
            js_json_equal(cur, p.get("value"))
        }
        "terrainHeightEquals" => {
            let (Some(x), Some(z), Some(v)) = (
                p.get("x").and_then(|n| n.as_f64()),
                p.get("z").and_then(|n| n.as_f64()),
                p.get("value").and_then(|n| n.as_f64()),
            ) else {
                return false;
            };
            terrain_height(state, x, z) == v
        }
        "fieldEquals" => {
            let id = p.get("entityId").and_then(|v| v.as_str()).unwrap_or("");
            let Some(e) = entity_ref(state, id) else {
                return false;
            };
            let ct = p
                .get("componentType")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let field = p.get("field").and_then(|v| v.as_str()).unwrap_or("");
            let cur: Option<&Value> = if ct == "@entity" {
                e.get(field)
            } else {
                e.get("components")
                    .and_then(|c| c.get(ct))
                    .and_then(|c| c.get(field))
            };
            js_json_equal(cur, p.get("value"))
        }
        _ => false,
    }
}

// ---- Animator 深校验（animation.ts 移植） ------------------------------------

fn finite_num(v: Option<&Value>) -> bool {
    v.map(|x| x.is_number() && x.as_f64().map(|f| f.is_finite()).unwrap_or(false))
        .unwrap_or(false)
}

fn js_display(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => js_string_coerce(other),
    }
}

/// validateStateMachine 逐字移植（clips 参数在 M0 命令路径恒缺省，不移植）。
pub fn validate_state_machine(def: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    let Some(def) = def.as_object() else {
        return vec!["stateMachine must be an object".to_string()];
    };
    let initial = def.get("initialState");
    if !matches!(initial, Some(Value::String(s)) if !s.is_empty()) {
        errors.push("stateMachine.initialState must be a non-empty string".to_string());
    }
    // parameters: name -> type
    let mut params: Vec<(String, String)> = Vec::new();
    match def.get("parameters") {
        Some(Value::Array(arr)) => {
            for (i, p) in arr.iter().enumerate() {
                let Some(p) = p.as_object() else {
                    errors.push(format!("parameters[{i}] must be an object"));
                    continue;
                };
                let name = p.get("name");
                let ty = p.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let Some(Value::String(name)) =
                    name.filter(|n| matches!(n, Value::String(s) if !s.is_empty()))
                else {
                    errors.push(format!("parameters[{i}].name must be a non-empty string"));
                    continue;
                };
                if params.iter().any(|(n, _)| n == name) {
                    errors.push(format!("duplicate parameter '{name}'"));
                    continue;
                }
                if ty != "float" && ty != "bool" && ty != "trigger" {
                    errors.push(format!(
                        "parameter '{name}' type must be float|bool|trigger"
                    ));
                    continue;
                }
                let dflt = p.get("default");
                if ty == "float" && !finite_num(dflt) {
                    errors.push(format!(
                        "parameter '{name}' default must be a finite number"
                    ));
                }
                if ty == "bool" && !matches!(dflt, Some(Value::Bool(_))) {
                    errors.push(format!("parameter '{name}' default must be a boolean"));
                }
                if ty == "trigger" && dflt != Some(&Value::Bool(false)) {
                    errors.push(format!("trigger parameter '{name}' default must be false"));
                }
                params.push((name.clone(), ty.to_string()));
            }
        }
        _ => errors.push("stateMachine.parameters must be an array".to_string()),
    }
    let mut states: Vec<String> = Vec::new();
    match def.get("states") {
        Some(Value::Array(arr)) if !arr.is_empty() => {
            for (i, s) in arr.iter().enumerate() {
                let Some(s) = s.as_object() else {
                    errors.push(format!("states[{i}] must be an object"));
                    continue;
                };
                let Some(Value::String(name)) = s
                    .get("name")
                    .filter(|n| matches!(n, Value::String(x) if !x.is_empty()))
                else {
                    errors.push(format!("states[{i}].name must be a non-empty string"));
                    continue;
                };
                if states.contains(name) {
                    errors.push(format!("duplicate state '{name}'"));
                    continue;
                }
                if !matches!(s.get("clip"), Some(Value::String(c)) if !c.is_empty()) {
                    errors.push(format!("state '{name}' clip must be a non-empty string"));
                    continue;
                }
                if let Some(v) = s.get("loop") {
                    if !v.is_boolean() {
                        errors.push(format!("state '{name}' loop must be a boolean"));
                    }
                }
                if let Some(v) = s.get("speed") {
                    if !finite_num(Some(v)) || v.as_f64().unwrap_or(0.0) <= 0.0 {
                        errors.push(format!("state '{name}' speed must be a number > 0"));
                    }
                }
                if let Some(v) = s.get("blendIn") {
                    if !finite_num(Some(v)) || v.as_f64().unwrap_or(0.0) < 0.0 {
                        errors.push(format!("state '{name}' blendIn must be a number >= 0"));
                    }
                }
                states.push(name.clone());
            }
        }
        _ => errors.push("stateMachine.states must be a non-empty array".to_string()),
    }
    if let Some(Value::String(initial)) = initial {
        if !states.is_empty() && !states.contains(initial) {
            errors.push(format!("initialState '{initial}' is not a defined state"));
        }
    }
    match def.get("transitions") {
        Some(Value::Array(arr)) => {
            for (i, t) in arr.iter().enumerate() {
                let Some(t) = t.as_object() else {
                    errors.push(format!("transitions[{i}] must be an object"));
                    continue;
                };
                let from = t.get("from");
                let from_ok =
                    matches!(from, Some(Value::String(f)) if f == "*" || states.contains(f));
                if !from_ok {
                    errors.push(format!(
                        "transitions[{i}].from '{}' is not a defined state (or '*')",
                        js_display(from)
                    ));
                }
                let to = t.get("to");
                if !matches!(to, Some(Value::String(x)) if states.contains(x)) {
                    errors.push(format!(
                        "transitions[{i}].to '{}' is not a defined state",
                        js_display(to)
                    ));
                }
                if let Some(v) = t.get("duration") {
                    if !finite_num(Some(v)) || v.as_f64().unwrap_or(0.0) < 0.0 {
                        errors.push(format!("transitions[{i}].duration must be a number >= 0"));
                    }
                }
                if let Some(v) = t.get("exitTime") {
                    let n = v.as_f64().unwrap_or(f64::NAN);
                    if !finite_num(Some(v)) || n < 0.0 || n > 1.0 {
                        errors.push(format!("transitions[{i}].exitTime must be within [0, 1]"));
                    }
                }
                if let Some(conds) = t.get("conditions") {
                    let Some(conds) = conds.as_array() else {
                        errors.push(format!("transitions[{i}].conditions must be an array"));
                        continue;
                    };
                    for (j, c) in conds.iter().enumerate() {
                        let Some(c) = c.as_object() else {
                            errors.push(format!(
                                "transitions[{i}].conditions[{j}] must be an object"
                            ));
                            continue;
                        };
                        let param = c.get("param").and_then(|v| v.as_str());
                        let Some((_, ptype)) =
                            param.and_then(|pn| params.iter().find(|(n, _)| n == pn))
                        else {
                            errors.push(format!(
                                "transitions[{i}].conditions[{j}] references unknown parameter '{}'",
                                js_display(c.get("param"))
                            ));
                            continue;
                        };
                        let param = param.unwrap();
                        let op = c.get("op").and_then(|v| v.as_str()).unwrap_or("");
                        if !matches!(op, ">" | ">=" | "<" | "<=" | "==" | "!=") {
                            errors.push(format!("transitions[{i}].conditions[{j}].op must be one of > >= < <= == !="));
                            continue;
                        }
                        let value = c.get("value");
                        if ptype == "float" && !finite_num(value) {
                            errors.push(format!(
                                "transitions[{i}].conditions[{j}] value must be a finite number for float parameter '{param}'"
                            ));
                        }
                        if ptype != "float" {
                            if !matches!(value, Some(Value::Bool(_))) {
                                errors.push(format!(
                                    "transitions[{i}].conditions[{j}] value must be a boolean for {ptype} parameter '{param}'"
                                ));
                            }
                            if op != "==" && op != "!=" {
                                errors.push(format!(
                                    "transitions[{i}].conditions[{j}] op '{op}' is invalid for {ptype} parameter '{param}' (use == or !=)"
                                ));
                            }
                        }
                    }
                }
            }
        }
        _ => errors.push("stateMachine.transitions must be an array".to_string()),
    }
    errors
}

/// validateAnimatorComponent 逐字移植（clips 缺省路径）。
pub fn validate_animator_component(data: &Map<String, Value>) -> Vec<String> {
    let mut errors = Vec::new();
    let sm = data.get("stateMachine");
    if let Some(sm) = sm {
        if !sm.is_null() {
            errors.extend(validate_state_machine(sm));
        }
    }
    let clip = data.get("clip");
    if let Some(c) = clip {
        if !(c.is_string() || c == &json!("")) && !matches!(c, Value::String(s) if s.is_empty()) {
            errors.push("Animator.clip must be a string".to_string());
        }
        if !c.is_string() && c != &json!("") {
            // 上行已覆盖非空非字符串；空串与字符串均合法。
        }
    }
    match data.get("parameters") {
        Some(p) if !p.is_object() => {
            errors.push("Animator.parameters must be an object".to_string())
        }
        Some(Value::Object(params)) => {
            for (k, v) in params {
                if !v.is_number() && !v.is_boolean() {
                    errors.push(format!(
                        "Animator.parameters.{k} must be a number or boolean"
                    ));
                }
                if v.is_number() && !finite_num(Some(v)) {
                    errors.push(format!("Animator.parameters.{k} must be finite"));
                }
            }
        }
        _ => {}
    }
    if let Some(v) = data.get("playing") {
        if !v.is_boolean() {
            errors.push("Animator.playing must be a boolean".to_string());
        }
    }
    if let Some(v) = data.get("speed") {
        if !finite_num(Some(v)) || v.as_f64().unwrap_or(0.0) < 0.0 {
            errors.push("Animator.speed must be a number >= 0".to_string());
        }
    }
    if let Some(v) = data.get("rootMotion") {
        if !v.is_boolean() {
            errors.push("Animator.rootMotion must be a boolean".to_string());
        }
    }
    let cs = data.get("currentState");
    if let Some(v) = cs {
        if !v.is_string() {
            errors.push("Animator.currentState must be a string".to_string());
        }
    }
    if let Some(Value::String(cs)) = cs {
        if !cs.is_empty() {
            if let Some(sm_obj) = sm.and_then(|s| s.as_object()) {
                let states = sm_obj.get("states").and_then(|s| s.as_array());
                let found = states
                    .map(|arr| {
                        arr.iter()
                            .any(|s| s.get("name").and_then(|n| n.as_str()) == Some(cs.as_str()))
                    })
                    .unwrap_or(false);
                if !found {
                    errors.push(format!(
                        "Animator.currentState '{cs}' is not a state of the state machine"
                    ));
                }
            }
        }
    }
    errors
}

// ---- 21 条命令的 footprint / validate / apply --------------------------------

/// 命令足迹（TS 各 def.footprint 逐字移植）。params 须为对象。
pub fn footprint(
    cmd_type: &str,
    params: &Map<String, Value>,
    state: &Value,
) -> CmdResult<Footprint> {
    let fp = match cmd_type {
        "entity.create" => {
            let id = str_param(params, "entityId")?;
            let mut write = vec![scope_existence(&id), scope_collection("scene.entities")];
            let mut read = Vec::new();
            if let Some(parent) = params.get("parentId").and_then(|v| v.as_str()) {
                write.push(scope_hierarchy(parent));
                read.push(scope_existence(parent));
            }
            if let Some(tags) = params.get("tags").and_then(|v| v.as_array()) {
                for t in tags {
                    write.push(scope_collection(&format!("tag:{}", js_string_coerce(t))));
                }
            }
            Footprint { read, write }
        }
        "entity.delete" => {
            let id = str_param(params, "entityId")?;
            let mut write = vec![
                scope_existence(&id),
                scope_collection("scene.entities"),
                scope_hierarchy(&id),
            ];
            if let Some(e) = entity_ref(state, &id) {
                if let Some(parent) = e.get("parentId").and_then(|v| v.as_str()) {
                    write.push(scope_hierarchy(parent));
                }
            }
            if let Some(ents) = entities(state) {
                for (cid, child) in ents {
                    if child.get("parentId").and_then(|v| v.as_str()) == Some(id.as_str()) {
                        let child_id = child
                            .as_object()
                            .map(|c| entity_id_of(c, cid))
                            .unwrap_or_else(|| cid.clone());
                        write.push(scope_field(&child_id, "@entity", "parentId"));
                    }
                }
            }
            Footprint {
                read: vec![scope_existence(&id)],
                write,
            }
        }
        "entity.rename" => {
            let id = str_param(params, "entityId")?;
            Footprint {
                read: vec![scope_existence(&id)],
                write: vec![scope_field(&id, "@entity", "name")],
            }
        }
        "entity.setParent" => {
            let id = str_param(params, "entityId")?;
            let mut write = vec![
                scope_field(&id, "@entity", "parentId"),
                scope_hierarchy(&id),
            ];
            if let Some(old) = entity_ref(state, &id)
                .and_then(|e| e.get("parentId"))
                .and_then(|v| v.as_str())
            {
                write.push(scope_hierarchy(old));
            }
            if let Some(new_parent) = params.get("parentId").and_then(|v| v.as_str()) {
                write.push(scope_hierarchy(new_parent));
            }
            Footprint {
                read: vec![scope_existence(&id)],
                write,
            }
        }
        "entity.setTags" => {
            let id = str_param(params, "entityId")?;
            let mut write = vec![scope_field(&id, "@entity", "tags")];
            let old_tags: Vec<String> = entity_ref(state, &id)
                .and_then(|e| e.get("tags"))
                .and_then(|t| t.as_array())
                .map(|a| a.iter().map(js_string_coerce).collect())
                .unwrap_or_default();
            let new_tags: Vec<String> = params
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().map(js_string_coerce).collect())
                .unwrap_or_default();
            let mut seen: Vec<String> = Vec::new();
            for t in old_tags.iter().chain(new_tags.iter()) {
                if !seen.contains(t) {
                    seen.push(t.clone());
                    write.push(scope_collection(&format!("tag:{t}")));
                }
            }
            Footprint {
                read: vec![scope_existence(&id)],
                write,
            }
        }
        "entity.setFlags" => {
            let id = str_param(params, "entityId")?;
            let mut write = Vec::new();
            if params
                .get("visible")
                .map(|v| v.is_boolean())
                .unwrap_or(false)
            {
                write.push(scope_field(&id, "@entity", "visible"));
            }
            if params
                .get("locked")
                .map(|v| v.is_boolean())
                .unwrap_or(false)
            {
                write.push(scope_field(&id, "@entity", "locked"));
            }
            if params.get("layer").map(|v| v.is_string()).unwrap_or(false) {
                write.push(scope_field(&id, "@entity", "layer"));
            }
            Footprint {
                read: vec![scope_existence(&id)],
                write,
            }
        }
        "component.set" => {
            let id = str_param(params, "entityId")?;
            let ct = str_param(params, "componentType")?;
            let fields: Vec<String> = params
                .get("fields")
                .and_then(|v| v.as_object())
                .map(|o| o.keys().cloned().collect())
                .unwrap_or_default();
            let write = if fields.is_empty() {
                vec![scope_component(&id, &ct)]
            } else {
                fields.iter().map(|f| scope_field(&id, &ct, f)).collect()
            };
            Footprint {
                read: vec![scope_existence(&id)],
                write,
            }
        }
        "component.remove" => {
            let id = str_param(params, "entityId")?;
            Footprint {
                read: vec![scope_existence(&id)],
                write: vec![scope_component(&id, &str_param(params, "componentType")?)],
            }
        }
        "scene.setSetting" => Footprint {
            read: vec![],
            write: vec![scope_setting(&str_param(params, "key")?)],
        },
        "scene.incrementCounter" => {
            let key = str_param(params, "key")?;
            Footprint {
                read: vec![scope_setting(&key)],
                write: vec![scope_setting(&key)],
            }
        }
        "terrain.setHeight" => {
            let rect = json!({
                "x0": num_value(num_param(params, "x0")?),
                "z0": num_value(num_param(params, "z0")?),
                "x1": num_value(num_param(params, "x1")?),
                "z1": num_value(num_param(params, "z1")?),
            });
            Footprint {
                read: vec![],
                write: vec![scope_terrain(&rect)],
            }
        }
        "animation.setState" => {
            let id = str_param(params, "entityId")?;
            Footprint {
                read: vec![scope_existence(&id)],
                write: vec![scope_field(&id, "Animator", "currentState")],
            }
        }
        "animation.setParameter" => {
            let id = str_param(params, "entityId")?;
            Footprint {
                read: vec![scope_existence(&id)],
                write: vec![scope_field(&id, "Animator", "parameters")],
            }
        }
        "animation.setPlayback" => {
            let id = str_param(params, "entityId")?;
            Footprint {
                read: vec![scope_existence(&id)],
                write: vec![scope_component(&id, "Animator")],
            }
        }
        _ if cmd_type.starts_with("racing.") => racing::racing_footprint(),
        _ => {
            return Err(AetherError::new(
                err::UNKNOWN_COMMAND,
                format!("unknown command type {cmd_type}"),
            ))
        }
    };
    Ok(fp)
}

fn animator_of<'a>(state: &'a Value, id: &str) -> Option<&'a Map<String, Value>> {
    entity_ref(state, id)?
        .get("components")?
        .get("Animator")?
        .as_object()
}

/// 命令校验（TS 各 def.validate 逐字移植；racing 深校验在 racing 模块）。
pub fn validate(cmd_type: &str, params: &Map<String, Value>, state: &Value) -> CmdResult<()> {
    match cmd_type {
        "entity.create" => {
            let id = str_param(params, "entityId")?;
            if entities(state)
                .map(|e| e.contains_key(&id))
                .unwrap_or(false)
            {
                return Err(AetherError::new(
                    err::ENTITY_EXISTS,
                    format!("entity {id} already exists"),
                ));
            }
            str_param(params, "name")?;
            if let Some(parent) = params.get("parentId").and_then(|v| v.as_str()) {
                must_entity(state, parent)?;
            }
            if let Some(comps) = params.get("components").and_then(|v| v.as_object()) {
                for type_name in comps.keys() {
                    if DEEP_NOT_PORTED.contains(&type_name.as_str())
                        && matches!(
                            type_name.as_str(),
                            "RpgActor" | "RpgBattle" | "RpgNpc" | "RpgEnemy"
                        )
                    {
                        return Err(deep_not_ported_error(type_name));
                    }
                }
            }
            Ok(())
        }
        "entity.delete" => must_unlocked(state, &str_param(params, "entityId")?),
        "entity.rename" => {
            must_unlocked(state, &str_param(params, "entityId")?)?;
            str_param(params, "name")?;
            Ok(())
        }
        "entity.setParent" => {
            let id = str_param(params, "entityId")?;
            must_unlocked(state, &id)?;
            match params.get("parentId") {
                Some(Value::Null) => Ok(()),
                Some(Value::String(parent)) => {
                    must_entity(state, parent)?;
                    let mut cur: Option<String> = Some(parent.clone());
                    while let Some(c) = cur {
                        if c == id {
                            return Err(AetherError::validation("parent cycle"));
                        }
                        cur = entity_ref(state, &c)
                            .and_then(|e| e.get("parentId"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                    }
                    Ok(())
                }
                _ => Err(AetherError::validation("parentId must be string|null")),
            }
        }
        "entity.setTags" => {
            must_entity(state, &str_param(params, "entityId")?)?;
            let ok = params
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().all(|t| t.is_string()))
                .unwrap_or(false);
            if !ok {
                return Err(AetherError::validation("tags must be string[]"));
            }
            Ok(())
        }
        "entity.setFlags" => {
            must_entity(state, &str_param(params, "entityId")?)?;
            if let Some(v) = params.get("visible") {
                if !v.is_boolean() {
                    return Err(AetherError::validation("visible must be boolean"));
                }
            }
            if let Some(v) = params.get("locked") {
                if !v.is_boolean() {
                    return Err(AetherError::validation("locked must be boolean"));
                }
            }
            if let Some(v) = params.get("layer") {
                if !matches!(v, Value::String(s) if !s.is_empty()) {
                    return Err(AetherError::validation("layer must be a non-empty string"));
                }
            }
            if params.get("visible").is_none()
                && params.get("locked").is_none()
                && params.get("layer").is_none()
            {
                return Err(AetherError::validation(
                    "setFlags requires at least one of visible/locked/layer",
                ));
            }
            Ok(())
        }
        "component.set" => {
            let id = str_param(params, "entityId")?;
            must_unlocked(state, &id)?;
            let ct = str_param(params, "componentType")?;
            let Some(fields) = params.get("fields").and_then(|v| v.as_object()) else {
                return Err(AetherError::validation("fields must be an object"));
            };
            let errors = registry_validate(&ct, fields);
            if !errors.is_empty() {
                return Err(AetherError::validation(errors.join("; ")));
            }
            // 合并后深校验（TS merged 语义）。
            let existing = entity_ref(state, &id)
                .and_then(|e| e.get("components"))
                .and_then(|c| c.get(&ct))
                .cloned()
                .unwrap_or_else(|| registry_create(&ct, &Value::Object(Map::new())));
            let mut merged = existing.as_object().cloned().unwrap_or_default();
            for (k, v) in fields {
                merged.insert(k.clone(), v.clone());
            }
            if ct == "Animator" {
                let deep = validate_animator_component(&merged);
                if !deep.is_empty() {
                    return Err(AetherError::validation(deep.join("; ")));
                }
            } else if DEEP_NOT_PORTED.contains(&ct.as_str()) {
                return Err(deep_not_ported_error(&ct));
            }
            Ok(())
        }
        "component.remove" => {
            must_unlocked(state, &str_param(params, "entityId")?)?;
            str_param(params, "componentType")?;
            Ok(())
        }
        "scene.setSetting" => {
            let key = str_param(params, "key")?;
            if key == "rpg" || key == "cards" {
                return Err(AetherError::validation(format!(
                    "{key} settings deep validation is not ported in A2 (matrix limitation)"
                )));
            }
            Ok(())
        }
        "scene.incrementCounter" => {
            let key = str_param(params, "key")?;
            if let Some(cur) = state.get("settings").and_then(|s| s.get(&key)) {
                if !cur.is_number() {
                    return Err(AetherError::validation(format!(
                        "setting {key} is not a number"
                    )));
                }
            }
            Ok(())
        }
        "terrain.setHeight" => {
            num_param(params, "height")?;
            Ok(())
        }
        "animation.setState" => {
            let id = str_param(params, "entityId")?;
            must_unlocked(state, &id)?;
            let Some(anim) = animator_of(state, &id) else {
                return Err(AetherError::validation(format!(
                    "entity {id} has no Animator component"
                )));
            };
            let target = str_param(params, "state")?;
            match anim.get("stateMachine") {
                Some(sm) if sm.is_object() => {
                    let found = sm
                        .get("states")
                        .and_then(|s| s.as_array())
                        .map(|arr| {
                            arr.iter().any(|s| {
                                s.get("name").and_then(|n| n.as_str()) == Some(target.as_str())
                            })
                        })
                        .unwrap_or(false);
                    if !found {
                        return Err(AetherError::validation(format!(
                            "state '{target}' is not defined in the entity's state machine"
                        )));
                    }
                }
                _ => {
                    if !matches!(anim.get("clip"), Some(Value::String(c)) if !c.is_empty()) {
                        return Err(AetherError::validation(
                            "entity Animator has neither a state machine nor a direct clip",
                        ));
                    }
                }
            }
            Ok(())
        }
        "animation.setParameter" => {
            let id = str_param(params, "entityId")?;
            must_unlocked(state, &id)?;
            let Some(anim) = animator_of(state, &id) else {
                return Err(AetherError::validation(format!(
                    "entity {id} has no Animator component"
                )));
            };
            let name = str_param(params, "name")?;
            let value = params.get("value");
            match value {
                Some(Value::Number(n)) => {
                    if !n.as_f64().map(|f| f.is_finite()).unwrap_or(false) {
                        return Err(AetherError::validation("param value must be finite"));
                    }
                }
                Some(Value::Bool(_)) => {}
                _ => {
                    return Err(AetherError::validation(
                        "param value must be a number or boolean",
                    ))
                }
            }
            if let Some(sm) = anim.get("stateMachine").filter(|s| s.is_object()) {
                let pdef = sm
                    .get("parameters")
                    .and_then(|p| p.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .find(|p| p.get("name").and_then(|n| n.as_str()) == Some(name.as_str()))
                    });
                let Some(pdef) = pdef else {
                    return Err(AetherError::validation(format!(
                        "parameter '{name}' is not defined in the entity's state machine"
                    )));
                };
                let ptype = pdef.get("type").and_then(|t| t.as_str()).unwrap_or("");
                if ptype == "float" && !matches!(value, Some(Value::Number(_))) {
                    return Err(AetherError::validation(format!(
                        "parameter '{name}' is float; value must be a number"
                    )));
                }
                if ptype != "float" && !matches!(value, Some(Value::Bool(_))) {
                    return Err(AetherError::validation(format!(
                        "parameter '{name}' is {ptype}; value must be a boolean"
                    )));
                }
            }
            Ok(())
        }
        "animation.setPlayback" => {
            let id = str_param(params, "entityId")?;
            must_unlocked(state, &id)?;
            let Some(anim) = animator_of(state, &id) else {
                return Err(AetherError::validation(format!(
                    "entity {id} has no Animator component"
                )));
            };
            let mut merged = anim.clone();
            for key in ["playing", "speed", "rootMotion", "clip"] {
                if let Some(v) = params.get(key) {
                    merged.insert(key.to_string(), v.clone());
                }
            }
            let errors = validate_animator_component(&merged);
            if !errors.is_empty() {
                return Err(AetherError::validation(errors.join("; ")));
            }
            Ok(())
        }
        _ if cmd_type.starts_with("racing.") => racing::validate_command(cmd_type, params, state),
        _ => Err(AetherError::new(
            err::UNKNOWN_COMMAND,
            format!("unknown command type {cmd_type}"),
        )),
    }
}

/// 命令应用（TS 各 def.apply 逐字移植；调用方保证已 validate）。
pub fn apply(cmd_type: &str, params: &Map<String, Value>, state: &mut Value) -> CmdResult<()> {
    match cmd_type {
        "entity.create" => {
            let id = str_param(params, "entityId")?;
            let name = str_param(params, "name")?;
            let parent = params
                .get("parentId")
                .and_then(|v| v.as_str())
                .map(|s| Value::String(s.to_string()));
            let mut e = Map::new();
            e.insert("id".to_string(), Value::String(id.clone()));
            e.insert("name".to_string(), Value::String(name));
            e.insert("parentId".to_string(), parent.unwrap_or(Value::Null));
            e.insert(
                "tags".to_string(),
                params
                    .get("tags")
                    .filter(|v| v.is_array())
                    .cloned()
                    .unwrap_or_else(|| json!([])),
            );
            let mut comps = Map::new();
            if let Some(obj) = params.get("components").and_then(|v| v.as_object()) {
                for (ct, data) in obj {
                    comps.insert(ct.clone(), registry_create(ct, data));
                }
            }
            if !comps.contains_key("Transform") {
                comps.insert(
                    "Transform".to_string(),
                    registry_create("Transform", &Value::Object(Map::new())),
                );
            }
            e.insert("components".to_string(), Value::Object(comps));
            entities_mut(state).insert(id, Value::Object(e));
            Ok(())
        }
        "entity.delete" => {
            let id = str_param(params, "entityId")?;
            let parent = entity_ref(state, &id)
                .and_then(|e| e.get("parentId"))
                .cloned()
                .unwrap_or(Value::Null);
            let child_ids: Vec<String> = entities(state)
                .map(|ents| {
                    ents.iter()
                        .filter(|(_, c)| {
                            c.get("parentId").and_then(|v| v.as_str()) == Some(id.as_str())
                        })
                        .map(|(k, _)| k.clone())
                        .collect()
                })
                .unwrap_or_default();
            let ents = entities_mut(state);
            for cid in child_ids {
                if let Some(child) = ents.get_mut(&cid).and_then(|c| c.as_object_mut()) {
                    child.insert("parentId".to_string(), parent.clone());
                }
            }
            ents.remove(&id);
            Ok(())
        }
        "entity.rename" => {
            let id = str_param(params, "entityId")?;
            let name = str_param(params, "name")?;
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                e.insert("name".to_string(), Value::String(name));
            }
            Ok(())
        }
        "entity.setParent" => {
            let id = str_param(params, "entityId")?;
            let parent = params.get("parentId").cloned().unwrap_or(Value::Null);
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                e.insert("parentId".to_string(), parent);
            }
            Ok(())
        }
        "entity.setTags" => {
            let id = str_param(params, "entityId")?;
            let tags = params.get("tags").cloned().unwrap_or_else(|| json!([]));
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                e.insert("tags".to_string(), tags);
            }
            Ok(())
        }
        "entity.setFlags" => {
            let id = str_param(params, "entityId")?;
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                if let Some(v) = params.get("visible").filter(|v| v.is_boolean()) {
                    e.insert("visible".to_string(), v.clone());
                }
                if let Some(v) = params.get("locked").filter(|v| v.is_boolean()) {
                    e.insert("locked".to_string(), v.clone());
                }
                if let Some(v) = params.get("layer").filter(|v| v.is_string()) {
                    e.insert("layer".to_string(), v.clone());
                }
            }
            Ok(())
        }
        "component.set" => {
            let id = str_param(params, "entityId")?;
            let ct = str_param(params, "componentType")?;
            let fields = params.get("fields").cloned().unwrap_or_else(|| json!({}));
            let existing = entity_ref(state, &id)
                .and_then(|e| e.get("components"))
                .and_then(|c| c.get(&ct))
                .cloned()
                .unwrap_or_else(|| registry_create(&ct, &Value::Object(Map::new())));
            let mut merged = existing.as_object().cloned().unwrap_or_default();
            if let Some(fobj) = fields.as_object() {
                for (k, v) in fobj {
                    merged.insert(k.clone(), v.clone());
                }
            }
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                let comps = e
                    .entry("components".to_string())
                    .or_insert_with(|| Value::Object(Map::new()))
                    .as_object_mut()
                    .expect("components must be an object");
                comps.insert(ct, Value::Object(merged));
            }
            Ok(())
        }
        "component.remove" => {
            let id = str_param(params, "entityId")?;
            let ct = str_param(params, "componentType")?;
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                if let Some(comps) = e.get_mut("components").and_then(|c| c.as_object_mut()) {
                    comps.remove(&ct);
                }
            }
            Ok(())
        }
        "scene.setSetting" => {
            let key = str_param(params, "key")?;
            match params.get("value") {
                // TS 赋 undefined 与 canonical 缺省等价：Rust 侧删键（登记差异）。
                None => {
                    settings_mut(state).remove(&key);
                }
                Some(v) => {
                    settings_mut(state).insert(key, v.clone());
                }
            }
            Ok(())
        }
        "scene.incrementCounter" => {
            let key = str_param(params, "key")?;
            let by = params
                .get("by")
                .and_then(|v| v.as_f64())
                .filter(|_| params.get("by").map(|v| v.is_number()).unwrap_or(false))
                .unwrap_or(1.0);
            let settings = settings_mut(state);
            let cur = settings.get(&key).and_then(|v| v.as_f64()).unwrap_or(0.0);
            settings.insert(key, num_value(cur + by));
            Ok(())
        }
        "terrain.setHeight" => {
            let x0 = num_param(params, "x0")?.floor() as i64;
            let z0 = num_param(params, "z0")?.floor() as i64;
            let x1 = num_param(params, "x1")?.floor() as i64;
            let z1 = num_param(params, "z1")?.floor() as i64;
            let h = num_param(params, "height")?;
            let root = state
                .as_object_mut()
                .expect("scene state must be an object");
            root.entry("terrain".to_string())
                .or_insert_with(|| json!({"heights": {}}));
            let terrain = root.get_mut("terrain").expect("terrain present");
            let has_grid = terrain.get("grid").map(|g| g.is_object()).unwrap_or(false);
            if has_grid {
                let (ax, az, bx, bz) = {
                    let grid = terrain.get("grid").unwrap();
                    let cell = grid_num(grid, "cellSize");
                    let ox = grid_num(grid, "originX");
                    let oz = grid_num(grid, "originZ");
                    (
                        (x0 as f64 - ox) / cell,
                        (z0 as f64 - oz) / cell,
                        (x1 as f64 - ox) / cell,
                        (z1 as f64 - oz) / cell,
                    )
                };
                let grid = terrain.get_mut("grid").unwrap();
                let z_lo = az.min(bz).floor() as i64;
                let z_hi = az.max(bz).ceil() as i64;
                let x_lo = ax.min(bx).floor() as i64;
                let x_hi = ax.max(bx).ceil() as i64;
                for z in z_lo..=z_hi {
                    for x in x_lo..=x_hi {
                        set_vertex(grid, x, z, h);
                    }
                }
            } else {
                let heights = terrain
                    .as_object_mut()
                    .expect("terrain must be an object")
                    .entry("heights".to_string())
                    .or_insert_with(|| Value::Object(Map::new()))
                    .as_object_mut()
                    .expect("heights must be an object");
                let mut x = x0;
                while x <= x1 {
                    let mut z = z0;
                    while z <= z1 {
                        heights.insert(format!("{x},{z}"), num_value(h));
                        z += 1;
                    }
                    x += 1;
                }
            }
            Ok(())
        }
        "animation.setState" => {
            let id = str_param(params, "entityId")?;
            let target = str_param(params, "state")?;
            let has_sm = animator_of(state, &id)
                .and_then(|a| a.get("stateMachine"))
                .map(|sm| sm.is_object())
                .unwrap_or(false);
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                if let Some(anim) = e
                    .get_mut("components")
                    .and_then(|c| c.as_object_mut())
                    .and_then(|c| c.get_mut("Animator"))
                    .and_then(|a| a.as_object_mut())
                {
                    if has_sm {
                        anim.insert("currentState".to_string(), Value::String(target));
                    } else {
                        anim.insert("clip".to_string(), Value::String(target));
                    }
                }
            }
            Ok(())
        }
        "animation.setParameter" => {
            let id = str_param(params, "entityId")?;
            let name = str_param(params, "name")?;
            let value = params.get("value").cloned().unwrap_or(Value::Null);
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                if let Some(anim) = e
                    .get_mut("components")
                    .and_then(|c| c.as_object_mut())
                    .and_then(|c| c.get_mut("Animator"))
                    .and_then(|a| a.as_object_mut())
                {
                    let params_obj = anim
                        .entry("parameters".to_string())
                        .or_insert_with(|| Value::Object(Map::new()));
                    if !params_obj.is_object() {
                        *params_obj = Value::Object(Map::new());
                    }
                    params_obj.as_object_mut().unwrap().insert(name, value);
                }
            }
            Ok(())
        }
        "animation.setPlayback" => {
            let id = str_param(params, "entityId")?;
            if let Some(e) = entities_mut(state)
                .get_mut(&id)
                .and_then(|v| v.as_object_mut())
            {
                if let Some(anim) = e
                    .get_mut("components")
                    .and_then(|c| c.as_object_mut())
                    .and_then(|c| c.get_mut("Animator"))
                    .and_then(|a| a.as_object_mut())
                {
                    for key in ["playing", "speed", "rootMotion", "clip"] {
                        if let Some(v) = params.get(key) {
                            anim.insert(key.to_string(), v.clone());
                        }
                    }
                }
            }
            Ok(())
        }
        _ if cmd_type.starts_with("racing.") => racing::apply_command(cmd_type, params, state),
        _ => Err(AetherError::new(
            err::UNKNOWN_COMMAND,
            format!("unknown command type {cmd_type}"),
        )),
    }
}

// 供 racing 模块复用的场景访问（settings.racing 读写在 racing.rs 内完成）。
pub(crate) fn scene_entities(state: &Value) -> Option<&Map<String, Value>> {
    entities(state)
}
pub(crate) fn scene_settings_mut(state: &mut Value) -> &mut Map<String, Value> {
    settings_mut(state)
}
pub(crate) fn entity_display_id(e: &Map<String, Value>, key: &str) -> String {
    entity_id_of(e, key)
}
pub(crate) fn is_int_value(v: &Value) -> bool {
    is_integer_number(v)
}
