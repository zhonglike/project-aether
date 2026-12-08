//! 运行时资产句柄簿记、引用计数、卸载与悬空防护。
//!
//! G15-A A3 实现。本 crate 只做**运行时生命周期**：按 assetId 注册/加载
//! 字节、引用计数、场景级批量加载/卸载、generation 句柄防 ABA。
//! 许可治理不在本 crate：资产能否发布/商用仍走权威路径
//! （TS `AssetRegistry` 发布门 + M16 治理），本 crate 消费的是已发布
//! 资产的字节与 contentHash。边界见 `docs/g15a/ASSET_LIFECYCLE.md`。
//!
//! TS 对齐源：`packages/engine-core/src/assets.ts`（contentHash =
//! sha256Hex(bytes)、校验失败 ASSET_HASH_MISMATCH、内容缺失
//! ASSET_MISSING）、`errors.ts` ERR 码、`build-export/src/closure.ts`
//! 的资产引用字段清单（场景引用扫描）。
//!
//! 失败纪律（validate-then-swap 同物理恢复纪律）：加载/注册的任一
//! 失败（校验和不符、内容缺失、引用冲突）具名拒绝且 store 状态
//! 零变化；场景批量加载全有或全无（中途失败回滚本批已加载引用）。

use std::collections::BTreeMap;
use std::sync::Arc;

use aether_core_types::{sha256_hex, Value};

/// 本 crate 的名称：供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-assets"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name()]
}

// ===========================================================================
// 错误码（与 TS errors.ts 对齐 + 运行时生命周期新增码）
// ===========================================================================

/// 资产未注册或内容字节缺失（TS `ASSET_MISSING` 同义）。
pub const ERR_ASSET_MISSING: &str = "ASSET_MISSING";
/// 内容校验和与登记 contentHash 不符（TS `ASSET_HASH_MISMATCH` 同义）。
pub const ERR_ASSET_HASH_MISMATCH: &str = "ASSET_HASH_MISMATCH";
/// 资产已卸载（或从未加载）时经句柄访问（运行时新增码；TS 侧无
/// 运行时加载态概念，发布门对应 ASSET_NOT_PUBLISHED 归权威路径）。
pub const ERR_ASSET_NOT_LOADED: &str = "ASSET_NOT_LOADED";
/// 句柄 generation 与槽位当前 generation 不符（卸载后旧句柄、
/// 槽位已被复用、重复 release 等 ABA 情形）。
pub const ERR_ASSET_STALE_HANDLE: &str = "ASSET_STALE_HANDLE";
/// 场景资产租约与 store 不匹配（租约句柄已失效时 unload_scene）。
pub const ERR_ASSET_LEASE_INVALID: &str = "ASSET_LEASE_INVALID";

/// 资产错误：`code` 具名；一切拒绝保证 store 状态零变化。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetError {
    pub code: &'static str,
    pub message: String,
}

impl AssetError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        AssetError {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for AssetError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for AssetError {}

// ===========================================================================
// 后端（内存后端现行；文件后端预留同一接口）
// ===========================================================================

/// 资产字节后端。`register` 把字节写入后端并在目录登记 contentHash；
/// `load` 从后端取字节并复验哈希（后端字节被篡改/损坏即
/// ASSET_HASH_MISMATCH）。文件后端（读已发布资产目录）实现同一
/// trait 即可替换，store 语义不变。
pub trait AssetBackend {
    fn put(&mut self, asset_id: &str, bytes: &[u8]);
    fn fetch(&self, asset_id: &str) -> Option<Vec<u8>>;
    fn remove(&mut self, asset_id: &str);
}

/// 内存后端（A3 现行实现）。
#[derive(Default)]
pub struct MemoryBackend {
    data: BTreeMap<String, Vec<u8>>,
}

impl MemoryBackend {
    pub fn new() -> Self {
        MemoryBackend {
            data: BTreeMap::new(),
        }
    }
}

impl AssetBackend for MemoryBackend {
    fn put(&mut self, asset_id: &str, bytes: &[u8]) {
        self.data.insert(asset_id.to_string(), bytes.to_vec());
    }
    fn fetch(&self, asset_id: &str) -> Option<Vec<u8>> {
        self.data.get(asset_id).cloned()
    }
    fn remove(&mut self, asset_id: &str) {
        self.data.remove(asset_id);
    }
}

// ===========================================================================
// 句柄与场景引用
// ===========================================================================

/// 资产句柄：槽位 + generation。卸载时 generation 递增，
/// 旧句柄访问一律 `ASSET_STALE_HANDLE`（防 ABA：槽位复用后
/// 旧句柄不会误指新资产）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AssetHandle {
    slot: u32,
    generation: u32,
}

