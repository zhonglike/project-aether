//! M0 命令语义执行器（Rust 侧，G15-A A2 权威执行器层）：足迹/校验/应用/重基、
//! 幂等账本、权限 epoch、WAL 读写与哈希链校验。与 TS
//! `packages/engine-core/src/executor.ts` + `commands.ts`（21 条子集）+
//! `racing.ts` + `wal.ts` + `footprints.ts` 语义对齐。
//! 不得依赖 render/audio/player/script 内部实现（依赖边界由
//! `native/tools/check-deps.py` 自动检查）。
//!
//! 依赖 `aether-core-types` 契约（并行实现，名称以任务契约为准）：
//! `canonical_stringify(&Value) -> String`、`sha256_hex(&[u8]) -> String`、
//! `crc32(&[u8]) -> u32`、`state_hash(&Value) -> String`、
//! `diff_states(&Value, &Value) -> Vec<DeltaOp>`、
//! `apply_delta(&Value, &[DeltaOp]) -> Value`、
//! `invert_delta(&Value, &[DeltaOp]) -> Vec<DeltaOp>`、
//! `DeltaOp { op: String, path: Vec<String>, value: Option<Value> }`。

pub mod checkpoint;
pub mod commands;
pub mod executor;
pub mod lease;
pub mod racing;
pub mod wal;

pub use executor::{
    command_fingerprint, format_uuid_v4, os_random_uuid, replay_records, transaction_fingerprint,
    Executor, MemoryWalWriter, PermissionState, UuidGenerator, WalAppendError, WalWriter,
};
pub use wal::{
    compute_record_hash, encode_frame, excise_frames, scan_wal, truncate_tail, FileWalWriter,
    ScanAnchor, ScanResult, GENESIS_HASH,
};

use serde_json::{Map, Value};

/// 本 crate 名（workspace 冒烟与依赖图核对）。
pub fn crate_name() -> &'static str {
    "aether-authority"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![
        aether_core_types::crate_name(),
        aether_scene::crate_name(),
        aether_ecs::crate_name(),
    ]
}

/// A1 契约占位保留：A2 的真实写入入口是 [`Executor::submit`] /
/// [`Executor::submit_transaction`]（命令信封是唯一权威写入形状）。
/// 本函数仅为 A1 骨架测试兼容保留，恒具名拒绝，禁止静默成功。
pub fn submit_command_placeholder(_envelope_json: &str) -> Result<(), &'static str> {
    Err("NAT_NOT_IMPLEMENTED_A1")
}

/// TS `errors.ts` 的 ERR 码（A2 子集用到的全量登记）。
pub mod err {
    pub const VALIDATION: &str = "VALIDATION_ERROR";
    pub const INVALID_REVISION: &str = "INVALID_REVISION";
    pub const CONFLICT: &str = "CONFLICT";
    pub const STALE_READ: &str = "STALE_READ";
    pub const PRECONDITION_FAILED: &str = "PRECONDITION_FAILED";
    pub const PERMISSION_DENIED: &str = "PERMISSION_DENIED";
    pub const PERMISSION_REVOKED: &str = "PERMISSION_REVOKED";
    pub const FOOTPRINT_INCOMPLETE: &str = "FOOTPRINT_INCOMPLETE";
    pub const FOOTPRINT_MALFORMED: &str = "FOOTPRINT_MALFORMED";
    pub const IDEMPOTENCY_KEY_REUSE: &str = "IDEMPOTENCY_KEY_REUSE";
    pub const PERSISTENCE_FAULT: &str = "PERSISTENCE_FAULT";
    pub const WAL_EXTERNAL_CHANGE: &str = "WAL_EXTERNAL_CHANGE";
    pub const AUTHORITY_RECOVERY_REQUIRED: &str = "AUTHORITY_RECOVERY_REQUIRED";
    pub const WRITE_BLOCKED: &str = "WRITE_BLOCKED";
    pub const RESYNC_REQUIRED: &str = "RESYNC_REQUIRED";
    pub const UNKNOWN_COMMAND: &str = "UNKNOWN_COMMAND";
    pub const UNKNOWN_ENTITY: &str = "UNKNOWN_ENTITY";
    pub const ENTITY_EXISTS: &str = "ENTITY_EXISTS";
    pub const CORRUPTION: &str = "CORRUPTION_DETECTED";
    pub const LOCK_HELD: &str = "AUTHORITY_LOCK_HELD";
    pub const LOCK_LOST: &str = "AUTHORITY_LOCK_LOST";
    // 协议常量全量登记（漂移防护 R-11）：以下码在 A2 子集路径不产生
    // （undo/redo 非 M0 命令、资产校验由宿主注入、IPC 码在 aether-ipc），
    // 但必须作为协议表面存在，禁止 TS/Rust 码表漂移。
    pub const UNDO_CONFLICT: &str = "UNDO_CONFLICT";
    pub const REDO_INVALIDATED: &str = "REDO_INVALIDATED";
    pub const ASSET_NOT_PUBLISHED: &str = "ASSET_NOT_PUBLISHED";
    pub const ASSET_HASH_MISMATCH: &str = "ASSET_HASH_MISMATCH";
    pub const ASSET_MISSING: &str = "ASSET_MISSING";
}

