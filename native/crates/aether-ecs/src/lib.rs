//! Aether 自有 ECS 镜像：实体句柄簿记、组件存储、层级、变更追踪。
//!
//! G15-A A3 实现。权威边界（桥接 #49 A3 非租约准入）：
//! - TS Core Host 持唯一权威租约；本镜像**不是第二权威**。
//! - 镜像只能由权威场景（经 `aether-scene` 校验的 SceneData）同步构建：
//!   公开 API 只有三条写入口——`from_scene` / `rebuild_from_scene` /
//!   `sync_to_scene`，且三者都只接受权威场景输入。没有
//!   spawn/despawn/set_component 等绕过权威的写路径（API 面由
//!   `tests/api_surface.rs` 机器审查锁定）。
//! - 镜像状态哈希 = 权威投影（`to_scene()`）的 canonical 状态哈希，
//!   与权威场景 `stateHash` 逐字相等即证明「镜像 ≡ 权威投影」。
//!
//! TS 对齐源：`packages/engine-core/src/world.ts`（运行时 World）、
//! `scene.ts`（SceneData/组件注册表）、`commands.ts`（entity.delete
//! 子级处置语义）。对照表见 `docs/g15a/ECS_MIRROR.md`。
//!
//! 增量同步路线选择：**场景 diff**（非命令 footprint）。理由：
//! (1) 依赖方向——`aether-ecs` 只能依赖 core-types/scene，命令足迹
//! 语义在 `aether-authority`（其依赖 ecs，反向依赖被 check-deps 禁止）；
//! (2) diff 以权威场景为唯一真相，增量结果与全量重建的哈希等价可
//! 直接证明；(3) authority 提交后本就持有 resulting scene，传场景
//! 不增加协议面。

use std::collections::BTreeMap;

use aether_core_types::{deep_equal, state_hash, Map, Value};

/// 本 crate 的名称：供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-ecs"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name(), aether_scene::crate_name()]
}

// ===========================================================================
// 错误
// ===========================================================================

/// 与 TS `errors.ts` ERR 码对齐的校验码（组件类型化读取失败等）。
pub const ERR_VALIDATION: &str = "VALIDATION_ERROR";
/// sync_to_scene 收到不同 sceneId 的场景（场景切换须走 rebuild）。
pub const ERR_SCENE_MISMATCH: &str = "MIRROR_SCENE_MISMATCH";
/// 权威场景中 parentId 指向不存在的实体（悬空父引用，整批拒绝）。
pub const ERR_DANGLING_PARENT: &str = "MIRROR_DANGLING_PARENT";
/// 权威场景中存在 parent 环（整批拒绝）。
pub const ERR_PARENT_CYCLE: &str = "MIRROR_PARENT_CYCLE";
/// 句柄空间耗尽（u32 单调分配到顶；实际不可达，fail-closed 登记）。
pub const ERR_HANDLE_EXHAUSTED: &str = "MIRROR_HANDLE_EXHAUSTED";

/// 镜像错误：`code` 具名，同步类错误保证镜像状态零变化。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MirrorError {
    pub code: &'static str,
    pub message: String,
}

impl MirrorError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        MirrorError {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for MirrorError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for MirrorError {}

impl From<aether_scene::SceneError> for MirrorError {
    fn from(e: aether_scene::SceneError) -> Self {
        MirrorError {
            code: e.code,
            message: e.message,
        }
    }
}

// ===========================================================================
// 句柄与类型化组件
// ===========================================================================

/// 镜像本地实体句柄。`0` 为无效句柄（TS `World.nextId` 自 1 起）。
///
/// 句柄规则（与 TS world.ts 对照见 ECS_MIRROR.md）：
/// - 分配单调递增；实体存活期间句柄不变（增量同步与同场景 rebuild
///   都保留存活实体的句柄）；
/// - despawn 后句柄**永不复用**（防 ABA；TS World 无 despawn、
///   nextId 只增不减，本镜像把该语义显式化）；
/// - 场景切换（rebuild 到不同 sceneId）时旧场景全部句柄退役；
/// - 句柄永不进入权威数据（存档/WAL/金标只用 uuid）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct EntityHandle(pub u32);

impl EntityHandle {
    /// 无效句柄哨兵。
    pub const INVALID: EntityHandle = EntityHandle(0);

    /// 是否为有效句柄（非 0）。
    pub fn is_valid(self) -> bool {
        self.0 != 0
    }
}

/// 三维向量（TS `Vec3`）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// 类型化 Transform（字段/默认值对齐 TS 注册表 `Transform`）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Transform {
    pub position: Vec3,
    /// 欧拉角（度），与 TS 注册表注释一致。
    pub rotation: Vec3,
    pub scale: Vec3,
}

impl Default for Transform {
    fn default() -> Self {
        Transform {
            position: Vec3 {
                x: 0.0,
                y: 0.0,
                z: 0.0,
            },
            rotation: Vec3 {
                x: 0.0,
                y: 0.0,
                z: 0.0,
            },
            scale: Vec3 {
                x: 1.0,
                y: 1.0,
                z: 1.0,
            },
        }
    }
}

/// 类型化 Collider（字段/默认值对齐 TS 注册表 `Collider`）。
#[derive(Clone, Debug, PartialEq)]
pub struct Collider {
    /// box | sphere | capsule | mesh（TS 注册表注释域；未知字符串
    /// 按 TS validate 语义放行——注册表只校验类型，不校验枚举域）。
    pub shape: String,
    pub size: Vec3,
    pub offset: Vec3,
    pub is_trigger: bool,
}

impl Default for Collider {
    fn default() -> Self {
        Collider {
            shape: "box".to_string(),
            size: Vec3 {
                x: 1.0,
                y: 1.0,
                z: 1.0,
            },
            offset: Vec3 {
                x: 0.0,
                y: 0.0,
                z: 0.0,
            },
            is_trigger: false,
        }
    }
}

/// 类型化 Rigidbody（字段/默认值对齐 TS 注册表 `Rigidbody`）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rigidbody {
    pub mass: f64,
    pub kinematic: bool,
}

impl Default for Rigidbody {
    fn default() -> Self {
        Rigidbody {
            mass: 1.0,
            kinematic: false,
        }
    }
}

// ===========================================================================
// 生命周期事件（物理/渲染层消费面）
// ===========================================================================

/// 组件变更种类。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ComponentChangeKind {
    Added,
    Removed,
    Modified,
}