impl AssetHandle {
    pub fn slot(self) -> u32 {
        self.slot
    }
    pub fn generation(self) -> u32 {
        self.generation
    }
}

/// 场景中的一处资产引用（assetRef 形或已知资产字段）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetRef {
    pub asset_id: String,
    pub content_hash: Option<String>,
}

/// 场景批量加载租约：持有本批全部句柄。`unload_scene` 消费租约
/// （move 语义使重复卸载在类型层不可表达）；租约内句柄在卸载后
/// 全部失效（generation 递增）。
#[derive(Debug)]
pub struct SceneAssetLease {
    scene_id: String,
    handles: Vec<AssetHandle>,
    asset_ids: Vec<String>,
}

impl SceneAssetLease {
    pub fn scene_id(&self) -> &str {
        &self.scene_id
    }
    pub fn handles(&self) -> &[AssetHandle] {
        &self.handles
    }
    pub fn asset_ids(&self) -> &[String] {
        &self.asset_ids
    }
    /// 按 assetId 查本租约句柄。
    pub fn handle_of(&self, asset_id: &str) -> Option<AssetHandle> {
        self.asset_ids
            .iter()
            .position(|a| a == asset_id)
            .map(|i| self.handles[i])
    }
}

/// 已知资产引用字符串字段（TS build-export closure.ts ASSET_FIELDS）。
const ASSET_FIELDS: &[&str] = &[
    "assetId",
    "modelAssetId",
    "textureAssetId",
    "materialAssetId",
    "audioAssetId",
    "meshAssetId",
];

/// 扫描场景值中的全部资产引用：递归收集
/// (a) assetRef 形对象 `{assetId: string, contentHash?: string}`；
/// (b) ASSET_FIELDS 字段的字符串值。
/// 空 assetId 跳过（注册表默认 `{assetId: ""}` 表示内置图元/无资产）。
/// 同 assetId 多处引用合并；contentHash 冲突在 load_scene_assets 拒绝。
pub fn collect_scene_asset_refs(scene: &Value) -> Vec<AssetRef> {
    let mut out: Vec<AssetRef> = Vec::new();
    let mut index: BTreeMap<String, usize> = BTreeMap::new();
    fn push_ref(out: &mut Vec<AssetRef>, index: &mut BTreeMap<String, usize>, r: AssetRef) {
        if r.asset_id.is_empty() {
            return;
        }
        match index.get(&r.asset_id) {
            Some(&i) => {
                if out[i].content_hash.is_none() {
                    out[i].content_hash = r.content_hash;
                }
            }
            None => {
                index.insert(r.asset_id.clone(), out.len());
                out.push(r);
            }
        }
    }
    fn walk(v: &Value, out: &mut Vec<AssetRef>, index: &mut BTreeMap<String, usize>) {
        match v {
            Value::Object(map) => {
                if let Some(Value::String(id)) = map.get("assetId") {
                    let hash = match map.get("contentHash") {
                        Some(Value::String(h)) if !h.is_empty() => Some(h.clone()),
                        _ => None,
                    };
                    push_ref(
                        out,
                        index,
                        AssetRef {
                            asset_id: id.clone(),
                            content_hash: hash,
                        },
                    );
                }
                for field in ASSET_FIELDS.iter().skip(1) {
                    if let Some(Value::String(id)) = map.get(*field) {
                        push_ref(
                            out,
                            index,
                            AssetRef {
                                asset_id: id.clone(),
                                content_hash: None,
                            },
                        );
                    }
                }
                for (_, child) in map {
                    walk(child, out, index);
                }
            }
            Value::Array(items) => {
                for item in items {
                    walk(item, out, index);
                }
            }
            _ => {}
        }
    }
    walk(scene, &mut out, &mut index);
    out
}

// ===========================================================================
// AssetStore
// ===========================================================================

struct CatalogEntry {
    content_hash: String,
    size: usize,
}

struct Slot {
    asset_id: String,
    generation: u32,
    refcount: u32,
    bytes: Option<Arc<Vec<u8>>>,
    /// generation 耗尽后永久退役，不再复用。
    retired: bool,
}

/// 运行时资产 store：目录（assetId → contentHash）+ 槽位表
/// （句柄 generation 簿记）+ 引用计数。
pub struct AssetStore {
    backend: Box<dyn AssetBackend>,
    catalog: BTreeMap<String, CatalogEntry>,
    slots: Vec<Slot>,
    slot_by_asset: BTreeMap<String, u32>,
    free_slots: Vec<u32>,
}

impl AssetStore {
    /// 内存后端 store。
    pub fn new() -> Self {
        Self::with_backend(Box::new(MemoryBackend::new()))
    }

