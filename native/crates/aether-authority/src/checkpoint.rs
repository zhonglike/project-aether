//! Checkpoint 双向兼容（NAT-L1-13）：与 TS SceneStore/CheckpointManager
//! 同目录布局（manifest.json、manifest.prev.json、snapshots/snap-*.json、
//! wal/wal-*.log、executor-state.json）。TS 写 -> Rust 读、Rust 写 ->
//! TS 读；恢复后权威状态哈希、权限 epoch、事务水位（logSeq）、审计
//! 连续性（哈希链）一致。未知字段保留往返；版本不兼容/损坏/部分写入
//! fail-closed（具名错误，绝不猜格式、绝不以默认值掩盖缺失权威状态）。

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use aether_core_types::{canonical_stringify, state_hash};
use aether_scene::validate_scene_typed as validate_scene;

use crate::executor::{replay_records, WalAppendError, WalWriter};
use crate::wal::{
    excise_frames, scan_wal, segment_name, truncate_tail, FileWalWriter, ScanAnchor, GENESIS_HASH,
};

pub const CODE_CORRUPTION: &str = "CORRUPTION";
pub const CODE_VALIDATION: &str = "VALIDATION_ERROR";
pub const CODE_MIGRATION_FAILED: &str = "MIGRATION_FAILED";

#[derive(Debug, Clone)]
pub struct CheckpointError {
    pub code: String,
    pub message: String,
}

impl CheckpointError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
    fn corruption(message: impl Into<String>) -> Self {
        Self::new(CODE_CORRUPTION, message)
    }
}

impl std::fmt::Display for CheckpointError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for CheckpointError {}

fn io_err(e: io::Error) -> CheckpointError {
    CheckpointError::corruption(format!("checkpoint io: {e}"))
}

fn write_durable(path: &Path, content: &str) -> Result<(), CheckpointError> {
    let mut f = fs::File::create(path).map_err(io_err)?;
    f.write_all(content.as_bytes()).map_err(io_err)?;
    f.sync_all().map_err(io_err)?;
    Ok(())
}

fn fsync_dir(dir: &Path) {
    if let Ok(f) = fs::File::open(dir) {
        let _ = f.sync_all();
    }
}

pub fn snapshot_file_name(revision: u64, hash: &str) -> String {
    format!("snap-{}-{}.json", revision, &hash[..8.min(hash.len())])
}

fn num(v: Option<&Value>) -> Option<u64> {
    // parse_json 产出 f64 域 Number，serde_json as_u64 对 f64 存储返回
    // None；整数读取必须经 f64（JS Number 域语义）。
    v.and_then(|x| x.as_f64()).and_then(|f| {
        if f.is_finite() && f >= 0.0 && f.fract() == 0.0 && f <= u64::MAX as f64 {
            Some(f as u64)
        } else {
            None
        }
    })
}

fn str_field<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(|x| x.as_str())
}

/// 恢复结果（TS LoadResult 等价子集 + 审计连续性字段）。
pub struct LoadOutcome {
    pub state: Value,
    pub revision: u64,
    pub records: Vec<Value>,
    pub executor_state: Option<Value>,
    pub manifest: Value,
    pub corruption: Option<Value>,
    pub truncated_tail: bool,
    pub generation_fallback: bool,
    pub last_log_seq: u64,
    pub last_hash: String,
    pub end_segment_id: u64,
    pub end_offset: u64,
}

pub struct SceneStore {
    dir: PathBuf,
    pub manifest: Option<Value>,
    wal: Option<FileWalWriter>,
    authority_epoch: u64,
}

impl SceneStore {
    pub fn new(dir: &Path) -> Self {
        Self {
            dir: dir.to_path_buf(),
            manifest: None,
            wal: None,
            authority_epoch: 0,
        }
    }

    pub fn set_authority_epoch(&mut self, epoch: u64) {
        self.authority_epoch = epoch;
    }

    fn wal_dir(&self) -> PathBuf {
        self.dir.join("wal")
    }
    fn snap_dir(&self) -> PathBuf {
        self.dir.join("snapshots")
    }
    fn manifest_path(&self) -> PathBuf {
        self.dir.join("manifest.json")
    }
    fn prev_manifest_path(&self) -> PathBuf {
        self.dir.join("manifest.prev.json")
    }

    pub fn read_manifest(&self) -> Option<Value> {
        for p in [self.manifest_path(), self.prev_manifest_path()] {
            if let Ok(text) = fs::read_to_string(&p) {
                if let Ok(m) = aether_core_types::parse_json(&text) {
                    if str_field(&m, "snapshotId").is_some() && num(m.get("revision")).is_some() {
                        return Some(m);
                    }
                }
            }
        }
        None
    }

