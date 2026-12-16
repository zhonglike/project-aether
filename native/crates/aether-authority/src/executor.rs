//! 命令执行器（TS `executor.ts` CommandExecutor 移植）：单写者串行提交、
//! 幂等账本、冲突/重基、权限线性化、事务原子性、DecisionRecord 终局入账、
//! fence #3、恢复重建与 checkpoint 导出。同步实现（&mut self 串行化等价
//! TS 的 enqueue 队列；在途同 id 语义由串行化天然收敛）。

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::commands::{
    self, check_precondition, footprint_overlaps, is_ported, is_superset, scope_to_string,
    OverlapCtx,
};
use crate::{delta_from_json, delta_to_json, err, get_at_path, js_num_str, AetherError};

// ---- WAL 写入注入 ---------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct WalAppendError {
    pub code: Option<String>,
    pub message: String,
}

impl WalAppendError {
    pub fn fault(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
        }
    }
    pub fn external_change(message: impl Into<String>) -> Self {
        Self {
            code: Some(err::WAL_EXTERNAL_CHANGE.to_string()),
            message: message.into(),
        }
    }
    pub fn lock_lost(message: impl Into<String>) -> Self {
        Self {
            code: Some(err::LOCK_LOST.to_string()),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for WalAppendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}
impl std::error::Error for WalAppendError {}

/// 持久化注入点（TS PersistenceAdapter.append 等价：失败即不得应用）。
pub trait WalWriter {
    fn append(&mut self, record: &Value) -> Result<(), WalAppendError>;
}

/// 内存 WAL（测试与无持久化宿主）：保留全部记录，可注入失败。
#[derive(Default)]
pub struct MemoryWalWriter {
    pub records: Vec<Value>,
    fail_next: Option<WalAppendError>,
}

impl MemoryWalWriter {
    pub fn new() -> Self {
        Self::default()
    }
    /// 下一次 append 失败（注入 PERSISTENCE_FAULT / WAL_EXTERNAL_CHANGE 等）。
    pub fn fail_next(&mut self, e: WalAppendError) {
        self.fail_next = Some(e);
    }
}

impl WalWriter for MemoryWalWriter {
    fn append(&mut self, record: &Value) -> Result<(), WalAppendError> {
        if let Some(e) = self.fail_next.take() {
            return Err(e);
        }
        self.records.push(record.clone());
        Ok(())
    }
}

// ---- 权限（PermissionState 移植；插入序保留） ----------------------------------

type OrderedCaps = Vec<(String, Vec<String>)>;

fn caps_get<'a>(m: &'a OrderedCaps, actor: &str) -> Option<&'a Vec<String>> {
    m.iter().find(|(a, _)| a == actor).map(|(_, c)| c)
}
fn caps_get_mut<'a>(m: &'a mut OrderedCaps, actor: &str) -> &'a mut Vec<String> {
    if let Some(pos) = m.iter().position(|(a, _)| a == actor) {
        &mut m[pos].1
    } else {
        m.push((actor.to_string(), Vec::new()));
        &mut m.last_mut().unwrap().1
    }
}
fn caps_to_json(m: &OrderedCaps) -> Value {
    let mut out = Map::new();
    for (a, caps) in m {
        out.insert(
            a.clone(),
            Value::Array(caps.iter().map(|c| Value::String(c.clone())).collect()),
        );
    }
    Value::Object(out)
}
fn caps_from_json(v: Option<&Value>) -> OrderedCaps {
    let mut out = Vec::new();
    if let Some(obj) = v.and_then(|x| x.as_object()) {
        for (a, caps) in obj {
            let list: Vec<String> = caps
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| c.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            out.push((a.clone(), list));
        }
    }
    out
}

#[derive(Clone)]
pub struct PermissionState {
    pub epoch: u64,
    grants: OrderedCaps,
    ever_granted: OrderedCaps,
}

impl PermissionState {
    pub fn new(initial: Option<&Value>) -> Self {
        let grants = caps_from_json(initial);
        let ever_granted = grants.clone();
        Self {
            epoch: 0,
            grants,
            ever_granted,
        }
    }
    pub fn has(&self, actor: &str, capability: &str) -> bool {
        caps_get(&self.grants, actor)
            .map(|c| c.iter().any(|x| x == capability))
            .unwrap_or(false)
    }
    pub fn was_revoked(&self, actor: &str, capability: &str) -> bool {
        caps_get(&self.ever_granted, actor)
            .map(|c| c.iter().any(|x| x == capability))
            .unwrap_or(false)
            && !self.has(actor, capability)
    }
    pub fn grant(&mut self, actor: &str, capability: &str) -> u64 {
        let g = caps_get_mut(&mut self.grants, actor);
        if !g.iter().any(|x| x == capability) {
            g.push(capability.to_string());
        }
        let e = caps_get_mut(&mut self.ever_granted, actor);
        if !e.iter().any(|x| x == capability) {
            e.push(capability.to_string());
        }
        self.epoch += 1;
        self.epoch
    }
    pub fn revoke(&mut self, actor: &str, capability: &str) -> u64 {
        if let Some(pos) = self.grants.iter().position(|(a, _)| a == actor) {
            self.grants[pos].1.retain(|c| c != capability);
        }
        self.epoch += 1;
        self.epoch
    }
    pub fn apply_record(&mut self, rec: &Value) {
        let actor = rec.get("actor").and_then(|v| v.as_str()).unwrap_or("");
        let cap = rec.get("capability").and_then(|v| v.as_str()).unwrap_or("");
        if rec.get("action").and_then(|v| v.as_str()) == Some("grant") {
            let g = caps_get_mut(&mut self.grants, actor);
            if !g.iter().any(|x| x == cap) {
                g.push(cap.to_string());
            }
            let e = caps_get_mut(&mut self.ever_granted, actor);
            if !e.iter().any(|x| x == cap) {
                e.push(cap.to_string());
            }
        } else if let Some(pos) = self.grants.iter().position(|(a, _)| a == actor) {
            self.grants[pos].1.retain(|c| c != cap);
        }
        let rec_epoch = rec.get("epoch").and_then(crate::as_int).unwrap_or(0).max(0) as u64;
        self.epoch = self.epoch.max(rec_epoch);
    }
    pub fn snapshot(&self) -> Value {
        json!({"epoch": self.epoch, "grants": caps_to_json(&self.grants)})
    }
    pub fn export_state(&self) -> Value {
        json!({
            "epoch": self.epoch,
            "grants": caps_to_json(&self.grants),
            "everGranted": caps_to_json(&self.ever_granted)
        })
    }
    pub fn restore_state(&mut self, s: &Value) {
        self.grants = caps_from_json(s.get("grants"));
        self.ever_granted = caps_from_json(s.get("everGranted"));
        let e = s.get("epoch").and_then(crate::as_int).unwrap_or(0).max(0) as u64;
        self.epoch = self.epoch.max(e);
    }
}

// ---- UUID 生成（TD-050(2)：entity.create 缺省 ID 注入） -------------------------

/// 16 字节 → RFC 4122 v4 UUID 字符串（置 version/variant 位后格式化）。
pub fn format_uuid_v4(mut b: [u8; 16]) -> String {
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13],
        b[14], b[15]
    )
}

/// 默认 UUID 来源：OS 随机源（Unix `/dev/urandom`，与 TS
/// `crypto.randomUUID()` 同为密码学随机）。熵源不可用时具名 fail-closed
/// 返回错误，绝不以时间+计数等非密码学来源冒充随机。TS 侧旧
/// `Math.random` fallback 已于 TD-050(2)（桥接 #51 批准，2026-12-17
/// 实施）删除，双侧同为拒绝提交（瞬时 PERSISTENCE_FAULT，可重试）
/// 而非降级随机质量；迁移说明见
/// docs/g15a/ENTROPY_FAILCLOSED_MIGRATION.md。
/// 非 Unix 平台的 OS 随机源（Windows BCryptGenRandom）属 A3/A5 平台
/// 工作，本函数在非 Unix 上同样 fail-closed。
pub fn os_random_uuid() -> Result<String, AetherError> {
    #[cfg(unix)]
    {
        use std::io::Read;
        let mut bytes = [0u8; 16];
        let mut f = std::fs::File::open("/dev/urandom").map_err(|e| {
            AetherError::new(
                err::PERSISTENCE_FAULT,
                format!("OS random source /dev/urandom unavailable: {e}"),
            )
        })?;
        f.read_exact(&mut bytes).map_err(|e| {
            AetherError::new(
                err::PERSISTENCE_FAULT,
                format!("OS random source /dev/urandom read failed: {e}"),
            )
        })?;
        Ok(format_uuid_v4(bytes))
    }
    #[cfg(not(unix))]
    {
        Err(AetherError::new(
            err::PERSISTENCE_FAULT,
            "OS random source not wired on this platform (fail-closed; no non-cryptographic fallback)",
        ))
    }
}

/// UUID 生成器注入点（测试用确定性生成器；生产默认 [`os_random_uuid`]）。
pub type UuidGenerator = Box<dyn FnMut() -> Result<String, AetherError>>;

// ---- 指纹 ---------------------------------------------------------------------

pub fn command_fingerprint(
    actor: &str,
    cmd_type: &str,
    params: &Value,
    preconditions: Option<&Value>,
) -> String {
    let pre = match preconditions {
        Some(Value::Array(_)) => preconditions.unwrap().clone(),
        _ => json!([]),
    };
    let obj = json!({"actor": actor, "type": cmd_type, "params": params, "preconditions": pre});
    aether_core_types::sha256_hex(aether_core_types::canonical_stringify(&obj).as_bytes())
}

pub fn transaction_fingerprint(actor: &str, commands: &[Value]) -> String {
    let cmds: Vec<Value> = commands
        .iter()
        .map(|c| {
            let ty = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let params = c.get("params").cloned().unwrap_or_else(|| json!({}));
            json!({"type": ty, "params": params, "fp": command_fingerprint(actor, ty, &params, None)})
        })
        .collect();
    let obj = json!({"actor": actor, "commands": cmds});
    aether_core_types::sha256_hex(aether_core_types::canonical_stringify(&obj).as_bytes())
}

// ---- 账本/历史/Undo 内部结构 ----------------------------------------------------

struct Ledger {
    order: Vec<String>,
    map: HashMap<String, (String, Value)>,
}

impl Ledger {
    fn new() -> Self {
        Self {
            order: Vec::new(),
            map: HashMap::new(),
        }
    }
    fn get(&self, id: &str) -> Option<&(String, Value)> {
        self.map.get(id)
    }
    fn set(&mut self, id: &str, fingerprint: String, result: Value) {
        if !self.map.contains_key(id) {
            self.order.push(id.to_string());
        }
        self.map.insert(id.to_string(), (fingerprint, result));
    }
    fn clear(&mut self) {
        self.order.clear();
        self.map.clear();
    }
}

#[derive(Clone)]
#[allow(dead_code)] // 字段镜像 TS HistoryEntry（read/commandId/actor 供诊断与后续冲突消息）
struct HistoryEntry {
    revision: u64,
    write: Vec<Value>,
    read: Vec<Value>,
    command_id: String,
    actor: String,
}

#[derive(Clone)]
struct UndoEntry {
    command_id: String,
    revision: u64,
    delta: Vec<aether_core_types::DeltaOp>,
    inverse_delta: Vec<aether_core_types::DeltaOp>,
    affected_paths: Vec<Vec<String>>,
    footprint: Value,
    resulting_values: Vec<(String, Option<Value>)>,
    original_values: Vec<(String, Option<Value>)>,
    invalidated_by: Option<String>,
    /// checkpoint 中未知字段原样保留（往返不丢）。
    extra: Map<String, Value>,
}

fn path_key(p: &[String]) -> String {
    p.join("\u{1}")
}

fn serialize_undo_entry(e: &UndoEntry, with_invalidated: bool) -> Value {
    let encode = |vals: &[(String, Option<Value>)]| -> Value {
        Value::Array(
            vals.iter()
                .map(|(k, v)| {
                    json!([
                        k,
                        match v {
                            Some(val) => val.clone(),
                            None => json!({"__aetherAbsent": true}),
                        }
                    ])
                })
                .collect(),
        )
    };
    let mut m = Map::new();
    m.insert("commandId".to_string(), Value::String(e.command_id.clone()));
    m.insert("revision".to_string(), json!(e.revision));
    m.insert("delta".to_string(), delta_to_json(&e.delta));
    m.insert("inverseDelta".to_string(), delta_to_json(&e.inverse_delta));
    m.insert(
        "affectedPaths".to_string(),
        Value::Array(
            e.affected_paths
                .iter()
                .map(|p| Value::Array(p.iter().map(|s| Value::String(s.clone())).collect()))
                .collect(),
        ),
    );
    m.insert("footprint".to_string(), e.footprint.clone());
    m.insert("resultingValues".to_string(), encode(&e.resulting_values));
    m.insert("originalValues".to_string(), encode(&e.original_values));
    if with_invalidated {
        if let Some(by) = &e.invalidated_by {
            m.insert("invalidatedBy".to_string(), Value::String(by.clone()));
        }
    }
    for (k, v) in &e.extra {
        m.entry(k.clone()).or_insert_with(|| v.clone());
    }
    Value::Object(m)
}

fn decode_value_map(
    entries: Option<&Value>,
    affected_paths: &[Vec<String>],
) -> Vec<(String, Option<Value>)> {
    let mut out = Vec::new();
    let Some(arr) = entries.and_then(|v| v.as_array()) else {
        return out;
    };
    for pair in arr {
        let Some(pair) = pair.as_array() else {
            continue;
        };
        let Some(k) = pair.first().and_then(|v| v.as_str()) else {
            continue;
        };
        let v = pair.get(1).cloned().unwrap_or(Value::Null);
        let decoded = if v
            .as_object()
            .map(|o| o.get("__aetherAbsent") == Some(&Value::Bool(true)))
            .unwrap_or(false)
        {
            None
        } else if v.is_null() {
            // 旧 checkpoint 哨兵前格式：entities.<id> 处的 null 还原为 absent。
            let is_entity_root = affected_paths
                .iter()
                .any(|p| path_key(p) == k && p.len() == 2 && p[0] == "entities");
            if is_entity_root {
                None
            } else {
                Some(v)
            }
        } else {
            Some(v)
        };
        out.push((k.to_string(), decoded));
    }
    out
}