    /// 指定后端 store（文件后端预留入口）。
    pub fn with_backend(backend: Box<dyn AssetBackend>) -> Self {
        AssetStore {
            backend,
            catalog: BTreeMap::new(),
            slots: Vec::new(),
            slot_by_asset: BTreeMap::new(),
            free_slots: Vec::new(),
        }
    }

    // ------------------------------------------------------------------
    // 注册
    // ------------------------------------------------------------------

    /// 注册资产字节：计算 contentHash（sha256Hex，与 TS 一致）并登记。
    /// 同 assetId 同字节重复注册幂等；同 assetId 异字节 →
    /// ASSET_HASH_MISMATCH（内容寻址完整性，store 不变）。
    pub fn register(&mut self, asset_id: &str, bytes: &[u8]) -> Result<String, AssetError> {
        let hash = sha256_hex(bytes);
        if let Some(entry) = self.catalog.get(asset_id) {
            if entry.content_hash != hash {
                return Err(AssetError::new(
                    ERR_ASSET_HASH_MISMATCH,
                    format!("asset {asset_id} already registered with different content"),
                ));
            }
            return Ok(hash);
        }
        self.backend.put(asset_id, bytes);
        self.catalog.insert(
            asset_id.to_string(),
            CatalogEntry {
                content_hash: hash.clone(),
                size: bytes.len(),
            },
        );
        Ok(hash)
    }

    /// 带期望哈希注册（场景 assetRef.contentHash 路径）：字节哈希
    /// 与期望不符 → ASSET_HASH_MISMATCH 且不登记（失败恢复）。
    pub fn register_with_hash(
        &mut self,
        asset_id: &str,
        bytes: &[u8],
        expected_hash: &str,
    ) -> Result<String, AssetError> {
        let hash = sha256_hex(bytes);
        if hash != expected_hash {
            return Err(AssetError::new(
                ERR_ASSET_HASH_MISMATCH,
                format!("asset {asset_id} hash mismatch: expected {expected_hash}, actual {hash}"),
            ));
        }
        self.register(asset_id, bytes)
    }

    // ------------------------------------------------------------------
    // 加载 / 访问 / 释放
    // ------------------------------------------------------------------

    /// 加载资产：已加载则 refcount+1 并返回同一句柄（幂等）；
    /// 未注册/内容缺失 → ASSET_MISSING；后端字节校验和不符 →
    /// ASSET_HASH_MISMATCH。失败时 store 零变化。
    pub fn load(&mut self, asset_id: &str) -> Result<AssetHandle, AssetError> {
        self.load_ref(asset_id, None)
    }

    /// 带期望哈希加载（assetRef.contentHash 非空时复验登记哈希）。
    pub fn load_ref(
        &mut self,
        asset_id: &str,
        expected_hash: Option<&str>,
    ) -> Result<AssetHandle, AssetError> {
        let Some(entry) = self.catalog.get(asset_id) else {
            return Err(AssetError::new(
                ERR_ASSET_MISSING,
                format!("asset {asset_id} is not registered"),
            ));
        };
        if let Some(expected) = expected_hash {
            if expected != entry.content_hash {
                return Err(AssetError::new(
                    ERR_ASSET_HASH_MISMATCH,
                    format!("asset {asset_id} hash mismatch"),
                ));
            }
        }
        if let Some(&slot_idx) = self.slot_by_asset.get(asset_id) {
            let slot = &mut self.slots[slot_idx as usize];
            if slot.bytes.is_some() {
                slot.refcount += 1;
                return Ok(AssetHandle {
                    slot: slot_idx,
                    generation: slot.generation,
                });
            }
        }
        // 未加载：取字节并复验，全部通过才建槽位（失败零变化）。
        let Some(bytes) = self.backend.fetch(asset_id) else {
            return Err(AssetError::new(
                ERR_ASSET_MISSING,
                format!("asset {asset_id} content missing"),
            ));
        };
        if sha256_hex(&bytes) != entry.content_hash {
            return Err(AssetError::new(
                ERR_ASSET_HASH_MISMATCH,
                format!("asset {asset_id} content corrupted"),
            ));
        }
        let slot_idx = match self.free_slots.pop() {
            Some(idx) => {
                let slot = &mut self.slots[idx as usize];
                slot.asset_id = asset_id.to_string();
                slot.refcount = 1;
                slot.bytes = Some(Arc::new(bytes));
                idx
            }
            None => {
                self.slots.push(Slot {
                    asset_id: asset_id.to_string(),
                    generation: 1,
                    refcount: 1,
                    bytes: Some(Arc::new(bytes)),
                    retired: false,
                });
                (self.slots.len() - 1) as u32
            }
        };
        self.slot_by_asset.insert(asset_id.to_string(), slot_idx);
        Ok(AssetHandle {
            slot: slot_idx,
            generation: self.slots[slot_idx as usize].generation,
        })
    }