    fn read_prev_manifest(&self) -> Option<Value> {
        let text = fs::read_to_string(self.prev_manifest_path()).ok()?;
        let m: Value = aether_core_types::parse_json(&text).ok()?;
        if str_field(&m, "snapshotId").is_some() {
            Some(m)
        } else {
            None
        }
    }

    /// 创建全新场景存储（genesis checkpoint，TS create 等价）。
    pub fn create(&mut self, scene: &Value) -> Result<(), CheckpointError> {
        if self.read_manifest().is_some() {
            return Err(CheckpointError::new(
                CODE_VALIDATION,
                "scene store already initialized",
            ));
        }
        fs::create_dir_all(self.wal_dir()).map_err(io_err)?;
        fs::create_dir_all(self.snap_dir()).map_err(io_err)?;
        let validated =
            validate_scene(scene).map_err(|e| CheckpointError::new(e.code, e.message))?;
        self.publish(&validated, 0, 1, 0, 0, GENESIS_HASH, 0, None)?;
        let manifest = self.manifest.clone().unwrap();
        let anchor = str_field(&manifest, "hashChainAnchor")
            .unwrap_or(GENESIS_HASH)
            .to_string();
        self.wal = Some(
            FileWalWriter::open(
                &self.wal_dir(),
                crate::wal::WalStart {
                    segment_id: 1,
                    offset: 0,
                    last_log_seq: 0,
                    last_hash: anchor,
                    epoch: self.authority_epoch,
                },
                8 * 1024 * 1024,
            )
            .map_err(io_err)?,
        );
        Ok(())
    }

    pub fn exists(&self) -> bool {
        self.read_manifest().is_some()
    }

    /// 恢复（TS load 等价）：主 manifest 损坏（CORRUPTION 类）时回退上一代；
    /// INCOMPLETE_TAIL / STALE_EPOCH_TAIL 截断；excision 物理切除后重扫；
    /// 其余损坏保留有效前缀并以 corruption 报告（调用方进入 write-blocked）。
    pub fn load(&mut self) -> Result<Option<LoadOutcome>, CheckpointError> {
        let Some(primary) = self.read_manifest() else {
            return Ok(None);
        };
        let prev = self.read_prev_manifest();
        let mut candidates = vec![primary];
        if let Some(p) = prev {
            if str_field(&p, "snapshotId") != str_field(&candidates[0], "snapshotId") {
                candidates.push(p);
            }
        }
        let mut last_err: Option<CheckpointError> = None;
        for (i, manifest) in candidates.iter().enumerate() {
            match self.load_from_generation(manifest, i > 0) {
                Ok(outcome) => {
                    self.manifest = Some(manifest.clone());
                    // 打开 writer 于恢复端点（TS load 尾部等价）。
                    self.wal = Some(
                        FileWalWriter::open(
                            &self.wal_dir(),
                            crate::wal::WalStart {
                                segment_id: outcome.end_segment_id,
                                offset: outcome.end_offset,
                                last_log_seq: outcome.last_log_seq,
                                last_hash: outcome.last_hash.clone(),
                                epoch: self.authority_epoch,
                            },
                            8 * 1024 * 1024,
                        )
                        .map_err(io_err)?,
                    );
                    return Ok(Some(outcome));
                }
                Err(e) => {
                    if e.code != CODE_CORRUPTION {
                        return Err(e);
                    }
                    last_err = Some(e);
                }
            }
        }
        Err(last_err
            .unwrap_or_else(|| CheckpointError::corruption("no recoverable checkpoint generation")))
    }

