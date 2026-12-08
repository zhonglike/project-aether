//! 物理快照封套：运行时恢复用（非永久存档；权威存档走 A2 checkpoint）。
//!
//! 封套构成（A3 定版）：
//! `{envelopeVersion, rapierVersion, buildFingerprint, fixedDt,
//!   rapier 序列化字节（serde-serialize 序列化 RapierWorld：各 set +
//!   island/broad/narrow 相位状态，含 warm-start 流形数据）,
//!   entityBodies 映射, terrain/ground 句柄,
//!   appLayer: 车辆控制器状态（tuning 全量 + input + 车辆 body 映射 +
//!   期望刚体状态）+ 步数计数, checksum}`。
//!
//! 恢复语义（TS `restorePhysicsSnapshot` + racing-session 对齐）：
//! validate-then-swap——先反序列化到临时世界并校验全部句柄可解析
//! 加 checksum 加版本加车辆期望状态逐字相等，全部通过才交换；
//! 任一失败具名错误且活世界不受污染：
//! - `PHYS_SNAPSHOT_CORRUPT`：校验和不符 / 反序列化失败 / 截断 /
//!   封套结构损坏。
//! - `PHYS_SNAPSHOT_VERSION_UNSUPPORTED`：封套版本 / Rapier 版本 /
//!   构建指纹 / 固定步长与当前构建不符（同构建连续性主张的边界）。
//! - `PHYS_SNAPSHOT_HANDLE_UNRESOLVED`：实体/地形/地面/车辆句柄在
//!   恢复世界中不存在（或碰撞体父体不符）。
//! - `PHYS_RESTORE_VEHICLE_STATE_MISMATCH`：恢复后车辆刚体状态与
//!   快照期望状态不一致（对齐 TS
//!   `RACING_RESTORE_VEHICLE_STATE_MISMATCH`：快照被改或字节来自
//!   另一世界）。
//!
//! checksum 是损坏检测而非真实性证明：嫁接的元数据即便重封
//! checksum，也会被句柄解析 + 车辆状态逐字比对拦下（测试覆盖）。

use std::path::Path;

use aether_core_types::sha256_hex;
use rapier3d::geometry::ColliderHandle;
use rapier3d::pipeline::PhysicsWorld as RapierWorld;
use rapier3d::prelude::RigidBodyHandle;
use serde::{Deserialize, Serialize};

use crate::vehicle::{DriverInput, RaycastVehicle, VehicleTuning};
use crate::world::{BodyEntry, PhysicsWorld, FIXED_DT};
use crate::{
    PhysicsError, Quat, Vec3, PHYS_RESTORE_VEHICLE_STATE_MISMATCH, PHYS_SNAPSHOT_CORRUPT,
    PHYS_SNAPSHOT_HANDLE_UNRESOLVED, PHYS_SNAPSHOT_VERSION_UNSUPPORTED,
};

/// 封套格式版本（当前唯一受支持版本）。
pub const ENVELOPE_VERSION: u32 = 1;

const ENVELOPE_MAGIC: &[u8; 8] = b"AEPHYSN1";

/// 构建指纹：Rapier 版本 + 本 crate 版本 + 目标三元组要素 +
/// 特性集的 sha256。快照只承诺同指纹构建内逐字连续；指纹不符
/// 即 `PHYS_SNAPSHOT_VERSION_UNSUPPORTED`。
pub fn build_fingerprint() -> String {
    let desc = format!(
        "rapier3d/{} aether-physics/{} {}/{} serde-serialize f32",
        rapier3d::VERSION,
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
    );
    sha256_hex(desc.as_bytes())
}

/// 实体刚体映射条目（TS `entityBodies` 对齐；句柄打包为
/// index | generation<<32）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EntityBodyMeta {
    pub entity_id: String,
    pub body: u64,
    pub collider: u64,
    pub kinematic: bool,
}