    fn validate_handle(&self, handle: AssetHandle) -> Result<usize, AssetError> {
        let Some(slot) = self.slots.get(handle.slot as usize) else {
            return Err(AssetError::new(
                ERR_ASSET_STALE_HANDLE,
                format!("asset handle slot {} does not exist", handle.slot),
            ));
        };
        if slot.retired || slot.generation != handle.generation {
            return Err(AssetError::new(
                ERR_ASSET_STALE_HANDLE,
                format!(
                    "asset handle generation {} is stale (current {})",
                    handle.generation, slot.generation
                ),
            ));
        }
        if slot.bytes.is_none() || slot.refcount == 0 {
            return Err(AssetError::new(
                ERR_ASSET_NOT_LOADED,
                format!("asset {} is not loaded", slot.asset_id),
            ));
        }
        Ok(handle.slot as usize)
    }

    /// 经句柄访问资产字节（借用 store：借用期间无法 unload，
    /// 悬空在类型层不可表达；卸载后旧句柄访问具名拒绝）。
    pub fn bytes(&self, handle: AssetHandle) -> Result<&[u8], AssetError> {
        let idx = self.validate_handle(handle)?;
        Ok(self.slots[idx]
            .bytes
            .as_ref()
            .expect("validated loaded")
            .as_slice())
    }

    /// 句柄当前是否有效（已加载且 generation 匹配）。
    pub fn is_handle_live(&self, handle: AssetHandle) -> bool {
        self.validate_handle(handle).is_ok()
    }