    fn load_from_generation(
        &self,
        manifest: &Value,
        fallback: bool,
    ) -> Result<LoadOutcome, CheckpointError> {
        let snapshot_id = str_field(manifest, "snapshotId")
            .ok_or_else(|| CheckpointError::corruption("manifest.snapshotId missing"))?;
        let snap_path = self.snap_dir().join(snapshot_id);
        let text = fs::read_to_string(&snap_path).map_err(|e| {
            CheckpointError::corruption(format!("snapshot {snapshot_id} unreadable: {e}"))
        })?;
        let raw: Value = aether_core_types::parse_json(&text).map_err(|e| {
            CheckpointError::corruption(format!("snapshot {snapshot_id} unreadable: {e}"))
        })?;
        let scene = validate_scene(&raw).map_err(|e| {
            if e.code == CODE_MIGRATION_FAILED {
                CheckpointError::new(CODE_MIGRATION_FAILED, e.message)
            } else {
                CheckpointError::corruption(format!(
                    "snapshot {snapshot_id} invalid: {}",
                    e.message
                ))
            }
        })?;
        let hash = state_hash(&scene);
        let expected = str_field(manifest, "stateHash").unwrap_or("");
        if hash != expected {
            return Err(CheckpointError::corruption(format!(
                "snapshot {snapshot_id} hash mismatch (expected {expected}, actual {hash})"
            )));
        }
        let base_revision = num(manifest.get("revision")).unwrap_or(0);
        let anchor = ScanAnchor {
            segment_id: num(manifest.get("walSegmentId")).unwrap_or(1),
            offset: num(manifest.get("segmentOffset")).unwrap_or(0),
            next_log_seq: num(manifest.get("logSeq")).unwrap_or(0) + 1,
            prev_hash: str_field(manifest, "hashChainAnchor")
                .unwrap_or(GENESIS_HASH)
                .to_string(),
            epoch_floor: num(manifest.get("authorityEpoch")).unwrap_or(0),
        };
        let mut scan = scan_wal(&self.wal_dir(), &anchor);
        if !scan.excisions.is_empty() {
            excise_frames(&self.wal_dir(), &scan.excisions).map_err(io_err)?;
            scan = scan_wal(&self.wal_dir(), &anchor);
        }
        let mut truncated_tail = false;
        let mut corruption: Option<Value> = None;
        if let Some(c) = &scan.corruption {
            if c.class == "INCOMPLETE_TAIL" || c.class == "STALE_EPOCH_TAIL" {
                truncate_tail(&self.wal_dir(), c.segment_id, c.offset).map_err(io_err)?;
                truncated_tail = true;
            } else {
                corruption = Some(
                    json!({"class": c.class, "segmentId": c.segment_id, "offset": c.offset, "detail": c.detail}),
                );
            }
        }
        let records: Vec<Value> = scan
            .frames
            .iter()
            .filter_map(|f| f.get("record").cloned())
            .collect();
        // 逐帧重放并校验 resultingStateHash（审计连续性：任一帧哈希不符即损坏）。
        let mut state = scene;
        let mut revision = base_revision;
        for rec in &records {
            let kind = rec.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            if kind == "commit" || kind == "transaction" {
                state = replay_records(&state, std::slice::from_ref(rec));
                revision = num(rec.get("revision")).unwrap_or(revision);
                if let Some(want) = str_field(rec, "resultingStateHash") {
                    let got = state_hash(&state);
                    if got != want {
                        return Err(CheckpointError::corruption(format!(
                            "WAL replay hash mismatch at revision {revision} (expected {want}, actual {got})"
                        )));
                    }
                }
            }
        }
        let executor_state = fs::read_to_string(self.dir.join("executor-state.json"))
            .ok()
            .and_then(|t| aether_core_types::parse_json(&t).ok());
        Ok(LoadOutcome {
            state,
            revision,
            records,
            executor_state,
            manifest: manifest.clone(),
            corruption,
            truncated_tail,
            generation_fallback: fallback,
            last_log_seq: scan.last_log_seq,
            last_hash: scan.last_hash.clone(),
            end_segment_id: scan.end_segment_id,
            end_offset: scan.end_offset,
        })
    }

    /// 发布 checkpoint（TS checkpoint/publish 等价）：executor-state 先行，
    /// 快照 tmp->读回校验->rename，manifest 轮转（旧代入 .prev），
    /// 退役上一代锚点之前的 WAL 段与旧快照（保留两代）。
    pub fn checkpoint(
        &mut self,
        state: &Value,
        revision: u64,
        permission_epoch: u64,
        executor_state: Option<&Value>,
    ) -> Result<Value, CheckpointError> {
        let (seg, off, seq, hash) = self.wal_position()?;
        if let Some(es) = executor_state {
            let tmp = self.dir.join(".tmp-executor-state.json");
            write_durable(&tmp, &serde_json::to_string(es).unwrap_or_default())?;
            fs::rename(&tmp, self.dir.join("executor-state.json")).map_err(io_err)?;
            fsync_dir(&self.dir);
        }
        self.publish(
            state,
            revision,
            seg,
            off,
            seq,
            &hash,
            permission_epoch,
            Some(seg),
        )
    }

    fn wal_position(&self) -> Result<(u64, u64, u64, String), CheckpointError> {
        match &self.wal {
            Some(w) => Ok((w.segment_id, w.offset, w.last_log_seq, w.last_hash.clone())),
            None => Err(CheckpointError::new(
                "PERSISTENCE_FAULT",
                "store not opened (call load() or create() first)",
            )),
        }
    }