/// 结构化具名错误（TS `AetherError` 等价：code + message）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AetherError {
    pub code: String,
    pub message: String,
}

impl AetherError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
    pub fn validation(message: impl Into<String>) -> Self {
        Self::new(err::VALIDATION, message)
    }
}

impl std::fmt::Display for AetherError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for AetherError {}

pub type CmdResult<T> = Result<T, AetherError>;

// ---- JS 语义小工具（消息格式/数值格式化与 TS 对齐） -------------------------

/// JS `String(number)` 等价格式化（整数去小数点；指数形带符号）。
pub(crate) fn js_num_str(v: f64) -> String {
    if v.is_nan() {
        return "NaN".to_string();
    }
    if v.is_infinite() {
        return if v > 0.0 {
            "Infinity".to_string()
        } else {
            "-Infinity".to_string()
        };
    }
    if v == 0.0 {
        return "0".to_string();
    }
    // JS 整数形：1e21 以下整数不带小数点（serde 的 f64 形带 ".0"，须先行归一）。
    if v.fract() == 0.0 && v.abs() < 1e21 {
        return format!("{v:.0}");
    }
    let s = serde_json::Number::from_f64(v)
        .map(|n| n.to_string())
        .unwrap_or_else(|| "0".to_string());
    if let Some(pos) = s.find('e') {
        // serde/ryu: "1e21" / "1.5e-7"；JS: "1e+21" / "1.5e-7"。
        let (mant, exp) = s.split_at(pos);
        let exp = &exp[1..];
        if exp.starts_with('-') {
            format!("{mant}e{exp}")
        } else {
            format!("{mant}e+{exp}")
        }
    } else {
        s
    }
}

/// f64 -> JSON number：整数值落 i64（与 JS 数字的 canonical 形一致）。
pub(crate) fn num_value(v: f64) -> Value {
    if v.is_finite() && v.fract() == 0.0 && v.abs() <= 9_007_199_254_740_991.0 {
        Value::Number((v as i64).into())
    } else {
        serde_json::Number::from_f64(v)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

/// JS 模板字符串插值的 String(v) 等价（仅用于足迹 tag 等边缘拼接）。
pub(crate) fn js_string_coerce(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map(js_num_str).unwrap_or_else(|| n.to_string()),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        Value::Array(a) => a.iter().map(js_string_coerce).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

/// JS `Number.isInteger(v)`（JSON 数值域）。
pub(crate) fn is_integer_number(v: &Value) -> bool {
    match v {
        Value::Number(n) => n
            .as_f64()
            .map(|f| f.is_finite() && f.fract() == 0.0)
            .unwrap_or(false),
        _ => false,
    }
}

/// 整数数值 -> i64（非整数/非数值返回 None）。
pub(crate) fn as_int(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i)
            } else if let Some(u) = n.as_u64() {
                i64::try_from(u).ok()
            } else {
                let f = n.as_f64()?;
                if f.is_finite() && f.fract() == 0.0 && f.abs() <= 9_007_199_254_740_991.0 {
                    Some(f as i64)
                } else {
                    None
                }
            }
        }
        _ => None,
    }
}

/// JS `JSON.stringify` 等值语义（TS checkPrecondition 逐字移植）：
/// 键序敏感形相等——下标键升序在前、其余插入序（TD-050(5)）。
/// 缺失（TS undefined）仅与缺失相等。
pub(crate) fn js_json_equal(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            aether_core_types::js_json_stringify(x) == aether_core_types::js_json_stringify(y)
        }
        _ => false,
    }
}

/// 沿对象路径取值（TS delta.ts getAtPath 等价）；缺失返回 None。
pub(crate) fn get_at_path(root: &Value, path: &[String]) -> Option<Value> {
    let mut cur = root;
    for seg in path {
        cur = cur.as_object()?.get(seg)?;
    }
    Some(cur.clone())
}

/// DeltaOp 列表 -> WAL 记录 JSON 形（delete 无 value 键，set 带 value）。
pub(crate) fn delta_to_json(delta: &[aether_core_types::DeltaOp]) -> Value {
    Value::Array(
        delta
            .iter()
            .map(|op| {
                let mut m = Map::new();
                m.insert("op".to_string(), Value::String(op.op.clone()));
                m.insert(
                    "path".to_string(),
                    Value::Array(op.path.iter().map(|p| Value::String(p.clone())).collect()),
                );
                if let Some(v) = &op.value {
                    m.insert("value".to_string(), v.clone());
                }
                Value::Object(m)
            })
            .collect(),
    )
}