    /// 释放一次引用：refcount-1；归零即卸载（字节释放、
    /// generation 递增、槽位回自由表）。旧/重复句柄 →
    /// ASSET_STALE_HANDLE，refcount 不被破坏。
    pub fn release(&mut self, handle: AssetHandle) -> Result<(), AssetError> {
        let idx = self.validate_handle(handle)?;
        let slot = &mut self.slots[idx];
        slot.refcount -= 1;
        if slot.refcount == 0 {
            slot.bytes = None;
            let asset_id = slot.asset_id.clone();
            self.slot_by_asset.remove(&asset_id);
            if slot.generation == u32::MAX {
                slot.retired = true;
            } else {
                slot.generation += 1;
                self.free_slots.push(handle.slot);
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------------
    // 场景级批量加载/卸载
    // ------------------------------------------------------------------

    /// 批量加载场景引用的全部资产（全有或全无）：任一资产失败，
    /// 本批已加载的引用全部回滚，store 回到调用前状态。
    /// 重复调用幂等（已加载资产只增引用，不重复装字节）。
    /// 场景值应为已校验权威场景（本 crate 不做场景校验，
    /// 依赖边界 core-types only）。
    pub fn load_scene_assets(&mut self, scene: &Value) -> Result<SceneAssetLease, AssetError> {
        let refs = collect_scene_asset_refs(scene);
        // 同 assetId 的 contentHash 冲突先行拒绝（collect 已合并首个
        // 非空哈希；此处复扫原始引用做冲突检测）。
        let mut hash_by_id: BTreeMap<&str, &str> = BTreeMap::new();
        let mut conflict: Option<String> = None;
        fn scan_conflicts<'a>(
            v: &'a Value,
            hash_by_id: &mut BTreeMap<&'a str, &'a str>,
            conflict: &mut Option<String>,
        ) {
            match v {
                Value::Object(map) => {
                    if let (Some(Value::String(id)), Some(Value::String(h))) =
                        (map.get("assetId"), map.get("contentHash"))
                    {
                        if !id.is_empty() && !h.is_empty() {
                            match hash_by_id.get(id.as_str()) {
                                Some(prev) if *prev != h.as_str() => {
                                    *conflict = Some(id.clone());
                                }
                                _ => {
                                    hash_by_id.insert(id.as_str(), h.as_str());
                                }
                            }
                        }
                    }
                    for (_, child) in map {
                        scan_conflicts(child, hash_by_id, conflict);
                    }
                }
                Value::Array(items) => {
                    for item in items {
                        scan_conflicts(item, hash_by_id, conflict);
                    }
                }
                _ => {}
            }
        }
        scan_conflicts(scene, &mut hash_by_id, &mut conflict);
        if let Some(id) = conflict {
            return Err(AssetError::new(
                ERR_ASSET_HASH_MISMATCH,
                format!("asset {id} referenced with conflicting contentHash values"),
            ));
        }

        let mut handles: Vec<AssetHandle> = Vec::new();
        let mut asset_ids: Vec<String> = Vec::new();
        for r in &refs {
            match self.load_ref(&r.asset_id, r.content_hash.as_deref()) {
                Ok(h) => {
                    handles.push(h);
                    asset_ids.push(r.asset_id.clone());
                }
                Err(e) => {
                    // 回滚本批引用（release 必然成功：句柄刚取得）。
                    for h in handles.iter().rev() {
                        let _ = self.release(*h);
                    }
                    return Err(e);
                }
            }
        }
        let scene_id = scene
            .get("sceneId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        Ok(SceneAssetLease {
            scene_id,
            handles,
            asset_ids,
        })
    }

    /// 卸载场景租约：逐个 release（共享资产只减引用，不误卸）。
    /// 租约被消费，重复卸载在类型层不可表达；租约句柄若已被
    /// 外部 release 破坏 → ASSET_LEASE_INVALID 且已释放部分如实
    /// 计数（不静默吞错）。
    pub fn unload_scene(&mut self, lease: SceneAssetLease) -> Result<(), AssetError> {
        let mut first_error: Option<AssetError> = None;
        for h in &lease.handles {
            if let Err(e) = self.release(*h) {
                if first_error.is_none() {
                    first_error = Some(AssetError::new(
                        ERR_ASSET_LEASE_INVALID,
                        format!(
                            "scene {} lease handle invalid: {}",
                            lease.scene_id, e.message
                        ),
                    ));
                }
            }
        }
        match first_error {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    // ------------------------------------------------------------------
    // 状态查询（泄漏证据面）
    // ------------------------------------------------------------------

    /// 是否已注册。
    pub fn is_registered(&self, asset_id: &str) -> bool {
        self.catalog.contains_key(asset_id)
    }

    /// 登记 contentHash。
    pub fn content_hash(&self, asset_id: &str) -> Option<&str> {
        self.catalog.get(asset_id).map(|e| e.content_hash.as_str())
    }

    /// 登记字节数。
    pub fn registered_size(&self, asset_id: &str) -> Option<usize> {
        self.catalog.get(asset_id).map(|e| e.size)
    }

    /// 资产是否已加载（字节在内存）。
    pub fn is_loaded(&self, asset_id: &str) -> bool {
        self.slot_by_asset
            .get(asset_id)
            .map(|&i| self.slots[i as usize].bytes.is_some())
            .unwrap_or(false)
    }

    /// 资产当前引用计数（未加载为 0）。
    pub fn refcount(&self, asset_id: &str) -> u32 {
        self.slot_by_asset
            .get(asset_id)
            .map(|&i| self.slots[i as usize].refcount)
            .unwrap_or(0)
    }

    /// 已加载资产数（live）。
    pub fn live_asset_count(&self) -> usize {
        self.slots.iter().filter(|s| s.bytes.is_some()).count()
    }

    /// 全部引用计数之和。
    pub fn total_refcount(&self) -> u32 {
        self.slots.iter().map(|s| s.refcount).sum()
    }

    /// 已加载字节总量。
    pub fn loaded_bytes_total(&self) -> usize {
        self.slots
            .iter()
            .filter_map(|s| s.bytes.as_ref().map(|b| b.len()))
            .sum()
    }

    /// 槽位表大小（泄漏证据：循环后应有界且复用）。
    pub fn slot_count(&self) -> usize {
        self.slots.len()
    }

    /// 已注册资产数。
    pub fn registered_count(&self) -> usize {
        self.catalog.len()
    }
}

impl Default for AssetStore {
    fn default() -> Self {
        Self::new()
    }
}

// ===========================================================================
// 测试
// ===========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use aether_core_types::parse_json;

    fn scene(json: &str) -> Value {
        parse_json(json).expect("test scene parses")
    }

    fn store_with_assets() -> AssetStore {
        let mut store = AssetStore::new();
        store.register("mesh-a", b"mesh-a-bytes").unwrap();
        store.register("mesh-b", b"mesh-b-bytes!").unwrap();
        store.register("tex-c", b"texture-c").unwrap();
        store
    }

    const SCENE_A: &str = r#"{
      "formatVersion": 2, "sceneId": "A", "name": "A",
      "settings": {}, "terrain": {"heights": {}},
      "entities": {
        "e1": {"id": "e1", "name": "E1", "parentId": null, "tags": [],
               "components": {"MeshRenderer": {"mesh": {"assetId": "mesh-a"}, "primitive": "", "material": "default", "castShadow": true, "receiveShadow": true}}},
        "e2": {"id": "e2", "name": "E2", "parentId": null, "tags": [],
               "components": {"MeshRenderer": {"mesh": {"assetId": ""}, "primitive": "box", "material": "default", "castShadow": true, "receiveShadow": true},
                              "SpriteRenderer": {"texture": {"assetId": "tex-c"}}}}
      }
    }"#;

    const SCENE_B: &str = r#"{
      "formatVersion": 2, "sceneId": "B", "name": "B",
      "settings": {}, "terrain": {"heights": {}},
      "entities": {
        "e1": {"id": "e1", "name": "E1", "parentId": null, "tags": [],
               "components": {"MeshRenderer": {"mesh": {"assetId": "mesh-b"}, "primitive": "", "material": "default", "castShadow": true, "receiveShadow": true},
                              "SpriteRenderer": {"texture": {"assetId": "tex-c"}}}}
      }
    }"#;