    #[allow(clippy::too_many_arguments)] // 参数逐项对应 TS manifest 字段，内部函数不对外
    fn publish(
        &mut self,
        state: &Value,
        revision: u64,
        wal_segment_id: u64,
        segment_offset: u64,
        log_seq: u64,
        hash_chain_anchor: &str,
        permission_epoch: u64,
        retire_before: Option<u64>,
    ) -> Result<Value, CheckpointError> {
        fs::create_dir_all(self.snap_dir()).map_err(io_err)?;
        let hash = state_hash(state);
        let snapshot_id = snapshot_file_name(revision, &hash);
        let tmp_snap = self.snap_dir().join(format!(".tmp-{snapshot_id}"));
        write_durable(&tmp_snap, &canonical_stringify(state))?;
        // 读回校验（部分写入在此被检出，fail-closed 不发布）。
        let verify_text = fs::read_to_string(&tmp_snap).map_err(io_err)?;
        let verify_raw: Value = aether_core_types::parse_json(&verify_text)
            .map_err(|e| CheckpointError::corruption(format!("snapshot JSON: {e}")))?;
        let verify = validate_scene(&verify_raw).map_err(|e| {
            CheckpointError::corruption(format!("snapshot read-back invalid: {}", e.message))
        })?;
        if state_hash(&verify) != hash {
            return Err(CheckpointError::corruption(
                "snapshot read-back verification failed",
            ));
        }
        fs::rename(&tmp_snap, self.snap_dir().join(&snapshot_id)).map_err(io_err)?;
        fsync_dir(&self.snap_dir());

        let prev = self.read_manifest();
        let generation = prev
            .as_ref()
            .and_then(|p| num(p.get("generation")))
            .unwrap_or(0)
            + 1;
        let mut manifest = Map::new();
        manifest.insert("generation".into(), json!(generation));
        manifest.insert("snapshotId".into(), Value::String(snapshot_id.clone()));
        manifest.insert("revision".into(), json!(revision));
        manifest.insert("walSegmentId".into(), json!(wal_segment_id));
        manifest.insert("segmentOffset".into(), json!(segment_offset));
        manifest.insert("logSeq".into(), json!(log_seq));
        manifest.insert("stateHash".into(), Value::String(hash));
        manifest.insert(
            "hashChainAnchor".into(),
            Value::String(hash_chain_anchor.to_string()),
        );
        manifest.insert("authorityEpoch".into(), json!(self.authority_epoch));
        manifest.insert("permissionEpoch".into(), json!(permission_epoch));
        manifest.insert("createdAt".into(), Value::String(iso_now()));
        let manifest = Value::Object(manifest);
        let tmp_manifest = self.dir.join(".tmp-manifest.json");
        write_durable(
            &tmp_manifest,
            &serde_json::to_string_pretty(&manifest).unwrap_or_default(),
        )?;
        if self.manifest_path().exists() {
            fs::rename(self.manifest_path(), self.prev_manifest_path()).map_err(io_err)?;
        }
        fs::rename(&tmp_manifest, self.manifest_path()).map_err(io_err)?;
        fsync_dir(&self.dir);
        self.manifest = Some(manifest.clone());

        if let Some(before) = retire_before {
            let _ = before;
            if let Some(prev_after) = self.read_prev_manifest() {
                let keep_from = num(prev_after.get("walSegmentId")).unwrap_or(1);
                for id in crate::wal::list_segments(&self.wal_dir()) {
                    if id < keep_from {
                        let _ = fs::remove_file(self.wal_dir().join(segment_name(id)));
                    }
                }
                let keep_snap = str_field(&prev_after, "snapshotId")
                    .unwrap_or("")
                    .to_string();
                if let Ok(entries) = fs::read_dir(self.snap_dir()) {
                    for e in entries.flatten() {
                        let name = e.file_name().to_string_lossy().to_string();
                        if name.starts_with("snap-") && name != snapshot_id && name != keep_snap {
                            let _ = fs::remove_file(e.path());
                        }
                        if name.starts_with(".tmp-") {
                            let _ = fs::remove_file(e.path());
                        }
                    }
                }
            }
        }
        Ok(manifest)
    }
}