/// 车辆应用层状态（控制器 JS 侧状态的 Rust 对应：tuning 全量
/// （tuning 引用在场景数据库中以 vehicleId 索引，封套内嵌全量
/// 以便独立恢复）、当前 input、底盘 body 映射、期望刚体状态）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct VehicleMeta {
    pub vehicle_id: String,
    pub body: u64,
    pub tuning: TuningSer,
    pub input: InputSer,
    pub expected_state: BodyStateSer,
}

/// 应用层状态：车辆集合 + 步数计数。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AppLayer {
    pub step_count: u64,
    pub vehicles: Vec<VehicleMeta>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TuningSer {
    pub mass: f32,
    pub engine_force: f32,
    pub brake_force: f32,
    pub reverse_force: f32,
    pub max_steer_angle_deg: f32,
    pub suspension_stiffness: f32,
    pub suspension_damping_relaxation: f32,
    pub suspension_damping_compression: f32,
    pub suspension_rest_length: f32,
    pub wheel_radius: f32,
    pub wheel_base: f32,
    pub track_width: f32,
    pub friction_slip: f32,
    pub center_of_mass_y: f32,
}

impl From<VehicleTuning> for TuningSer {
    fn from(t: VehicleTuning) -> Self {
        TuningSer {
            mass: t.mass,
            engine_force: t.engine_force,
            brake_force: t.brake_force,
            reverse_force: t.reverse_force,
            max_steer_angle_deg: t.max_steer_angle_deg,
            suspension_stiffness: t.suspension_stiffness,
            suspension_damping_relaxation: t.suspension_damping_relaxation,
            suspension_damping_compression: t.suspension_damping_compression,
            suspension_rest_length: t.suspension_rest_length,
            wheel_radius: t.wheel_radius,
            wheel_base: t.wheel_base,
            track_width: t.track_width,
            friction_slip: t.friction_slip,
            center_of_mass_y: t.center_of_mass_y,
        }
    }
}