/// 镜像生命周期事件。事件流完整性：从空镜像重放全部事件
/// （Spawned + ComponentChanged{Added}）可重建等价镜像状态；
/// 物理层（aether-physics）以此驱动刚体/碰撞体的创建、销毁与更新。
///
/// 单次同步的事件序（确定性）：Despawned（uuid 序）→ Spawned（uuid 序）
/// → 逐实体（uuid 序）：ParentChanged → MetaChanged →
/// ComponentChanged（组件类型序）；Spawned 实体的组件以
/// ComponentChanged{Added} 在其后发出；Despawned 实体的组件不再逐个
/// 发 Removed（随实体一并消失，消费者按 Despawned 整批清理）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MirrorEvent {
    Spawned {
        handle: EntityHandle,
        uuid: String,
    },
    Despawned {
        handle: EntityHandle,
        uuid: String,
    },
    ComponentChanged {
        handle: EntityHandle,
        uuid: String,
        component_type: String,
        kind: ComponentChangeKind,
    },
    ParentChanged {
        handle: EntityHandle,
        uuid: String,
        old_parent: Option<String>,
        new_parent: Option<String>,
    },
    /// name/tags/visible/locked/layer/未知实体字段变更（非物理事件，
    /// 供渲染/UI 消费；物理层可忽略）。
    MetaChanged {
        handle: EntityHandle,
        uuid: String,
    },
}

// ===========================================================================
// 场景解析（权威场景 → 镜像候选态）
// ===========================================================================

struct ParsedEntity {
    /// EntityData 全部键（除 components）：含未知键，往返保留。
    fields: Map<String, Value>,
    components: BTreeMap<String, Value>,
    parent: Option<String>,
}

struct ParsedScene {
    scene_id: String,
    /// SceneData 全部键（除 entities）：含未知键，往返保留。
    scene_fields: Map<String, Value>,
    entities: BTreeMap<String, ParsedEntity>,
}

/// 把已校验场景解析为镜像候选态，并做层级完整性检查
/// （悬空父引用 / parent 环 → 整批拒绝，镜像零变化）。
///
/// 注：TS `World.fromScene` 对悬空 parentId 容忍为 null；本镜像按
/// G15A_DESIGN §3.2/§6.2 的悬空扫描纪律 fail-closed——权威命令层
/// （entity.setParent/entity.delete）保证权威场景永不悬空，出现悬空
/// 即权威输入损坏，拒绝应用而非静默改写层级。
fn parse_scene(scene: &Value) -> Result<ParsedScene, MirrorError> {
    let obj = scene
        .as_object()
        .expect("validate_scene_typed guarantees object root");
    let scene_id = obj
        .get("sceneId")
        .and_then(|v| v.as_str())
        .expect("validate_scene_typed guarantees sceneId")
        .to_string();
    let mut scene_fields = obj.clone();
    scene_fields.remove("entities");

    let entities_obj = obj
        .get("entities")
        .and_then(|v| v.as_object())
        .expect("validate_scene_typed guarantees entities object");

    let mut entities: BTreeMap<String, ParsedEntity> = BTreeMap::new();
    for (uuid, entity_value) in entities_obj {
        let eo = entity_value
            .as_object()
            .expect("validate_scene_typed guarantees entity objects");
        let mut fields = eo.clone();
        let components_value = fields.remove("components").unwrap_or(Value::Null);
        let mut components: BTreeMap<String, Value> = BTreeMap::new();
        if let Some(comps) = components_value.as_object() {
            for (ctype, data) in comps {
                components.insert(ctype.clone(), data.clone());
            }
        }
        let parent = match eo.get("parentId") {
            Some(Value::String(s)) => Some(s.clone()),
            _ => None,
        };
        entities.insert(
            uuid.clone(),
            ParsedEntity {
                fields,
                components,
                parent,
            },
        );
    }

    // 悬空扫描：parent 必须存在于实体集。
    for (uuid, e) in &entities {
        if let Some(p) = &e.parent {
            if !entities.contains_key(p) {
                return Err(MirrorError::new(
                    ERR_DANGLING_PARENT,
                    format!("entity {uuid} parentId {p} does not exist"),
                ));
            }
        }
    }
    // 环扫描：沿 parent 链上溯，步数超过实体数即环。
    for uuid in entities.keys() {
        let mut cur = uuid.clone();
        let mut steps = 0usize;
        while let Some(p) = &entities[&cur].parent {
            steps += 1;
            if steps > entities.len() {
                return Err(MirrorError::new(
                    ERR_PARENT_CYCLE,
                    format!("parent cycle reachable from entity {uuid}"),
                ));
            }
            cur = p.clone();
        }
    }

    Ok(ParsedScene {
        scene_id,
        scene_fields,
        entities,
    })
}

// ===========================================================================
// 镜像本体
// ===========================================================================

#[derive(Debug)]
struct EntityRecord {
    handle: EntityHandle,
    fields: Map<String, Value>,
    parent: Option<String>,
}

/// ECS 镜像：权威场景的只读投影 + 本地索引。
///
/// 写入口只有 `from_scene` / `rebuild_from_scene` / `sync_to_scene`
/// （全部只接受权威场景）；其余公开方法均为只读查询与事件队列消费
/// （`drain_events` 只取走事件，不改变镜像投影状态）。
#[derive(Debug)]
pub struct EcsMirror {
    scene_id: String,
    scene_fields: Map<String, Value>,
    entities: BTreeMap<String, EntityRecord>,
    /// 组件存储：组件类型 → 句柄 → 组件数据（TS World.stores 同形）。
    stores: BTreeMap<String, BTreeMap<EntityHandle, Value>>,
    uuid_to_handle: BTreeMap<String, EntityHandle>,
    handle_to_uuid: BTreeMap<EntityHandle, String>,
    next_handle: u32,
    events: Vec<MirrorEvent>,
    sync_count: u64,
    authoritative_hash: String,
}

impl EcsMirror {
    // ------------------------------------------------------------------
    // 写入口（仅三条，全部只接受权威场景）
    // ------------------------------------------------------------------

    /// 从权威场景构建镜像：先经 `aether-scene` 校验/迁移
    /// （formatVersion 2 基线；旧版本走迁移链），再做层级完整性检查。
    ///
    /// 句柄按 uuid 字典序分配（确定性；TS World 按对象插入序——句柄
    /// 是镜像本地索引、永不入权威数据，字典序保证跨运行可复现）。
    /// 初始事件：逐实体 Spawned + ComponentChanged{Added}。
    pub fn from_scene(scene: &Value) -> Result<EcsMirror, MirrorError> {
        let validated = aether_scene::validate_scene_typed(scene)?;
        let parsed = parse_scene(&validated)?;
        let mut mirror = EcsMirror {
            scene_id: parsed.scene_id.clone(),
            scene_fields: Map::new(),
            entities: BTreeMap::new(),
            stores: BTreeMap::new(),
            uuid_to_handle: BTreeMap::new(),
            handle_to_uuid: BTreeMap::new(),
            next_handle: 1,
            events: Vec::new(),
            sync_count: 0,
            authoritative_hash: String::new(),
        };
        mirror.apply_parsed(parsed, &validated, true)?;
        Ok(mirror)
    }