fn deserialize_undo_entry(v: &Value) -> UndoEntry {
    let affected_paths: Vec<Vec<String>> = v
        .get("affectedPaths")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .map(|p| {
                    p.as_array()
                        .map(|segs| {
                            segs.iter()
                                .filter_map(|s| s.as_str().map(|s| s.to_string()))
                                .collect()
                        })
                        .unwrap_or_default()
                })
                .collect()
        })
        .unwrap_or_default();
    let known = [
        "commandId",
        "revision",
        "delta",
        "inverseDelta",
        "affectedPaths",
        "footprint",
        "resultingValues",
        "originalValues",
        "invalidatedBy",
    ];
    let mut extra = Map::new();
    if let Some(obj) = v.as_object() {
        for (k, val) in obj {
            if !known.contains(&k.as_str()) {
                extra.insert(k.clone(), val.clone());
            }
        }
    }
    UndoEntry {
        command_id: v
            .get("commandId")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string(),
        revision: v
            .get("revision")
            .and_then(crate::as_int)
            .unwrap_or(0)
            .max(0) as u64,
        delta: delta_from_json(v.get("delta").unwrap_or(&Value::Null)),
        inverse_delta: delta_from_json(v.get("inverseDelta").unwrap_or(&Value::Null)),
        footprint: v
            .get("footprint")
            .cloned()
            .unwrap_or_else(|| json!({"read": [], "write": []})),
        resulting_values: decode_value_map(v.get("resultingValues"), &affected_paths),
        original_values: decode_value_map(v.get("originalValues"), &affected_paths),
        invalidated_by: v
            .get("invalidatedBy")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string()),
        affected_paths,
        extra,
    }
}

// ---- 结果构造 -------------------------------------------------------------------

fn committed_result(revision: u64, command_id: &str, rebased: bool) -> Value {
    let mut m = Map::new();
    m.insert("status".to_string(), json!("committed"));
    m.insert("revision".to_string(), json!(revision));
    m.insert(
        "commandId".to_string(),
        Value::String(command_id.to_string()),
    );
    if rebased {
        m.insert("rebased".to_string(), json!(true));
    }
    Value::Object(m)
}

fn rejected_result(code: &str, message: &str, command_id: &str) -> Value {
    json!({"status": "rejected", "code": code, "message": message, "commandId": command_id})
}

// ---- 执行器 ---------------------------------------------------------------------

pub struct Executor<W: WalWriter> {
    state: Value,
    revision: u64,
    pub permissions: PermissionState,
    wal: W,
    terminal: Ledger,
    tx_terminal: Ledger,
    history: Vec<Option<HistoryEntry>>,
    history_floor: u64,
    delta_index: std::collections::BTreeMap<u64, Vec<aether_core_types::DeltaOp>>,
    undo_stacks: Vec<(String, Vec<UndoEntry>)>,
    redo_stacks: Vec<(String, Vec<UndoEntry>)>,
    pub write_blocked: bool,
    pub write_blocked_reason: String,
    fence_check: Option<Box<dyn FnMut() -> bool>>,
    uuid_gen: UuidGenerator,
}

impl<W: WalWriter> Executor<W> {
    pub fn new(initial_state: Value, wal: W) -> Self {
        Self::with_grants(initial_state, wal, None)
    }

    pub fn with_grants(initial_state: Value, wal: W, initial_grants: Option<&Value>) -> Self {
        let default_grants = json!({"owner": ["scene.edit", "scene.force-undo", "scene.admin"]});
        Self {
            state: initial_state,
            revision: 0,
            permissions: PermissionState::new(Some(initial_grants.unwrap_or(&default_grants))),
            wal,
            terminal: Ledger::new(),
            tx_terminal: Ledger::new(),
            history: Vec::new(),
            history_floor: 0,
            delta_index: Default::default(),
            undo_stacks: Vec::new(),
            redo_stacks: Vec::new(),
            write_blocked: false,
            write_blocked_reason: String::new(),
            fence_check: None,
            uuid_gen: Box::new(os_random_uuid),
        }
    }

    /// 注入 UUID 生成器（TD-050：金标/测试用确定性生成器；默认 OS 随机源）。
    pub fn set_uuid_generator(&mut self, f: impl FnMut() -> Result<String, AetherError> + 'static) {
        self.uuid_gen = Box::new(f);
    }

    /// entity.create 缺省 ID 注入（TS executor.ts processSubmit/
    /// processTransaction 逐字语义）：`entityId` 非 string（缺失/null/
    /// 数字/布尔/对象/数组）时注入新 UUID v4，注入后 params 成为
    /// canonical params（入 WAL 记录、参与 footprint/validate/apply）；
    /// 命令指纹仍按注入前原始 params 计算（见 submit/submit_transaction）。
    /// 空字符串是 string，不注入（后续 str 校验具名 VALIDATION_ERROR）。
    /// 生成失败 → Err（调用方以瞬时 PERSISTENCE_FAULT 拒绝，不入账本）。
    fn canonicalize_params(
        &mut self,
        cmd_type: &str,
        params: &Value,
    ) -> Result<Value, AetherError> {
        if cmd_type != "entity.create" {
            return Ok(params.clone());
        }
        match params.as_object() {
            Some(map) => {
                if matches!(map.get("entityId"), Some(Value::String(_))) {
                    return Ok(params.clone());
                }
                let mut out = map.clone();
                out.insert("entityId".to_string(), Value::String((self.uuid_gen)()?));
                Ok(Value::Object(out))
            }
            // TS 对非对象 params 做 {...params, entityId} 展开（数组/字符串
            // 产生索引键）；索引键不可观测——validate 必因 name 缺失具名
            // 拒绝、footprint 范围与单键对象相同、拒绝不存 params。
            None => {
                let mut out = Map::new();
                out.insert("entityId".to_string(), Value::String((self.uuid_gen)()?));
                Ok(Value::Object(out))
            }
        }
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }
    pub fn state(&self) -> Value {
        self.state.clone()
    }
    pub fn state_hash(&self) -> String {
        aether_core_types::state_hash(&self.state)
    }
    pub fn wal(&self) -> &W {
        &self.wal
    }
    pub fn wal_mut(&mut self) -> &mut W {
        &mut self.wal
    }
    pub fn history_floor(&self) -> u64 {
        self.history_floor
    }

    /// fence #3 钩子：返回 false = 权威已丢失（AUTHORITY_LOCK_LOST 路径）。
    pub fn set_fence_check(&mut self, f: impl FnMut() -> bool + 'static) {
        self.fence_check = Some(Box::new(f));
    }

    fn fence_ok(&mut self) -> bool {
        match self.fence_check.as_mut() {
            Some(f) => f(),
            None => true,
        }
    }

    pub fn enter_write_blocked(&mut self, reason: &str) {
        self.write_blocked = true;
        self.write_blocked_reason = reason.to_string();
    }
    pub fn clear_write_blocked(&mut self) {
        self.write_blocked = false;
        self.write_blocked_reason = String::new();
    }
    pub fn set_history_floor(&mut self, revision: u64) {
        self.history_floor = revision;
        self.delta_index.retain(|r, _| *r > revision);
    }

    fn intervening_writes(&self, base_revision: u64) -> Vec<Value> {
        let mut out = Vec::new();
        let mut r = base_revision + 1;
        while r <= self.revision {
            if let Some(Some(h)) = self.history.get((r - 1) as usize) {
                out.extend(h.write.iter().cloned());
            }
            r += 1;
        }
        out
    }

    fn set_history(&mut self, entry: HistoryEntry) {
        let idx = (entry.revision - 1) as usize;
        if self.history.len() <= idx {
            self.history.resize_with(idx + 1, || None);
        }
        self.history[idx] = Some(entry);
    }

    fn undo_stack_mut(&mut self, actor: &str) -> &mut Vec<UndoEntry> {
        if let Some(pos) = self.undo_stacks.iter().position(|(a, _)| a == actor) {
            &mut self.undo_stacks[pos].1
        } else {
            self.undo_stacks.push((actor.to_string(), Vec::new()));
            &mut self.undo_stacks.last_mut().unwrap().1
        }
    }
    fn redo_stack_mut(&mut self, actor: &str) -> &mut Vec<UndoEntry> {
        if let Some(pos) = self.redo_stacks.iter().position(|(a, _)| a == actor) {
            &mut self.redo_stacks[pos].1
        } else {
            self.redo_stacks.push((actor.to_string(), Vec::new()));
            &mut self.redo_stacks.last_mut().unwrap().1
        }
    }

    #[allow(clippy::too_many_arguments)] // 内部记录构造，参数逐项对应 TS 记录字段
    fn make_undo_entry(
        &self,
        command_id: &str,
        revision: u64,
        delta: &[aether_core_types::DeltaOp],
        inverse_delta: &[aether_core_types::DeltaOp],
        affected_paths: &[Vec<String>],
        footprint: &Value,
        state_before: &Value,
        state_after: &Value,
    ) -> UndoEntry {
        let mut resulting = Vec::new();
        let mut original = Vec::new();
        for p in affected_paths {
            resulting.push((path_key(p), get_at_path(state_after, p)));
            original.push((path_key(p), get_at_path(state_before, p)));
        }
        UndoEntry {
            command_id: command_id.to_string(),
            revision,
            delta: delta.to_vec(),
            inverse_delta: inverse_delta.to_vec(),
            affected_paths: affected_paths.to_vec(),
            footprint: footprint.clone(),
            resulting_values: resulting,
            original_values: original,
            invalidated_by: None,
            extra: Map::new(),
        }
    }