impl From<TuningSer> for VehicleTuning {
    fn from(t: TuningSer) -> Self {
        VehicleTuning {
            mass: t.mass,
            engine_force: t.engine_force,
            brake_force: t.brake_force,
            reverse_force: t.reverse_force,
            max_steer_angle_deg: t.max_steer_angle_deg,
            suspension_stiffness: t.suspension_stiffness,
            suspension_damping_relaxation: t.suspension_damping_relaxation,
            suspension_damping_compression: t.suspension_damping_compression,
            suspension_rest_length: t.suspension_rest_length,
            wheel_radius: t.wheel_radius,
            wheel_base: t.wheel_base,
            track_width: t.track_width,
            friction_slip: t.friction_slip,
            center_of_mass_y: t.center_of_mass_y,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct InputSer {
    pub steer: f32,
    pub throttle: f32,
    pub brake: f32,
}

impl From<DriverInput> for InputSer {
    fn from(i: DriverInput) -> Self {
        InputSer {
            steer: i.steer,
            throttle: i.throttle,
            brake: i.brake,
        }
    }
}

impl From<InputSer> for DriverInput {
    fn from(i: InputSer) -> Self {
        DriverInput {
            steer: i.steer,
            throttle: i.throttle,
            brake: i.brake,
        }
    }
}

/// 期望刚体状态（13 个 f32：位置/四元数/线速度/角速度）。
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BodyStateSer {
    pub position: [f32; 3],
    pub quaternion: [f32; 4],
    pub linvel: [f32; 3],
    pub angvel: [f32; 3],
}

impl BodyStateSer {
    pub fn exact_eq_state(&self, other: &crate::world::BodyState) -> bool {
        self.position == [other.position.x, other.position.y, other.position.z]
            && self.quaternion
                == [
                    other.quaternion.x,
                    other.quaternion.y,
                    other.quaternion.z,
                    other.quaternion.w,
                ]
            && self.linvel == [other.linvel.x, other.linvel.y, other.linvel.z]
            && self.angvel == [other.angvel.x, other.angvel.y, other.angvel.z]
    }
}

impl From<crate::world::BodyState> for BodyStateSer {
    fn from(s: crate::world::BodyState) -> Self {
        BodyStateSer {
            position: [s.position.x, s.position.y, s.position.z],
            quaternion: [
                s.quaternion.x,
                s.quaternion.y,
                s.quaternion.z,
                s.quaternion.w,
            ],
            linvel: [s.linvel.x, s.linvel.y, s.linvel.z],
            angvel: [s.angvel.x, s.angvel.y, s.angvel.z],
        }
    }
}

impl From<BodyStateSer> for crate::world::BodyState {
    fn from(s: BodyStateSer) -> Self {
        crate::world::BodyState {
            position: Vec3::new(s.position[0], s.position[1], s.position[2]),
            quaternion: Quat {
                x: s.quaternion[0],
                y: s.quaternion[1],
                z: s.quaternion[2],
                w: s.quaternion[3],
            },
            linvel: Vec3::new(s.linvel[0], s.linvel[1], s.linvel[2]),
            angvel: Vec3::new(s.angvel[0], s.angvel[1], s.angvel[2]),
        }
    }
}

/// 快照封套（见模块头注）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SnapshotEnvelope {
    pub envelope_version: u32,
    pub rapier_version: String,
    pub build_fingerprint: String,
    pub fixed_dt: f32,
    /// RapierWorld 的 bincode 序列化字节（serde-serialize）。
    pub payload: Vec<u8>,
    pub entity_bodies: Vec<EntityBodyMeta>,
    pub terrain_collider: Option<u64>,
    pub ground_body: Option<u64>,
    pub ground_collider: Option<u64>,
    pub app_layer: AppLayer,
    pub checksum: String,
}

fn pack_body(h: RigidBodyHandle) -> u64 {
    let (idx, gen) = h.into_raw_parts();
    (idx as u64) | ((gen as u64) << 32)
}

fn unpack_body(v: u64) -> RigidBodyHandle {
    RigidBodyHandle::from_raw_parts((v & 0xffff_ffff) as u32, (v >> 32) as u32)
}

fn pack_collider(h: ColliderHandle) -> u64 {
    let (idx, gen) = h.into_raw_parts();
    (idx as u64) | ((gen as u64) << 32)
}

fn unpack_collider(v: u64) -> ColliderHandle {
    ColliderHandle::from_raw_parts((v & 0xffff_ffff) as u32, (v >> 32) as u32)
}

impl SnapshotEnvelope {
    fn compute_checksum(&self) -> String {
        let mut buf: Vec<u8> = Vec::new();
        buf.extend_from_slice(b"AETHER-PHYS-ENVELOPE-V1");
        buf.extend_from_slice(&self.envelope_version.to_le_bytes());
        buf.extend_from_slice(self.rapier_version.as_bytes());
        buf.extend_from_slice(self.build_fingerprint.as_bytes());
        buf.extend_from_slice(&self.fixed_dt.to_bits().to_le_bytes());
        buf.extend_from_slice(&self.payload);
        let meta = bincode::serialize(&(
            &self.entity_bodies,
            &self.terrain_collider,
            &self.ground_body,
            &self.ground_collider,
            &self.app_layer,
        ))
        .unwrap_or_default();
        buf.extend_from_slice(&meta);
        sha256_hex(&buf)
    }

    /// 重算并写入 checksum。正常路径由 `take_snapshot` 调用；
    /// 公开此面是为了让测试能构造「checksum 合法但元数据嫁接」
    /// 的封套，证明句柄/状态校验独立于 checksum 生效。
    pub fn reseal(&mut self) {
        self.checksum = self.compute_checksum();
    }

    /// 序列化为文件字节（魔数 + bincode）。
    pub fn to_bytes(&self) -> Result<Vec<u8>, PhysicsError> {
        let body = bincode::serialize(self).map_err(|e| {
            PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                format!("envelope serialization failed: {e}"),
            )
        })?;
        let mut out = Vec::with_capacity(ENVELOPE_MAGIC.len() + body.len());
        out.extend_from_slice(ENVELOPE_MAGIC);
        out.extend_from_slice(&body);
        Ok(out)
    }

    /// 从文件字节解析封套；结构损坏/截断 → PHYS_SNAPSHOT_CORRUPT。
    /// 注意：此处只做结构解析，版本/checksum/句柄校验在
    /// `PhysicsWorld::restore_snapshot` 中执行（validate-then-swap）。
    pub fn from_bytes(bytes: &[u8]) -> Result<SnapshotEnvelope, PhysicsError> {
        if bytes.len() < ENVELOPE_MAGIC.len() || &bytes[..ENVELOPE_MAGIC.len()] != ENVELOPE_MAGIC {
            return Err(PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                "snapshot envelope magic mismatch (not an Aether physics snapshot)",
            ));
        }
        bincode::deserialize(&bytes[ENVELOPE_MAGIC.len()..]).map_err(|e| {
            PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                format!("snapshot envelope deserialization failed: {e}"),
            )
        })
    }

    pub fn write_file(&self, path: &Path) -> Result<(), PhysicsError> {
        let bytes = self.to_bytes()?;
        std::fs::write(path, bytes).map_err(|e| {
            PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                format!("snapshot file write failed: {e}"),
            )
        })
    }

    pub fn read_file(path: &Path) -> Result<SnapshotEnvelope, PhysicsError> {
        let bytes = std::fs::read(path).map_err(|e| {
            PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                format!("snapshot file read failed: {e}"),
            )
        })?;
        SnapshotEnvelope::from_bytes(&bytes)
    }
}