    /// 全量重建：以新权威场景整体替换镜像投影。允许场景切换
    /// （sceneId 不同时旧场景句柄全部退役）；同场景重建保留存活
    /// 实体句柄。失败时镜像零变化（validate-then-swap）。
    pub fn rebuild_from_scene(&mut self, scene: &Value) -> Result<(), MirrorError> {
        let validated = aether_scene::validate_scene_typed(scene)?;
        let parsed = parse_scene(&validated)?;
        let scene_switch = parsed.scene_id != self.scene_id;
        self.apply_parsed(parsed, &validated, scene_switch)
    }

    /// 增量同步：把镜像推进到新的权威场景（同 sceneId）。
    ///
    /// 内部以实体级 diff 计算增量（spawn/despawn/组件变更/层级变更），
    /// 但结果状态与全量重建逐字等价：同步后
    /// `state_hash() == state_hash(权威场景)`，且与
    /// `EcsMirror::from_scene(同一场景).state_hash()` 相等
    /// （哈希只依赖 uuid 投影，不依赖句柄编号）。
    /// sceneId 不同 → `MIRROR_SCENE_MISMATCH`（场景切换走 rebuild）。
    pub fn sync_to_scene(&mut self, scene: &Value) -> Result<(), MirrorError> {
        let validated = aether_scene::validate_scene_typed(scene)?;
        let parsed = parse_scene(&validated)?;
        if parsed.scene_id != self.scene_id {
            return Err(MirrorError::new(
                ERR_SCENE_MISMATCH,
                format!(
                    "sync sceneId {} does not match mirror sceneId {}",
                    parsed.scene_id, self.scene_id
                ),
            ));
        }
        self.apply_parsed(parsed, &validated, false)
    }

    /// 应用候选态：先在本地构建全部新索引与事件，成功才整体交换
    /// （validate-then-swap；任一失败镜像零变化）。
    /// `retire_all_handles`：场景切换/初始构建时为 true。
    fn apply_parsed(
        &mut self,
        parsed: ParsedScene,
        validated_scene: &Value,
        retire_all_handles: bool,
    ) -> Result<(), MirrorError> {
        let mut next_handle = self.next_handle;
        let alloc = |next: &mut u32| -> Result<EntityHandle, MirrorError> {
            if *next == u32::MAX {
                return Err(MirrorError::new(
                    ERR_HANDLE_EXHAUSTED,
                    "entity handle space exhausted",
                ));
            }
            let h = EntityHandle(*next);
            *next += 1;
            Ok(h)
        };

        // 句柄分配：同场景保留存活实体句柄；新实体按 uuid 序分配。
        let mut new_uuid_to_handle: BTreeMap<String, EntityHandle> = BTreeMap::new();
        for uuid in parsed.entities.keys() {
            if !retire_all_handles {
                if let Some(h) = self.uuid_to_handle.get(uuid) {
                    new_uuid_to_handle.insert(uuid.clone(), *h);
                    continue;
                }
            }
            let h = alloc(&mut next_handle)?;
            new_uuid_to_handle.insert(uuid.clone(), h);
        }

        // 事件计算（确定序：despawned → spawned → 逐实体变更）。
        let mut events: Vec<MirrorEvent> = Vec::new();
        let old_uuids: Vec<&String> = self.entities.keys().collect();
        for uuid in &old_uuids {
            if !parsed.entities.contains_key(*uuid) {
                events.push(MirrorEvent::Despawned {
                    handle: self.uuid_to_handle[*uuid],
                    uuid: (*uuid).clone(),
                });
            }
        }
        for uuid in parsed.entities.keys() {
            if !self.entities.contains_key(uuid) {
                events.push(MirrorEvent::Spawned {
                    handle: new_uuid_to_handle[uuid],
                    uuid: uuid.clone(),
                });
            }
        }
        for (uuid, new_e) in &parsed.entities {
            let handle = new_uuid_to_handle[uuid];
            match self.entities.get(uuid) {
                None => {
                    for ctype in new_e.components.keys() {
                        events.push(MirrorEvent::ComponentChanged {
                            handle,
                            uuid: uuid.clone(),
                            component_type: ctype.clone(),
                            kind: ComponentChangeKind::Added,
                        });
                    }
                }
                Some(old_e) => {
                    if old_e.parent != new_e.parent {
                        events.push(MirrorEvent::ParentChanged {
                            handle,
                            uuid: uuid.clone(),
                            old_parent: old_e.parent.clone(),
                            new_parent: new_e.parent.clone(),
                        });
                    }
                    if !fields_equal(&old_e.fields, &new_e.fields) {
                        events.push(MirrorEvent::MetaChanged {
                            handle,
                            uuid: uuid.clone(),
                        });
                    }
                    let old_comps = self.components_of(old_e.handle);
                    let mut types: Vec<&String> = old_comps.keys().copied().collect();
                    for t in new_e.components.keys() {
                        if !old_comps.contains_key(t) {
                            types.push(t);
                        }
                    }
                    types.sort();
                    for ctype in types {
                        let kind = match (old_comps.get(ctype), new_e.components.get(ctype)) {
                            (None, Some(_)) => Some(ComponentChangeKind::Added),
                            (Some(_), None) => Some(ComponentChangeKind::Removed),
                            (Some(a), Some(b)) => {
                                if deep_equal(a, b) {
                                    None
                                } else {
                                    Some(ComponentChangeKind::Modified)
                                }
                            }
                            (None, None) => None,
                        };
                        if let Some(kind) = kind {
                            events.push(MirrorEvent::ComponentChanged {
                                handle,
                                uuid: uuid.clone(),
                                component_type: ctype.clone(),
                                kind,
                            });
                        }
                    }
                }
            }
        }

        // 构建新索引。
        let mut new_entities: BTreeMap<String, EntityRecord> = BTreeMap::new();
        let mut new_stores: BTreeMap<String, BTreeMap<EntityHandle, Value>> = BTreeMap::new();
        let mut new_handle_to_uuid: BTreeMap<EntityHandle, String> = BTreeMap::new();
        for (uuid, pe) in parsed.entities {
            let handle = new_uuid_to_handle[&uuid];
            new_handle_to_uuid.insert(handle, uuid.clone());
            for (ctype, data) in &pe.components {
                new_stores
                    .entry(ctype.clone())
                    .or_default()
                    .insert(handle, data.clone());
            }
            new_entities.insert(
                uuid,
                EntityRecord {
                    handle,
                    fields: pe.fields,
                    parent: pe.parent,
                },
            );
        }

        // 整体交换。
        self.scene_id = parsed.scene_id;
        self.scene_fields = parsed.scene_fields;
        self.entities = new_entities;
        self.stores = new_stores;
        self.uuid_to_handle = new_uuid_to_handle;
        self.handle_to_uuid = new_handle_to_uuid;
        self.next_handle = next_handle;
        self.events.extend(events);
        self.sync_count += 1;
        self.authoritative_hash = state_hash(validated_scene);
        debug_assert_eq!(self.state_hash(), self.authoritative_hash);
        Ok(())
    }

