//! SceneData 加载/深校验/迁移（formatVersion 0→1→2 纯函数链镜像）、未知字段保留、组件注册表镜像。
//!
//! G15-A A2 场景层实现。TS 真实实现对齐源：
//! - `packages/engine-core/src/scene.ts`（SceneData 结构、CURRENT_FORMAT_VERSION）
//! - `packages/engine-core/src/serialize.ts`（validateSceneData 结构校验、
//!   SCENE_MIGRATIONS 0→1 / 1→2、migrateToCurrent、deserializeScene）
//!
//! 范围（A2 口径）：本 crate 只做结构校验 + 迁移链 + 未知字段保留；
//! rpg/cards/rts/voxel/rhythm 的深校验由 authority 在命令层做（TS 在
//! 加载时深校验，Rust 侧深校验随对应命令子集移植，见各模块登记）。
//! 例外：`settings.racing` 做浅层结构守卫（结构明显损坏即拒绝），
//! 因为 racing 命令子集已在 A2 三切片内、加载损坏的竞速状态必须
//! fail-closed；其深校验（数据库/比赛状态重算）在 authority racing 模块。
//!
//! 依赖边界由 `native/tools/check-deps.py` 自动检查：仅依赖 aether-core-types。

use aether_core_types::{canonical_stringify, js_number_to_string, parse_json, Map, Number, Value};

/// 本 crate 的名称：供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-scene"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name()]
}

/// 当前场景格式版本（TS `CURRENT_FORMAT_VERSION`）。
pub const CURRENT_FORMAT_VERSION: i64 = 2;

/// TS `errors.ts` ERR 码（本 crate 用到的子集）。
pub const ERR_VALIDATION: &str = "VALIDATION_ERROR";
pub const ERR_MIGRATION_FAILED: &str = "MIGRATION_FAILED";

/// 场景校验/迁移错误：`code` 为 TS ERR 码，`message` 与 TS 逐字对齐。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SceneError {
    pub code: &'static str,
    pub message: String,
}

impl SceneError {
    fn validation(message: impl Into<String>) -> Self {
        SceneError {
            code: ERR_VALIDATION,
            message: message.into(),
        }
    }