/// 恢复成功的结果：车辆元数据（调用方据此 rebind，或用
/// `restore_and_rebind_vehicles` 一步完成）。
#[derive(Clone, Debug)]
pub struct RestoreOutcome {
    pub vehicles: Vec<VehicleMeta>,
}

impl PhysicsWorld {
    /// 捕获完整物理状态封套（TS `takePhysicsSnapshot` 对齐 +
    /// appLayer）。`vehicles` 由调用方按车辆 id 提供元数据
    /// （`RaycastVehicle::snapshot_meta` 生成）。
    pub fn take_snapshot(
        &self,
        vehicles: Vec<VehicleMeta>,
    ) -> Result<SnapshotEnvelope, PhysicsError> {
        let payload = bincode::serialize(&self.world).map_err(|e| {
            PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                format!("physics world serialization failed: {e}"),
            )
        })?;
        let mut entity_bodies: Vec<EntityBodyMeta> = Vec::new();
        for id in &self.body_order {
            if let Some(entry) = self.bodies.get(id) {
                entity_bodies.push(EntityBodyMeta {
                    entity_id: id.clone(),
                    body: pack_body(entry.body),
                    collider: pack_collider(entry.collider),
                    kinematic: entry.kinematic,
                });
            }
        }
        let mut vehicles = vehicles;
        vehicles.sort_by(|a, b| a.vehicle_id.cmp(&b.vehicle_id));
        let mut env = SnapshotEnvelope {
            envelope_version: ENVELOPE_VERSION,
            rapier_version: rapier3d::VERSION.to_string(),
            build_fingerprint: build_fingerprint(),
            fixed_dt: FIXED_DT,
            payload,
            entity_bodies,
            terrain_collider: self.terrain_collider.map(pack_collider),
            ground_body: self.ground_body.map(pack_body),
            ground_collider: self.ground_collider.map(pack_collider),
            app_layer: AppLayer {
                step_count: self.step_count,
                vehicles,
            },
            checksum: String::new(),
        };
        env.reseal();
        Ok(env)
    }

    /// validate-then-swap 恢复（见模块头注）。失败时活世界完好。
    pub fn restore_snapshot(
        &mut self,
        env: &SnapshotEnvelope,
    ) -> Result<RestoreOutcome, PhysicsError> {
        // 1) 版本校验。
        if env.envelope_version != ENVELOPE_VERSION {
            return Err(PhysicsError::new(
                PHYS_SNAPSHOT_VERSION_UNSUPPORTED,
                format!(
                    "snapshot envelope version {} unsupported (supported: {ENVELOPE_VERSION})",
                    env.envelope_version
                ),
            ));
        }
        if env.rapier_version != rapier3d::VERSION {
            return Err(PhysicsError::new(
                PHYS_SNAPSHOT_VERSION_UNSUPPORTED,
                format!(
                    "snapshot rapier version '{}' unsupported (current: '{}')",
                    env.rapier_version,
                    rapier3d::VERSION
                ),
            ));
        }
        if env.build_fingerprint != build_fingerprint() {
            return Err(PhysicsError::new(
                PHYS_SNAPSHOT_VERSION_UNSUPPORTED,
                "snapshot build fingerprint does not match current build",
            ));
        }
        if env.fixed_dt.to_bits() != FIXED_DT.to_bits() {
            return Err(PhysicsError::new(
                PHYS_SNAPSHOT_VERSION_UNSUPPORTED,
                format!(
                    "snapshot fixedDt {} unsupported (current: {FIXED_DT})",
                    env.fixed_dt
                ),
            ));
        }
        // 2) checksum 校验。
        if env.compute_checksum() != env.checksum {
            return Err(PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                "snapshot checksum mismatch (bytes corrupted or truncated)",
            ));
        }
        // 3) 反序列化到临时世界。
        let restored: RapierWorld = bincode::deserialize(&env.payload).map_err(|e| {
            PhysicsError::new(
                PHYS_SNAPSHOT_CORRUPT,
                format!("physics snapshot deserialization failed: {e}"),
            )
        })?;
        // 4) 句柄校验（全部在临时世界中进行，活世界未动）。
        let mut bodies: std::collections::HashMap<String, BodyEntry> =
            std::collections::HashMap::new();
        let mut body_order: Vec<String> = Vec::new();
        for meta in &env.entity_bodies {
            if bodies.contains_key(&meta.entity_id) {
                return Err(PhysicsError::new(
                    PHYS_SNAPSHOT_CORRUPT,
                    format!(
                        "snapshot entityBodies contains duplicate entity '{}'",
                        meta.entity_id
                    ),
                ));
            }
            let body = unpack_body(meta.body);
            let collider = unpack_collider(meta.collider);
            if restored.bodies.get(body).is_none() || restored.colliders.get(collider).is_none() {
                return Err(PhysicsError::new(
                    PHYS_SNAPSHOT_HANDLE_UNRESOLVED,
                    format!(
                        "physics snapshot: entity '{}' body/collider handle unresolved",
                        meta.entity_id
                    ),
                ));
            }
            if restored.colliders[collider].parent() != Some(body) {
                return Err(PhysicsError::new(
                    PHYS_SNAPSHOT_HANDLE_UNRESOLVED,
                    format!(
                        "physics snapshot: entity '{}' collider parent does not match recorded body",
                        meta.entity_id
                    ),
                ));
            }
            body_order.push(meta.entity_id.clone());
            bodies.insert(
                meta.entity_id.clone(),
                BodyEntry {
                    entity_id: meta.entity_id.clone(),
                    body,
                    collider,
                    kinematic: meta.kinematic,
                },
            );
        }
        let terrain_collider = match env.terrain_collider {
            Some(raw) => {
                let h = unpack_collider(raw);
                if restored.colliders.get(h).is_none() {
                    return Err(PhysicsError::new(
                        PHYS_SNAPSHOT_HANDLE_UNRESOLVED,
                        "physics snapshot: terrain collider handle unresolved",
                    ));
                }
                Some(h)
            }
            None => None,
        };
        let ground_body = match env.ground_body {
            Some(raw) => {
                let h = unpack_body(raw);
                if restored.bodies.get(h).is_none() {
                    return Err(PhysicsError::new(
                        PHYS_SNAPSHOT_HANDLE_UNRESOLVED,
                        "physics snapshot: ground body handle unresolved",
                    ));
                }
                Some(h)
            }
            None => None,
        };
        let ground_collider = match env.ground_collider {
            Some(raw) => {
                let h = unpack_collider(raw);
                if restored.colliders.get(h).is_none() {
                    return Err(PhysicsError::new(
                        PHYS_SNAPSHOT_HANDLE_UNRESOLVED,
                        "physics snapshot: ground collider handle unresolved",
                    ));
                }
                Some(h)
            }
            None => None,
        };
        // 5) 车辆校验：句柄可解析 + 期望状态逐字相等。
        for vmeta in &env.app_layer.vehicles {
            let body = unpack_body(vmeta.body);
            let Some(b) = restored.bodies.get(body) else {
                return Err(PhysicsError::new(
                    PHYS_SNAPSHOT_HANDLE_UNRESOLVED,
                    format!(
                        "physics snapshot: vehicle '{}' body handle unresolved",
                        vmeta.vehicle_id
                    ),
                ));
            };
            let state = crate::world::BodyState {
                position: Vec3::from_rapier(b.translation()),
                quaternion: Quat::from_rapier(*b.rotation()),
                linvel: Vec3::from_rapier(b.linvel()),
                angvel: Vec3::from_rapier(b.angvel()),
            };
            if !vmeta.expected_state.exact_eq_state(&state) {
                return Err(PhysicsError::new(
                    PHYS_RESTORE_VEHICLE_STATE_MISMATCH,
                    format!(
                        "restored body state for '{}' disagrees with snapshot vehicle state (snapshot edited after capture, or physics bytes from another world)",
                        vmeta.vehicle_id
                    ),
                ));
            }
        }
        // 6) 全部校验通过：交换。
        self.world = restored;
        self.bodies = bodies;
        self.body_order = body_order;
        self.terrain_collider = terrain_collider;
        self.ground_body = ground_body;
        self.ground_collider = ground_collider;
        self.step_count = env.app_layer.step_count;
        self.collisions.clear();
        self.raw_events.clear();
        self.reset_after_restore();
        Ok(RestoreOutcome {
            vehicles: env.app_layer.vehicles.clone(),
        })
    }

    /// 恢复并一步 rebind 全部车辆（恢复后车辆 input 恢复为快照
    /// 时的 input，与 TS racing-session 的 rebind 后由回放/会话层
    /// 重施输入不同——封套 appLayer 保存 input 是 A3 定版，
    /// 调用方可随即 apply_input 覆盖）。
    pub fn restore_and_rebind_vehicles(
        &mut self,
        env: &SnapshotEnvelope,
    ) -> Result<Vec<(String, RaycastVehicle)>, PhysicsError> {
        let outcome = self.restore_snapshot(env)?;
        let mut vehicles = Vec::new();
        for vmeta in &outcome.vehicles {
            let mut vehicle = RaycastVehicle::rebind(
                self,
                VehicleTuning::from(vmeta.tuning),
                unpack_body(vmeta.body),
            )?;
            vehicle.apply_input(DriverInput::from(vmeta.input));
            vehicles.push((vmeta.vehicle_id.clone(), vehicle));
        }
        Ok(vehicles)
    }
}

impl RaycastVehicle {
    /// 生成本车辆的快照元数据（appLayer 条目）。
    pub fn snapshot_meta(&self, world: &PhysicsWorld, vehicle_id: &str) -> VehicleMeta {
        VehicleMeta {
            vehicle_id: vehicle_id.to_string(),
            body: pack_body(self.body_handle()),
            tuning: TuningSer::from(self.vehicle_tuning()),
            input: InputSer::from(self.current_input()),
            expected_state: BodyStateSer::from(self.body_state(world)),
        }
    }
}