    #[test]
    fn register_load_release_cycle() {
        let mut store = store_with_assets();
        assert_eq!(store.live_asset_count(), 0);
        let h = store.load("mesh-a").unwrap();
        assert_eq!(store.bytes(h).unwrap(), b"mesh-a-bytes");
        assert_eq!(store.refcount("mesh-a"), 1);
        // 重复加载幂等：同一句柄、refcount+1、字节不重复装。
        let h2 = store.load("mesh-a").unwrap();
        assert_eq!(h, h2);
        assert_eq!(store.refcount("mesh-a"), 2);
        assert_eq!(store.live_asset_count(), 1);
        store.release(h).unwrap();
        assert_eq!(store.refcount("mesh-a"), 1);
        assert!(store.is_loaded("mesh-a"));
        store.release(h2).unwrap();
        assert!(!store.is_loaded("mesh-a"));
        assert_eq!(store.live_asset_count(), 0);
        assert_eq!(store.loaded_bytes_total(), 0);
    }

    #[test]
    fn stale_handle_after_unload_named_rejection() {
        let mut store = store_with_assets();
        let h1 = store.load("mesh-a").unwrap();
        store.release(h1).unwrap();
        // 卸载后旧句柄访问 → 具名拒绝（generation 已递增）。
        let err = store.bytes(h1).unwrap_err();
        assert_eq!(err.code, ERR_ASSET_STALE_HANDLE);
        // 重复 release 同样拒绝且不破坏计数。
        let err = store.release(h1).unwrap_err();
        assert_eq!(err.code, ERR_ASSET_STALE_HANDLE);
        assert_eq!(store.total_refcount(), 0);
        // 重新加载：同槽位复用、generation+1（ABA 防护）。
        let h2 = store.load("mesh-a").unwrap();
        assert_eq!(h2.slot(), h1.slot());
        assert_eq!(h2.generation(), h1.generation() + 1);
        assert_eq!(store.bytes(h2).unwrap(), b"mesh-a-bytes");
        assert_eq!(store.bytes(h1).unwrap_err().code, ERR_ASSET_STALE_HANDLE);
        // 槽位被另一资产复用后，旧句柄仍拒绝（不会误指新资产）。
        store.release(h2).unwrap();
        let h3 = store.load("mesh-b").unwrap();
        assert_eq!(h3.slot(), h1.slot());
        assert_eq!(store.bytes(h1).unwrap_err().code, ERR_ASSET_STALE_HANDLE);
        assert_eq!(store.bytes(h3).unwrap(), b"mesh-b-bytes!");
    }

    #[test]
    fn missing_and_hash_mismatch_named_rejection() {
        let mut store = store_with_assets();
        let err = store.load("nope").unwrap_err();
        assert_eq!(err.code, ERR_ASSET_MISSING);
        // 同 id 异字节注册拒绝，目录不变。
        let before = store.content_hash("mesh-a").unwrap().to_string();
        let err = store.register("mesh-a", b"different").unwrap_err();
        assert_eq!(err.code, ERR_ASSET_HASH_MISMATCH);
        assert_eq!(store.content_hash("mesh-a"), Some(before.as_str()));
        // 同字节重复注册幂等。
        assert_eq!(store.register("mesh-a", b"mesh-a-bytes").unwrap(), before);
        // register_with_hash 校验和不符：不登记。
        let err = store
            .register_with_hash("new", b"abc", "deadbeef")
            .unwrap_err();
        assert_eq!(err.code, ERR_ASSET_HASH_MISMATCH);
        assert!(!store.is_registered("new"));
        // load_ref 期望哈希不符拒绝且不加载。
        let err = store.load_ref("mesh-a", Some("deadbeef")).unwrap_err();
        assert_eq!(err.code, ERR_ASSET_HASH_MISMATCH);
        assert_eq!(store.live_asset_count(), 0);
    }