    fn components_of(&self, handle: EntityHandle) -> BTreeMap<&String, &Value> {
        let mut out = BTreeMap::new();
        for (ctype, store) in &self.stores {
            if let Some(data) = store.get(&handle) {
                out.insert(ctype, data);
            }
        }
        out
    }

    // ------------------------------------------------------------------
    // 投影与哈希
    // ------------------------------------------------------------------

    /// 重建权威场景投影：scene_fields + 逐实体 fields + 组件存储。
    /// 与同步时输入的校验后权威场景逐字等价（canonical 意义下）。
    pub fn to_scene(&self) -> Value {
        let mut entities = Map::new();
        for (uuid, rec) in &self.entities {
            let mut eo = rec.fields.clone();
            let mut comps = Map::new();
            for (ctype, data) in self.components_of(rec.handle) {
                comps.insert(ctype.clone(), data.clone());
            }
            eo.insert("components".to_string(), Value::Object(comps));
            entities.insert(uuid.clone(), Value::Object(eo));
        }
        let mut scene = self.scene_fields.clone();
        scene.insert("entities".to_string(), Value::Object(entities));
        Value::Object(scene)
    }

    /// 镜像状态哈希：canonical 投影的 SHA-256（TS `stateHash` 等价）。
    /// 与权威场景哈希相等 ⟺ 镜像 ≡ 权威投影。
    pub fn state_hash(&self) -> String {
        state_hash(&self.to_scene())
    }

    /// 最近一次同步的权威场景哈希（同步时记录）。
    pub fn authoritative_hash(&self) -> &str {
        &self.authoritative_hash
    }

    /// 当前镜像场景 id。
    pub fn scene_id(&self) -> &str {
        &self.scene_id
    }

    /// 成功同步次数（含初始构建）。
    pub fn sync_count(&self) -> u64 {
        self.sync_count
    }

    // ------------------------------------------------------------------
    // 只读查询
    // ------------------------------------------------------------------

    /// uuid → 句柄。
    pub fn handle_of(&self, uuid: &str) -> Option<EntityHandle> {
        self.uuid_to_handle.get(uuid).copied()
    }

    /// 句柄 → uuid。
    pub fn uuid_of(&self, handle: EntityHandle) -> Option<&str> {
        self.handle_to_uuid.get(&handle).map(|s| s.as_str())
    }

    /// 实体数。
    pub fn entity_count(&self) -> usize {
        self.entities.len()
    }

    /// 全部实体（句柄升序）：(handle, uuid)。
    pub fn entities(&self) -> Vec<(EntityHandle, &str)> {
        self.handle_to_uuid
            .iter()
            .map(|(h, u)| (*h, u.as_str()))
            .collect()
    }

    fn record(&self, handle: EntityHandle) -> Option<&EntityRecord> {
        self.handle_to_uuid
            .get(&handle)
            .and_then(|u| self.entities.get(u))
    }

    /// 实体名。
    pub fn name(&self, handle: EntityHandle) -> Option<&str> {
        self.record(handle)?
            .fields
            .get("name")
            .and_then(|v| v.as_str())
    }

    /// 父句柄（根实体或句柄无效 → None；用 uuid_of 区分）。
    pub fn parent(&self, handle: EntityHandle) -> Option<EntityHandle> {
        let rec = self.record(handle)?;
        rec.parent
            .as_ref()
            .and_then(|p| self.uuid_to_handle.get(p).copied())
    }

    /// 父 uuid。
    pub fn parent_uuid(&self, handle: EntityHandle) -> Option<&str> {
        self.record(handle)?.parent.as_deref()
    }

    /// 子实体句柄（句柄升序）。
    pub fn children(&self, handle: EntityHandle) -> Vec<EntityHandle> {
        let Some(uuid) = self.handle_to_uuid.get(&handle) else {
            return Vec::new();
        };
        let mut out: Vec<EntityHandle> = self
            .entities
            .values()
            .filter(|r| r.parent.as_deref() == Some(uuid.as_str()))
            .map(|r| r.handle)
            .collect();
        out.sort();
        out
    }

    /// 实体标签。
    pub fn tags(&self, handle: EntityHandle) -> Vec<&str> {
        let Some(rec) = self.record(handle) else {
            return Vec::new();
        };
        match rec.fields.get("tags") {
            Some(Value::Array(items)) => items.iter().filter_map(|v| v.as_str()).collect(),
            _ => Vec::new(),
        }
    }

    /// 原始实体字段（含未知键；只读）。
    pub fn entity_field(&self, handle: EntityHandle, field: &str) -> Option<&Value> {
        self.record(handle)?.fields.get(field)
    }

    /// 通用组件读取（未知组件类型同样可读，往返保留）。
    pub fn get_component(&self, handle: EntityHandle, component_type: &str) -> Option<&Value> {
        self.stores.get(component_type)?.get(&handle)
    }

    /// 是否持有某组件。
    pub fn has_component(&self, handle: EntityHandle, component_type: &str) -> bool {
        self.get_component(handle, component_type).is_some()
    }

    /// 实体持有的组件类型（字典序）。
    pub fn component_types(&self, handle: EntityHandle) -> Vec<&str> {
        self.components_of(handle)
            .keys()
            .map(|s| s.as_str())
            .collect()
    }

    /// 全部已见组件类型（字典序）。
    pub fn all_component_types(&self) -> Vec<&str> {
        self.stores.keys().map(|s| s.as_str()).collect()
    }

