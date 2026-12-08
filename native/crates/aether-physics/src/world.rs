//! PhysicsWorld：TS `packages/physics/src/world.ts` 的 Rust 对齐实现。
//!
//! 语义对齐要点（逐项对照 TS）：
//! - 固定步 1/60；`step(frame_dt)` 累加器（frame_dt 上限 0.25，
//!   累加器 f64 与 JS number 同域）；`step_fixed()` 单步无累加器。
//! - `build_from_scene`：terrain.grid → heightfield；实体有 Collider
//!   建体（无 Rigidbody → fixed；kinematic → kinematicPositionBased；
//!   否则 dynamic）；有 Bridge 建桥面（与 TS 同序：Collider 先、
//!   Bridge 后，同 id 时桥面条目覆盖映射——TS 同行为，孤儿体仍在
//!   世界中模拟，此处忠实镜像并登记）。
//! - 碰撞事件：仅当两端碰撞体都映射到场景实体时进入 `collisions`
//!   （TS `drainEvents` 的 a&&b 规则）；原始事件（含地面/地形）另存
//!   `raw_events` 供尖峰对照（TS 无此面，属 Rust 侧观测扩展）。
//! - 角色控制器：offset 0.01（绝对）、slide 开、autostep
//!   (0.55, 0.2, includeDynamic=true)、maxSlopeClimb 50°。
//! - raycast：solid=true、排除指定实体碰撞体；命中地形记
//!   `"terrain"`；命中地面平面（add_ground_plane）按 TS 规则返回
//!   None（地面无实体映射）——忠实镜像，调用方需知。
//! - 快照/恢复见 `snapshot` 模块（validate-then-swap）。

use std::collections::HashMap;
use std::sync::mpsc::{channel, Receiver};

use aether_core_types::{Map, Value};
use rapier3d::control::{CharacterAutostep, CharacterLength, KinematicCharacterController};
use rapier3d::geometry::ColliderHandle;
use rapier3d::math::{Pose, Vector};
use rapier3d::parry::utils::Array2;
use rapier3d::pipeline::ActiveEvents;
use rapier3d::pipeline::{
    ChannelEventCollector, PhysicsWorld as RapierWorld, QueryFilter, QueryPipelineMut,
};
use rapier3d::prelude::{
    ColliderBuilder, CollisionEvent as RapierCollisionEvent, QueryPipeline, Ray, RigidBodyBuilder,
    RigidBodyHandle,
};

use crate::{euler_to_quat, quat_to_euler, Quat, Vec3};

/// 固定步长（秒）：TS `fixedDt = 1/60`。Rapier 侧以 f32 注入
/// integration_parameters.dt（与 JS→WASM 的 f64→f32 转换一致）。
pub const FIXED_DT: f32 = 1.0 / 60.0;

/// 实体间碰撞事件（TS `CollisionEvent` 对齐）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CollisionEvent {
    pub a: String,
    pub b: String,
    pub started: bool,
}

/// 原始碰撞事件（含地面/地形/车辆等非实体碰撞体；名称解析：
/// 实体 id / `"ground"` / `"terrain"` / `"collider:<raw>"`）。
/// `step` 为事件发生的固定步序号（自世界创建起计，恢复后接续
/// 快照的步数计数）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawCollisionEvent {
    pub step: u64,
    pub a: String,
    pub b: String,
    pub started: bool,
}

/// 刚体状态快照读数（位置/四元数/线速度/角速度）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BodyState {
    pub position: Vec3,
    pub quaternion: Quat,
    pub linvel: Vec3,
    pub angvel: Vec3,
}

impl BodyState {
    /// TS `vehicleBodyStatesEqual` 同义：逐字段数值相等。
    pub fn exact_eq(self, other: BodyState) -> bool {
        self.position.exact_eq(other.position)
            && self.quaternion.exact_eq(other.quaternion)
            && self.linvel.exact_eq(other.linvel)
            && self.angvel.exact_eq(other.angvel)
    }
}

/// TS `getTransform` 返回形（位置 + 欧拉角，度）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Transform3 {
    pub position: Vec3,
    pub rotation_euler_deg: Vec3,
}