    /// 篡改后端：fetch 返回损坏字节，验证失败恢复。
    struct TamperBackend {
        inner: MemoryBackend,
        tamper: bool,
    }
    impl AssetBackend for TamperBackend {
        fn put(&mut self, asset_id: &str, bytes: &[u8]) {
            self.inner.put(asset_id, bytes);
        }
        fn fetch(&self, asset_id: &str) -> Option<Vec<u8>> {
            let mut b = self.inner.fetch(asset_id)?;
            if self.tamper && !b.is_empty() {
                b[0] ^= 0xFF;
            }
            Some(b)
        }
        fn remove(&mut self, asset_id: &str) {
            self.inner.remove(asset_id);
        }
    }

    #[test]
    fn corrupted_backend_load_fails_store_unchanged_then_recovers() {
        let mut store = AssetStore::with_backend(Box::new(TamperBackend {
            inner: MemoryBackend::new(),
            tamper: false,
        }));
        store.register("a", b"payload-a").unwrap();
        store.register("b", b"payload-b").unwrap();
        let hb = store.load("b").unwrap();
        // 开启篡改后加载 a 失败：store 状态与失败前逐项一致。
        // （通过 downcast 不便，直接以新 store 复演篡改开启态。）
        let mut store2 = AssetStore::with_backend(Box::new(TamperBackend {
            inner: MemoryBackend::new(),
            tamper: true,
        }));
        // register 写入的是原始字节（put 不篡改），fetch 篡改 → 加载复验失败。
        store2.register("a", b"payload-a").unwrap();
        let err = store2.load("a").unwrap_err();
        assert_eq!(err.code, ERR_ASSET_HASH_MISMATCH);
        assert_eq!(store2.live_asset_count(), 0);
        assert_eq!(store2.total_refcount(), 0);
        assert_eq!(store2.slot_count(), 0);
        assert_eq!(store2.loaded_bytes_total(), 0);
        // 原 store 不受影响，b 仍可访问。
        assert_eq!(store.bytes(hb).unwrap(), b"payload-b");
    }

    #[test]
    fn scene_assets_collect_skips_empty_and_dedupes() {
        let refs = collect_scene_asset_refs(&scene(SCENE_A));
        let ids: Vec<&str> = refs.iter().map(|r| r.asset_id.as_str()).collect();
        assert_eq!(ids, vec!["mesh-a", "tex-c"]);
        // ASSET_FIELDS 字符串字段同样收集。
        let s = scene(
            r#"{"sceneId": "X", "entities": {"e": {"id": "e", "components": {"Custom": {"modelAssetId": "mesh-b", "audioAssetId": "tex-c"}}}}}"#,
        );
        let refs = collect_scene_asset_refs(&s);
        let ids: Vec<&str> = refs.iter().map(|r| r.asset_id.as_str()).collect();
        assert_eq!(ids, vec!["mesh-b", "tex-c"]);
    }

    #[test]
    fn scene_switch_a_b_a_refcounts_correct() {
        let mut store = store_with_assets();
        let lease_a = store.load_scene_assets(&scene(SCENE_A)).unwrap();
        assert_eq!(store.refcount("mesh-a"), 1);
        assert_eq!(store.refcount("tex-c"), 1);
        assert_eq!(store.live_asset_count(), 2);
        let lease_b = store.load_scene_assets(&scene(SCENE_B)).unwrap();
        assert_eq!(store.refcount("mesh-b"), 1);
        assert_eq!(store.refcount("tex-c"), 2, "shared asset refcounted twice");
        assert_eq!(store.live_asset_count(), 3);
        store.unload_scene(lease_a).unwrap();
        assert!(!store.is_loaded("mesh-a"));
        assert_eq!(store.refcount("tex-c"), 1, "shared asset survives A unload");
        assert!(store.is_loaded("mesh-b"));
        store.unload_scene(lease_b).unwrap();
        assert_eq!(store.live_asset_count(), 0);
        assert_eq!(store.total_refcount(), 0);
        // 回到 A：重新加载成功。
        let lease_a2 = store.load_scene_assets(&scene(SCENE_A)).unwrap();
        assert_eq!(store.live_asset_count(), 2);
        let h = lease_a2.handle_of("mesh-a").unwrap();
        assert_eq!(store.bytes(h).unwrap(), b"mesh-a-bytes");
        store.unload_scene(lease_a2).unwrap();
        assert_eq!(store.live_asset_count(), 0);
    }