    /// 查询同时持有全部所列组件的实体（句柄升序；TS World.query 同义）。
    pub fn query(&self, component_types: &[&str]) -> Vec<EntityHandle> {
        if component_types.is_empty() {
            return self.handle_to_uuid.keys().copied().collect();
        }
        let mut result: Option<Vec<EntityHandle>> = None;
        for ctype in component_types {
            let ids: Vec<EntityHandle> = self
                .stores
                .get(*ctype)
                .map(|s| s.keys().copied().collect())
                .unwrap_or_default();
            result = Some(match result {
                None => ids,
                Some(prev) => prev.into_iter().filter(|h| ids.contains(h)).collect(),
            });
            if result.as_ref().map(|r| r.is_empty()).unwrap_or(false) {
                break;
            }
        }
        result.unwrap_or_default()
    }

    /// 按标签查询（句柄升序；TS World.queryByTag 同义）。
    pub fn query_by_tag(&self, tag: &str) -> Vec<EntityHandle> {
        let mut out: Vec<EntityHandle> = self
            .entities
            .values()
            .filter(|r| {
                matches!(r.fields.get("tags"), Some(Value::Array(items)) if items.iter().any(|v| v.as_str() == Some(tag)))
            })
            .map(|r| r.handle)
            .collect();
        out.sort();
        out
    }

    // ------------------------------------------------------------------
    // 类型化组件读取（缺字段补注册表默认值；错类型具名拒绝）
    // ------------------------------------------------------------------

    /// 类型化 Transform；无该组件 → Ok(None)。
    pub fn transform(&self, handle: EntityHandle) -> Result<Option<Transform>, MirrorError> {
        let Some(data) = self.get_component(handle, "Transform") else {
            return Ok(None);
        };
        let d = Transform::default();
        Ok(Some(Transform {
            position: read_vec3(data, "Transform", "position", d.position)?,
            rotation: read_vec3(data, "Transform", "rotation", d.rotation)?,
            scale: read_vec3(data, "Transform", "scale", d.scale)?,
        }))
    }

    /// 类型化 Collider；无该组件 → Ok(None)。
    pub fn collider(&self, handle: EntityHandle) -> Result<Option<Collider>, MirrorError> {
        let Some(data) = self.get_component(handle, "Collider") else {
            return Ok(None);
        };
        let d = Collider::default();
        Ok(Some(Collider {
            shape: read_string(data, "Collider", "shape", &d.shape)?,
            size: read_vec3(data, "Collider", "size", d.size)?,
            offset: read_vec3(data, "Collider", "offset", d.offset)?,
            is_trigger: read_bool(data, "Collider", "isTrigger", d.is_trigger)?,
        }))
    }

    /// 类型化 Rigidbody；无该组件 → Ok(None)。
    pub fn rigidbody(&self, handle: EntityHandle) -> Result<Option<Rigidbody>, MirrorError> {
        let Some(data) = self.get_component(handle, "Rigidbody") else {
            return Ok(None);
        };
        let d = Rigidbody::default();
        let mass = read_number(data, "Rigidbody", "mass", d.mass)?;
        if mass < 0.0 {
            return Err(MirrorError::new(
                ERR_VALIDATION,
                "Rigidbody.mass below min 0",
            ));
        }
        Ok(Some(Rigidbody {
            mass,
            kinematic: read_bool(data, "Rigidbody", "kinematic", d.kinematic)?,
        }))
    }

    // ------------------------------------------------------------------
    // 事件队列消费
    // ------------------------------------------------------------------

    /// 待消费事件数。
    pub fn pending_event_count(&self) -> usize {
        self.events.len()
    }

    /// 查看待消费事件（不取走）。
    pub fn peek_events(&self) -> &[MirrorEvent] {
        &self.events
    }

    /// 取走全部待消费事件（物理/渲染层每步消费）。
    /// 只排空队列，不改变镜像投影状态。
    pub fn drain_events(&mut self) -> Vec<MirrorEvent> {
        std::mem::take(&mut self.events)
    }

    #[cfg(test)]
    fn set_next_handle_for_test(&mut self, next: u32) {
        self.next_handle = next;
    }
}

fn fields_equal(a: &Map<String, Value>, b: &Map<String, Value>) -> bool {
    // parentId 变更已单独发 ParentChanged；MetaChanged 只看其余字段。
    let mut ka: Vec<&String> = a.keys().filter(|k| *k != "parentId").collect();
    let mut kb: Vec<&String> = b.keys().filter(|k| *k != "parentId").collect();
    ka.sort();
    kb.sort();
    if ka != kb {
        return false;
    }
    ka.iter().all(|k| deep_equal(&a[*k], &b[*k]))
}

fn component_object<'a>(
    data: &'a Value,
    ctype: &str,
) -> Result<&'a Map<String, Value>, MirrorError> {
    data.as_object().ok_or_else(|| {
        MirrorError::new(
            ERR_VALIDATION,
            format!("{ctype} component data must be an object"),
        )
    })
}

fn read_vec3(data: &Value, ctype: &str, field: &str, default: Vec3) -> Result<Vec3, MirrorError> {
    let obj = component_object(data, ctype)?;
    let Some(v) = obj.get(field) else {
        return Ok(default);
    };
    let bad = || {
        MirrorError::new(
            ERR_VALIDATION,
            format!("{ctype}.{field} must be a vec3 {{x,y,z}}"),
        )
    };
    let o = v.as_object().ok_or_else(bad)?;
    let num = |k: &str| -> Result<f64, MirrorError> {
        o.get(k)
            .and_then(|n| n.as_f64())
            .filter(|f| f.is_finite())
            .ok_or_else(bad)
    };
    Ok(Vec3 {
        x: num("x")?,
        y: num("y")?,
        z: num("z")?,
    })
}

fn read_number(data: &Value, ctype: &str, field: &str, default: f64) -> Result<f64, MirrorError> {
    let obj = component_object(data, ctype)?;
    let Some(v) = obj.get(field) else {
        return Ok(default);
    };
    v.as_f64().filter(|f| f.is_finite()).ok_or_else(|| {
        MirrorError::new(
            ERR_VALIDATION,
            format!("{ctype}.{field} must be a finite number"),
        )
    })
}

fn read_string(
    data: &Value,
    ctype: &str,
    field: &str,
    default: &str,
) -> Result<String, MirrorError> {
    let obj = component_object(data, ctype)?;
    let Some(v) = obj.get(field) else {
        return Ok(default.to_string());
    };
    v.as_str().map(|s| s.to_string()).ok_or_else(|| {
        MirrorError::new(ERR_VALIDATION, format!("{ctype}.{field} must be a string"))
    })
}