/// raycast 命中（TS `raycastWithNormal` 返回形）。
#[derive(Clone, Debug, PartialEq)]
pub struct RaycastHit {
    pub entity_id: String,
    pub distance: f32,
    pub point: Vec3,
    pub normal: Vec3,
}

#[derive(Clone)]
pub(crate) struct BodyEntry {
    pub entity_id: String,
    pub body: RigidBodyHandle,
    pub collider: ColliderHandle,
    pub kinematic: bool,
}

/// Rapier 物理世界封装（TS `PhysicsWorld` 对齐）。
///
/// 与 TS 的 API 适配差异（句柄域而非 JS 对象引用）：
/// - TS `init()` 异步加载 WASM；Rust 构造即就绪：`PhysicsWorld::new(gravity)`。
/// - TS 车辆持有 RigidBody 引用；Rust 车辆持有句柄，方法多带
///   `&mut PhysicsWorld` 入参（见 `vehicle` 模块）。
pub struct PhysicsWorld {
    pub(crate) world: RapierWorld,
    pub(crate) bodies: HashMap<String, BodyEntry>,
    /// 实体插入序（快照元数据与 sync 的确定性迭代序）。
    pub(crate) body_order: Vec<String>,
    pub(crate) terrain_collider: Option<ColliderHandle>,
    pub(crate) ground_body: Option<RigidBodyHandle>,
    pub(crate) ground_collider: Option<ColliderHandle>,
    accumulator: f64,
    pub(crate) step_count: u64,
    /// 实体间碰撞事件（TS `collisions` 对齐：跨步累积，恢复时清空；
    /// `take_collisions` 取走并清空）。
    pub collisions: Vec<CollisionEvent>,
    /// 原始碰撞事件流（含非实体碰撞体；观测扩展）。
    pub raw_events: Vec<RawCollisionEvent>,
    event_rx: Receiver<RapierCollisionEvent>,
    event_collector: ChannelEventCollector,
    char_controller: KinematicCharacterController,
}

fn make_event_channel() -> (Receiver<RapierCollisionEvent>, ChannelEventCollector) {
    let (collision_tx, collision_rx) = channel();
    let (force_tx, _force_rx) = channel();
    let (tear_tx, _tear_rx) = channel();
    (
        collision_rx,
        ChannelEventCollector::new(collision_tx, force_tx, tear_tx),
    )
}

fn character_controller() -> KinematicCharacterController {
    KinematicCharacterController {
        offset: CharacterLength::Absolute(0.01),
        slide: true,
        autostep: Some(CharacterAutostep {
            max_height: CharacterLength::Absolute(0.55),
            min_width: CharacterLength::Absolute(0.2),
            include_dynamic_bodies: true,
        }),
        max_slope_climb_angle: 50.0 * std::f32::consts::PI / 180.0,
        ..KinematicCharacterController::default()
    }
}

impl PhysicsWorld {
    /// 新建世界（TS `init(gravity)` 对齐；缺省重力 (0,-9.81,0)）。
    pub fn new(gravity: Vec3) -> Self {
        let mut world = RapierWorld::new();
        world.gravity = gravity.to_rapier();
        world.integration_parameters.dt = FIXED_DT;
        let (event_rx, event_collector) = make_event_channel();
        PhysicsWorld {
            world,
            bodies: HashMap::new(),
            body_order: Vec::new(),
            terrain_collider: None,
            ground_body: None,
            ground_collider: None,
            accumulator: 0.0,
            step_count: 0,
            collisions: Vec::new(),
            raw_events: Vec::new(),
            event_rx,
            event_collector,
            char_controller: character_controller(),
        }
    }

    pub fn gravity(&self) -> Vec3 {
        Vec3::from_rapier(self.world.gravity)
    }

    /// 已执行的固定步数（恢复后接续快照计数）。
    pub fn step_count(&self) -> u64 {
        self.step_count
    }

    pub fn body_count(&self) -> usize {
        self.bodies.len()
    }

    pub fn has_body(&self, entity_id: &str) -> bool {
        self.bodies.contains_key(entity_id)
    }

    pub fn has_terrain(&self) -> bool {
        self.terrain_collider.is_some()
    }