/// WAL 记录 JSON -> DeltaOp 列表（畸形项跳过：恢复路径只消费自产/TS 帧）。
pub(crate) fn delta_from_json(v: &Value) -> Vec<aether_core_types::DeltaOp> {
    let mut out = Vec::new();
    if let Some(arr) = v.as_array() {
        for item in arr {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let Some(op) = obj.get("op").and_then(|x| x.as_str()) else {
                continue;
            };
            let path: Vec<String> = obj
                .get("path")
                .and_then(|p| p.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|s| s.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            out.push(aether_core_types::DeltaOp {
                op: op.to_string(),
                path,
                value: obj.get("value").cloned(),
            });
        }
    }
    out
}

/// Format Unix epoch milliseconds as ISO 8601 UTC with millisecond
/// precision (`YYYY-MM-DDTHH:MM:SS.mmmZ`), matching the shape of JS
/// `new Date().toISOString()` used by the TS Core Host for checkpoint
/// `createdAt` and lease `acquiredAt` metadata (TD-050(6)). Metadata
/// only: never fed into hashes or fencing decisions. No date crate is
/// pulled in for this; the civil-from-days conversion below is the
/// standard proleptic-Gregorian algorithm (Howard Hinnant), valid for
/// the full u64 millisecond range this is called with.
pub(crate) fn format_iso8601_utc_millis(epoch_millis: u64) -> String {
    let secs = (epoch_millis / 1000) as i64;
    let millis = epoch_millis % 1000;
    let days = secs.div_euclid(86_400);
    let day_secs = secs.rem_euclid(86_400);
    let (hour, minute, second) = (day_secs / 3600, (day_secs % 3600) / 60, day_secs % 60);

    // Civil from days: shift epoch to 0000-03-01 so leap days fall at
    // era/year ends, then split into 400-year eras.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097); // [0, 146096]
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365; // [0, 399]
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100); // [0, 365]
    let month_prime = (5 * day_of_year + 2) / 153; // [0, 11], March = 0
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1; // [1, 31]
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    }; // [1, 12]
    let year = if month <= 2 { year + 1 } else { year };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Current time as ISO 8601 UTC (see [`format_iso8601_utc_millis`]).
/// A clock set before the Unix epoch degrades to the epoch itself
/// rather than failing: callers use this for informational metadata
/// only, never for validity decisions.
pub(crate) fn iso_now() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    format_iso8601_utc_millis(millis)
}

#[cfg(test)]
mod iso8601_tests {
    use super::format_iso8601_utc_millis;

    #[test]
    fn known_vectors_match_js_to_iso_string_shape() {
        // Vectors cross-checked against `date -u -d @<secs>`.
        assert_eq!(format_iso8601_utc_millis(0), "1970-01-01T00:00:00.000Z");
        // Leap day in a 400-divisible year.
        assert_eq!(
            format_iso8601_utc_millis(951_782_400_000),
            "2000-02-29T00:00:00.000Z"
        );
        assert_eq!(
            format_iso8601_utc_millis(1_765_958_340_123),
            "2025-12-17T07:59:00.123Z"
        );
        // 2100 is not a leap year (century rule).
        assert_eq!(
            format_iso8601_utc_millis(4_102_444_800_000),
            "2100-01-01T00:00:00.000Z"
        );
        // Last millisecond of a day rolls into the next date cleanly.
        assert_eq!(
            format_iso8601_utc_millis(86_399_999),
            "1970-01-01T23:59:59.999Z"
        );
        assert_eq!(
            format_iso8601_utc_millis(86_400_000),
            "1970-01-02T00:00:00.000Z"
        );
    }
}

#[cfg(test)]
mod js_json_equal_tests {
    use super::js_json_equal;
    use aether_core_types::parse_json;

    #[test]
    fn object_equality_is_key_order_sensitive_like_ts() {
        // TD-050(5)：TS checkPrecondition 用 JSON.stringify 等值，
        // 对象键序不同即不等；同序（含下标键重排后同序）相等。
        let a = parse_json(r#"{"x":{"b":1,"a":2}}"#).unwrap();
        let b = parse_json(r#"{"x":{"a":2,"b":1}}"#).unwrap();
        assert!(!js_json_equal(Some(&a), Some(&b)));
        assert!(js_json_equal(Some(&a), Some(&a.clone())));
        let c = parse_json(r#"{"2":2,"1":1}"#).unwrap();
        let d = parse_json(r#"{"1":1,"2":2}"#).unwrap();
        assert!(js_json_equal(Some(&c), Some(&d)));
        // 标量与缺失语义不变。
        let n = parse_json("1").unwrap();
        let s = parse_json(r#""1""#).unwrap();
        assert!(!js_json_equal(Some(&n), Some(&s)));
        assert!(js_json_equal(None, None));
        assert!(!js_json_equal(Some(&n), None));
    }
}