fn read_bool(data: &Value, ctype: &str, field: &str, default: bool) -> Result<bool, MirrorError> {
    let obj = component_object(data, ctype)?;
    let Some(v) = obj.get(field) else {
        return Ok(default);
    };
    v.as_bool().ok_or_else(|| {
        MirrorError::new(ERR_VALIDATION, format!("{ctype}.{field} must be a boolean"))
    })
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

    fn validated_hash(s: &Value) -> String {
        state_hash(&aether_scene::validate_scene_typed(s).expect("valid scene"))
    }

    const S0: &str = r#"{
      "formatVersion": 2, "sceneId": "s1", "name": "Test",
      "settings": {}, "terrain": {"heights": {}},
      "entities": {
        "gp": {"id": "gp", "name": "Grandparent", "parentId": null, "tags": ["root"],
               "components": {"Transform": {"position": {"x":0,"y":0,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}}}},
        "parent": {"id": "parent", "name": "Parent", "parentId": "gp", "tags": [],
               "components": {"Transform": {"position": {"x":1,"y":0,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}},
                              "Collider": {"shape": "box", "size": {"x":2,"y":2,"z":2}, "offset": {"x":0,"y":1,"z":0}, "isTrigger": false},
                              "Rigidbody": {"mass": 3, "kinematic": false}}},
        "child": {"id": "child", "name": "Child", "parentId": "parent", "tags": ["npc"],
               "components": {"Transform": {"position": {"x":0,"y":2,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}}}}
      }
    }"#;

    // TS entity.delete 应用结果：parent 删除，child 重挂到 gp。
    const S1_DELETE_PARENT: &str = r#"{
      "formatVersion": 2, "sceneId": "s1", "name": "Test",
      "settings": {}, "terrain": {"heights": {}},
      "entities": {
        "gp": {"id": "gp", "name": "Grandparent", "parentId": null, "tags": ["root"],
               "components": {"Transform": {"position": {"x":0,"y":0,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}}}},
        "child": {"id": "child", "name": "Child", "parentId": "gp", "tags": ["npc"],
               "components": {"Transform": {"position": {"x":0,"y":2,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}},
                              "Collider": {"shape": "sphere", "size": {"x":1,"y":1,"z":1}, "offset": {"x":0,"y":0,"z":0}, "isTrigger": true}}}
      }
    }"#;

    const S2_SPAWN: &str = r#"{
      "formatVersion": 2, "sceneId": "s1", "name": "Test",
      "settings": {}, "terrain": {"heights": {}},
      "entities": {
        "gp": {"id": "gp", "name": "Grandparent", "parentId": null, "tags": ["root"],
               "components": {"Transform": {"position": {"x":0,"y":0,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}}}},
        "child": {"id": "child", "name": "Child", "parentId": "gp", "tags": ["npc"],
               "components": {"Transform": {"position": {"x":0,"y":2,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}},
                              "Collider": {"shape": "sphere", "size": {"x":1,"y":1,"z":1}, "offset": {"x":0,"y":0,"z":0}, "isTrigger": true}}},
        "newbie": {"id": "newbie", "name": "Newbie", "parentId": "child", "tags": [],
               "components": {"Rigidbody": {"mass": 0.5, "kinematic": true}}}
      }
    }"#;

    #[test]
    fn from_scene_hash_equals_authoritative() {
        let s = scene(S0);
        let m = EcsMirror::from_scene(&s).unwrap();
        assert_eq!(m.state_hash(), validated_hash(&s));
        assert_eq!(m.state_hash(), m.authoritative_hash());
        assert_eq!(m.entity_count(), 3);
        // 句柄按 uuid 序：child=1, gp=2, parent=3
        assert_eq!(m.handle_of("child"), Some(EntityHandle(1)));
        assert_eq!(m.handle_of("gp"), Some(EntityHandle(2)));
        assert_eq!(m.handle_of("parent"), Some(EntityHandle(3)));
        assert_eq!(m.uuid_of(EntityHandle(3)), Some("parent"));
        assert_eq!(m.uuid_of(EntityHandle::INVALID), None);
    }

    #[test]
    fn incremental_sync_hash_equals_rebuild() {
        let mut m = EcsMirror::from_scene(&scene(S0)).unwrap();
        m.drain_events();
        m.sync_to_scene(&scene(S1_DELETE_PARENT)).unwrap();
        assert_eq!(m.state_hash(), validated_hash(&scene(S1_DELETE_PARENT)));
        m.sync_to_scene(&scene(S2_SPAWN)).unwrap();
        let rebuilt = EcsMirror::from_scene(&scene(S2_SPAWN)).unwrap();
        assert_eq!(m.state_hash(), rebuilt.state_hash());
        assert_eq!(m.state_hash(), validated_hash(&scene(S2_SPAWN)));
        // 句柄稳定性：存活实体句柄跨同步不变；despawn 句柄不复用。
        assert_eq!(m.handle_of("child"), Some(EntityHandle(1)));
        assert_eq!(m.handle_of("gp"), Some(EntityHandle(2)));
        let newbie = m.handle_of("newbie").unwrap();
        assert!(
            newbie.0 > 3,
            "despawned handle 3 must not be reused, got {newbie:?}"
        );
        assert_eq!(m.uuid_of(EntityHandle(3)), None);
    }

    #[test]
    fn discard_and_rebuild_hash_consistent() {
        let mut m = EcsMirror::from_scene(&scene(S0)).unwrap();
        m.sync_to_scene(&scene(S1_DELETE_PARENT)).unwrap();
        let h1 = m.state_hash();
        drop(m);
        let m2 = EcsMirror::from_scene(&scene(S1_DELETE_PARENT)).unwrap();
        assert_eq!(h1, m2.state_hash());
        // 同场景 rebuild 也保持哈希与句柄。
        let mut m3 = EcsMirror::from_scene(&scene(S0)).unwrap();
        let child_h = m3.handle_of("child");
        m3.rebuild_from_scene(&scene(S1_DELETE_PARENT)).unwrap();
        assert_eq!(m3.state_hash(), h1);
        assert_eq!(m3.handle_of("child"), child_h);
    }

    #[test]
    fn delete_parent_reparents_children_like_ts() {
        // TS commands.ts entity.delete apply: children reparented to the
        // deleted entity's parent (no silent subtree loss).
        let mut m = EcsMirror::from_scene(&scene(S0)).unwrap();
        m.drain_events();
        m.sync_to_scene(&scene(S1_DELETE_PARENT)).unwrap();
        let events = m.drain_events();
        let gp = m.handle_of("gp").unwrap();
        let child = m.handle_of("child").unwrap();
        assert_eq!(m.parent(child), Some(gp));
        assert_eq!(m.children(gp), vec![child]);
        assert!(events
            .iter()
            .any(|e| matches!(e, MirrorEvent::Despawned { uuid, .. } if uuid == "parent")));
        assert!(!events
            .iter()
            .any(|e| matches!(e, MirrorEvent::Despawned { uuid, .. } if uuid == "child")));
        assert!(events.iter().any(|e| matches!(
            e,
            MirrorEvent::ParentChanged { uuid, old_parent: Some(o), new_parent: Some(n), .. }
            if uuid == "child" && o == "parent" && n == "gp"
        )));
        // child 新增 Collider → ComponentChanged Added
        assert!(events.iter().any(|e| matches!(
            e,
            MirrorEvent::ComponentChanged { uuid, component_type, kind: ComponentChangeKind::Added, .. }
            if uuid == "child" && component_type == "Collider"
        )));
    }

    #[test]
    fn unknown_component_and_fields_round_trip() {
        let s = scene(
            r#"{
              "formatVersion": 2, "sceneId": "sx", "name": "X", "futureSceneKey": {"a": [1,2,3]},
              "settings": {"custom": true}, "terrain": {"heights": {}},
              "entities": {
                "e1": {"id": "e1", "name": "E", "parentId": null, "tags": [], "futureEntityKey": "keep-me",
                       "visible": false, "layer": "Fx",
                       "components": {
                         "Transform": {"position": {"x":1,"y":2,"z":3}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}, "futureField": 42},
                         "FutureComponent": {"nested": {"deep": [true, null, "s"]}, "n": 1.5}
                       }}
              }
            }"#,
        );
        let mut m = EcsMirror::from_scene(&s).unwrap();
        let validated = aether_scene::validate_scene_typed(&s).unwrap();
        assert!(deep_equal(&m.to_scene(), &validated));
        let h = m.handle_of("e1").unwrap();
        assert!(m.has_component(h, "FutureComponent"));
        assert_eq!(
            m.entity_field(h, "futureEntityKey")
                .and_then(|v| v.as_str()),
            Some("keep-me")
        );
        // 同步到自身（无变化）后仍逐字保留且无事件。
        m.drain_events();
        m.sync_to_scene(&s).unwrap();
        assert!(deep_equal(&m.to_scene(), &validated));
        assert_eq!(m.pending_event_count(), 0);
    }

    #[test]
    fn dangling_parent_sync_rejected_mirror_unchanged() {
        let mut m = EcsMirror::from_scene(&scene(S0)).unwrap();
        let before = m.state_hash();
        m.drain_events();
        let bad = scene(
            r#"{
              "formatVersion": 2, "sceneId": "s1", "name": "Test",
              "settings": {}, "terrain": {"heights": {}},
              "entities": {
                "orphan": {"id": "orphan", "name": "O", "parentId": "ghost", "tags": [], "components": {}}
              }
            }"#,
        );
        let err = m.sync_to_scene(&bad).unwrap_err();
        assert_eq!(err.code, ERR_DANGLING_PARENT);
        assert_eq!(m.state_hash(), before);
        assert_eq!(m.pending_event_count(), 0);
        assert_eq!(m.entity_count(), 3);
    }

    #[test]
    fn parent_cycle_rejected() {
        let bad = scene(
            r#"{
              "formatVersion": 2, "sceneId": "sc", "name": "C",
              "settings": {}, "terrain": {"heights": {}},
              "entities": {
                "a": {"id": "a", "name": "A", "parentId": "b", "tags": [], "components": {}},
                "b": {"id": "b", "name": "B", "parentId": "a", "tags": [], "components": {}}
              }
            }"#,
        );
        let err = EcsMirror::from_scene(&bad).unwrap_err();
        assert_eq!(err.code, ERR_PARENT_CYCLE);
    }

    #[test]
    fn scene_mismatch_sync_rejected_rebuild_switches() {
        let mut m = EcsMirror::from_scene(&scene(S0)).unwrap();
        let other = scene(
            r#"{
              "formatVersion": 2, "sceneId": "other", "name": "Other",
              "settings": {}, "terrain": {"heights": {}},
              "entities": {
                "child": {"id": "child", "name": "OtherChild", "parentId": null, "tags": [], "components": {}}
              }
            }"#,
        );
        let err = m.sync_to_scene(&other).unwrap_err();
        assert_eq!(err.code, ERR_SCENE_MISMATCH);
        let old_child = m.handle_of("child").unwrap();
        m.rebuild_from_scene(&other).unwrap();
        assert_eq!(m.scene_id(), "other");
        assert_eq!(m.entity_count(), 1);
        // 场景切换：同名 uuid 也不复用旧句柄。
        assert_ne!(m.handle_of("child"), Some(old_child));
        assert_eq!(m.uuid_of(old_child), None);
        assert_eq!(m.state_hash(), validated_hash(&other));
    }

    #[test]
    fn typed_components_defaults_and_validation() {
        let m = EcsMirror::from_scene(&scene(S0)).unwrap();
        let parent = m.handle_of("parent").unwrap();
        let t = m.transform(parent).unwrap().unwrap();
        assert_eq!(
            t.position,
            Vec3 {
                x: 1.0,
                y: 0.0,
                z: 0.0
            }
        );
        let c = m.collider(parent).unwrap().unwrap();
        assert_eq!(c.shape, "box");
        assert_eq!(c.offset.y, 1.0);
        assert!(!c.is_trigger);
        let r = m.rigidbody(parent).unwrap().unwrap();
        assert_eq!(r.mass, 3.0);
        assert!(!r.kinematic);
        // gp 无 Collider/Rigidbody → None
        let gp = m.handle_of("gp").unwrap();
        assert_eq!(m.collider(gp).unwrap(), None);
        assert_eq!(m.rigidbody(gp).unwrap(), None);

        // 缺字段补默认值；错类型具名拒绝（TS validate 同消息）。
        let s = scene(
            r#"{
              "formatVersion": 2, "sceneId": "st", "name": "T",
              "settings": {}, "terrain": {"heights": {}},
              "entities": {
                "e": {"id": "e", "name": "E", "parentId": null, "tags": [],
                      "components": {"Collider": {}, "Rigidbody": {"mass": -1},
                                     "Transform": {"position": {"x": "no", "y": 0, "z": 0}}}}
              }
            }"#,
        );
        let m2 = EcsMirror::from_scene(&s).unwrap();
        let e = m2.handle_of("e").unwrap();
        assert_eq!(m2.collider(e).unwrap().unwrap(), Collider::default());
        let err = m2.rigidbody(e).unwrap_err();
        assert_eq!(err.code, ERR_VALIDATION);
        assert_eq!(err.message, "Rigidbody.mass below min 0");
        let err = m2.transform(e).unwrap_err();
        assert_eq!(err.message, "Transform.position must be a vec3 {x,y,z}");
    }

    #[test]
    fn queries_and_hierarchy() {
        let m = EcsMirror::from_scene(&scene(S0)).unwrap();
        let parent = m.handle_of("parent").unwrap();
        let child = m.handle_of("child").unwrap();
        let gp = m.handle_of("gp").unwrap();
        assert_eq!(m.query(&["Transform", "Collider"]), vec![parent]);
        assert_eq!(m.query(&["Transform"]), vec![child, gp, parent]);
        assert_eq!(m.query(&[]), vec![child, gp, parent]);
        assert_eq!(m.query(&["Nope"]), Vec::<EntityHandle>::new());
        assert_eq!(m.query_by_tag("npc"), vec![child]);
        assert_eq!(m.children(gp), vec![parent]);
        assert_eq!(m.children(parent), vec![child]);
        assert_eq!(m.parent(child), Some(parent));
        assert_eq!(m.parent(gp), None);
        assert_eq!(m.name(parent), Some("Parent"));
        assert_eq!(m.tags(child), vec!["npc"]);
        assert_eq!(
            m.component_types(parent),
            vec!["Collider", "Rigidbody", "Transform"]
        );
    }

    #[test]
    fn component_remove_and_modify_events() {
        let mut m = EcsMirror::from_scene(&scene(S0)).unwrap();
        m.drain_events();
        // parent: 移除 Rigidbody、修改 Collider.size、改名。
        let s = scene(
            r#"{
              "formatVersion": 2, "sceneId": "s1", "name": "Test",
              "settings": {}, "terrain": {"heights": {}},
              "entities": {
                "gp": {"id": "gp", "name": "Grandparent", "parentId": null, "tags": ["root"],
                       "components": {"Transform": {"position": {"x":0,"y":0,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}}}},
                "parent": {"id": "parent", "name": "Renamed", "parentId": "gp", "tags": [],
                       "components": {"Transform": {"position": {"x":1,"y":0,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}},
                                      "Collider": {"shape": "box", "size": {"x":9,"y":2,"z":2}, "offset": {"x":0,"y":1,"z":0}, "isTrigger": false}}},
                "child": {"id": "child", "name": "Child", "parentId": "parent", "tags": ["npc"],
                       "components": {"Transform": {"position": {"x":0,"y":2,"z":0}, "rotation": {"x":0,"y":0,"z":0}, "scale": {"x":1,"y":1,"z":1}}}}
              }
            }"#,
        );
        m.sync_to_scene(&s).unwrap();
        let events = m.drain_events();
        assert!(events.iter().any(|e| matches!(
            e,
            MirrorEvent::ComponentChanged { uuid, component_type, kind: ComponentChangeKind::Removed, .. }
            if uuid == "parent" && component_type == "Rigidbody"
        )));
        assert!(events.iter().any(|e| matches!(
            e,
            MirrorEvent::ComponentChanged { uuid, component_type, kind: ComponentChangeKind::Modified, .. }
            if uuid == "parent" && component_type == "Collider"
        )));
        assert!(events
            .iter()
            .any(|e| matches!(e, MirrorEvent::MetaChanged { uuid, .. } if uuid == "parent")));
        // 未变实体无事件。
        assert!(!events.iter().any(|e| match e {
            MirrorEvent::ComponentChanged { uuid, .. } => uuid == "child" || uuid == "gp",
            MirrorEvent::MetaChanged { uuid, .. } => uuid == "child" || uuid == "gp",
            _ => false,
        }));
        assert_eq!(m.state_hash(), validated_hash(&s));
    }

    #[test]
    fn initial_events_replay_complete() {
        let m = EcsMirror::from_scene(&scene(S0)).unwrap();
        let events = m.peek_events();
        let spawned = events
            .iter()
            .filter(|e| matches!(e, MirrorEvent::Spawned { .. }))
            .count();
        let added = events
            .iter()
            .filter(|e| {
                matches!(
                    e,
                    MirrorEvent::ComponentChanged {
                        kind: ComponentChangeKind::Added,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(spawned, 3);
        // gp:1 + parent:3 + child:1 = 5
        assert_eq!(added, 5);
    }

    #[test]
    fn invalid_scene_named_rejection() {
        let bad = scene(r#"{"formatVersion": 3, "sceneId": "s", "name": "S", "entities": {}}"#);
        let err = EcsMirror::from_scene(&bad).unwrap_err();
        assert_eq!(err.code, aether_scene::ERR_MIGRATION_FAILED);
    }

    #[test]
    fn handle_exhaustion_fail_closed() {
        let mut m = EcsMirror::from_scene(&scene(S0)).unwrap();
        m.set_next_handle_for_test(u32::MAX);
        let before = m.state_hash();
        let err = m.sync_to_scene(&scene(S2_SPAWN)).unwrap_err();
        assert_eq!(err.code, ERR_HANDLE_EXHAUSTED);
        assert_eq!(m.state_hash(), before);
    }

    #[test]
    fn long_incremental_chain_matches_rebuild() {
        // 构造 12 步场景链：每步增/删/改交替，最终哈希与全量重建一致。
        let mut scenes: Vec<Value> = Vec::new();
        for step in 0..12 {
            let mut entities = String::new();
            for i in 0..6 {
                if (step + i) % 4 == 3 {
                    continue; // 本步缺席 → despawn 路径
                }
                if !entities.is_empty() {
                    entities.push(',');
                }
                entities.push_str(&format!(
                    r#""e{i}": {{"id": "e{i}", "name": "E{i}", "parentId": null, "tags": [],
                      "components": {{"Transform": {{"position": {{"x": {x}, "y": 0, "z": 0}}, "rotation": {{"x":0,"y":0,"z":0}}, "scale": {{"x":1,"y":1,"z":1}}}}}}}}"#,
                    x = step * 10 + i
                ));
            }
            scenes.push(scene(&format!(
                r#"{{"formatVersion": 2, "sceneId": "chain", "name": "Chain",
                    "settings": {{}}, "terrain": {{"heights": {{}}}},
                    "entities": {{{entities}}}}}"#
            )));
        }
        let mut m = EcsMirror::from_scene(&scenes[0]).unwrap();
        for s in &scenes[1..] {
            m.sync_to_scene(s).unwrap();
            assert_eq!(m.state_hash(), validated_hash(s));
        }
        let rebuilt = EcsMirror::from_scene(scenes.last().unwrap()).unwrap();
        assert_eq!(m.state_hash(), rebuilt.state_hash());
        assert_eq!(m.sync_count(), 12);
    }
}