    fn migration_failed(message: impl Into<String>) -> Self {
        SceneError {
            code: ERR_MIGRATION_FAILED,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for SceneError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for SceneError {}

fn num(v: f64) -> Value {
    Value::Number(Number::from_f64(v).expect("finite scene numbers"))
}

fn empty_object() -> Value {
    Value::Object(Map::new())
}

fn default_terrain() -> Value {
    let mut t = Map::new();
    t.insert("heights".to_string(), empty_object());
    Value::Object(t)
}

/// JS `parseInt(s, 10)`：跳过前导空白、可选符号、十进制数字前缀；
/// 无数字前缀返回 `None`（JS NaN）。结果为 f64（JS number 域）。
fn js_parse_int(s: &str) -> Option<f64> {
    let mut chars = s.chars().peekable();
    // JS WhiteSpace + LineTerminator（含 BOM U+FEFF）
    while matches!(chars.peek(), Some(c) if c.is_whitespace() || *c == '\u{feff}') {
        chars.next();
    }
    let mut sign = 1.0f64;
    match chars.peek() {
        Some('+') => {
            chars.next();
        }
        Some('-') => {
            sign = -1.0;
            chars.next();
        }
        _ => {}
    }
    let mut value = 0.0f64;
    let mut any = false;
    while let Some(c) = chars.peek() {
        match c.to_digit(10) {
            Some(d) => {
                value = value * 10.0 + d as f64;
                any = true;
                chars.next();
            }
            None => break,
        }
    }
    if any {
        Some(sign * value)
    } else {
        None
    }
}

// ===========================================================================
// 迁移链（serialize.ts SCENE_MIGRATIONS / migrateToCurrent）
// ===========================================================================

/// v0 → v1：entities 数组转 map（无 string id 的条目丢弃）；settings/terrain 缺省补齐。
fn migrate_0_to_1(data: &Map<String, Value>) -> Map<String, Value> {
    let mut out = data.clone();
    let mut map = Map::new();
    if let Some(Value::Array(arr)) = data.get("entities") {
        for e in arr {
            if let Value::Object(eo) = e {
                if let Some(Value::String(id)) = eo.get("id") {
                    map.insert(id.clone(), e.clone());
                }
            }
        }
    }
    // TS: entities 非数组时 arr=[]，结果恒为 {}（v0 对象形 entities 亦被清空，逐字镜像）
    out.insert("entities".to_string(), Value::Object(map));
    if !matches!(out.get("settings"), Some(Value::Object(_))) {
        out.insert("settings".to_string(), empty_object());
    }
    if !matches!(out.get("terrain"), Some(Value::Object(_))) {
        out.insert("terrain".to_string(), default_terrain());
    }
    out.insert("formatVersion".to_string(), num(1.0));
    out
}

/// 地形网格边长上限守卫：TS 对荒谬坐标会尝试巨额分配（RangeError/OOM）；
/// Rust 侧 fail-closed 具名拒绝（登记差异，真实场景坐标远低于此限）。
const MAX_GRID_EDGE: i64 = 1_000_000;

/// v1 → v2：sparse heights 转 tiled grid（tileSize 32），heights 清空。
fn migrate_1_to_2(data: &Map<String, Value>) -> Result<Map<String, Value>, SceneError> {
    let mut out = data.clone();
    let mut terrain: Map<String, Value> = match out.get("terrain") {
        Some(Value::Object(t)) => t.clone(),
        _ => match default_terrain() {
            Value::Object(t) => t,
            _ => unreachable!(),
        },
    };
    let sparse: Map<String, Value> = match terrain.get("heights") {
        Some(Value::Object(h)) => h.clone(),
        _ => Map::new(),
    };
    // entries: 值须为 number（TS typeof v === 'number'）
    let entries: Vec<(&String, f64)> = sparse
        .iter()
        .filter_map(|(k, v)| v.as_f64().map(|f| (k, f)))
        .collect();
    let has_grid = matches!(terrain.get("grid"), Some(Value::Object(_)));
    if !entries.is_empty() && !has_grid {
        // 坐标解析：k.split(',') 后 parseInt（TS 同）；无效坐标跳过
        let mut coords: Vec<(i64, i64, f64)> = Vec::new();
        for (k, v) in &entries {
            let mut parts = k.split(',');
            let xs = parts.next().unwrap_or("");
            let zs = parts.next().unwrap_or("");
            let (Some(xf), Some(zf)) = (js_parse_int(xs), js_parse_int(zs)) else {
                continue;
            };
            // parseInt 结果为整数 f64；超 i64 安全域的坐标按荒谬输入拒绝
            if !xf.is_finite() || !zf.is_finite() || xf.abs() > 9.0e15 || zf.abs() > 9.0e15 {
                return Err(SceneError::migration_failed(
                    "terrain height coordinate out of range",
                ));
            }
            coords.push((xf as i64, zf as i64, *v));
        }
        if !coords.is_empty() {
            let min_x = coords.iter().map(|c| c.0).min().expect("non-empty");
            let max_x = coords.iter().map(|c| c.0).max().expect("non-empty");
            let min_z = coords.iter().map(|c| c.1).min().expect("non-empty");
            let max_z = coords.iter().map(|c| c.1).max().expect("non-empty");
            let width = max_x - min_x + 1;
            let depth = max_z - min_z + 1;
            if width > MAX_GRID_EDGE || depth > MAX_GRID_EDGE {
                return Err(SceneError::migration_failed(
                    "terrain grid dimensions out of range",
                ));
            }
            let tile_size: i64 = 32;
            let mut tiles = Map::new();
            let mut tz = 0;
            while tz * tile_size < depth {
                let mut tx = 0;
                while tx * tile_size < width {
                    let w = tile_size.min(width - tx * tile_size);
                    let d = tile_size.min(depth - tz * tile_size);
                    tiles.insert(
                        format!("{tx},{tz}"),
                        Value::Array(vec![num(0.0); (w * d) as usize]),
                    );
                    tx += 1;
                }
                tz += 1;
            }
            for (cx, cz, v) in &coords {
                let x = cx - min_x;
                let z = cz - min_z;
                let tx = x / tile_size;
                let tz = z / tile_size;
                let w = tile_size.min(width - tx * tile_size);
                let idx = ((z - tz * tile_size) * w + (x - tx * tile_size)) as usize;
                if let Some(Value::Array(tile)) = tiles.get_mut(&format!("{tx},{tz}")) {
                    tile[idx] = num(*v);
                }
            }
            let mut grid = Map::new();
            grid.insert("width".to_string(), num(width as f64));
            grid.insert("depth".to_string(), num(depth as f64));
            grid.insert("cellSize".to_string(), num(1.0));
            grid.insert("originX".to_string(), num(min_x as f64));
            grid.insert("originZ".to_string(), num(min_z as f64));
            grid.insert("tileSize".to_string(), num(tile_size as f64));
            grid.insert("tiles".to_string(), Value::Object(tiles));
            terrain.insert("grid".to_string(), Value::Object(grid));
            terrain.insert("heights".to_string(), empty_object());
        }
    }
    out.insert("terrain".to_string(), Value::Object(terrain));
    out.insert("formatVersion".to_string(), num(2.0));
    Ok(out)
}

/// 把场景迁移到当前版本（TS `migrateToCurrent`）：逐级纯函数链；
/// 无对应迁移步（如 formatVersion 1.5 / -1）具名拒绝 MIGRATION_FAILED。
/// formatVersion ≥ 当前版本时原样返回（> 当前版本的拒绝在校验层，TS 同）。
pub fn migrate_to_current(data: &Value) -> Result<Value, SceneError> {
    let Some(obj) = data.as_object() else {
        return Err(SceneError::validation("scene must be an object"));
    };
    let mut current = obj.clone();
    // TS: version = typeof formatVersion === 'number' ? formatVersion : 0
    let mut version = current
        .get("formatVersion")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    while version < CURRENT_FORMAT_VERSION as f64 {
        if version == 0.0 {
            current = migrate_0_to_1(&current);
        } else if version == 1.0 {
            current = migrate_1_to_2(&current)?;
        } else {
            return Err(SceneError::migration_failed(format!(
                "no migration from formatVersion {}",
                js_number_to_string(version)
            )));
        }
        version = current
            .get("formatVersion")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
    }
    Ok(Value::Object(current))
}

// ===========================================================================
// 结构校验（serialize.ts validateSceneData 结构部分）
// ===========================================================================

/// JS 真值（truthiness）：null/false/0/-0/NaN/"" 为假，其余为真。
fn js_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// racing 浅层结构守卫（A2 口径）：结构明显损坏即拒绝；深校验
/// （数据库/比赛状态逐项重算）由 authority racing 模块在命令层做。
/// 守卫项逐字取自 TS `validateRacingWorld` 的一阶检查与
/// `validateSceneData` 的 racing 段消息格式。
fn validate_racing_shallow(
    settings: &Map<String, Value>,
    entities: &Map<String, Value>,
) -> Result<(), SceneError> {
    let racing = settings.get("racing");
    let has_racing_entry = entities.values().any(|e| {
        e.get("components")
            .and_then(|c| c.get("RacingEntry"))
            .map(js_truthy)
            .unwrap_or(false)
    });
    if racing.is_none() && !has_racing_entry {
        return Ok(());
    }
    let mut errors: Vec<String> = Vec::new();
    if let Some(world) = racing {
        if !world.is_null() {
            match world.as_object() {
                None => errors.push("racing world must be an object".to_string()),
                Some(w) => {
                    if !matches!(w.get("enabled"), Some(Value::Bool(_))) {
                        errors.push("enabled must be boolean".to_string());
                    }
                    if let Some(db) = w.get("database") {
                        if js_truthy(db) && !db.is_object() {
                            errors.push("racing database must be an object".to_string());
                        }
                    }
                    if let Some(race) = w.get("race") {
                        if js_truthy(race) {
                            if !race.is_object() {
                                errors.push("race state must be an object".to_string());
                            } else if !w.get("database").map(js_truthy).unwrap_or(false) {
                                errors.push("race present without database".to_string());
                            }
                        }
                    }
                    let race_seq_ok = w
                        .get("raceSeq")
                        .and_then(|v| v.as_f64())
                        .map(|f| f.fract() == 0.0 && f >= 0.0)
                        .unwrap_or(false);
                    if !race_seq_ok {
                        errors.push("raceSeq invalid".to_string());
                    }
                }
            }
        }
    }
    for (id, e) in entities {
        if let Some(entry) = e.get("components").and_then(|c| c.get("RacingEntry")) {
            if js_truthy(entry) && !entry.is_object() {
                errors.push(format!("entity {id}: RacingEntry must be an object"));
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SceneError::validation(format!(
            "invalid racing state: {}",
            errors[..errors.len().min(6)].join("; ")
        )))
    }
}

/// 结构校验 + 迁移（TS `validateSceneData` 结构部分）：返回迁移后场景，
/// 未知字段全部保留。错误码：结构问题 VALIDATION_ERROR、
/// 版本过新/无迁移步 MIGRATION_FAILED。
pub fn validate_scene_typed(raw: &Value) -> Result<Value, SceneError> {
    let Some(obj) = raw.as_object() else {
        return Err(SceneError::validation("scene must be an object"));
    };
    let Some(version) = obj.get("formatVersion").and_then(|v| v.as_f64()) else {
        return Err(SceneError::validation("scene.formatVersion missing"));
    };
    if version > CURRENT_FORMAT_VERSION as f64 {
        return Err(SceneError::migration_failed(format!(
            "scene formatVersion {} is newer than supported {}",
            js_number_to_string(version),
            CURRENT_FORMAT_VERSION
        )));
    }
    let migrated = migrate_to_current(raw)?;
    let mut scene = migrated
        .as_object()
        .expect("migration preserves object root")
        .clone();
    if !matches!(scene.get("sceneId"), Some(Value::String(_))) {
        return Err(SceneError::validation("scene.sceneId missing"));
    }
    if !matches!(scene.get("name"), Some(Value::String(_))) {
        return Err(SceneError::validation("scene.name missing"));
    }
    if !matches!(scene.get("settings"), Some(Value::Object(_))) {
        scene.insert("settings".to_string(), empty_object());
    }
    if !matches!(scene.get("entities"), Some(Value::Object(_))) {
        return Err(SceneError::validation("scene.entities missing"));
    }
    if !matches!(scene.get("terrain"), Some(Value::Object(_))) {
        scene.insert("terrain".to_string(), default_terrain());
    }
    // 实体校验（TS 同序：Object.entries 迭代；preserve_order 下为插入序）
    let entity_ids: Vec<String> = scene["entities"]
        .as_object()
        .expect("entities checked object")
        .keys()
        .cloned()
        .collect();
    for id in &entity_ids {
        let entities = scene["entities"].as_object_mut().expect("object");
        let e = entities.get_mut(id).expect("id from keys");
        let Some(eo) = e.as_object_mut() else {
            return Err(SceneError::validation(format!(
                "entity {id} must be an object"
            )));
        };
        if eo.get("id").and_then(|v| v.as_str()) != Some(id.as_str()) {
            return Err(SceneError::validation(format!(
                "entity key {id} does not match entity.id"
            )));
        }
        if !matches!(eo.get("name"), Some(Value::String(_))) {
            return Err(SceneError::validation(format!("entity {id}.name missing")));
        }
        let parent_ok = matches!(
            eo.get("parentId"),
            Some(Value::Null) | Some(Value::String(_))
        );
        if !parent_ok {
            return Err(SceneError::validation(format!(
                "entity {id}.parentId invalid"
            )));
        }
        if !matches!(eo.get("tags"), Some(Value::Array(_))) {
            eo.insert("tags".to_string(), Value::Array(Vec::new()));
        }
        if !matches!(eo.get("components"), Some(Value::Object(_))) {
            eo.insert("components".to_string(), empty_object());
        }
    }
    let settings = scene["settings"]
        .as_object()
        .expect("settings object")
        .clone();
    let entities = scene["entities"]
        .as_object()
        .expect("entities object")
        .clone();
    validate_racing_shallow(&settings, &entities)?;
    Ok(Value::Object(scene))
}

/// 结构校验 + 迁移（字符串错误形：`"<CODE>: <message>"`，
/// CODE 为 VALIDATION_ERROR / MIGRATION_FAILED）。
pub fn validate_scene(raw: &Value) -> Result<Value, String> {
    validate_scene_typed(raw).map_err(|e| e.to_string())
}

/// JSON 文本 → 校验后场景（TS `deserializeScene`）：不可解析文本
/// 具名拒绝 VALIDATION_ERROR "scene JSON is not parseable"。
pub fn deserialize_scene(json: &str) -> Result<Value, String> {
    let raw = parse_json(json)
        .map_err(|_| SceneError::validation("scene JSON is not parseable").to_string())?;
    validate_scene(&raw)
}

/// 场景序列化（TS `serializeScene`）：canonical 形。
pub fn serialize_scene(scene: &Value) -> String {
    canonical_stringify(scene)
}

/// 空场景（TS `emptyScene`）。
pub fn empty_scene(scene_id: &str, name: &str) -> Value {
    let mut m = Map::new();
    m.insert(
        "formatVersion".to_string(),
        num(CURRENT_FORMAT_VERSION as f64),
    );
    m.insert("sceneId".to_string(), Value::String(scene_id.to_string()));
    m.insert("name".to_string(), Value::String(name.to_string()));
    m.insert("settings".to_string(), empty_object());
    m.insert("entities".to_string(), empty_object());
    m.insert("terrain".to_string(), default_terrain());
    Value::Object(m)
}

/// 空实体（TS `emptyEntity`）。
pub fn empty_entity(id: &str, name: &str, parent_id: Option<&str>) -> Value {
    let mut m = Map::new();
    m.insert("id".to_string(), Value::String(id.to_string()));
    m.insert("name".to_string(), Value::String(name.to_string()));
    m.insert(
        "parentId".to_string(),
        parent_id
            .map(|p| Value::String(p.to_string()))
            .unwrap_or(Value::Null),
    );
    m.insert("tags".to_string(), Value::Array(Vec::new()));
    m.insert("components".to_string(), empty_object());
    Value::Object(m)
}

// ===========================================================================
// 测试（NAT-L1-14 场景迁移链 / 结构校验拒绝样本 / racing 浅守卫）
// 金标来源：native/golden/a2-parity/vectors.json migrationVectors +
// TS 真实实现实测输出。
// ===========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use aether_core_types::{canonical_stringify, state_hash};

    fn v(json: &str) -> Value {
        parse_json(json).expect("test JSON parses")
    }

    fn err_code(json: &str) -> &'static str {
        validate_scene_typed(&v(json))
            .expect_err("must reject")
            .code
    }

    // ---- NAT-L1-14: 迁移链金标 ----

    #[test]
    fn nat_l1_14_migration_v0_array_entities() {
        let input = v(
            r#"{"entities":[{"components":{"Transform":{"position":{"x":1,"y":2,"z":3},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}},"id":"e1","name":"E1","parentId":null,"tags":[]}],"formatVersion":0,"name":"Mig V0","sceneId":"mig-v0"}"#,
        );
        let out = validate_scene_typed(&input).expect("v0 migrates");
        assert_eq!(
            canonical_stringify(&out),
            r#"{"entities":{"e1":{"components":{"Transform":{"position":{"x":1,"y":2,"z":3},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}},"id":"e1","name":"E1","parentId":null,"tags":[]}},"formatVersion":2,"name":"Mig V0","sceneId":"mig-v0","settings":{},"terrain":{"heights":{}}}"#
        );
        assert_eq!(
            state_hash(&out),
            "2b450c554abee3edfa2bb39600f109fa2081e684c03529eb1b9c6388afb6dc0d"
        );
    }

    #[test]
    fn nat_l1_14_migration_v1_sparse_terrain() {
        let input = v(
            r#"{"entities":{"e1":{"components":{"Transform":{"position":{"x":1,"y":2,"z":3},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}},"id":"e1","name":"E1","parentId":null,"tags":["t"]}},"formatVersion":1,"name":"Mig V1","sceneId":"mig-v1","settings":{"k":1},"terrain":{"heights":{"0,0":5,"0,1":7,"1,0":6,"2,2":9}}}"#,
        );
        let out = validate_scene_typed(&input).expect("v1 migrates");
        assert_eq!(
            canonical_stringify(&out),
            r#"{"entities":{"e1":{"components":{"Transform":{"position":{"x":1,"y":2,"z":3},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}},"id":"e1","name":"E1","parentId":null,"tags":["t"]}},"formatVersion":2,"name":"Mig V1","sceneId":"mig-v1","settings":{"k":1},"terrain":{"grid":{"cellSize":1,"depth":3,"originX":0,"originZ":0,"tileSize":32,"tiles":{"0,0":[5,6,0,7,0,0,0,0,9]},"width":3},"heights":{}}}"#
        );
        assert_eq!(
            state_hash(&out),
            "0c4cdd60e582079df4bd5165ef58b5b32900161b2b87aee03dc4bdb1340d8333"
        );
    }

    #[test]
    fn nat_l1_14_migration_v2_unknown_keys_preserved() {
        let input = v(
            r#"{"customUnknown":{"nested":[1,2]},"entities":{"e1":{"components":{},"extraKey":"keep-me","id":"e1","name":"E1","parentId":null,"tags":[]}},"formatVersion":2,"name":"Mig V2","sceneId":"mig-v2","settings":{},"terrain":{"heights":{}}}"#,
        );
        let out = validate_scene_typed(&input).expect("v2 passes");
        assert_eq!(
            canonical_stringify(&out),
            r#"{"customUnknown":{"nested":[1,2]},"entities":{"e1":{"components":{},"extraKey":"keep-me","id":"e1","name":"E1","parentId":null,"tags":[]}},"formatVersion":2,"name":"Mig V2","sceneId":"mig-v2","settings":{},"terrain":{"heights":{}}}"#
        );
        assert_eq!(
            state_hash(&out),
            "3565662ec9aae7889ed676c4a4175fbdb6886be4c5f1297d96ee9bab4335ce2a"
        );
    }

    #[test]
    fn nat_l1_14_migration_future_version_rejected() {
        assert_eq!(
            err_code(
                r#"{"entities":{},"formatVersion":99,"name":"Future","sceneId":"mig-future"}"#
            ),
            ERR_MIGRATION_FAILED
        );
        // 3 亦拒绝（>2）
        assert_eq!(
            err_code(r#"{"entities":{},"formatVersion":3,"name":"F","sceneId":"f"}"#),
            ERR_MIGRATION_FAILED
        );
    }

    #[test]
    fn nat_l1_14_migration_ts_golden_samples() {
        // TS 真实实现实测：v0 无 id 条目丢弃、未知顶层字段保留
        let v0 = v(
            r#"{"formatVersion":0,"sceneId":"old","name":"Old","entities":[{"id":"a","name":"A","parentId":null,"tags":[],"components":{}},{"name":"noid"},{"id":"b","name":"B","parentId":"a"}],"extra":1}"#,
        );
        let out = validate_scene_typed(&v0).expect("v0 migrates");
        assert_eq!(
            canonical_stringify(&out),
            r#"{"entities":{"a":{"components":{},"id":"a","name":"A","parentId":null,"tags":[]},"b":{"components":{},"id":"b","name":"B","parentId":"a","tags":[]}},"extra":1,"formatVersion":2,"name":"Old","sceneId":"old","settings":{},"terrain":{"heights":{}}}"#
        );
        // TS 实测：v1 负坐标/坏键/跨 tile
        let v1 = v(
            r#"{"formatVersion":1,"sceneId":"v1","name":"V1","settings":{},"entities":{},"terrain":{"heights":{"0,0":1.5,"2,1":3,"-1,0":2,"bad":9,"40,0":7}}}"#,
        );
        let out = validate_scene_typed(&v1).expect("v1 migrates");
        let grid = &out["terrain"]["grid"];
        assert_eq!(grid["width"], v("42"));
        assert_eq!(grid["depth"], v("2"));
        assert_eq!(grid["originX"], v("-1"));
        assert_eq!(grid["originZ"], v("0"));
        assert_eq!(grid["tileSize"], v("32"));
        assert_eq!(grid["cellSize"], v("1"));
        let t00 = grid["tiles"]["0,0"].as_array().expect("tile 0,0");
        assert_eq!(t00.len(), 64);
        assert_eq!(t00[0], v("2")); // (-1,0)
        assert_eq!(t00[1], v("1.5")); // (0,0)
        assert_eq!(t00[35], v("3")); // (2,1): z=1*32 + x=3
        let t10 = grid["tiles"]["1,0"].as_array().expect("tile 1,0");
        assert_eq!(t10.len(), 20);
        assert_eq!(t10[9], v("7")); // (40,0): local x=9
        assert_eq!(out["terrain"]["heights"], v("{}"));
        assert_eq!(out["formatVersion"], v("2"));
    }

    #[test]
    fn nat_l1_14_migration_edge_cases() {
        // v1 已有 grid：不重建，heights 原样保留（TS 同）
        let with_grid = v(
            r#"{"formatVersion":1,"sceneId":"s","name":"S","settings":{},"entities":{},"terrain":{"heights":{"0,0":5},"grid":{"width":1,"depth":1,"cellSize":1,"originX":0,"originZ":0,"tileSize":32,"tiles":{"0,0":[9]}}}}"#,
        );
        let out = validate_scene_typed(&with_grid).expect("grid kept");
        assert_eq!(out["terrain"]["heights"], v(r#"{"0,0":5}"#));
        assert_eq!(out["terrain"]["grid"]["tiles"]["0,0"][0], v("9"));
        // v1 heights 全坏键：无有效坐标 → 不建 grid，heights 保留
        let bad_keys = v(
            r#"{"formatVersion":1,"sceneId":"s","name":"S","settings":{},"entities":{},"terrain":{"heights":{"bad":9,"x,y":1}}}"#,
        );
        let out = validate_scene_typed(&bad_keys).expect("bad keys tolerated");
        assert!(out["terrain"].get("grid").is_none());
        assert_eq!(out["formatVersion"], v("2"));
        // v1 heights 非数字值被过滤（TS typeof number 过滤）
        let mixed = v(
            r#"{"formatVersion":1,"sceneId":"s","name":"S","settings":{},"entities":{},"terrain":{"heights":{"0,0":"5","1,0":3}}}"#,
        );
        let out = validate_scene_typed(&mixed).expect("mixed heights");
        assert_eq!(out["terrain"]["grid"]["width"], v("1"));
        assert_eq!(out["terrain"]["grid"]["tiles"]["0,0"][0], v("3"));
        // parseInt 截断语义："1.9,0" → x=1；" 2,0" → x=2
        let trunc = v(
            r#"{"formatVersion":1,"sceneId":"s","name":"S","settings":{},"entities":{},"terrain":{"heights":{"1.9,0":7," 2,0":8}}}"#,
        );
        let out = validate_scene_typed(&trunc).expect("parseInt semantics");
        assert_eq!(out["terrain"]["grid"]["originX"], v("1"));
        assert_eq!(out["terrain"]["grid"]["tiles"]["0,0"][0], v("7"));
        assert_eq!(out["terrain"]["grid"]["tiles"]["0,0"][1], v("8"));
    }

    // ---- 结构校验拒绝样本 ----

    #[test]
    fn nat_l1_14_validate_rejects() {
        // 非对象根
        assert_eq!(err_code("[1,2]"), ERR_VALIDATION);
        assert_eq!(err_code("42"), ERR_VALIDATION);
        // formatVersion 缺失/非数字
        assert_eq!(
            err_code(r#"{"sceneId":"s","name":"S","entities":{}}"#),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(r#"{"formatVersion":"2","sceneId":"s","name":"S","entities":{}}"#),
            ERR_VALIDATION
        );
        // 无迁移步：1.5 / -1
        assert_eq!(
            err_code(r#"{"formatVersion":1.5,"sceneId":"s","name":"S","entities":{}}"#),
            ERR_MIGRATION_FAILED
        );
        assert_eq!(
            err_code(r#"{"formatVersion":-1,"sceneId":"s","name":"S","entities":{}}"#),
            ERR_MIGRATION_FAILED
        );
        // sceneId / name
        assert_eq!(
            err_code(r#"{"formatVersion":2,"name":"S","entities":{}}"#),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(r#"{"formatVersion":2,"sceneId":7,"name":"S","entities":{}}"#),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(r#"{"formatVersion":2,"sceneId":"s","entities":{}}"#),
            ERR_VALIDATION
        );
        // entities 缺失/非对象
        assert_eq!(
            err_code(r#"{"formatVersion":2,"sceneId":"s","name":"S"}"#),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(r#"{"formatVersion":2,"sceneId":"s","name":"S","entities":[]}"#),
            ERR_VALIDATION
        );
        // 实体 id 不匹配（金标 migration.entity-id-mismatch）
        assert_eq!(
            err_code(
                r#"{"entities":{"e1":{"components":{},"id":"e2","name":"E2","parentId":null,"tags":[]}},"formatVersion":2,"name":"Bad","sceneId":"mig-bad","settings":{},"terrain":{"heights":{}}}"#
            ),
            ERR_VALIDATION
        );
        // 实体非对象 / name 缺失 / parentId 非法
        assert_eq!(
            err_code(r#"{"formatVersion":2,"sceneId":"s","name":"S","entities":{"e1":5}}"#),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(
                r#"{"formatVersion":2,"sceneId":"s","name":"S","entities":{"e1":{"id":"e1","parentId":null}}}"#
            ),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(
                r#"{"formatVersion":2,"sceneId":"s","name":"S","entities":{"e1":{"id":"e1","name":"E","parentId":3}}}"#
            ),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(
                r#"{"formatVersion":2,"sceneId":"s","name":"S","entities":{"e1":{"id":"e1","name":"E"}}}"#
            ),
            ERR_VALIDATION
        );
    }

    #[test]
    fn nat_l1_14_validate_defaults_and_preservation() {
        // settings 非对象 → {}；terrain 缺失 → {heights:{}}；tags/components 补缺省
        let input = v(
            r#"{"formatVersion":2,"sceneId":"s","name":"S","settings":42,"entities":{"e1":{"id":"e1","name":"E","parentId":null,"tags":"nope","components":[1],"custom":true}},"futureField":{"x":1}}"#,
        );
        let out = validate_scene_typed(&input).expect("defaults applied");
        assert_eq!(out["settings"], v("{}"));
        assert_eq!(out["terrain"], v(r#"{"heights":{}}"#));
        assert_eq!(out["entities"]["e1"]["tags"], v("[]"));
        assert_eq!(out["entities"]["e1"]["components"], v("{}"));
        assert_eq!(out["entities"]["e1"]["custom"], v("true"));
        assert_eq!(out["futureField"], v(r#"{"x":1}"#));
        // validate_scene 字符串错误形带码前缀
        let err = validate_scene(&v(r#"{"formatVersion":99}"#)).expect_err("rejects");
        assert!(err.starts_with("MIGRATION_FAILED: "), "err: {err}");
    }

    #[test]
    fn nat_l1_14_deserialize_and_serialize() {
        let scene = deserialize_scene(
            r#"{"formatVersion":2,"sceneId":"s","name":"S","settings":{},"entities":{},"terrain":{"heights":{}}}"#,
        )
        .expect("deserializes");
        assert_eq!(serialize_scene(&scene), canonical_stringify(&scene));
        let err = deserialize_scene("{not json").expect_err("rejects");
        assert!(
            err.starts_with("VALIDATION_ERROR: scene JSON is not parseable"),
            "{err}"
        );
        // empty_scene/empty_entity 与 TS 形状一致且可过校验
        let empty = empty_scene("s0", "Empty");
        assert!(validate_scene_typed(&empty).is_ok());
        let mut with_entity = empty.clone();
        with_entity["entities"]["e1"] = empty_entity("e1", "E", None);
        assert!(validate_scene_typed(&with_entity).is_ok());
    }

    // ---- racing 浅层守卫 ----

    #[test]
    fn racing_shallow_guard_rejects_broken() {
        let base = |racing: &str| {
            format!(
                r#"{{"formatVersion":2,"sceneId":"s","name":"S","settings":{{"racing":{racing}}},"entities":{{}},"terrain":{{"heights":{{}}}}}}"#
            )
        };
        // racing 非对象
        assert_eq!(err_code(&base("5")), ERR_VALIDATION);
        assert_eq!(err_code(&base(r#""x""#)), ERR_VALIDATION);
        // race 非对象（明显损坏）
        assert_eq!(
            err_code(&base(
                r#"{"enabled":true,"database":{},"race":5,"raceSeq":0}"#
            )),
            ERR_VALIDATION
        );
        // race 存在但无 database
        assert_eq!(
            err_code(&base(
                r#"{"enabled":true,"database":null,"race":{},"raceSeq":0}"#
            )),
            ERR_VALIDATION
        );
        // enabled 非布尔 / raceSeq 非法
        assert_eq!(
            err_code(&base(
                r#"{"enabled":"yes","database":null,"race":null,"raceSeq":0}"#
            )),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(&base(
                r#"{"enabled":true,"database":null,"race":null,"raceSeq":-1}"#
            )),
            ERR_VALIDATION
        );
        assert_eq!(
            err_code(&base(r#"{"enabled":true,"database":null,"race":null}"#)),
            ERR_VALIDATION
        );
        // RacingEntry 非对象（真值）
        assert_eq!(
            err_code(
                r#"{"formatVersion":2,"sceneId":"s","name":"S","settings":{},"entities":{"e1":{"id":"e1","name":"E","parentId":null,"tags":[],"components":{"RacingEntry":7}}},"terrain":{"heights":{}}}"#
            ),
            ERR_VALIDATION
        );
    }

    #[test]
    fn racing_shallow_guard_accepts_sound() {
        // racing null（TS: world 为 null 时不跑世界校验）
        let s = v(
            r#"{"formatVersion":2,"sceneId":"s","name":"S","settings":{"racing":null},"entities":{},"terrain":{"heights":{}}}"#,
        );
        assert!(validate_scene_typed(&s).is_ok());
        // 结构完好的 racing 世界（深校验归 authority，浅层放行）
        let s = v(
            r#"{"formatVersion":2,"sceneId":"s","name":"S","settings":{"racing":{"enabled":true,"database":null,"race":null,"raceSeq":0}},"entities":{},"terrain":{"heights":{}}}"#,
        );
        assert!(validate_scene_typed(&s).is_ok());
        // RacingEntry 为对象（深校验归 authority）
        let s = v(
            r#"{"formatVersion":2,"sceneId":"s","name":"S","settings":{},"entities":{"e1":{"id":"e1","name":"E","parentId":null,"tags":[],"components":{"RacingEntry":{"vehicleId":"v1"}}}},"terrain":{"heights":{}}}"#,
        );
        assert!(validate_scene_typed(&s).is_ok());
        // RacingEntry 为 null（TS 假值跳过）
        let s = v(
            r#"{"formatVersion":2,"sceneId":"s","name":"S","settings":{},"entities":{"e1":{"id":"e1","name":"E","parentId":null,"tags":[],"components":{"RacingEntry":null}}},"terrain":{"heights":{}}}"#,
        );
        assert!(validate_scene_typed(&s).is_ok());
    }
}
