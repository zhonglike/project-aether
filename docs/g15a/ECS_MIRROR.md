# ECS 镜像（aether-ecs）— 架构、权威边界与句柄规则

状态：A3 实现（桥接 #49 非租约准入）。实现：`native/crates/aether-ecs/`。
TS 对齐源：`packages/engine-core/src/world.ts`、`scene.ts`、`commands.ts`。

## 1. 定位与权威边界

ECS 镜像是权威场景的**只读投影 + 本地索引**，不是第二权威：

- TS Core Host 持唯一权威租约（#49：Rust 独立租约未批准）。
  一切权威变更走 TS Core Host → M0 → WAL；镜像只消费提交后的
  权威场景。
- 公开 API 只有三条写入口，全部只接受权威场景 `&Value`：
  `EcsMirror::from_scene`、`rebuild_from_scene`、`sync_to_scene`。
  没有 spawn/despawn/set_component 等绕过权威的写路径；
  `EcsMirror` 字段全私有，外部无法直接改投影状态。
  API 面由 `crates/aether-ecs/tests/api_surface.rs` 机器审查
  （白名单逐项比对 + mutator 命名拦截 + 字段私有检查）。
- 镜像本地模拟派生量（物理位姿、动画采样、插值）不存入镜像：
  物理层以句柄为键自持派生状态（aether-physics），镜像只提供
  权威组件读取与生命周期事件，派生量永不回写镜像冒充权威值。
- 镜像永不写场景文件/WAL/SQLite；`to_scene()` 只产出内存投影。

## 2. 同步模型

| 入口 | 语义 | sceneId |
|---|---|---|
| `from_scene(scene)` | 校验后构建新镜像；初始事件 = Spawned + ComponentChanged{Added} 全集 | 任意 |
| `sync_to_scene(scene)` | 增量同步：实体级 diff → 事件 + 索引交换 | 必须相同，否则 `MIRROR_SCENE_MISMATCH` |
| `rebuild_from_scene(scene)` | 全量重建：整体替换投影；同场景保留存活句柄 | 任意；不同 sceneId = 场景切换（旧句柄全退役） |

三入口共同纪律（validate-then-swap）：

1. 先经 `aether_scene::validate_scene_typed` 校验/迁移
   （formatVersion 2 基线，旧版走 0→1→2 迁移链；过新版本
   `MIGRATION_FAILED`）。
2. 层级完整性检查：悬空 parentId → `MIRROR_DANGLING_PARENT`；
   parent 环 → `MIRROR_PARENT_CYCLE`。任一失败整批拒绝，
   镜像状态与事件队列零变化。
3. 候选索引在本地构建完成才整体交换；句柄耗尽
   （`MIRROR_HANDLE_EXHAUSTED`）同样零变化拒绝。

### 增量路线：场景 diff（非命令 footprint）

理由：(1) 依赖方向——ecs 只能依赖 core-types/scene，命令足迹语义
在 authority（其依赖 ecs），footprint 路线需反向依赖，被
check-deps 禁止；(2) diff 以权威场景为唯一真相，增量≡全量重建
可由哈希直接证明；(3) authority 提交后本就持有 resulting scene，
传场景不增加协议面。

### 哈希证明

`state_hash() = state_hash(to_scene())`（canonical 序列化 +
SHA-256，与 TS `stateHash` 等价）。同步后恒有
`state_hash() == authoritative_hash() == state_hash(校验后权威场景)`。
哈希只依赖 uuid 投影（实体字段 + 组件存储 + 场景字段），不依赖
句柄编号，故增量同步 N 步后的哈希与全量重建逐字相等
（测试：`incremental_sync_hash_equals_rebuild`、
`long_incremental_chain_matches_rebuild` 12 步链）。

未知字段往返保留：场景级/实体级未知键存入 fields、未知组件类型
与组件内未知字段存入组件存储，`to_scene()` 与校验后权威场景
deep-equal（测试：`unknown_component_and_fields_round_trip`）。

## 3. 句柄规则

`EntityHandle(u32)`，0 = 无效（`EntityHandle::INVALID`）。

- 分配单调递增；初始构建与同场景新增实体按 uuid 字典序分配
  （确定性，跨运行可复现）。
- 实体存活期间句柄不变：增量同步与同场景 rebuild 都保留。
- despawn 后句柄**永不复用**（防 ABA：物理层持有的旧句柄
  `uuid_of` 返回 None，不会误指新实体）。
- 场景切换（rebuild 到不同 sceneId）时旧场景句柄全部退役，
  即使新场景出现同名 uuid 也不复用。
- 句柄永不进入权威数据（存档/WAL/金标只用 uuid）。

## 4. 组件存储与类型化读取

存储形：`组件类型 → 句柄 → Value`（TS World.stores 同形）。
通用读取：`get_component` / `has_component` / `component_types` /
`query` / `query_by_tag`（句柄升序，确定性）。