    /// Rapier 世界只读访问（车辆控制器/尖峰观测用；受控后端面）。
    pub fn rapier_world(&self) -> &RapierWorld {
        &self.world
    }

    /// Rapier 世界可写访问（受控后端面：车辆建体/rebind 用）。
    pub fn rapier_world_mut(&mut self) -> &mut RapierWorld {
        &mut self.world
    }

    pub(crate) fn collider_handle_of(&self, entity_id: &str) -> Option<ColliderHandle> {
        self.bodies.get(entity_id).map(|e| e.collider)
    }

    /// 车辆控制器查询面：排除底盘刚体（JS 绑定在 updateVehicle 内
    /// 同样排除底盘，否则轮射线自命中底盘盒）。
    pub(crate) fn vehicle_queries(&mut self, chassis: RigidBodyHandle) -> QueryPipelineMut<'_> {
        let filter = QueryFilter::default().exclude_rigid_body(chassis);
        self.world.broad_phase.as_query_pipeline_mut(
            self.world.narrow_phase.query_dispatcher(),
            &mut self.world.bodies,
            &mut self.world.colliders,
            filter,
        )
    }

    fn entity_for_collider(&self, handle: ColliderHandle) -> Option<String> {
        self.bodies
            .values()
            .find(|e| e.collider == handle)
            .map(|e| e.entity_id.clone())
    }

    fn name_for_collider(&self, handle: ColliderHandle) -> String {
        if let Some(id) = self.entity_for_collider(handle) {
            return id;
        }
        if Some(handle) == self.terrain_collider {
            return "terrain".to_string();
        }
        if Some(handle) == self.ground_collider {
            return "ground".to_string();
        }
        let (idx, gen) = handle.into_raw_parts();
        format!("collider:{idx}.{gen}")
    }

    // -----------------------------------------------------------------
    // 场景构建（TS buildFromScene / addEntity / addBridgeDeck / addHeightfield）
    // -----------------------------------------------------------------

    /// 按场景 Value 建体（TS `buildFromScene` 对齐）。场景须为已校验
    /// 的 SceneData 形 Value（`aether_scene::validate_scene` 输出）。
    pub fn build_from_scene(&mut self, scene: &Value) {
        if let Some(grid) = scene
            .get("terrain")
            .and_then(|t| t.get("grid"))
            .filter(|g| g.is_object())
        {
            self.add_heightfield_grid(grid);
        }
        if let Some(Value::Object(entities)) = scene.get("entities") {
            for entity in entities.values() {
                let Some(comps) = entity.get("components") else {
                    continue;
                };
                if comps.get("Collider").is_some() {
                    self.add_entity(entity);
                }
                if comps.get("Bridge").is_some() {
                    self.add_bridge_deck(entity);
                }
            }
        }
    }

    /// 单实体建体（TS `addEntity` 对齐；无 Collider 时无操作）。
    pub fn add_entity(&mut self, entity: &Value) {
        let Some(entity_id) = entity.get("id").and_then(|v| v.as_str()) else {
            return;
        };
        let entity_id = entity_id.to_string();
        let Some(comps) = entity.get("components") else {
            return;
        };
        let Some(collider) = comps.get("Collider") else {
            return;
        };
        let rb = comps.get("Rigidbody");
        let t = comps.get("Transform");
        let pos = vec3_of(t.and_then(|t| t.get("position")), Vec3::ZERO);
        let rot = vec3_of(t.and_then(|t| t.get("rotation")), Vec3::ZERO);
        let scale = vec3_of(t.and_then(|t| t.get("scale")), Vec3::new(1.0, 1.0, 1.0));
        let mut size = vec3_of(collider.get("size"), Vec3::new(1.0, 1.0, 1.0));
        // 损坏场景加固（TS M32 TD-014）：非有限/非正尺寸回退单位尺寸。
        if !size.x.is_finite() || size.x <= 0.0 {
            size.x = 1.0;
        }
        if !size.y.is_finite() || size.y <= 0.0 {
            size.y = 1.0;
        }
        if !size.z.is_finite() || size.z <= 0.0 {
            size.z = 1.0;
        }
        let shape = collider
            .get("shape")
            .and_then(|v| v.as_str())
            .unwrap_or("box");
        let kinematic = rb
            .and_then(|r| r.get("kinematic"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let mass = rb
            .and_then(|r| r.get("mass"))
            .and_then(|v| v.as_f64())
            .unwrap_or(1.0) as f32;

        let quat = euler_to_quat(rot);
        let mut desc = if rb.is_none() {
            RigidBodyBuilder::fixed()
        } else if kinematic {
            RigidBodyBuilder::kinematic_position_based()
        } else {
            RigidBodyBuilder::dynamic()
        };
        desc = desc.pose(Pose::from_parts(pos.to_rapier(), quat.to_rapier()));
        let body = self.world.insert_body(desc);

        let mut shape_desc = if shape == "sphere" {
            ColliderBuilder::ball((size.x * scale.x) / 2.0)
        } else if shape == "capsule" {
            ColliderBuilder::capsule_y((size.y * scale.y) / 4.0, (size.x * scale.x) / 2.0)
        } else {
            ColliderBuilder::cuboid(
                (size.x * scale.x) / 2.0,
                (size.y * scale.y) / 2.0,
                (size.z * scale.z) / 2.0,
            )
        };
        if collider
            .get("isTrigger")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            shape_desc = shape_desc.sensor(true);
        }
        let offset = vec3_of(collider.get("offset"), Vec3::ZERO);
        if offset.x != 0.0 || offset.y != 0.0 || offset.z != 0.0 {
            shape_desc = shape_desc.translation(Vector::new(
                offset.x * scale.x,
                offset.y * scale.y,
                offset.z * scale.z,
            ));
        }
        shape_desc = shape_desc.active_events(ActiveEvents::COLLISION_EVENTS);
        if rb.is_some() && !kinematic {
            shape_desc = shape_desc.mass(mass);
        }
        let col = self.world.insert_collider(shape_desc, Some(body));
        self.register_body(BodyEntry {
            entity_id,
            body,
            collider: col,
            kinematic,
        });
    }

    /// 桥面静态碰撞体（TS `addBridgeDeck` 对齐）。
    pub fn add_bridge_deck(&mut self, entity: &Value) {
        let Some(entity_id) = entity.get("id").and_then(|v| v.as_str()) else {
            return;
        };
        let entity_id = entity_id.to_string();
        let Some(bridge) = entity.get("components").and_then(|c| c.get("Bridge")) else {
            return;
        };
        let from = bridge.get("from");
        let to = bridge.get("to");
        let fx = num_of(from.and_then(|v| v.get("x")), 0.0);
        let fz = num_of(from.and_then(|v| v.get("z")), 0.0);
        let tx = num_of(to.and_then(|v| v.get("x")), 0.0);
        let tz = num_of(to.and_then(|v| v.get("z")), 0.0);
        let deck = num_of(bridge.get("deckHeight"), 0.0);
        let width = num_of(bridge.get("width"), 0.0);
        // TS 在 f64 中算 len/angle 后传 WASM；此处同义。
        let (fx, fz, tx, tz, deck, width) = (
            fx as f64,
            fz as f64,
            tx as f64,
            tz as f64,
            deck as f64,
            width as f64,
        );
        let len = (tx - fx).hypot(tz - fz);
        let angle = (tx - fx).atan2(tz - fz);
        let body = self
            .world
            .insert_body(RigidBodyBuilder::fixed().translation(Vector::new(
                ((fx + tx) / 2.0) as f32,
                (deck - 0.2) as f32,
                ((fz + tz) / 2.0) as f32,
            )));
        let q = Quat {
            x: 0.0,
            y: (angle / 2.0).sin() as f32,
            z: 0.0,
            w: (angle / 2.0).cos() as f32,
        };
        self.world.bodies[body].set_rotation(q.to_rapier(), false);
        let collider = self.world.insert_collider(
            ColliderBuilder::cuboid((width / 2.0) as f32, 0.2, (len / 2.0) as f32).friction(0.9),
            Some(body),
        );
        self.register_body(BodyEntry {
            entity_id,
            body,
            collider,
            kinematic: false,
        });
    }

    fn register_body(&mut self, entry: BodyEntry) {
        if !self.bodies.contains_key(&entry.entity_id) {
            self.body_order.push(entry.entity_id.clone());
        }
        self.bodies.insert(entry.entity_id.clone(), entry);
    }

    /// 地形 heightfield（TS `addHeightfield` 对齐：列主序 heights、
    /// scale=((ncols-1)*cell, 1, (nrows-1)*cell)、中心对齐网格、
    /// friction 0.9；重复调用替换旧地形）。
    pub fn add_heightfield_grid(&mut self, grid: &Value) {
        if let Some(old) = self.terrain_collider.take() {
            self.world.colliders.remove(
                old,
                &mut self.world.islands,
                &mut self.world.bodies,
                &mut self.world.soft_bodies,
                true,
            );
        }
        let ncols = num_of(grid.get("width"), 0.0) as i64;
        let nrows = num_of(grid.get("depth"), 0.0) as i64;
        let cell = num_of(grid.get("cellSize"), 1.0);
        let origin_x = num_of(grid.get("originX"), 0.0);
        let origin_z = num_of(grid.get("originZ"), 0.0);
        if ncols < 2 || nrows < 2 {
            return;
        }
        let (ncols, nrows) = (ncols as usize, nrows as usize);
        // 行主序 heights（TS gridToArray）→ 列主序（col*nrows+row）。
        let mut col_major = vec![0.0f32; nrows * ncols];
        for z in 0..nrows {
            for x in 0..ncols {
                col_major[x * nrows + z] = grid_vertex(grid, x, z) as f32;
            }
        }
        let scale = Vector::new((ncols - 1) as f32 * cell, 1.0, (nrows - 1) as f32 * cell);
        let center_x = origin_x + ((ncols - 1) as f32 * cell) / 2.0;
        let center_z = origin_z + ((nrows - 1) as f32 * cell) / 2.0;
        let desc = ColliderBuilder::heightfield(Array2::new(nrows, ncols, col_major), scale)
            .position(Pose::from_translation(Vector::new(center_x, 0.0, center_z)))
            .friction(0.9);
        self.terrain_collider = Some(self.world.insert_collider(desc, None));
    }

    /// 静态地面平面（TS `addGroundPlane` 对齐：顶面在 y、半宽
    /// half_extent、重复调用替换）。
    pub fn add_ground_plane(&mut self, y: f32, friction: f32, half_extent: f32) {
        if let Some(old) = self.ground_body.take() {
            self.remove_body_raw(old);
            self.ground_collider = None;
        }
        let body = self
            .world
            .insert_body(RigidBodyBuilder::fixed().translation(Vector::new(0.0, y - 0.5, 0.0)));
        let col = self.world.insert_collider(
            ColliderBuilder::cuboid(half_extent, 0.5, half_extent).friction(friction),
            Some(body),
        );
        self.ground_body = Some(body);
        self.ground_collider = Some(col);
    }

    fn remove_body_raw(&mut self, body: RigidBodyHandle) {
        self.world.bodies.remove(
            body,
            &mut self.world.islands,
            &mut self.world.colliders,
            &mut self.world.impulse_joints,
            &mut self.world.multibody_joints,
            &mut self.world.soft_bodies,
            true,
        );
    }

    /// 移除实体刚体（TS `removeEntity` 对齐）。
    pub fn remove_entity(&mut self, entity_id: &str) {
        if let Some(entry) = self.bodies.remove(entity_id) {
            self.body_order.retain(|id| id != entity_id);
            self.remove_body_raw(entry.body);
        }
    }

    /// 对动态体施加冲量（TS `applyImpulse` 对齐：kinematic 条目
    /// 返回 false；fixed 条目 kinematic=false 故返回 true 且冲量
    /// 对固定体无物理效果——忠实镜像）。
    pub fn apply_impulse(&mut self, entity_id: &str, impulse: Vec3) -> bool {
        let Some(entry) = self.bodies.get(entity_id) else {
            return false;
        };
        if entry.kinematic {
            return false;
        }
        let body = entry.body;
        self.world.bodies[body].apply_impulse(impulse.to_rapier(), true);
        true
    }

    // -----------------------------------------------------------------
    // 步进（TS stepFixed / step / drainEvents）
    // -----------------------------------------------------------------

    /// 恰好一个固定步（1/60），无累加器（TS `stepFixed` 对齐）。
    pub fn step_fixed(&mut self) {
        self.world.integration_parameters.dt = FIXED_DT;
        self.world.step_with_events(&(), &self.event_collector);
        self.step_count += 1;
        self.drain_events();
    }

    /// 按帧 dt 累加推进（TS `step(frameDt)` 对齐：frameDt 上限
    /// 0.25；返回执行的步数）。
    pub fn step(&mut self, frame_dt: f64) -> u32 {
        self.accumulator += frame_dt.min(0.25);
        // 累加器在 f64 域以 1/60 比较（TS fixedDt 为 f64 1/60，
        // 仅注入 Rapier 时才舍入 f32）；用 f32 的 1/60 会使
        // step(1/30) 只跑 1 步，与 TS 不符。
        let fixed = 1.0f64 / 60.0;
        let mut steps = 0u32;
        while self.accumulator >= fixed {
            self.world.integration_parameters.dt = FIXED_DT;
            self.world.step_with_events(&(), &self.event_collector);
            self.accumulator -= fixed;
            self.step_count += 1;
            steps += 1;
        }
        self.drain_events();
        steps
    }

    fn drain_events(&mut self) {
        while let Ok(event) = self.event_rx.try_recv() {
            let (h1, h2, started) = match event {
                RapierCollisionEvent::Started(h1, h2, _) => (h1, h2, true),
                RapierCollisionEvent::Stopped(h1, h2, _) => (h1, h2, false),
            };
            self.raw_events.push(RawCollisionEvent {
                step: self.step_count,
                a: self.name_for_collider(h1),
                b: self.name_for_collider(h2),
                started,
            });
            if let (Some(a), Some(b)) = (self.entity_for_collider(h1), self.entity_for_collider(h2))
            {
                self.collisions.push(CollisionEvent { a, b, started });
            }
        }
    }

    /// 取走并清空实体间碰撞事件（TS 调用方读 `collisions` 后自行
    /// 清空的等价面）。
    pub fn take_collisions(&mut self) -> Vec<CollisionEvent> {
        std::mem::take(&mut self.collisions)
    }

    /// 取走并清空原始事件流。
    pub fn take_raw_events(&mut self) -> Vec<RawCollisionEvent> {
        std::mem::take(&mut self.raw_events)
    }

    // -----------------------------------------------------------------
    // 读数 / 同步（TS getTransform / syncToScene）
    // -----------------------------------------------------------------

    pub fn get_transform(&self, entity_id: &str) -> Option<Transform3> {
        let entry = self.bodies.get(entity_id)?;
        let body = self.world.bodies.get(entry.body)?;
        Some(Transform3 {
            position: Vec3::from_rapier(body.translation()),
            rotation_euler_deg: quat_to_euler(Quat::from_rapier(*body.rotation())),
        })
    }

    /// 刚体原始状态（位置/四元数/速度；尖峰与快照比对用）。
    pub fn get_body_state(&self, entity_id: &str) -> Option<BodyState> {
        let entry = self.bodies.get(entity_id)?;
        self.body_state_of(entry.body)
    }

    pub(crate) fn body_state_of(&self, body: RigidBodyHandle) -> Option<BodyState> {
        let b = self.world.bodies.get(body)?;
        Some(BodyState {
            position: Vec3::from_rapier(b.translation()),
            quaternion: Quat::from_rapier(*b.rotation()),
            linvel: Vec3::from_rapier(b.linvel()),
            angvel: Vec3::from_rapier(b.angvel()),
        })
    }

    /// 把物理变换写回场景 Value（TS `syncToScene` 对齐：跳过
    /// kinematic 与无 Rigidbody 的实体）。
    pub fn sync_to_scene(&self, scene: &mut Value) {
        let Some(Value::Object(entities)) = scene.get_mut("entities") else {
            return;
        };
        for id in &self.body_order {
            let Some(entry) = self.bodies.get(id) else {
                continue;
            };
            if entry.kinematic {
                continue;
            }
            let Some(entity) = entities.get_mut(id) else {
                continue;
            };
            let has_rb = entity
                .get("components")
                .and_then(|c| c.get("Rigidbody"))
                .is_some();
            if !has_rb {
                continue;
            }
            let Some(body) = self.world.bodies.get(entry.body) else {
                continue;
            };
            let p = Vec3::from_rapier(body.translation());
            let e = quat_to_euler(Quat::from_rapier(*body.rotation()));
            let Some(comps) = entity.get_mut("components").and_then(|c| c.as_object_mut()) else {
                continue;
            };
            let t = comps
                .entry("Transform".to_string())
                .or_insert_with(|| Value::Object(Map::new()));
            if let Some(tobj) = t.as_object_mut() {
                tobj.insert("position".to_string(), vec3_value(p));
                tobj.insert("rotation".to_string(), vec3_value(e));
            }
        }
    }

    // -----------------------------------------------------------------
    // 运动学移动 / 角色控制器（TS moveKinematic / computeCharacterMovement）
    // -----------------------------------------------------------------

    /// 移动 kinematic 体（TS `moveKinematic` 对齐）。
    pub fn move_kinematic(&mut self, entity_id: &str, delta: Vec3) {
        let Some(entry) = self.bodies.get(entity_id) else {
            return;
        };
        let body = entry.body;
        let p = self.world.bodies[body].translation();
        self.world.bodies[body].set_next_kinematic_translation(p + delta.to_rapier());
    }

    /// 角色控制器碰撞自由移动量（TS `computeCharacterMovement`
    /// 对齐：offset 0.01、slide、autostep 0.55/0.2/含动态体、
    /// 坡度上限 50°；实体不存在时返回 desired）。
    ///
    /// JS 绑定的 computeColliderMovement 内部 dt 取世界步长；
    /// 此处以 FIXED_DT 传入（登记为对齐假设，角色控制器不在
    /// A3 分叉尖峰场景内）。
    pub fn compute_character_movement(&mut self, entity_id: &str, desired: Vec3) -> Vec3 {
        let Some(entry) = self.bodies.get(entity_id) else {
            return desired;
        };
        let collider_handle = entry.collider;
        let filter = QueryFilter::default().exclude_collider(collider_handle);
        let queries: QueryPipeline<'_> = self.world.query_pipeline_with_filter(filter);
        let collider = &self.world.colliders[collider_handle];
        let movement = self.char_controller.move_shape(
            FIXED_DT,
            &queries,
            collider.shape(),
            collider.position(),
            desired.to_rapier(),
            |_| {},
        );
        Vec3::from_rapier(movement.translation)
    }

    // -----------------------------------------------------------------
    // 查询（TS raycast / raycastWithNormal）
    // -----------------------------------------------------------------

    pub fn raycast(
        &self,
        origin: Vec3,
        direction: Vec3,
        max_distance: f32,
        exclude_entity_id: Option<&str>,
    ) -> Option<RaycastHit> {
        self.raycast_with_normal(origin, direction, max_distance, exclude_entity_id)
    }

    pub fn raycast_with_normal(
        &self,
        origin: Vec3,
        direction: Vec3,
        max_distance: f32,
        exclude_entity_id: Option<&str>,
    ) -> Option<RaycastHit> {
        let ray = Ray::new(origin.to_rapier(), direction.to_rapier());
        let mut filter = QueryFilter::default();
        if let Some(id) = exclude_entity_id {
            if let Some(col) = self.collider_handle_of(id) {
                filter = filter.exclude_collider(col);
            }
        }
        let (handle, hit) = self
            .world
            .cast_ray_and_get_normal(&ray, max_distance, true, filter)?;
        let entity_id = match self.entity_for_collider(handle) {
            Some(id) => id,
            None if Some(handle) == self.terrain_collider => "terrain".to_string(),
            None => return None,
        };
        let point = ray.point_at(hit.time_of_impact);
        Some(RaycastHit {
            entity_id,
            distance: hit.time_of_impact,
            point: Vec3::from_rapier(point),
            normal: Vec3::from_rapier(hit.normal),
        })
    }

    // -----------------------------------------------------------------
    // 观测（尖峰 L0/L2 与测试用；TS 无对应面）
    // -----------------------------------------------------------------

    /// 当前活跃接触对集合（名称对已排序去重；含地面/地形）。
    /// 尖峰 L0「最终静止接触对集合」的数据源（双侧同法：窄相位
    /// has_any_active_contact）。
    pub fn active_contact_pairs(&self) -> Vec<(String, String)> {
        let mut pairs: Vec<(String, String)> = Vec::new();
        for pair in self.world.narrow_phase.contact_pairs() {
            if !pair.has_any_active_contact() {
                continue;
            }
            let a = self.name_for_collider(pair.collider1);
            let b = self.name_for_collider(pair.collider2);
            pairs.push(if a <= b { (a, b) } else { (b, a) });
        }
        pairs.sort();
        pairs.dedup();
        pairs
    }

    /// 活跃接触对的流形总数（L2 观测）。
    pub fn contact_manifold_count(&self) -> usize {
        self.world
            .narrow_phase
            .contact_pairs()
            .map(|p| p.manifolds().len())
            .sum()
    }

    /// 睡眠中的动态体数（L2 观测）。
    pub fn sleeping_body_count(&self) -> usize {
        self.world
            .bodies
            .iter()
            .filter(|(_, b)| b.is_sleeping())
            .count()
    }

    /// 求解器迭代数（L2 观测；IntegrationParameters 读数）。
    pub fn num_solver_iterations(&self) -> usize {
        self.world.integration_parameters.num_solver_iterations
    }

    /// 快照恢复交换后重置步进簿记（TS restorePhysicsSnapshot 对齐：
    /// 新 EventQueue、累加器清零；角色控制器为纯配置、无状态，
    /// 无需重建）。
    pub(crate) fn reset_after_restore(&mut self) {
        let (rx, collector) = make_event_channel();
        self.event_rx = rx;
        self.event_collector = collector;
        self.accumulator = 0.0;
    }
}