    fn invalidate_redos(&mut self, record: &Value) {
        let redo_of = record
            .get("redoOf")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let invalidator = if record.get("kind").and_then(|v| v.as_str()) == Some("commit") {
            record
                .get("commandId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        } else {
            record
                .get("transactionId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        };
        let state = self.state.clone();
        for (_, stack) in self.redo_stacks.iter_mut() {
            for entry in stack.iter_mut() {
                if redo_of.as_deref() == Some(entry.command_id.as_str()) {
                    continue;
                }
                let mut diverged = false;
                for p in &entry.affected_paths {
                    let original = entry
                        .original_values
                        .iter()
                        .find(|(k, _)| k == &path_key(p))
                        .and_then(|(_, v)| v.clone());
                    let actual = get_at_path(&state, p);
                    let equal = match (&original, &actual) {
                        (None, None) => true,
                        (Some(a), Some(b)) => {
                            aether_core_types::canonical_stringify(a)
                                == aether_core_types::canonical_stringify(b)
                        }
                        _ => false,
                    };
                    if !equal {
                        diverged = true;
                        break;
                    }
                }
                entry.invalidated_by = if diverged {
                    Some(invalidator.clone())
                } else {
                    None
                };
            }
        }
    }

    /// recordDecision：终局拒绝写 WAL decision 帧；持久化失败 ->
    /// PERSISTENCE_FAULT + writeBlocked（不入账本）。
    #[allow(clippy::too_many_arguments)] // 内部记录构造，参数逐项对应 TS 记录字段
    fn record_decision(
        &mut self,
        command_id: &str,
        actor: &str,
        cmd_type: &str,
        base_revision: &Value,
        transaction_id: Option<&str>,
        fingerprint: &str,
        code: &str,
        message: &str,
    ) -> Value {
        let result = rejected_result(code, message, command_id);
        let br = match base_revision {
            Value::Number(n) if n.as_f64().map(|f| f.is_finite()).unwrap_or(false) => {
                base_revision.clone()
            }
            _ => json!(self.revision),
        };
        let mut rec = Map::new();
        rec.insert("kind".to_string(), json!("decision"));
        rec.insert(
            "commandId".to_string(),
            Value::String(command_id.to_string()),
        );
        rec.insert("actor".to_string(), Value::String(actor.to_string()));
        rec.insert("type".to_string(), Value::String(cmd_type.to_string()));
        rec.insert(
            "fingerprint".to_string(),
            Value::String(fingerprint.to_string()),
        );
        rec.insert("status".to_string(), json!("rejected"));
        rec.insert("code".to_string(), Value::String(code.to_string()));
        rec.insert("message".to_string(), Value::String(message.to_string()));
        rec.insert("baseRevision".to_string(), br);
        rec.insert("permissionEpoch".to_string(), json!(self.permissions.epoch));
        if let Some(tx) = transaction_id {
            rec.insert("transactionId".to_string(), Value::String(tx.to_string()));
        }
        let rec = Value::Object(rec);
        if self.wal.append(&rec).is_err() {
            self.enter_write_blocked("decision persistence failed");
            return rejected_result(
                err::PERSISTENCE_FAULT,
                "persistence fault while recording decision",
                command_id,
            );
        }
        if !self.fence_ok() {
            self.enter_write_blocked("authority lock lost after decision append (fence #3)");
            return rejected_result(
                err::LOCK_LOST,
                "authority lock lost; decision durable, retry after recovery returns the recorded decision",
                command_id,
            );
        }
        self.terminal
            .set(command_id, fingerprint.to_string(), result.clone());
        result
    }

    /// 单命令提交（TS submit + processSubmit 逐字流程）。
    pub fn submit(&mut self, envelope: &Value) -> Value {
        let command_id = envelope
            .get("commandId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let actor = envelope
            .get("actor")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let cmd_type = envelope
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let params = envelope.get("params").cloned().unwrap_or_else(|| json!({}));
        // TD-050 核对结论：指纹按提交时原始 params 计算（TS submit 同），
        // entity.create 的 UUID 注入发生在 process_submit 的
        // canonicalize 阶段、不改变指纹；幂等以原始指纹判定。
        let fingerprint =
            command_fingerprint(&actor, &cmd_type, &params, envelope.get("preconditions"));
        if let Some((fp, result)) = self.terminal.get(&command_id).cloned() {
            if fp != fingerprint {
                return rejected_result(
                    err::IDEMPOTENCY_KEY_REUSE,
                    &format!("commandId {command_id} reused with different payload"),
                    &command_id,
                );
            }
            return result;
        }
        self.process_submit(
            envelope,
            &command_id,
            &actor,
            &cmd_type,
            &params,
            &fingerprint,
        )
    }

    fn process_submit(
        &mut self,
        envelope: &Value,
        command_id: &str,
        actor: &str,
        cmd_type: &str,
        params: &Value,
        fingerprint: &str,
    ) -> Value {
        if self.write_blocked {
            return rejected_result(
                err::WRITE_BLOCKED,
                &format!("scene is write-blocked: {}", self.write_blocked_reason),
                command_id,
            );
        }
        let base_raw = envelope.get("baseRevision").cloned().unwrap_or(Value::Null);
        let base_f = match &base_raw {
            Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
            _ => None,
        };
        let base_revision: u64 = base_f
            .map(|f| if f < 0.0 { 0 } else { f as u64 })
            .unwrap_or(self.revision);
        let base_for_record = if base_f.is_some() {
            base_raw.clone()
        } else {
            json!(self.revision)
        };
        let tx_id = envelope
            .get("transactionId")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let decide = |this: &mut Self, code: &str, message: &str| -> Value {
            this.record_decision(
                command_id,
                actor,
                cmd_type,
                &base_for_record,
                tx_id.as_deref(),
                fingerprint,
                code,
                message,
            )
        };
        if !is_ported(cmd_type) {
            return decide(
                self,
                err::UNKNOWN_COMMAND,
                &format!("unknown command type {cmd_type}"),
            );
        }
        if let Some(f) = base_f {
            if f > self.revision as f64 {
                return decide(
                    self,
                    err::INVALID_REVISION,
                    &format!(
                        "baseRevision {} is in the future (current {})",
                        js_num_str(f),
                        self.revision
                    ),
                );
            }
        }
        if base_revision < self.history_floor {
            return rejected_result(
                err::RESYNC_REQUIRED,
                &format!(
                    "baseRevision {base_revision} predates retained history floor {}; resync required",
                    self.history_floor
                ),
                command_id,
            );
        }
        // canonicalize（TD-050）：entity.create 且 entityId 非 string 时
        // 注入 UUID v4（在 footprint 之前，与 TS 同序）；注入后 params
        // 为 canonical params 并写入 WAL 记录。指纹已在 submit() 按
        // 原始 params 计算，不受注入影响。UUID 生成失败为瞬时故障：
        // 不入账本、不写 WAL，熵源恢复后同 commandId 可重试。
        let canonical_params = match self.canonicalize_params(cmd_type, params) {
            Ok(p) => p,
            Err(e) => return rejected_result(&e.code, &e.message, command_id),
        };
        let params = &canonical_params;
        let params_obj = params.as_object().cloned().unwrap_or_default();
        let footprint = match commands::footprint(cmd_type, &params_obj, &self.state) {
            Ok(fp) => fp,
            Err(e) => return decide(self, &e.code, &e.message),
        };
        for (declared_key, canonical, label) in [
            ("declaredReadSet", &footprint.read, "readSet"),
            ("declaredWriteSet", &footprint.write, "writeSet"),
        ] {
            if let Some(declared) = envelope.get(declared_key) {
                match declared.as_array() {
                    Some(arr) => {
                        if !is_superset(arr, canonical) {
                            return decide(
                                self,
                                err::FOOTPRINT_INCOMPLETE,
                                &format!("declared {label} omits canonical scopes"),
                            );
                        }
                    }
                    None => {
                        return decide(
                            self,
                            err::FOOTPRINT_MALFORMED,
                            &format!("declared {label} must be an array of scopes"),
                        );
                    }
                }
            }
        }
        // 冲突/重基：子集无 revalidate 命令，重叠即 CONFLICT/STALE_READ。
        let mut rebased = false;
        if base_revision < self.revision {
            let intervening = self.intervening_writes(base_revision);
            let ctx = OverlapCtx::new(&self.state);
            let write_hits = footprint_overlaps(&footprint.write, &intervening, &ctx);
            let read_hits = footprint_overlaps(&footprint.read, &intervening, &ctx);
            if !write_hits.is_empty() || !read_hits.is_empty() {
                if !write_hits.is_empty() {
                    let names = write_hits
                        .iter()
                        .map(scope_to_string)
                        .collect::<Vec<_>>()
                        .join(", ");
                    return decide(self, err::CONFLICT, &format!("write conflict on {names}"));
                }
                let names = read_hits
                    .iter()
                    .map(scope_to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                return decide(self, err::STALE_READ, &format!("stale read on {names}"));
            }
            rebased = true;
        }
        if let Some(pres) = envelope.get("preconditions").and_then(|v| v.as_array()) {
            for p in pres {
                if !check_precondition(p, &self.state) {
                    return decide(
                        self,
                        err::PRECONDITION_FAILED,
                        &format!(
                            "precondition failed: {}",
                            serde_json::to_string(p).unwrap_or_default()
                        ),
                    );
                }
            }
        }
        let capability = commands::capability_of(cmd_type);
        if !self.permissions.has(actor, capability) {
            let code = if self.permissions.was_revoked(actor, capability) {
                err::PERMISSION_REVOKED
            } else {
                err::PERMISSION_DENIED
            };
            return decide(
                self,
                code,
                &format!(
                    "actor {actor} lacks capability {capability} at epoch {}",
                    self.permissions.epoch
                ),
            );
        }
        if let Err(e) = commands::validate(cmd_type, &params_obj, &self.state) {
            return decide(self, &e.code, &e.message);
        }
        let mut draft = self.state.clone();
        if let Err(e) = commands::apply(cmd_type, &params_obj, &mut draft) {
            return decide(self, &e.code, &e.message);
        }
        let delta = aether_core_types::diff_states(&self.state, &draft);
        let inverse = aether_core_types::invert_delta(&self.state, &delta);
        let affected_paths: Vec<Vec<String>> = delta.iter().map(|op| op.path.clone()).collect();
        let mut record = Map::new();
        record.insert("kind".to_string(), json!("commit"));
        record.insert(
            "commandId".to_string(),
            Value::String(command_id.to_string()),
        );
        record.insert("actor".to_string(), Value::String(actor.to_string()));
        record.insert("type".to_string(), Value::String(cmd_type.to_string()));
        record.insert("params".to_string(), params.clone());
        record.insert("baseRevision".to_string(), base_for_record.clone());
        record.insert("revision".to_string(), json!(self.revision + 1));
        record.insert("delta".to_string(), delta_to_json(&delta));
        record.insert("inverseDelta".to_string(), delta_to_json(&inverse));
        record.insert("footprint".to_string(), footprint.to_json());
        record.insert(
            "affectedPaths".to_string(),
            Value::Array(
                affected_paths
                    .iter()
                    .map(|p| Value::Array(p.iter().map(|s| Value::String(s.clone())).collect()))
                    .collect(),
            ),
        );
        record.insert("permissionEpoch".to_string(), json!(self.permissions.epoch));
        record.insert(
            "resultingStateHash".to_string(),
            Value::String(aether_core_types::state_hash(&draft)),
        );
        record.insert("assetRefs".to_string(), json!([]));
        record.insert(
            "fingerprint".to_string(),
            Value::String(fingerprint.to_string()),
        );
        if let Some(tx) = &tx_id {
            record.insert("transactionId".to_string(), Value::String(tx.clone()));
        }
        let record = Value::Object(record);
        self.commit_record(
            record,
            draft,
            rebased,
            &delta,
            &inverse,
            &affected_paths,
            &footprint,
        )
    }

    #[allow(clippy::too_many_arguments)] // 内部记录构造，参数逐项对应 TS 记录字段
    fn commit_record(
        &mut self,
        record: Value,
        draft: Value,
        rebased: bool,
        delta: &[aether_core_types::DeltaOp],
        inverse: &[aether_core_types::DeltaOp],
        affected_paths: &[Vec<String>],
        footprint: &commands::Footprint,
    ) -> Value {
        let command_id = record
            .get("commandId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let actor = record
            .get("actor")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let revision = record.get("revision").and_then(crate::as_int).unwrap_or(0) as u64;
        if let Err(e) = self.wal.append(&record) {
            return match e.code.as_deref() {
                Some(c) if c == err::WAL_EXTERNAL_CHANGE => {
                    self.enter_write_blocked("WAL externally modified (authority race)");
                    rejected_result(
                        err::WAL_EXTERNAL_CHANGE,
                        "WAL externally modified; authority restart required",
                        &command_id,
                    )
                }
                Some(c) if c == err::LOCK_LOST => {
                    self.enter_write_blocked("authority lock lost during commit");
                    rejected_result(
                        err::LOCK_LOST,
                        "authority lock lost during commit; not committed",
                        &command_id,
                    )
                }
                _ => {
                    self.enter_write_blocked("WAL append/fsync failed");
                    rejected_result(
                        err::PERSISTENCE_FAULT,
                        "persistence fault: command not committed",
                        &command_id,
                    )
                }
            };
        }
        let state_before = std::mem::replace(&mut self.state, draft.clone());
        self.revision = revision;
        self.set_history(HistoryEntry {
            revision,
            write: footprint.write.clone(),
            read: footprint.read.clone(),
            command_id: command_id.clone(),
            actor: actor.clone(),
        });
        self.delta_index.insert(revision, delta.to_vec());
        self.invalidate_redos(&record);
        if !self.fence_ok() {
            self.enter_write_blocked("authority lock lost after WAL commit (fence #3)");
            return rejected_result(
                err::LOCK_LOST,
                "authority lock lost after WAL commit; frame durable, retry after recovery returns committed",
                &command_id,
            );
        }
        let result = committed_result(revision, &command_id, rebased);
        let fingerprint = record
            .get("fingerprint")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        self.terminal.set(&command_id, fingerprint, result.clone());
        let entry = self.make_undo_entry(
            &command_id,
            revision,
            delta,
            inverse,
            affected_paths,
            &footprint.to_json(),
            &state_before,
            &draft,
        );
        self.undo_stack_mut(&actor).push(entry);
        self.redo_stack_mut(&actor).clear();
        result
    }

    // ---- 事务 -----------------------------------------------------------------

    pub fn submit_transaction(&mut self, tx: &Value) -> Value {
        let tx_id = tx
            .get("transactionId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let actor = tx
            .get("actor")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let commands_arr: Vec<Value> = tx
            .get("commands")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let fingerprint = transaction_fingerprint(&actor, &commands_arr);
        if let Some((fp, result)) = self.tx_terminal.get(&tx_id).cloned() {
            if fp != fingerprint {
                return rejected_result(
                    err::IDEMPOTENCY_KEY_REUSE,
                    &format!("transactionId {tx_id} reused with different payload"),
                    &tx_id,
                );
            }
            return result;
        }
        self.process_transaction(tx, &tx_id, &actor, &commands_arr, &fingerprint)
    }

    #[allow(clippy::too_many_arguments)] // 内部记录构造，参数逐项对应 TS 记录字段
    fn reject_transaction(
        &mut self,
        tx: &Value,
        tx_id: &str,
        actor: &str,
        commands_arr: &[Value],
        fingerprint: &str,
        code: &str,
        message: &str,
    ) -> Value {
        let result = rejected_result(code, message, tx_id);
        let base_raw = tx.get("baseRevision").cloned().unwrap_or(Value::Null);
        for c in commands_arr {
            let cid = c.get("commandId").and_then(|v| v.as_str()).unwrap_or("");
            let cty = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let cparams = c.get("params").cloned().unwrap_or_else(|| json!({}));
            let cfp = command_fingerprint(actor, cty, &cparams, c.get("preconditions"));
            self.record_decision(cid, actor, cty, &base_raw, Some(tx_id), &cfp, code, message);
        }
        self.tx_terminal
            .set(tx_id, fingerprint.to_string(), result.clone());
        result
    }

    fn process_transaction(
        &mut self,
        tx: &Value,
        tx_id: &str,
        actor: &str,
        commands_arr: &[Value],
        fingerprint: &str,
    ) -> Value {
        if self.write_blocked {
            return rejected_result(
                err::WRITE_BLOCKED,
                &format!("scene is write-blocked: {}", self.write_blocked_reason),
                tx_id,
            );
        }
        let base_raw = tx.get("baseRevision").cloned().unwrap_or(Value::Null);
        let base_f = match &base_raw {
            Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
            _ => None,
        };
        let base_revision: u64 = base_f
            .map(|f| if f < 0.0 { 0 } else { f as u64 })
            .unwrap_or(self.revision);
        let base_for_record = if base_f.is_some() {
            base_raw.clone()
        } else {
            json!(self.revision)
        };
        if let Some(f) = base_f {
            if f > self.revision as f64 {
                return rejected_result(err::INVALID_REVISION, "baseRevision in the future", tx_id);
            }
        }
        let mut view = self.state.clone();
        let mut merged_read: Vec<Value> = Vec::new();
        let mut merged_write: Vec<Value> = Vec::new();
        let mut canonical_commands: Vec<Value> = Vec::new();
        for (i, c) in commands_arr.iter().enumerate() {
            let cty = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let cid = c.get("commandId").and_then(|v| v.as_str()).unwrap_or("");
            let cparams = c.get("params").cloned().unwrap_or_else(|| json!({}));
            if !is_ported(cty) {
                return self.reject_transaction(
                    tx,
                    tx_id,
                    actor,
                    commands_arr,
                    fingerprint,
                    err::UNKNOWN_COMMAND,
                    &format!("unknown command type {cty} at index {i}"),
                );
            }
            let capability = commands::capability_of(cty);
            if !self.permissions.has(actor, capability) {
                let code = if self.permissions.was_revoked(actor, capability) {
                    err::PERMISSION_REVOKED
                } else {
                    err::PERMISSION_DENIED
                };
                return self.reject_transaction(
                    tx,
                    tx_id,
                    actor,
                    commands_arr,
                    fingerprint,
                    code,
                    &format!("actor lacks {capability} for command index {i}"),
                );
            }
            // TD-050：事务内 entity.create 同样先注入缺省 ID 再
            // footprint/validate/apply；canonicalCommands 存注入后
            // params，每命令指纹仍按原始 cparams 计算（下方）。
            // UUID 生成失败为瞬时故障：整批不入账本、不写 WAL。
            let canonical_params = match self.canonicalize_params(cty, &cparams) {
                Ok(p) => p,
                Err(e) => return rejected_result(&e.code, &e.message, tx_id),
            };
            let params_obj = canonical_params.as_object().cloned().unwrap_or_default();
            let fp = match commands::footprint(cty, &params_obj, &view)
                .and_then(|fp| commands::validate(cty, &params_obj, &view).map(|_| fp))
            {
                Ok(fp) => fp,
                Err(e) => {
                    return self.reject_transaction(
                        tx,
                        tx_id,
                        actor,
                        commands_arr,
                        fingerprint,
                        &e.code.clone(),
                        &format!("command index {i}: {}", e.message),
                    );
                }
            };
            if let Some(pres) = c.get("preconditions").and_then(|v| v.as_array()) {
                for p in pres {
                    if !check_precondition(p, &view) {
                        return self.reject_transaction(
                            tx,
                            tx_id,
                            actor,
                            commands_arr,
                            fingerprint,
                            err::PRECONDITION_FAILED,
                            &format!("command index {i} precondition failed"),
                        );
                    }
                }
            }
            merged_read.extend(fp.read.iter().cloned());
            merged_write.extend(fp.write.iter().cloned());
            if let Err(e) = commands::apply(cty, &params_obj, &mut view) {
                return self.reject_transaction(
                    tx,
                    tx_id,
                    actor,
                    commands_arr,
                    fingerprint,
                    &e.code.clone(),
                    &format!("command index {i}: {}", e.message),
                );
            }
            canonical_commands.push(json!({
                "commandId": cid,
                "type": cty,
                "params": canonical_params,
                "fingerprint": command_fingerprint(actor, cty, &cparams, c.get("preconditions"))
            }));
        }
        if base_revision < self.revision {
            let intervening = self.intervening_writes(base_revision);
            let ctx = OverlapCtx::new(&self.state);
            let w_hits = footprint_overlaps(&merged_write, &intervening, &ctx);
            let r_hits = footprint_overlaps(&merged_read, &intervening, &ctx);
            if !w_hits.is_empty() {
                let names = w_hits
                    .iter()
                    .map(scope_to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                return self.reject_transaction(
                    tx,
                    tx_id,
                    actor,
                    commands_arr,
                    fingerprint,
                    err::CONFLICT,
                    &format!("transaction write conflict on {names}"),
                );
            }
            if !r_hits.is_empty() {
                let names = r_hits
                    .iter()
                    .map(scope_to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                return self.reject_transaction(
                    tx,
                    tx_id,
                    actor,
                    commands_arr,
                    fingerprint,
                    err::STALE_READ,
                    &format!("transaction stale read on {names}"),
                );
            }
        }
        let delta = aether_core_types::diff_states(&self.state, &view);
        let inverse = aether_core_types::invert_delta(&self.state, &delta);
        let affected_paths: Vec<Vec<String>> = delta.iter().map(|op| op.path.clone()).collect();
        let revision = self.revision + 1;
        let footprint_json = json!({"read": merged_read, "write": merged_write});
        let mut record = Map::new();
        record.insert("kind".to_string(), json!("transaction"));
        record.insert(
            "transactionId".to_string(),
            Value::String(tx_id.to_string()),
        );
        record.insert("actor".to_string(), Value::String(actor.to_string()));
        record.insert("baseRevision".to_string(), base_for_record);
        record.insert("revision".to_string(), json!(revision));
        record.insert(
            "commands".to_string(),
            Value::Array(canonical_commands.clone()),
        );
        record.insert("delta".to_string(), delta_to_json(&delta));
        record.insert("inverseDelta".to_string(), delta_to_json(&inverse));
        record.insert("footprint".to_string(), footprint_json.clone());
        record.insert(
            "affectedPaths".to_string(),
            Value::Array(
                affected_paths
                    .iter()
                    .map(|p| Value::Array(p.iter().map(|s| Value::String(s.clone())).collect()))
                    .collect(),
            ),
        );
        record.insert("permissionEpoch".to_string(), json!(self.permissions.epoch));
        record.insert(
            "resultingStateHash".to_string(),
            Value::String(aether_core_types::state_hash(&view)),
        );
        record.insert("assetRefs".to_string(), json!([]));
        record.insert(
            "fingerprint".to_string(),
            Value::String(fingerprint.to_string()),
        );
        let record = Value::Object(record);
        if let Err(e) = self.wal.append(&record) {
            return match e.code.as_deref() {
                Some(c) if c == err::WAL_EXTERNAL_CHANGE => {
                    self.enter_write_blocked(
                        "WAL externally modified (authority race, transaction)",
                    );
                    rejected_result(
                        err::WAL_EXTERNAL_CHANGE,
                        "WAL externally modified; authority restart required",
                        tx_id,
                    )
                }
                Some(c) if c == err::LOCK_LOST => {
                    self.enter_write_blocked("authority lock lost during commit (transaction)");
                    rejected_result(
                        err::LOCK_LOST,
                        "authority lock lost during commit; not committed",
                        tx_id,
                    )
                }
                _ => {
                    self.enter_write_blocked("WAL append/fsync failed (transaction)");
                    rejected_result(
                        err::PERSISTENCE_FAULT,
                        "persistence fault: transaction not committed",
                        tx_id,
                    )
                }
            };
        }
        let state_before = std::mem::replace(&mut self.state, view.clone());
        self.revision = revision;
        self.set_history(HistoryEntry {
            revision,
            write: merged_write.clone(),
            read: merged_read.clone(),
            command_id: tx_id.to_string(),
            actor: actor.to_string(),
        });
        self.delta_index.insert(revision, delta.clone());
        self.invalidate_redos(&record);
        if !self.fence_ok() {
            self.enter_write_blocked(
                "authority lock lost after WAL commit (fence #3, transaction)",
            );
            return rejected_result(
                err::LOCK_LOST,
                "authority lock lost after WAL commit; frame durable, retry after recovery returns committed",
                tx_id,
            );
        }
        let result = committed_result(revision, tx_id, false);
        self.tx_terminal
            .set(tx_id, fingerprint.to_string(), result.clone());
        for c in &canonical_commands {
            let cid = c.get("commandId").and_then(|v| v.as_str()).unwrap_or("");
            let cfp = c.get("fingerprint").and_then(|v| v.as_str()).unwrap_or("");
            self.terminal
                .set(cid, cfp.to_string(), committed_result(revision, cid, false));
        }
        let entry = self.make_undo_entry(
            tx_id,
            revision,
            &delta,
            &inverse,
            &affected_paths,
            &footprint_json,
            &state_before,
            &view,
        );
        self.undo_stack_mut(actor).push(entry);
        self.redo_stack_mut(actor).clear();
        result
    }

    // ---- 权限事件 ----------------------------------------------------------------

    fn permission_event(
        &mut self,
        action: &str,
        actor: &str,
        capability: &str,
    ) -> Result<u64, WalAppendError> {
        let rec = json!({
            "kind": "permission", "action": action, "actor": actor,
            "capability": capability, "epoch": self.permissions.epoch + 1
        });
        self.wal.append(&rec)?;
        if !self.fence_ok() {
            return Err(WalAppendError::lock_lost(
                "authority lock lost after permission append (fence #3)",
            ));
        }
        Ok(if action == "grant" {
            self.permissions.grant(actor, capability)
        } else {
            self.permissions.revoke(actor, capability)
        })
    }

    pub fn grant_permission(
        &mut self,
        actor: &str,
        capability: &str,
    ) -> Result<u64, WalAppendError> {
        self.permission_event("grant", actor, capability)
    }
    pub fn revoke_permission(
        &mut self,
        actor: &str,
        capability: &str,
    ) -> Result<u64, WalAppendError> {
        self.permission_event("revoke", actor, capability)
    }

    // ---- 恢复与 checkpoint --------------------------------------------------------

    fn reconstruct_base(
        &self,
        final_state: &Value,
        records: &[Value],
        before_revision: u64,
    ) -> Value {
        let mut s = final_state.clone();
        let mut later: Vec<&Value> = records
            .iter()
            .filter(|r| {
                matches!(
                    r.get("kind").and_then(|v| v.as_str()),
                    Some("commit") | Some("transaction")
                ) && r.get("revision").and_then(crate::as_int).unwrap_or(0)
                    >= before_revision as i64
            })
            .collect();
        later.sort_by_key(|r| {
            std::cmp::Reverse(r.get("revision").and_then(crate::as_int).unwrap_or(0))
        });
        for r in later {
            let inv = delta_from_json(r.get("inverseDelta").unwrap_or(&Value::Null));
            s = aether_core_types::apply_delta(&s, &inv);
        }
        s
    }

    fn rebuild_undo_for_commit(&mut self, rec: &Value, state_before: &Value) {
        let actor = rec
            .get("actor")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if let Some(undo_of) = rec.get("undoOf").and_then(|v| v.as_str()) {
            let stack = self.undo_stack_mut(&actor);
            if let Some(pos) = stack.iter().rposition(|e| e.command_id == undo_of) {
                let entry = stack.remove(pos);
                self.redo_stack_mut(&actor).push(entry);
            }
            return;
        }
        if let Some(redo_of) = rec.get("redoOf").and_then(|v| v.as_str()) {
            let stack = self.redo_stack_mut(&actor);
            if let Some(pos) = stack.iter().rposition(|e| e.command_id == redo_of) {
                stack.remove(pos);
            }
        }
        let delta = delta_from_json(rec.get("delta").unwrap_or(&Value::Null));
        let inverse = delta_from_json(rec.get("inverseDelta").unwrap_or(&Value::Null));
        let affected: Vec<Vec<String>> = rec
            .get("affectedPaths")
            .and_then(|a| a.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|p| {
                        p.as_array()
                            .map(|segs| {
                                segs.iter()
                                    .filter_map(|s| s.as_str().map(|s| s.to_string()))
                                    .collect()
                            })
                            .unwrap_or_default()
                    })
                    .collect()
            })
            .unwrap_or_default();
        let state_after = aether_core_types::apply_delta(state_before, &delta);
        let entry = self.make_undo_entry(
            rec.get("commandId").and_then(|v| v.as_str()).unwrap_or(""),
            rec.get("revision")
                .and_then(crate::as_int)
                .unwrap_or(0)
                .max(0) as u64,
            &delta,
            &inverse,
            &affected,
            rec.get("footprint")
                .unwrap_or(&json!({"read": [], "write": []})),
            state_before,
            &state_after,
        );
        self.undo_stack_mut(&actor).push(entry);
    }

    /// restoreFromRecords 语义：以最终状态+记录重建账本/历史/权限/Undo 索引。
    pub fn restore_from_records(
        &mut self,
        state: Value,
        revision: u64,
        records: &[Value],
        checkpoint_state: Option<&Value>,
    ) {
        self.state = state.clone();
        self.revision = revision;
        self.terminal.clear();
        self.tx_terminal.clear();
        self.history = Vec::new();
        self.delta_index.clear();
        self.undo_stacks.clear();
        self.redo_stacks.clear();
        if let Some(cp) = checkpoint_state {
            if let Some(perms) = cp.get("permissions") {
                self.permissions.restore_state(perms);
            }
            if let Some(arr) = cp.get("idempotency").and_then(|v| v.as_array()) {
                for e in arr {
                    let cid = e.get("commandId").and_then(|v| v.as_str()).unwrap_or("");
                    let fp = e.get("fingerprint").and_then(|v| v.as_str()).unwrap_or("");
                    let result = e.get("result").cloned().unwrap_or(Value::Null);
                    self.terminal.set(cid, fp.to_string(), result);
                }
            }
            if let Some(arr) = cp.get("txIdempotency").and_then(|v| v.as_array()) {
                for e in arr {
                    let tid = e
                        .get("transactionId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let fp = e.get("fingerprint").and_then(|v| v.as_str()).unwrap_or("");
                    let result = e.get("result").cloned().unwrap_or(Value::Null);
                    self.tx_terminal.set(tid, fp.to_string(), result);
                }
            }
            if let Some(undo) = cp.get("undo").and_then(|v| v.as_object()) {
                for (actor, entries) in undo {
                    let parsed: Vec<UndoEntry> = entries
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .map(deserialize_undo_entry)
                                .filter(|e| e.revision <= revision)
                                .collect()
                        })
                        .unwrap_or_default();
                    self.undo_stacks.push((actor.clone(), parsed));
                }
            }
            if let Some(redo) = cp.get("redo").and_then(|v| v.as_object()) {
                for (actor, entries) in redo {
                    let parsed: Vec<UndoEntry> = entries
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .map(deserialize_undo_entry)
                                .filter(|e| e.revision <= revision)
                                .collect()
                        })
                        .unwrap_or_default();
                    self.redo_stacks.push((actor.clone(), parsed));
                }
            }
        }
        let mut scratch: Option<Value> = None;
        for rec in records {
            match rec.get("kind").and_then(|v| v.as_str()) {
                Some("permission") => self.permissions.apply_record(rec),
                Some("decision") => {
                    let cid = rec.get("commandId").and_then(|v| v.as_str()).unwrap_or("");
                    let fp = rec
                        .get("fingerprint")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let result = rejected_result(
                        rec.get("code").and_then(|v| v.as_str()).unwrap_or(""),
                        rec.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                        cid,
                    );
                    self.terminal.set(cid, fp.to_string(), result);
                }
                Some("commit") => {
                    let rev = rec
                        .get("revision")
                        .and_then(crate::as_int)
                        .unwrap_or(0)
                        .max(0) as u64;
                    let cid = rec.get("commandId").and_then(|v| v.as_str()).unwrap_or("");
                    let fp = rec
                        .get("fingerprint")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    self.terminal
                        .set(cid, fp.to_string(), committed_result(rev, cid, false));
                    let fpj = rec
                        .get("footprint")
                        .cloned()
                        .unwrap_or_else(|| json!({"read": [], "write": []}));
                    self.set_history(HistoryEntry {
                        revision: rev,
                        write: fpj
                            .get("write")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default(),
                        read: fpj
                            .get("read")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default(),
                        command_id: cid.to_string(),
                        actor: rec
                            .get("actor")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                    });
                    let delta = delta_from_json(rec.get("delta").unwrap_or(&Value::Null));
                    self.delta_index.insert(rev, delta.clone());
                    if scratch.is_none() {
                        scratch = Some(self.reconstruct_base(&state, records, rev));
                    }
                    let before = scratch.clone().unwrap();
                    self.rebuild_undo_for_commit(rec, &before);
                    scratch = Some(aether_core_types::apply_delta(&before, &delta));
                }
                Some("transaction") => {
                    let rev = rec
                        .get("revision")
                        .and_then(crate::as_int)
                        .unwrap_or(0)
                        .max(0) as u64;
                    let tid = rec
                        .get("transactionId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let fp = rec
                        .get("fingerprint")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    self.tx_terminal
                        .set(tid, fp.to_string(), committed_result(rev, tid, false));
                    if let Some(cmds) = rec.get("commands").and_then(|v| v.as_array()) {
                        for c in cmds {
                            let cid = c.get("commandId").and_then(|v| v.as_str()).unwrap_or("");
                            let cfp = c.get("fingerprint").and_then(|v| v.as_str()).unwrap_or("");
                            self.terminal.set(
                                cid,
                                cfp.to_string(),
                                committed_result(rev, cid, false),
                            );
                        }
                    }
                    let fpj = rec
                        .get("footprint")
                        .cloned()
                        .unwrap_or_else(|| json!({"read": [], "write": []}));
                    self.set_history(HistoryEntry {
                        revision: rev,
                        write: fpj
                            .get("write")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default(),
                        read: fpj
                            .get("read")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default(),
                        command_id: tid.to_string(),
                        actor: rec
                            .get("actor")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                    });
                    let delta = delta_from_json(rec.get("delta").unwrap_or(&Value::Null));
                    self.delta_index.insert(rev, delta.clone());
                    if scratch.is_none() {
                        scratch = Some(self.reconstruct_base(&state, records, rev));
                    }
                    let before = scratch.clone().unwrap();
                    let inverse = delta_from_json(rec.get("inverseDelta").unwrap_or(&Value::Null));
                    let affected: Vec<Vec<String>> = rec
                        .get("affectedPaths")
                        .and_then(|a| a.as_array())
                        .map(|arr| {
                            arr.iter()
                                .map(|p| {
                                    p.as_array()
                                        .map(|segs| {
                                            segs.iter()
                                                .filter_map(|s| s.as_str().map(|s| s.to_string()))
                                                .collect()
                                        })
                                        .unwrap_or_default()
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let after = aether_core_types::apply_delta(&before, &delta);
                    let actor = rec
                        .get("actor")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let entry = self.make_undo_entry(
                        tid, rev, &delta, &inverse, &affected, &fpj, &before, &after,
                    );
                    self.undo_stack_mut(&actor).push(entry);
                    scratch = Some(after);
                }
                _ => {}
            }
        }
        self.write_blocked = false;
        self.write_blocked_reason = String::new();
    }

    /// CheckpointExecutorState 导出（形状照 TS：idempotency/txIdempotency/
    /// undo/redo/permissions；undo 未知字段原样保留）。
    pub fn export_checkpoint_state(&self) -> Value {
        let idempotency: Vec<Value> = self
            .terminal
            .order
            .iter()
            .filter_map(|id| {
                self.terminal.get(id).map(
                    |(fp, result)| json!({"commandId": id, "fingerprint": fp, "result": result}),
                )
            })
            .collect();
        let tx_idempotency: Vec<Value> = self
            .tx_terminal
            .order
            .iter()
            .filter_map(|id| {
                self.tx_terminal.get(id).map(|(fp, result)| {
                    json!({"transactionId": id, "fingerprint": fp, "result": result})
                })
            })
            .collect();
        let mut undo = Map::new();
        for (actor, stack) in &self.undo_stacks {
            undo.insert(
                actor.clone(),
                Value::Array(
                    stack
                        .iter()
                        .map(|e| serialize_undo_entry(e, false))
                        .collect(),
                ),
            );
        }
        let mut redo = Map::new();
        for (actor, stack) in &self.redo_stacks {
            redo.insert(
                actor.clone(),
                Value::Array(
                    stack
                        .iter()
                        .map(|e| serialize_undo_entry(e, true))
                        .collect(),
                ),
            );
        }
        json!({
            "idempotency": idempotency,
            "txIdempotency": tx_idempotency,
            "undo": undo,
            "redo": redo,
            "permissions": self.permissions.export_state()
        })
    }

    /// 镜像增量（TS getChangesSince 等价）。
    pub fn get_changes_since(&self, since_revision: u64) -> Value {
        if since_revision < self.history_floor || since_revision > self.revision {
            return json!({
                "resyncRequired": true, "revision": self.revision,
                "changes": [], "state": self.state()
            });
        }
        let mut changes = Vec::new();
        let mut r = since_revision + 1;
        while r <= self.revision {
            match self.delta_index.get(&r) {
                Some(d) => changes.push(json!({"revision": r, "delta": delta_to_json(d)})),
                None => {
                    return json!({
                        "resyncRequired": true, "revision": self.revision,
                        "changes": [], "state": self.state()
                    });
                }
            }
            r += 1;
        }
        json!({"resyncRequired": false, "revision": self.revision, "changes": changes})
    }
}

/// 记录重放：对基状态顺序应用 commit/transaction 的 delta（RESULT_RECORDED
/// 重放不重算命令逻辑，NAT-L1-12）。
pub fn replay_records(base: &Value, records: &[Value]) -> Value {
    let mut state = base.clone();
    for rec in records {
        if matches!(
            rec.get("kind").and_then(|v| v.as_str()),
            Some("commit") | Some("transaction")
        ) {
            let delta = delta_from_json(rec.get("delta").unwrap_or(&Value::Null));
            state = aether_core_types::apply_delta(&state, &delta);
        }
    }
    state
}

/// AetherError 转 SubmitResult 拒绝（辅助）。
pub fn error_result(e: &AetherError, command_id: &str) -> Value {
    rejected_result(&e.code, &e.message, command_id)
}

// ---- 测试（NAT-L1-03/04/05/06/07/11/12 + 21 条命令接受/拒绝路径） -----------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wal::{FileWalWriter, WalStart, GENESIS_HASH};
    use serde_json::json;

    fn empty_scene() -> Value {
        json!({
            "formatVersion": 2, "sceneId": "s1", "name": "S",
            "settings": {}, "entities": {}, "terrain": {"heights": {}}
        })
    }

    fn ex() -> Executor<MemoryWalWriter> {
        Executor::new(empty_scene(), MemoryWalWriter::new())
    }

    fn env(id: &str, base: u64, ty: &str, params: Value) -> Value {
        json!({"commandId": id, "actor": "owner", "baseRevision": base, "type": ty, "params": params})
    }

    fn create(id: &str, base: u64, entity: &str, name: &str) -> Value {
        env(
            id,
            base,
            "entity.create",
            json!({"entityId": entity, "name": name}),
        )
    }

    fn status(r: &Value) -> &str {
        r.get("status").and_then(|v| v.as_str()).unwrap_or("")
    }
    fn code(r: &Value) -> &str {
        r.get("code").and_then(|v| v.as_str()).unwrap_or("")
    }
    fn msg(r: &Value) -> &str {
        r.get("message").and_then(|v| v.as_str()).unwrap_or("")
    }

    fn racing_db() -> Value {
        let tuning = json!({
            "mass": 800, "engineForce": 5000, "brakeForce": 4000, "reverseForce": 2000,
            "maxSteerAngleDeg": 30, "suspensionStiffness": 40, "suspensionDampingRelaxation": 2,
            "suspensionDampingCompression": 2, "suspensionRestLength": 0.3, "wheelRadius": 0.35,
            "wheelBase": 2.6, "trackWidth": 1.6, "frictionSlip": 1.5, "centerOfMassY": 0
        });
        json!({
            "tracks": [{
                "id": "t1", "name": "Loop", "defaultLaps": 1,
                "checkpoints": [
                    {"id": "start", "position": {"x": 0, "y": 0, "z": 0}, "radius": 5},
                    {"id": "cp1", "position": {"x": 10, "y": 0, "z": 0}, "radius": 5},
                    {"id": "cp2", "position": {"x": 20, "y": 0, "z": 0}, "radius": 5}
                ]
            }],
            "vehicles": [{"id": "v1", "name": "Kart", "tuning": tuning}],
            "rules": {"defaultLaps": 1, "countdownSteps": 0, "maxRacers": 4}
        })
    }

    fn racing_setup(e: &mut Executor<MemoryWalWriter>) {
        let r = e.submit(&create("c-e1", 0, "e1", "Racer1"));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env(
            "c-entry",
            1,
            "component.set",
            json!({
                "entityId": "e1", "componentType": "RacingEntry",
                "fields": {"racerId": "r1", "vehicleId": "v1", "isAi": false}
            }),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env(
            "c-db",
            2,
            "racing.setDatabase",
            json!({"database": racing_db()}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env(
            "c-start",
            3,
            "racing.startRace",
            json!({"trackId": "t1"}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
    }

    // NAT-L1-03：幂等同 id 同指纹
    #[test]
    fn nat_l1_03_idempotent_same_fingerprint() {
        let mut e = ex();
        let r1 = e.submit(&create("c1", 0, "e1", "Hero"));
        assert_eq!(status(&r1), "committed");
        assert_eq!(r1.get("revision"), Some(&json!(1)));
        let r2 = e.submit(&create("c1", 0, "e1", "Hero"));
        assert_eq!(r1, r2);
        assert_eq!(e.revision(), 1);
        assert_eq!(e.wal().records.len(), 1);
    }

    // TD-050(2)：缺省 ID 注入——确定性生成器、WAL 存 canonical params、
    // 指纹按原始 params、幂等重提交不产生第二个实体。
    const TD050_UUID: &str = "11111111-1111-4111-8111-111111111111";

    fn td050_gen(
        ids: Vec<&str>,
    ) -> (
        impl FnMut() -> Result<String, AetherError>,
        std::rc::Rc<std::cell::Cell<usize>>,
    ) {
        let calls = std::rc::Rc::new(std::cell::Cell::new(0usize));
        let counter = calls.clone();
        let mut queue: std::collections::VecDeque<String> =
            ids.iter().map(|s| s.to_string()).collect();
        let gen = move || {
            counter.set(counter.get() + 1);
            queue
                .pop_front()
                .ok_or_else(|| AetherError::new(err::PERSISTENCE_FAULT, "test uuid queue empty"))
        };
        (gen, calls)
    }

    #[test]
    fn td050_default_id_injected_and_recorded() {
        let mut e = ex();
        let (gen, calls) = td050_gen(vec![TD050_UUID]);
        e.set_uuid_generator(gen);
        let original = json!({"name": "Auto", "tags": ["auto"]});
        let r = e.submit(&env("c-auto", 0, "entity.create", original.clone()));
        assert_eq!(status(&r), "committed", "{r}");
        assert_eq!(calls.get(), 1);
        let state = e.state();
        assert!(
            state["entities"].get(TD050_UUID).is_some(),
            "entity must exist under injected id: {state}"
        );
        let rec = &e.wal().records[0];
        assert_eq!(rec["params"]["entityId"], json!(TD050_UUID));
        assert_eq!(rec["params"]["name"], json!("Auto"));
        // 指纹按注入前原始 params（与 TS submit 同口径）
        assert_eq!(
            rec["fingerprint"],
            json!(command_fingerprint(
                "owner",
                "entity.create",
                &original,
                None
            ))
        );
        assert_eq!(rec["resultingStateHash"], json!(e.state_hash()));
    }

    #[test]
    fn td050_idempotent_resubmit_no_second_entity() {
        let mut e = ex();
        let (gen, calls) = td050_gen(vec![TD050_UUID]);
        e.set_uuid_generator(gen);
        let envelope = env("c-auto", 0, "entity.create", json!({"name": "Auto"}));
        let r1 = e.submit(&envelope);
        assert_eq!(status(&r1), "committed", "{r1}");
        let r2 = e.submit(&envelope);
        assert_eq!(r1, r2, "exact resubmit returns recorded result");
        assert_eq!(e.revision(), 1);
        assert_eq!(e.wal().records.len(), 1);
        assert_eq!(calls.get(), 1, "replay must not generate a second id");
        assert_eq!(e.state()["entities"].as_object().unwrap().len(), 1);
        // 同 commandId 但 params 改带显式 entityId（即便等于已注入值）：
        // 原始指纹不同 → IDEMPOTENCY_KEY_REUSE（证明指纹按原始 params）。
        let r3 = e.submit(&env(
            "c-auto",
            0,
            "entity.create",
            json!({"entityId": TD050_UUID, "name": "Auto"}),
        ));
        assert_eq!(code(&r3), err::IDEMPOTENCY_KEY_REUSE, "{r3}");
        // 新 commandId 显式占用已注入 id → ENTITY_EXISTS
        let r4 = e.submit(&create("c-dup", 1, TD050_UUID, "Impostor"));
        assert_eq!(code(&r4), err::ENTITY_EXISTS, "{r4}");
    }

    #[test]
    fn td050_non_string_entity_id_injected() {
        for bad in [
            json!(42),
            Value::Null,
            json!(true),
            json!({"x": 1}),
            json!([1]),
        ] {
            let mut e = ex();
            let (gen, _) = td050_gen(vec![TD050_UUID]);
            e.set_uuid_generator(gen);
            let r = e.submit(&env(
                "c-bad",
                0,
                "entity.create",
                json!({"entityId": bad, "name": "Bad Id"}),
            ));
            assert_eq!(status(&r), "committed", "entityId={bad}: {r}");
            assert!(e.state()["entities"].get(TD050_UUID).is_some());
            assert_eq!(e.wal().records[0]["params"]["entityId"], json!(TD050_UUID));
        }
        // 空字符串是 string：不注入，str 校验具名拒绝
        let mut e = ex();
        let (gen, calls) = td050_gen(vec![TD050_UUID]);
        e.set_uuid_generator(gen);
        let r = e.submit(&env(
            "c-empty",
            0,
            "entity.create",
            json!({"entityId": "", "name": "Empty"}),
        ));
        assert_eq!(code(&r), err::VALIDATION, "{r}");
        assert_eq!(calls.get(), 0, "empty string must not trigger injection");
    }

    #[test]
    fn td050_uuid_failure_fail_closed_transient() {
        let mut e = ex();
        e.set_uuid_generator(|| {
            Err(AetherError::new(
                err::PERSISTENCE_FAULT,
                "OS random source unavailable (injected)",
            ))
        });
        let hash_before = e.state_hash();
        let envelope = env("c-auto", 0, "entity.create", json!({"name": "Auto"}));
        let r = e.submit(&envelope);
        assert_eq!(code(&r), err::PERSISTENCE_FAULT, "{r}");
        assert_eq!(e.revision(), 0);
        assert_eq!(e.state_hash(), hash_before);
        assert!(
            e.wal().records.is_empty(),
            "transient failure writes no WAL"
        );
        assert!(
            !e.write_blocked,
            "entropy failure is transient, not write-block"
        );
        // 熵源恢复后同 commandId 重试成功（未入账本）
        let (gen, _) = td050_gen(vec![TD050_UUID]);
        e.set_uuid_generator(gen);
        let r2 = e.submit(&envelope);
        assert_eq!(status(&r2), "committed", "{r2}");
        assert!(e.state()["entities"].get(TD050_UUID).is_some());
    }

    /// TD-050(2) 残余：事务路径熵失败同样 fail-closed——整事务具名
    /// 拒绝、零 WAL、revision/hash 不变、非 write-block，熵源恢复后
    /// 同 transactionId 重试可提交（失败未入账本）。
    #[test]
    fn td050_transaction_entropy_failure_fail_closed() {
        let mut e = ex();
        e.set_uuid_generator(|| {
            Err(AetherError::new(
                err::PERSISTENCE_FAULT,
                "OS random source unavailable (injected)",
            ))
        });
        let hash_before = e.state_hash();
        let tx = json!({
            "transactionId": "tx-entropy", "actor": "owner", "baseRevision": 0,
            "commands": [
                {"commandId": "t1", "type": "entity.create", "params": {"name": "Tx Entropy"}},
                {"commandId": "t2", "type": "scene.setSetting", "params": {"key": "tx.entropy", "value": 1}}
            ]
        });
        let r = e.submit_transaction(&tx);
        assert_eq!(code(&r), err::PERSISTENCE_FAULT, "{r}");
        assert_eq!(e.revision(), 0);
        assert_eq!(e.state_hash(), hash_before);
        assert!(e.wal().records.is_empty(), "entropy failure writes no WAL");
        assert!(
            !e.write_blocked,
            "entropy failure is transient, not write-block"
        );
        let (gen, _) = td050_gen(vec![TD050_UUID]);
        e.set_uuid_generator(gen);
        let r2 = e.submit_transaction(&tx);
        assert_eq!(status(&r2), "committed", "{r2}");
        assert!(e.state()["entities"].get(TD050_UUID).is_some());
    }

    /// TD-050(2) 残余：非 string entityId 与非对象 params 两条注入
    /// 路径的熵失败同样具名拒绝（PERSISTENCE_FAULT），不降级为
    /// 低质量随机、不产生部分状态。
    #[test]
    fn td050_nonstring_id_entropy_failure_fail_closed() {
        let mut e = ex();
        e.set_uuid_generator(|| {
            Err(AetherError::new(
                err::PERSISTENCE_FAULT,
                "OS random source unavailable (injected)",
            ))
        });
        let hash_before = e.state_hash();
        // entityId 为数字 → 注入路径
        let r = e.submit(&env(
            "c-num-id",
            0,
            "entity.create",
            json!({"name": "Num", "entityId": 123}),
        ));
        assert_eq!(code(&r), err::PERSISTENCE_FAULT, "{r}");
        // params 非对象 → 注入路径（TS {...params} 展开等价分支）
        let r2 = e.submit(&env("c-scalar", 0, "entity.create", json!(42)));
        assert_eq!(code(&r2), err::PERSISTENCE_FAULT, "{r2}");
        assert_eq!(e.revision(), 0);
        assert_eq!(e.state_hash(), hash_before);
        assert!(e.wal().records.is_empty());
        assert!(!e.write_blocked);
        // 熵源恢复后：数字 entityId 路径注入成功并提交；
        // 非对象 params 路径注入后走具名 VALIDATION_ERROR（name 缺失），
        // 证明失败点在熵而非校验顺序被掩盖。
        let (gen, _) = td050_gen(vec![TD050_UUID, "22222222-2222-4222-8222-222222222222"]);
        e.set_uuid_generator(gen);
        let r3 = e.submit(&env(
            "c-num-id",
            0,
            "entity.create",
            json!({"name": "Num", "entityId": 123}),
        ));
        assert_eq!(status(&r3), "committed", "{r3}");
        let r4 = e.submit(&env("c-scalar", 1, "entity.create", json!(42)));
        assert_eq!(code(&r4), err::VALIDATION, "{r4}");
    }

    #[test]
    fn td050_transaction_default_id() {
        let mut e = ex();
        let (gen, calls) = td050_gen(vec![TD050_UUID]);
        e.set_uuid_generator(gen);
        let tx = json!({
            "transactionId": "tx-auto", "actor": "owner", "baseRevision": 0,
            "commands": [
                {"commandId": "t1", "type": "entity.create", "params": {"name": "Tx Auto"}},
                {"commandId": "t2", "type": "scene.setSetting", "params": {"key": "tx.auto", "value": 1}}
            ]
        });
        let r = e.submit_transaction(&tx);
        assert_eq!(status(&r), "committed", "{r}");
        assert_eq!(calls.get(), 1);
        let rec = &e.wal().records[0];
        assert_eq!(rec["kind"], json!("transaction"));
        assert_eq!(rec["commands"][0]["params"]["entityId"], json!(TD050_UUID));
        // 每命令指纹按原始 params（TS canonicalCommands 同口径）
        assert_eq!(
            rec["commands"][0]["fingerprint"],
            json!(command_fingerprint(
                "owner",
                "entity.create",
                &json!({"name": "Tx Auto"}),
                None
            ))
        );
        assert!(e.state()["entities"].get(TD050_UUID).is_some());
        // 事务精确重放：账本命中，不再注入
        let r2 = e.submit_transaction(&tx);
        assert_eq!(status(&r2), "committed", "{r2}");
        assert_eq!(e.revision(), 1);
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn td050_replay_no_reinject() {
        let mut e = ex();
        let (gen, _) = td050_gen(vec![TD050_UUID]);
        e.set_uuid_generator(gen);
        let envelope = env("c-auto", 0, "entity.create", json!({"name": "Auto"}));
        let r = e.submit(&envelope);
        assert_eq!(status(&r), "committed", "{r}");
        let records = e.wal().records.clone();
        // WAL 重放（delta 应用）不重算命令：哈希与提交时逐字一致
        let replayed = replay_records(&empty_scene(), &records);
        assert_eq!(
            aether_core_types::state_hash(&replayed),
            e.state_hash(),
            "replay must reproduce the committed hash"
        );
        // 恢复后重提交：账本命中，生成器零调用，ID 不变
        let mut restored = Executor::new(empty_scene(), MemoryWalWriter::new());
        let (gen2, calls2) = td050_gen(vec![]);
        restored.set_uuid_generator(gen2);
        restored.restore_from_records(replayed, 1, &records, None);
        let r2 = restored.submit(&envelope);
        assert_eq!(status(&r2), "committed", "{r2}");
        assert_eq!(calls2.get(), 0, "restore+resubmit must not inject");
        assert_eq!(restored.revision(), 1);
        assert!(restored.state()["entities"].get(TD050_UUID).is_some());
    }

    #[test]
    fn td050_os_uuid_is_v4_and_unique() {
        let a = os_random_uuid().expect("urandom available on Linux test host");
        let b = os_random_uuid().expect("urandom available on Linux test host");
        assert_ne!(a, b);
        for u in [&a, &b] {
            assert_eq!(u.len(), 36, "{u}");
            let bytes = u.as_bytes();
            assert_eq!(bytes[14], b'4', "version nibble: {u}");
            assert!(
                matches!(bytes[19], b'8' | b'9' | b'a' | b'b'),
                "variant: {u}"
            );
            assert_eq!(
                format_uuid_v4([0; 16]),
                "00000000-0000-4000-8000-000000000000"
            );
        }
    }

    // NAT-L1-04：幂等同 id 异指纹
    #[test]
    fn nat_l1_04_idempotency_key_reuse() {
        let mut e = ex();
        e.submit(&create("c1", 0, "e1", "Hero"));
        let hash = e.state_hash();
        let r = e.submit(&create("c1", 0, "e1", "Other"));
        assert_eq!(code(&r), err::IDEMPOTENCY_KEY_REUSE);
        assert_eq!(e.state_hash(), hash);
        assert_eq!(e.revision(), 1);
    }

    // NAT-L1-05：事务原子性
    #[test]
    fn nat_l1_05_transaction_atomicity() {
        let mut e = ex();
        let hash = e.state_hash();
        let tx = json!({
            "transactionId": "tx1", "actor": "owner", "baseRevision": 0,
            "commands": [
                {"commandId": "t1", "type": "entity.create", "params": {"entityId": "e1", "name": "A"}},
                {"commandId": "t2", "type": "entity.rename", "params": {"entityId": "missing", "name": "B"}}
            ]
        });
        let r = e.submit_transaction(&tx);
        assert_eq!(status(&r), "rejected");
        assert_eq!(code(&r), err::UNKNOWN_ENTITY);
        assert_eq!(e.state_hash(), hash);
        assert_eq!(e.revision(), 0);
        // WAL 无半帧：只有每命令一条 decision，无 commit/transaction 帧。
        assert!(e
            .wal()
            .records
            .iter()
            .all(|rec| rec.get("kind") == Some(&json!("decision"))));
        assert_eq!(e.wal().records.len(), 2);
        // 同 tx 重试返回同一终局结果。
        let r2 = e.submit_transaction(&tx);
        assert_eq!(r, r2);
        // 成功事务单帧提交。
        let tx2 = json!({
            "transactionId": "tx2", "actor": "owner", "baseRevision": 0,
            "commands": [
                {"commandId": "t3", "type": "entity.create", "params": {"entityId": "e1", "name": "A"}},
                {"commandId": "t4", "type": "entity.rename", "params": {"entityId": "e1", "name": "B"}}
            ]
        });
        let r3 = e.submit_transaction(&tx2);
        assert_eq!(status(&r3), "committed", "{r3}");
        assert_eq!(e.revision(), 1);
        assert_eq!(e.state()["entities"]["e1"]["name"], json!("B"));
        let tx_frames = e
            .wal()
            .records
            .iter()
            .filter(|rec| rec.get("kind") == Some(&json!("transaction")))
            .count();
        assert_eq!(tx_frames, 1);
        // 事务内命令 id 幂等命中终局。
        let r4 = e.submit(&env(
            "t3",
            1,
            "entity.create",
            json!({"entityId": "e1", "name": "A"}),
        ));
        assert_eq!(status(&r4), "committed");
        assert_eq!(e.revision(), 1);
    }

    // NAT-L1-06：重基成功/失败
    #[test]
    fn nat_l1_06_rebase_and_conflict() {
        let mut e = ex();
        e.submit(&create("c1", 0, "e1", "Hero")); // rev1
        e.submit(&env(
            "c2",
            1,
            "scene.setSetting",
            json!({"key": "k", "value": 1}),
        )); // rev2
            // 旧 base、足迹不重叠 -> rebased 提交。
        let r = e.submit(&env(
            "c3",
            1,
            "entity.rename",
            json!({"entityId": "e1", "name": "Renamed"}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        assert_eq!(r.get("rebased"), Some(&json!(true)));
        assert_eq!(e.revision(), 3);
        // 旧 base、写足迹重叠 -> CONFLICT。
        let r = e.submit(&env(
            "c4",
            1,
            "entity.rename",
            json!({"entityId": "e1", "name": "Again"}),
        ));
        assert_eq!(code(&r), err::CONFLICT, "{r}");
        // 只读重叠 -> STALE_READ（setTags 读 existence；介入写入为 rename 的 name 字段）。
        let r = e.submit(&env(
            "c5",
            2,
            "entity.setTags",
            json!({"entityId": "e1", "tags": ["x"]}),
        ));
        assert_eq!(code(&r), err::STALE_READ, "{r}");
        // 当前 base 正常提交无 rebased 标记。
        let r = e.submit(&env(
            "c6",
            3,
            "entity.setTags",
            json!({"entityId": "e1", "tags": ["x"]}),
        ));
        assert_eq!(status(&r), "committed");
        assert!(r.get("rebased").is_none());
    }

    // NAT-L1-07：权限线性化
    #[test]
    fn nat_l1_07_permission_linearization() {
        let mut e = ex();
        let denied = e.submit(&json!({
            "commandId": "p1", "actor": "mallory", "baseRevision": 0,
            "type": "entity.create", "params": {"entityId": "e1", "name": "A"}
        }));
        assert_eq!(code(&denied), err::PERMISSION_DENIED);
        let epoch = e.grant_permission("mallory", "scene.edit").unwrap();
        assert_eq!(epoch, 1);
        let ok = e.submit(&json!({
            "commandId": "p2", "actor": "mallory", "baseRevision": 0,
            "type": "entity.create", "params": {"entityId": "e1", "name": "A"}
        }));
        assert_eq!(status(&ok), "committed", "{ok}");
        let epoch = e.revoke_permission("mallory", "scene.edit").unwrap();
        assert_eq!(epoch, 2);
        let revoked = e.submit(&json!({
            "commandId": "p3", "actor": "mallory", "baseRevision": 1,
            "type": "entity.rename", "params": {"entityId": "e1", "name": "B"}
        }));
        assert_eq!(code(&revoked), err::PERMISSION_REVOKED);
        // CommitRecord/DecisionRecord 记录的 permissionEpoch 与事件序一致。
        let commit = e
            .wal()
            .records
            .iter()
            .find(|r| r.get("kind") == Some(&json!("commit")))
            .unwrap();
        assert_eq!(commit.get("permissionEpoch"), Some(&json!(1)));
        let decision = e
            .wal()
            .records
            .iter()
            .rev()
            .find(|r| r.get("kind") == Some(&json!("decision")))
            .unwrap();
        assert_eq!(decision.get("permissionEpoch"), Some(&json!(2)));
    }

    // NAT-L1-11：未移植命令
    #[test]
    fn nat_l1_11_unknown_command() {
        let mut e = ex();
        let hash = e.state_hash();
        let r = e.submit(&env(
            "u1",
            0,
            "graph.save",
            json!({"graphId": "g1", "graph": {}}),
        ));
        assert_eq!(code(&r), err::UNKNOWN_COMMAND);
        assert_eq!(e.state_hash(), hash);
        assert_eq!(e.wal().records.len(), 1);
        assert_eq!(e.wal().records[0].get("kind"), Some(&json!("decision")));
        // 终局入账：同 id 重试返回同一拒绝，不再写 WAL。
        let r2 = e.submit(&env(
            "u1",
            0,
            "graph.save",
            json!({"graphId": "g1", "graph": {}}),
        ));
        assert_eq!(r, r2);
        assert_eq!(e.wal().records.len(), 1);
    }

    // NAT-L1-12：重放一致（RESULT_RECORDED：重放记录 delta，不重算命令逻辑）
    #[test]
    fn nat_l1_12_replay_consistency() {
        let mut e = ex();
        racing_setup(&mut e);
        e.submit(&env(
            "cp1",
            4,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "cp1", "atStep": 10}),
        ));
        e.submit(&env(
            "cp2",
            5,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "cp2", "atStep": 18}),
        ));
        e.submit(&env(
            "cp3",
            6,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "start", "atStep": 25}),
        ));
        e.submit(&env(
            "bad",
            7,
            "entity.rename",
            json!({"entityId": "nope", "name": "X"}),
        ));
        let records = e.wal().records.clone();
        let replayed = replay_records(&empty_scene(), &records);
        assert_eq!(
            aether_core_types::canonical_stringify(&replayed),
            aether_core_types::canonical_stringify(&e.state())
        );
        // 恢复后幂等账本收敛：重试已提交命令返回 committed 且 revision 不增。
        let mut e2 = ex();
        e2.restore_from_records(e.state(), e.revision(), &records, None);
        assert_eq!(e2.state_hash(), e.state_hash());
        let r = e2.submit(&env(
            "cp3",
            6,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "start", "atStep": 25}),
        ));
        assert_eq!(status(&r), "committed");
        assert_eq!(e2.revision(), e.revision());
        let r = e2.submit(&env(
            "bad",
            7,
            "entity.rename",
            json!({"entityId": "nope", "name": "X"}),
        ));
        assert_eq!(code(&r), err::UNKNOWN_ENTITY);
    }

    #[test]
    fn envelope_revision_rules() {
        let mut e = ex();
        // baseRevision 缺省 = 当前。
        let r = e.submit(
            &json!({"commandId": "m1", "actor": "owner", "type": "entity.create",
            "params": {"entityId": "e1", "name": "A"}}),
        );
        assert_eq!(status(&r), "committed", "{r}");
        assert_eq!(e.wal().records[0].get("baseRevision"), Some(&json!(0)));
        // 未来 base -> INVALID_REVISION 终局。
        let r = e.submit(&env(
            "m2",
            99,
            "entity.rename",
            json!({"entityId": "e1", "name": "B"}),
        ));
        assert_eq!(code(&r), err::INVALID_REVISION);
        // floor 以下 -> RESYNC_REQUIRED 瞬时（不入账本，同 id 可重试）。
        e.set_history_floor(1);
        let r = e.submit(&env(
            "m3",
            0,
            "entity.rename",
            json!({"entityId": "e1", "name": "B"}),
        ));
        assert_eq!(code(&r), err::RESYNC_REQUIRED);
        let r = e.submit(&env(
            "m3",
            1,
            "entity.rename",
            json!({"entityId": "e1", "name": "B"}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
    }

    #[test]
    fn footprint_declared_and_preconditions() {
        let mut e = ex();
        e.submit(&create("c1", 0, "e1", "Hero"));
        let mut bad = env(
            "f1",
            1,
            "entity.rename",
            json!({"entityId": "e1", "name": "X"}),
        );
        bad["declaredWriteSet"] = json!([{"kind": "existence", "entityId": "e1"}]);
        let r = e.submit(&bad);
        assert_eq!(code(&r), err::FOOTPRINT_INCOMPLETE);
        let mut good = env(
            "f2",
            1,
            "entity.rename",
            json!({"entityId": "e1", "name": "X"}),
        );
        good["declaredWriteSet"] = json!([{"kind": "entity", "entityId": "e1"}]);
        good["declaredReadSet"] = json!([{"kind": "entity", "entityId": "e1"}]);
        let r = e.submit(&good);
        assert_eq!(status(&r), "committed", "{r}");
        let mut pre = env(
            "f3",
            2,
            "entity.rename",
            json!({"entityId": "e1", "name": "Y"}),
        );
        pre["preconditions"] = json!([{"kind": "fieldEquals", "entityId": "e1", "componentType": "@entity", "field": "name", "value": "Z"}]);
        let r = e.submit(&pre);
        assert_eq!(code(&r), err::PRECONDITION_FAILED);
        let mut pre2 = env(
            "f4",
            2,
            "entity.rename",
            json!({"entityId": "e1", "name": "Y"}),
        );
        pre2["preconditions"] = json!([
            {"kind": "fieldEquals", "entityId": "e1", "componentType": "@entity", "field": "name", "value": "X"},
            {"kind": "entityExists", "entityId": "e1"},
            {"kind": "entityAbsent", "entityId": "ghost"}
        ]);
        let r = e.submit(&pre2);
        assert_eq!(status(&r), "committed", "{r}");
    }

    #[test]
    fn persistence_fault_blocks_writes() {
        let mut e = ex();
        e.wal_mut().fail_next(WalAppendError::fault("disk full"));
        let r = e.submit(&create("c1", 0, "e1", "A"));
        assert_eq!(code(&r), err::PERSISTENCE_FAULT);
        assert!(e.write_blocked);
        let r = e.submit(&create("c1", 0, "e1", "A"));
        assert_eq!(code(&r), err::WRITE_BLOCKED);
        e.clear_write_blocked();
        let r = e.submit(&create("c1", 0, "e1", "A"));
        assert_eq!(status(&r), "committed", "{r}");
    }

    #[test]
    fn fence_loss_after_commit_converges_via_recovery() {
        let mut e = ex();
        e.set_fence_check(|| false);
        let r = e.submit(&create("c1", 0, "e1", "A"));
        assert_eq!(code(&r), err::LOCK_LOST);
        assert!(e.write_blocked);
        // 帧已落盘：恢复后同 id 重试返回 committed（恰一提交）。
        let records = e.wal().records.clone();
        let state = replay_records(&empty_scene(), &records);
        let mut e2 = ex();
        e2.restore_from_records(state, 1, &records, None);
        let r = e2.submit(&create("c1", 0, "e1", "A"));
        assert_eq!(status(&r), "committed");
        assert_eq!(e2.revision(), 1);
    }

    #[test]
    fn checkpoint_round_trip() {
        let mut e = ex();
        e.submit(&create("c1", 0, "e1", "A"));
        e.grant_permission("bob", "scene.edit").unwrap();
        e.submit(&env(
            "c2",
            1,
            "entity.rename",
            json!({"entityId": "e1", "name": "B"}),
        ));
        let cp = e.export_checkpoint_state();
        assert_eq!(cp["permissions"]["epoch"], json!(1));
        assert_eq!(cp["idempotency"].as_array().unwrap().len(), 2);
        assert_eq!(cp["undo"]["owner"].as_array().unwrap().len(), 2);
        let mut e2 = ex();
        e2.restore_from_records(e.state(), e.revision(), &[], Some(&cp));
        assert_eq!(e2.permissions.epoch, 1);
        assert!(e2.permissions.has("bob", "scene.edit"));
        let cp2 = e2.export_checkpoint_state();
        assert_eq!(
            aether_core_types::canonical_stringify(&cp["idempotency"]),
            aether_core_types::canonical_stringify(&cp2["idempotency"])
        );
        assert_eq!(
            aether_core_types::canonical_stringify(&cp["undo"]),
            aether_core_types::canonical_stringify(&cp2["undo"])
        );
        let r = e2.submit(&create("c1", 0, "e1", "A"));
        assert_eq!(status(&r), "committed");
        assert_eq!(e2.revision(), 2);
    }

    // ---- 21 条命令接受/拒绝路径 -------------------------------------------

    #[test]
    fn cmd_entity_create_paths() {
        let mut e = ex();
        let r = e.submit(&env(
            "a1",
            0,
            "entity.create",
            json!({"entityId": "e1", "name": "A", "tags": ["t"],
            "components": {"Light": {"intensity": 2}}}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        let ent = &e.state()["entities"]["e1"];
        assert_eq!(
            ent["components"]["Transform"]["scale"],
            json!({"x": 1, "y": 1, "z": 1})
        );
        assert_eq!(ent["components"]["Light"]["color"], json!("#ffffff"));
        assert_eq!(ent["components"]["Light"]["intensity"], json!(2));
        let r = e.submit(&create("a2", 1, "e1", "Dup"));
        assert_eq!(code(&r), err::ENTITY_EXISTS);
        // 缺失 entityId：TD-050 后与 TS 一致注入 UUID 并提交
        // （旧断言 VALIDATION_ERROR 为 A2 登记分叉，已由注入语义取代）。
        let r = e.submit(&env("a3", 1, "entity.create", json!({"name": "NoId"})));
        assert_eq!(status(&r), "committed", "{r}");
        let injected = e.wal().records.last().unwrap()["params"]["entityId"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(injected.len(), 36);
        assert!(e.state()["entities"].get(&injected).is_some());
        let r = e.submit(&env(
            "a4",
            2,
            "entity.create",
            json!({"entityId": "e2", "name": "B", "parentId": "ghost"}),
        ));
        assert_eq!(code(&r), err::UNKNOWN_ENTITY);
    }

    #[test]
    fn cmd_entity_delete_reparents_children() {
        let mut e = ex();
        e.submit(&create("a1", 0, "p", "P"));
        e.submit(&env(
            "a2",
            1,
            "entity.create",
            json!({"entityId": "c", "name": "C", "parentId": "p"}),
        ));
        let r = e.submit(&env("a3", 2, "entity.delete", json!({"entityId": "p"})));
        assert_eq!(status(&r), "committed");
        assert_eq!(e.state()["entities"]["c"]["parentId"], Value::Null);
        let r = e.submit(&env("a4", 3, "entity.delete", json!({"entityId": "p"})));
        assert_eq!(code(&r), err::UNKNOWN_ENTITY);
        e.submit(&env(
            "a5",
            3,
            "entity.setFlags",
            json!({"entityId": "c", "locked": true}),
        ));
        let r = e.submit(&env("a6", 4, "entity.delete", json!({"entityId": "c"})));
        assert_eq!(code(&r), err::VALIDATION);
        assert!(msg(&r).contains("is locked"));
    }

    #[test]
    fn cmd_entity_rename_setparent_settags_setflags() {
        let mut e = ex();
        e.submit(&create("a1", 0, "e1", "A"));
        e.submit(&create("a2", 1, "e2", "B"));
        let r = e.submit(&env(
            "a3",
            2,
            "entity.rename",
            json!({"entityId": "e1", "name": ""}),
        ));
        assert_eq!(code(&r), err::VALIDATION);
        let r = e.submit(&env(
            "a4",
            2,
            "entity.setParent",
            json!({"entityId": "e1", "parentId": "e2"}),
        ));
        assert_eq!(status(&r), "committed");
        let r = e.submit(&env(
            "a5",
            3,
            "entity.setParent",
            json!({"entityId": "e2", "parentId": "e1"}),
        ));
        assert_eq!(code(&r), err::VALIDATION);
        assert_eq!(msg(&r), "parent cycle");
        let r = e.submit(&env("a6", 3, "entity.setParent", json!({"entityId": "e1"})));
        assert_eq!(msg(&r), "parentId must be string|null");
        let r = e.submit(&env(
            "a7",
            3,
            "entity.setTags",
            json!({"entityId": "e1", "tags": ["x", 1]}),
        ));
        assert_eq!(msg(&r), "tags must be string[]");
        let r = e.submit(&env(
            "a8",
            3,
            "entity.setTags",
            json!({"entityId": "e1", "tags": ["x"]}),
        ));
        assert_eq!(status(&r), "committed");
        let r = e.submit(&env("a9", 4, "entity.setFlags", json!({"entityId": "e1"})));
        assert_eq!(
            msg(&r),
            "setFlags requires at least one of visible/locked/layer"
        );
        let r = e.submit(&env(
            "a10",
            4,
            "entity.setFlags",
            json!({"entityId": "e1", "visible": false, "layer": "L2"}),
        ));
        assert_eq!(status(&r), "committed");
        assert_eq!(e.state()["entities"]["e1"]["layer"], json!("L2"));
    }

    #[test]
    fn cmd_component_set_remove() {
        let mut e = ex();
        e.submit(&create("a1", 0, "e1", "A"));
        let r = e.submit(&env(
            "a2",
            1,
            "component.set",
            json!({"entityId": "e1", "componentType": "Transform",
            "fields": {"position": {"x": 1, "y": 2, "z": 3}}}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        assert_eq!(
            e.state()["entities"]["e1"]["components"]["Transform"]["position"]["y"],
            json!(2)
        );
        let r = e.submit(&env(
            "a3",
            2,
            "component.set",
            json!({"entityId": "e1", "componentType": "Transform",
            "fields": {"position": {"x": 1}}}),
        ));
        assert_eq!(code(&r), err::VALIDATION);
        assert!(msg(&r).contains("must be a vec3"));
        let r = e.submit(&env(
            "a4",
            2,
            "component.set",
            json!({"entityId": "e1", "componentType": "Camera",
            "fields": {"fov": 200}}),
        ));
        assert!(msg(&r).contains("above max 179"));
        // Animator 深校验：currentState 不在状态机内。
        let r = e.submit(&env(
            "a5",
            2,
            "component.set",
            json!({"entityId": "e1", "componentType": "Animator",
            "fields": {"currentState": "Run"}}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env(
            "a6",
            3,
            "component.set",
            json!({"entityId": "e1", "componentType": "Animator",
            "fields": {"stateMachine": {"initialState": "Idle", "parameters": [],
                "states": [{"name": "Idle", "clip": "idle"}], "transitions": []}}}),
        ));
        assert_eq!(code(&r), err::VALIDATION);
        assert!(msg(&r).contains("is not a state of the state machine"));
        // 深校验未移植组件具名拒绝（矩阵限制）。
        let r = e.submit(&env(
            "a7",
            3,
            "component.set",
            json!({"entityId": "e1", "componentType": "RpgActor",
            "fields": {"level": 2}}),
        ));
        assert_eq!(code(&r), err::VALIDATION);
        assert!(msg(&r).contains("not ported in A2"));
        let r = e.submit(&env(
            "a8",
            3,
            "component.remove",
            json!({"entityId": "e1", "componentType": "Animator"}),
        ));
        assert_eq!(status(&r), "committed");
        assert!(e.state()["entities"]["e1"]["components"]
            .get("Animator")
            .is_none());
        let r = e.submit(&env(
            "a9",
            4,
            "component.remove",
            json!({"entityId": "ghost", "componentType": "Animator"}),
        ));
        assert_eq!(code(&r), err::UNKNOWN_ENTITY);
    }

    #[test]
    fn cmd_scene_setting_counter_terrain() {
        let mut e = ex();
        let r = e.submit(&env(
            "a1",
            0,
            "scene.setSetting",
            json!({"key": "k", "value": {"n": 1}}),
        ));
        assert_eq!(status(&r), "committed");
        let r = e.submit(&env(
            "a2",
            1,
            "scene.setSetting",
            json!({"key": "rpg", "value": {}}),
        ));
        assert_eq!(code(&r), err::VALIDATION);
        let r = e.submit(&env(
            "a3",
            1,
            "scene.incrementCounter",
            json!({"key": "count"}),
        ));
        assert_eq!(status(&r), "committed");
        assert_eq!(e.state()["settings"]["count"], json!(1));
        e.submit(&env(
            "a4",
            2,
            "scene.incrementCounter",
            json!({"key": "count", "by": 2.5}),
        ));
        assert_eq!(e.state()["settings"]["count"], json!(3.5));
        let r = e.submit(&env("a5", 3, "scene.incrementCounter", json!({"key": "k"})));
        assert_eq!(msg(&r), "setting k is not a number");
        let r = e.submit(&env(
            "a6",
            3,
            "terrain.setHeight",
            json!({"x0": 0, "z0": 0, "x1": 1, "z1": 1, "height": 7}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        assert_eq!(e.state()["terrain"]["heights"]["1,1"], json!(7));
        let mut pre = env(
            "a7",
            4,
            "terrain.setHeight",
            json!({"x0": 0, "z0": 0, "x1": 0, "z1": 0, "height": 9}),
        );
        pre["preconditions"] =
            json!([{"kind": "terrainHeightEquals", "x": 0.5, "z": 0.5, "value": 7}]);
        let r = e.submit(&pre);
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env(
            "a8",
            5,
            "terrain.setHeight",
            json!({"x0": 0, "z0": 0, "x1": 0, "z1": 0}),
        ));
        assert_eq!(code(&r), err::VALIDATION);
    }

    #[test]
    fn cmd_animation_paths() {
        let mut e = ex();
        e.submit(&create("a1", 0, "e1", "A"));
        let r = e.submit(&env(
            "a2",
            1,
            "animation.setState",
            json!({"entityId": "e1", "state": "Run"}),
        ));
        assert!(msg(&r).contains("has no Animator component"));
        let sm = json!({
            "initialState": "Idle",
            "parameters": [{"name": "speed", "type": "float", "default": 0}, {"name": "jump", "type": "trigger", "default": false}],
            "states": [{"name": "Idle", "clip": "idle"}, {"name": "Run", "clip": "run"}],
            "transitions": [{"from": "Idle", "to": "Run", "conditions": [{"param": "speed", "op": ">", "value": 1}]}]
        });
        let r = e.submit(&env(
            "a3",
            1,
            "component.set",
            json!({"entityId": "e1", "componentType": "Animator",
            "fields": {"stateMachine": sm, "currentState": "Idle"}}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env(
            "a4",
            2,
            "animation.setState",
            json!({"entityId": "e1", "state": "Fly"}),
        ));
        assert!(msg(&r).contains("is not defined in the entity's state machine"));
        let r = e.submit(&env(
            "a5",
            2,
            "animation.setState",
            json!({"entityId": "e1", "state": "Run"}),
        ));
        assert_eq!(status(&r), "committed");
        let r = e.submit(&env(
            "a6",
            3,
            "animation.setParameter",
            json!({"entityId": "e1", "name": "speed", "value": true}),
        ));
        assert!(msg(&r).contains("is float; value must be a number"));
        let r = e.submit(&env(
            "a7",
            3,
            "animation.setParameter",
            json!({"entityId": "e1", "name": "speed", "value": 2.5}),
        ));
        assert_eq!(status(&r), "committed");
        assert_eq!(
            e.state()["entities"]["e1"]["components"]["Animator"]["parameters"]["speed"],
            json!(2.5)
        );
        let r = e.submit(&env(
            "a8",
            4,
            "animation.setParameter",
            json!({"entityId": "e1", "name": "nope", "value": 1}),
        ));
        assert!(msg(&r).contains("is not defined in the entity's state machine"));
        let r = e.submit(&env(
            "a9",
            4,
            "animation.setPlayback",
            json!({"entityId": "e1", "speed": -1}),
        ));
        assert!(msg(&r).contains("Animator.speed must be a number >= 0"));
        let r = e.submit(&env(
            "a10",
            4,
            "animation.setPlayback",
            json!({"entityId": "e1", "playing": false, "speed": 2}),
        ));
        assert_eq!(status(&r), "committed");
    }

    #[test]
    fn cmd_racing_full_flow() {
        let mut e = ex();
        let r = e.submit(&env("r0", 0, "racing.startRace", json!({"trackId": "t1"})));
        assert!(msg(&r).starts_with("RACING_NOT_INITIALIZED"), "{r}");
        racing_setup(&mut e);
        let r = e.submit(&env(
            "r1",
            4,
            "racing.setDatabase",
            json!({"database": racing_db()}),
        ));
        assert!(msg(&r).starts_with("RACING_RACE_ACTIVE"), "{r}");
        // 顺序强制：跳过 cp1 先过 cp2 -> OUT_OF_ORDER。
        let r = e.submit(&env(
            "r2",
            4,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "cp2", "atStep": 5}),
        ));
        assert!(msg(&r).starts_with("RACING_CHECKPOINT_OUT_OF_ORDER"), "{r}");
        // 起点线重复触发是幂等 duplicate（TS 语义），提交成功且无进展变化。
        let r = e.submit(&env(
            "r2b",
            4,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "start", "atStep": 5}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        assert_eq!(
            e.state()["settings"]["racing"]["race"]["racers"][0]["nextCheckpoint"],
            json!(1)
        );
        let r = e.submit(&env(
            "r3",
            5,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "cp1", "atStep": 10}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        // 步寻址时钟回退。
        let r = e.submit(&env(
            "r4",
            6,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "start", "atStep": 9}),
        ));
        assert!(msg(&r).starts_with("RACING_STEP_REGRESSION"), "{r}");
        // 重生。
        let r = e.submit(&env("r5", 6, "racing.respawn", json!({"racerId": "ghost"})));
        assert!(msg(&r).starts_with("RACING_RACER_NOT_FOUND"), "{r}");
        let r = e.submit(&env("r6", 6, "racing.respawn", json!({"racerId": "r1"})));
        assert_eq!(status(&r), "committed");
        // 暂停/恢复。
        let r = e.submit(&env("r7", 7, "racing.pause", json!({"atStep": 12})));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env("r8", 8, "racing.pause", json!({"atStep": 12})));
        assert!(msg(&r).starts_with("RACING_INVALID_PHASE"), "{r}");
        let r = e.submit(&env(
            "r9",
            8,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "start", "atStep": 12}),
        ));
        assert!(msg(&r).starts_with("RACING_RACE_NOT_RUNNING"), "{r}");
        let r = e.submit(&env("r10", 8, "racing.resume", json!({"atStep": 12})));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env("r11", 9, "racing.resume", json!({"atStep": 12})));
        assert!(msg(&r).starts_with("RACING_INVALID_PHASE"), "{r}");
        // 完成一圈并结算。
        let r = e.submit(&env(
            "r12",
            9,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "cp2", "atStep": 20}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        let r = e.submit(&env(
            "r12b",
            10,
            "racing.checkpointPass",
            json!({"racerId": "r1", "checkpointId": "start", "atStep": 30}),
        ));
        assert_eq!(status(&r), "committed", "{r}");
        let race = &e.state()["settings"]["racing"]["race"];
        assert_eq!(race["racers"][0]["lapTimesSteps"], json!([30]));
        assert_eq!(race["racers"][0]["finished"], json!(true));
        assert_eq!(race["racers"][0]["respawnCount"], json!(1));
        let r = e.submit(&env("r13", 11, "racing.settle", json!({"atStep": 30})));
        assert_eq!(status(&r), "committed", "{r}");
        let race = &e.state()["settings"]["racing"]["race"];
        assert_eq!(race["phase"], json!("finished"));
        assert_eq!(race["results"][0]["position"], json!(1));
        assert_eq!(race["results"][0]["totalSteps"], json!(30));
        // settle 幂等：再次 settle 仍提交（空 delta），结果不变。
        let r = e.submit(&env("r14", 12, "racing.settle", json!({"atStep": 30})));
        assert_eq!(status(&r), "committed");
        // 深校验：终局状态通过 validateRacingWorld。
        let world = e.state()["settings"]["racing"].clone();
        assert!(crate::racing::validate_racing_world(&world).is_empty());
    }

    #[test]
    fn cmd_racing_database_validation() {
        let mut e = ex();
        let mut db = racing_db();
        db["tracks"][0]["checkpoints"][1]["id"] = json!("start");
        let r = e.submit(&env("d1", 0, "racing.setDatabase", json!({"database": db})));
        assert_eq!(code(&r), err::VALIDATION);
        assert!(msg(&r).contains("duplicate checkpoint id 'start'"), "{r}");
        let mut db = racing_db();
        db["vehicles"][0]["tuning"]["mass"] = json!(100);
        let r = e.submit(&env("d2", 0, "racing.setDatabase", json!({"database": db})));
        assert!(msg(&r).contains("tuning.mass 100 outside 200..3000"), "{r}");
        let r = e.submit(&env(
            "d3",
            0,
            "racing.setDatabase",
            json!({"database": racing_db()}),
        ));
        assert_eq!(status(&r), "committed");
        let r = e.submit(&env(
            "d4",
            1,
            "racing.startRace",
            json!({"trackId": "nope"}),
        ));
        assert!(msg(&r).starts_with("RACING_TRACK_NOT_FOUND"), "{r}");
        let r = e.submit(&env("d5", 1, "racing.startRace", json!({"trackId": "t1"})));
        assert!(msg(&r).starts_with("RACING_INVALID_ARGUMENT"), "{r}");
        assert!(msg(&r).contains("at least one racer entry"));
    }

    #[test]
    fn wal_file_writer_round_trip_and_external_change() {
        let dir = std::env::var_os("AETHER_TEST_TMP")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join(format!("aether-auth-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let writer = FileWalWriter::open(
            &dir,
            WalStart {
                segment_id: 0,
                offset: 0,
                last_log_seq: 0,
                last_hash: GENESIS_HASH.to_string(),
                epoch: 1,
            },
            crate::wal::DEFAULT_MAX_SEGMENT_BYTES,
        )
        .unwrap();
        let mut e = Executor::new(empty_scene(), writer);
        e.submit(&create("c1", 0, "e1", "A"));
        e.submit(&env(
            "c2",
            1,
            "entity.rename",
            json!({"entityId": "e1", "name": "B"}),
        ));
        let scan = crate::wal::scan_wal(
            &dir,
            &crate::wal::ScanAnchor {
                segment_id: 0,
                offset: 0,
                next_log_seq: 1,
                prev_hash: GENESIS_HASH.to_string(),
                epoch_floor: 0,
            },
        );
        assert!(scan.corruption.is_none(), "{:?}", scan.corruption);
        assert_eq!(scan.frames.len(), 2);
        assert_eq!(scan.last_log_seq, 2);
        let records = crate::wal::records_of(&scan.frames);
        let replayed = replay_records(&empty_scene(), &records);
        assert_eq!(aether_core_types::state_hash(&replayed), e.state_hash());
        // 外部追加 -> WAL_EXTERNAL_CHANGE + 写阻断。
        {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new()
                .append(true)
                .open(dir.join("wal-000000.log"))
                .unwrap();
            f.write_all(b"junk").unwrap();
        }
        let r = e.submit(&env(
            "c3",
            2,
            "entity.rename",
            json!({"entityId": "e1", "name": "C"}),
        ));
        assert_eq!(code(&r), err::WAL_EXTERNAL_CHANGE);
        assert!(e.write_blocked);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