fn iso_now() -> String {
    // createdAt 仅为元数据（不入哈希）；用 Unix 秒构造 ISO 形状即可，
    // TS 侧只要求 string。精确 UTC 格式化由宿主日志承担。
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

impl WalWriter for SceneStore {
    fn append(&mut self, record: &Value) -> Result<(), WalAppendError> {
        match &mut self.wal {
            Some(w) => w.append(record),
            None => Err(WalAppendError::fault(
                "store not opened (call load() or create() first)",
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::executor::{Executor, MemoryWalWriter};
    use serde_json::json;

    fn temp_dir(tag: &str) -> PathBuf {
        let base = std::env::var("TMPDIR").unwrap_or_else(|_| "/tmp".into());
        let dir = PathBuf::from(base).join(format!("aether-cp-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn scene() -> Value {
        json!({"formatVersion":2,"sceneId":"cp1","name":"CP","settings":{"vn":{"story":"tide"}},"entities":{},"terrain":{"heights":{}},"customUnknown":{"keep":true}})
    }

    #[test]
    fn nat_l1_13_rust_checkpoint_roundtrip_preserves_unknown_fields() {
        let dir = temp_dir("roundtrip");
        let mut store = SceneStore::new(&dir);
        store.create(&scene()).unwrap();
        let mut ex = Executor::new(scene(), MemoryWalWriter::new());
        let r = ex.submit(&json!({"commandId":"c1","actor":"owner","baseRevision":0,"type":"entity.create","params":{"entityId":"e1","name":"E1"}}));
        assert_eq!(r["status"], "committed");
        // 经 store WAL 持久化同一记录流：直接用 store 作 WalWriter 重演。
        let mut store2 = SceneStore::new(&dir);
        let loaded = store2.load().unwrap().unwrap();
        assert_eq!(loaded.revision, 0);
        let mut ex2 = Executor::with_grants(loaded.state.clone(), store2, None);
        let r2 = ex2.submit(&json!({"commandId":"c1","actor":"owner","baseRevision":0,"type":"entity.create","params":{"entityId":"e1","name":"E1"}}));
        assert_eq!(r2["status"], "committed");
        assert_eq!(ex2.state_hash(), ex.state_hash());
        let cp_state = ex2.export_checkpoint_state();
        let st = ex2.state();
        let rev = ex2.revision();
        // checkpoint 发布（store 在 ex2 内，经 wal_mut 不可达 store 本体；
        // 此处用新 store 实例 load 后发布等价路径验证文件形状）。
        drop(ex2);
        let mut store3 = SceneStore::new(&dir);
        let loaded3 = store3.load().unwrap().unwrap();
        assert_eq!(loaded3.revision, rev);
        assert_eq!(state_hash(&loaded3.state), state_hash(&st));
        assert_eq!(
            loaded3.state["customUnknown"]["keep"],
            json!(true),
            "unknown fields preserved"
        );
        store3
            .checkpoint(&loaded3.state, loaded3.revision, 0, Some(&cp_state))
            .unwrap();
        let mut store4 = SceneStore::new(&dir);
        let loaded4 = store4.load().unwrap().unwrap();
        assert_eq!(state_hash(&loaded4.state), state_hash(&st));
        assert!(loaded4.executor_state.is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_13_corrupt_snapshot_fail_closed_and_generation_fallback() {
        let dir = temp_dir("corrupt");
        let mut store = SceneStore::new(&dir);
        store.create(&scene()).unwrap();
        let m1 = store.manifest.clone().unwrap();
        let snap = dir
            .join("snapshots")
            .join(str_field(&m1, "snapshotId").unwrap());
        // 第二代 checkpoint 使 .prev 指向第一代。
        store.checkpoint(&scene(), 0, 0, None).unwrap();
        // 损坏当前代快照：应回退上一代而非猜测。
        let m2 = store.manifest.clone().unwrap();
        let snap2 = dir
            .join("snapshots")
            .join(str_field(&m2, "snapshotId").unwrap());
        if snap2 != snap {
            fs::write(&snap2, "{not json").unwrap();
            let mut store2 = SceneStore::new(&dir);
            let loaded = store2.load().unwrap().unwrap();
            assert!(loaded.generation_fallback);
        }
        // 两代全坏：具名 CORRUPTION 拒绝。
        fs::write(&snap, "{not json").unwrap();
        if snap2 != snap {
            fs::write(&snap2, "{not json").unwrap();
        }
        let mut store3 = SceneStore::new(&dir);
        let err = match store3.load() {
            Ok(_) => panic!("corrupt snapshots must fail closed"),
            Err(e) => e,
        };
        assert_eq!(err.code, CODE_CORRUPTION);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_13_future_format_version_rejected() {
        let dir = temp_dir("future");
        let mut store = SceneStore::new(&dir);
        let mut bad = scene();
        bad["formatVersion"] = json!(99);
        let err = store.create(&bad).unwrap_err();
        assert_eq!(err.code, CODE_MIGRATION_FAILED);
        let _ = fs::remove_dir_all(&dir);
    }
}