impl Default for PhysicsWorld {
    fn default() -> Self {
        PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0))
    }
}

// ---------------------------------------------------------------------
// 场景 Value 读取助手（TS vec3()/gridToArray 对齐）
// ---------------------------------------------------------------------

fn num_of(v: Option<&Value>, fallback: f32) -> f32 {
    v.and_then(|v| v.as_f64())
        .map(|f| f as f32)
        .unwrap_or(fallback)
}

fn vec3_of(v: Option<&Value>, fallback: Vec3) -> Vec3 {
    let Some(obj) = v.and_then(|v| v.as_object()) else {
        return fallback;
    };
    Vec3::new(
        num_of(obj.get("x"), fallback.x),
        num_of(obj.get("y"), fallback.y),
        num_of(obj.get("z"), fallback.z),
    )
}

fn vec3_value(v: Vec3) -> Value {
    let mut m = Map::new();
    m.insert(
        "x".to_string(),
        aether_core_types::Number::from_f64(v.x as f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
    );
    m.insert(
        "y".to_string(),
        aether_core_types::Number::from_f64(v.y as f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
    );
    m.insert(
        "z".to_string(),
        aether_core_types::Number::from_f64(v.z as f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
    );
    Value::Object(m)
}

/// TS `getVertex` 对齐（terrain.ts）：tile 分块、行主序、缺失 tile
/// 返回 0、越界钳制。
fn grid_vertex(grid: &Value, x: usize, z: usize) -> f64 {
    let width = num_of(grid.get("width"), 0.0) as i64;
    let depth = num_of(grid.get("depth"), 0.0) as i64;
    let tile_size = num_of(grid.get("tileSize"), 32.0) as i64;
    if width <= 0 || depth <= 0 || tile_size <= 0 {
        return 0.0;
    }
    let cx = (x as i64).clamp(0, width - 1);
    let cz = (z as i64).clamp(0, depth - 1);
    let tx = cx / tile_size;
    let tz = cz / tile_size;
    let Some(tile) = grid
        .get("tiles")
        .and_then(|t| t.get(format!("{tx},{tz}")))
        .and_then(|t| t.as_array())
    else {
        return 0.0;
    };
    let w = tile_size.min(width - tx * tile_size);
    let idx = ((cz - tz * tile_size) * w + (cx - tx * tile_size)) as usize;
    tile.get(idx).and_then(|v| v.as_f64()).unwrap_or(0.0)
}