类型化读取（字段/默认值逐字对齐 TS 注册表 `scene.ts`）：

| 类型 | 字段（默认值） |
|---|---|
| `Transform` | position/rotation/scale: Vec3（0,0,0 / 0,0,0 / 1,1,1；rotation 为欧拉度） |
| `Collider` | shape: String（"box"）、size: Vec3（1,1,1）、offset: Vec3（0,0,0）、isTrigger: bool（false） |
| `Rigidbody` | mass: f64（1，min 0）、kinematic: bool（false） |

缺字段补注册表默认值；错类型/越界具名拒绝 `VALIDATION_ERROR`，
消息与 TS 注册表 validate 同文（如 `Rigidbody.mass below min 0`、
`Transform.position must be a vec3 {x,y,z}`）。无组件 → `Ok(None)`。
未知组件类型不做类型化解释，原样保留可读。

## 5. 生命周期事件（物理层消费契约）

`drain_events()` 取走全部待消费事件；`peek_events()` 只看不取。
单次同步事件序确定：Despawned（uuid 序）→ Spawned（uuid 序）→
逐实体（uuid 序）：ParentChanged → MetaChanged → ComponentChanged
（组件类型序）。Spawned 实体的组件以 ComponentChanged{Added}
随后发出；Despawned 实体的组件不逐个发 Removed（消费者按
Despawned 整批清理其刚体/碰撞体）。

事件类型：

- `Spawned { handle, uuid }` / `Despawned { handle, uuid }`
- `ComponentChanged { handle, uuid, component_type, kind }`，
  kind ∈ Added/Removed/Modified（deep-equal 判定 Modified）
- `ParentChanged { handle, uuid, old_parent, new_parent }`
- `MetaChanged { handle, uuid }`（name/tags/flags/未知实体字段；
  非物理事件，物理层可忽略）

物理层典型消费：Spawned/ComponentChanged{Collider|Rigidbody|
Transform} → 建/更新刚体与碰撞体；Despawned → 销毁；
ComponentChanged{Removed, Collider|Rigidbody} → 拆对应部件。
从空镜像重放全部事件（Spawned + Added）可重建等价状态，
初始构建即按此发出（测试：`initial_events_replay_complete`）。

## 6. 与 TS world.ts 对照表

| 维度 | TS `World`（world.ts） | Rust `EcsMirror` | 说明 |
|---|---|---|---|
| 身份 | uuid ↔ RuntimeId 双映射 | uuid ↔ EntityHandle 双映射 | 同义 |
| id 分配 | nextId 自 1 单调 ++，按对象插入序 | 自 1 单调 ++，按 uuid 字典序 | 句柄为本地索引；字典序保证跨运行确定 |
| id 复用 | 无 despawn 概念，永不释放 | despawn 后永不复用 | TS 语义显式化 + ABA 防护 |
| 构建 | `World.fromScene` | `EcsMirror::from_scene` | 均从 SceneData 构建 |
| 悬空 parentId | 容忍为 null | 整批拒绝 `MIRROR_DANGLING_PARENT` | 按 G15A_DESIGN §3.2/§6.2 悬空扫描 fail-closed；权威命令层保证权威场景不悬空，出现即输入损坏 |
| 组件存储 | stores: type → rid → data | stores: type → handle → Value | 同形 |
| 写回场景 | `applyToScene`（运行时态写回 SceneData 副本） | 无对应写路径；`to_scene` 只读投影 | 镜像不是权威，写回权威走 M0 命令 |
| 变更事件 | 无（运行时直接读 stores） | 生命周期事件队列 | 物理层跨 crate 消费需要显式事件 |
| 哈希 | 无（权威哈希在 wal.ts stateHash） | `state_hash()` ≡ 权威 stateHash | 镜像≡权威投影的机器证明 |

entity.delete 子级处置对齐：TS `commands.ts` entity.delete 的
apply 把子实体重挂到被删实体的 parent（"no silent subtree loss"）。
镜像同步含该删除的权威场景时，子实体发 ParentChanged（旧父→
祖父）、不发 Despawned（测试：
`delete_parent_reparents_children_like_ts`）。

## 7. 错误码

| 码 | 触发 | 镜像变化 |
|---|---|---|
| `VALIDATION_ERROR` / `MIGRATION_FAILED` | aether-scene 校验/迁移失败；类型化读取错类型 | 零变化 |
| `MIRROR_SCENE_MISMATCH` | sync_to_scene 收到异 sceneId | 零变化 |
| `MIRROR_DANGLING_PARENT` | parentId 指向不存在实体 | 零变化 |
| `MIRROR_PARENT_CYCLE` | parent 环 | 零变化 |
| `MIRROR_HANDLE_EXHAUSTED` | 句柄空间耗尽 | 零变化 |