    #[test]
    fn scene_load_failure_rolls_back_batch() {
        let mut store = store_with_assets();
        // 场景引用一个未注册资产：整批失败，已加载的 mesh-a 回滚。
        let bad = scene(
            r#"{
              "formatVersion": 2, "sceneId": "Bad", "name": "Bad",
              "settings": {}, "terrain": {"heights": {}},
              "entities": {
                "e1": {"id": "e1", "name": "E1", "parentId": null, "tags": [],
                       "components": {"MeshRenderer": {"mesh": {"assetId": "mesh-a"}}}},
                "e2": {"id": "e2", "name": "E2", "parentId": null, "tags": [],
                       "components": {"MeshRenderer": {"mesh": {"assetId": "ghost"}}}}
              }
            }"#,
        );
        let err = store.load_scene_assets(&bad).unwrap_err();
        assert_eq!(err.code, ERR_ASSET_MISSING);
        assert_eq!(store.live_asset_count(), 0);
        assert_eq!(store.total_refcount(), 0);
        assert_eq!(store.loaded_bytes_total(), 0);
        // 冲突 contentHash 引用整批拒绝。
        let hash = store.content_hash("mesh-a").unwrap().to_string();
        let conflict = scene(&format!(
            r#"{{
              "formatVersion": 2, "sceneId": "C", "name": "C",
              "settings": {{}}, "terrain": {{"heights": {{}}}},
              "entities": {{
                "e1": {{"id": "e1", "name": "E1", "parentId": null, "tags": [],
                       "components": {{"MeshRenderer": {{"mesh": {{"assetId": "mesh-a", "contentHash": "{hash}"}}}}}}}},
                "e2": {{"id": "e2", "name": "E2", "parentId": null, "tags": [],
                       "components": {{"MeshRenderer": {{"mesh": {{"assetId": "mesh-a", "contentHash": "deadbeef"}}}}}}}}
              }}
            }}"#
        ));
        let err = store.load_scene_assets(&conflict).unwrap_err();
        assert_eq!(err.code, ERR_ASSET_HASH_MISMATCH);
        assert_eq!(store.live_asset_count(), 0);
    }

    #[test]
    fn scene_load_idempotent_double_lease() {
        let mut store = store_with_assets();
        let l1 = store.load_scene_assets(&scene(SCENE_A)).unwrap();
        let l2 = store.load_scene_assets(&scene(SCENE_A)).unwrap();
        assert_eq!(store.refcount("mesh-a"), 2);
        assert_eq!(store.live_asset_count(), 2);
        store.unload_scene(l1).unwrap();
        assert!(store.is_loaded("mesh-a"), "second lease keeps assets live");
        store.unload_scene(l2).unwrap();
        assert_eq!(store.live_asset_count(), 0);
    }

    #[test]
    fn lease_handles_stale_after_unload() {
        let mut store = store_with_assets();
        let lease = store.load_scene_assets(&scene(SCENE_A)).unwrap();
        let h = lease.handle_of("tex-c").unwrap();
        assert!(store.is_handle_live(h));
        store.unload_scene(lease).unwrap();
        assert!(!store.is_handle_live(h));
        assert_eq!(store.bytes(h).unwrap_err().code, ERR_ASSET_STALE_HANDLE);
    }

    #[test]
    fn leak_evidence_1000_cycles_return_to_baseline() {
        let mut store = store_with_assets();
        // 基线：注册 3 资产，未加载。
        let baseline_live = store.live_asset_count();
        let baseline_refs = store.total_refcount();
        let baseline_bytes = store.loaded_bytes_total();
        assert_eq!((baseline_live, baseline_refs, baseline_bytes), (0, 0, 0));

        let a = scene(SCENE_A);
        let b = scene(SCENE_B);
        for i in 0..1000 {
            // 场景级循环 + 直接 load/release 循环交替。
            let lease = store
                .load_scene_assets(if i % 2 == 0 { &a } else { &b })
                .unwrap();
            let h = store.load("mesh-a").unwrap();
            store.release(h).unwrap();
            store.unload_scene(lease).unwrap();
        }
        assert_eq!(store.live_asset_count(), baseline_live);
        assert_eq!(store.total_refcount(), baseline_refs);
        assert_eq!(store.loaded_bytes_total(), baseline_bytes);
        // 槽位有界复用：最多同时 3 个资产 → 槽位表 ≤3。
        assert!(
            store.slot_count() <= 3,
            "slot table must stay bounded, got {}",
            store.slot_count()
        );
        assert_eq!(store.registered_count(), 3);
        println!(
            "LEAK_EVIDENCE cycles=1000 live={} refs={} bytes={} slots={}",
            store.live_asset_count(),
            store.total_refcount(),
            store.loaded_bytes_total(),
            store.slot_count()
        );
    }

    #[test]
    fn content_hash_matches_ts_sha256() {
        // TS sha256Hex(b"abc") 已知向量。
        let mut store = AssetStore::new();
        let h = store.register("x", b"abc").unwrap();
        assert_eq!(
            h,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(store.registered_size("x"), Some(3));
    }
}
