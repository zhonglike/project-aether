//! Rapier Rust 封装：固定步世界、车辆控制器、世界快照/恢复、句柄映射校验。
//!
//! G15-A A3 物理层实现。TS 真实实现对齐源：
//! - `packages/physics/src/world.ts`（PhysicsWorld：buildFromScene /
//!   heightfield / Bridge 桥面 / 固定步 / 事件队列 / 角色控制器 /
//!   raycast / takePhysicsSnapshot + restorePhysicsSnapshot）
//! - `packages/physics/src/vehicle.ts`（RaycastVehicle：+Z 前向约定、
//!   steer 符号、brake 冲量换算、负油门死区补充冲量、二次阻力、rebind）
//! - `packages/engine-core/src/racing.ts`（VehicleTuning 字段）
//! - `packages/runtime/src/racing-session.ts`（快照恢复语义：
//!   validate-then-swap、车辆状态逐字比对
//!   `RACING_RESTORE_VEHICLE_STATE_MISMATCH`）
//!
//! 边界（A3 定版）：Rust 只作受控后端/隔离测试运行时；不写权威、
//! 不持租约；Rapier 内部快照不作永久存档（快照封套是运行时恢复用，
//! 权威存档仍走 A2 checkpoint）。物理层按场景 `Value` 直接构建
//! （与 TS buildFromScene 对齐）；ECS 镜像集成对接点：
//! `PhysicsWorld::build_from_scene` 的入参是场景 Value，ECS 子任务的
//! `EcsMirror`（from_scene / uuid↔handle / Transform/Collider/Rigidbody
//! 类型化访问）落地后，物理层可改为消费镜像的类型化访问而不再直读
//! Value——届时只需替换 `world` 模块的场景读取层，世界/车辆/快照 API
//! 不变。本层不等待 ECS 子任务。
//!
//! 依赖边界由 `native/tools/check-deps.py` 自动检查：内部依赖
//! core-types/ecs；外部依赖 rapier3d（f32，serde-serialize）+
//! serde/bincode（封套序列化），登记见 `docs/g15a/RAPIER_RUST.md`。

pub mod snapshot;
pub mod vehicle;
pub mod world;

pub use snapshot::{
    build_fingerprint, AppLayer, EntityBodyMeta, RestoreOutcome, SnapshotEnvelope, VehicleMeta,
    ENVELOPE_VERSION,
};
pub use vehicle::{
    forward_from_quaternion, heading_deg_from_quaternion, quaternion_for_yaw_deg, vehicle_spawn_y,
    yaw_deg_for_direction, DriverInput, RaycastVehicle, VehicleState, VehicleTuning, ZERO_INPUT,
};
pub use world::{
    BodyState, CollisionEvent, PhysicsWorld, RawCollisionEvent, RaycastHit, Transform3, FIXED_DT,
};

/// 本 crate 的名称：供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-physics"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name(), aether_ecs::crate_name()]
}

/// 物理层具名错误：`code` 为稳定错误码，`message` 供诊断。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PhysicsError {
    pub code: &'static str,
    pub message: String,
}

/// 快照字节损坏（校验和不符 / 反序列化失败 / 截断）。
pub const PHYS_SNAPSHOT_CORRUPT: &str = "PHYS_SNAPSHOT_CORRUPT";
/// 快照版本不受支持（封套版本 / Rapier 版本 / 构建指纹 / 固定步长不符）。
pub const PHYS_SNAPSHOT_VERSION_UNSUPPORTED: &str = "PHYS_SNAPSHOT_VERSION_UNSUPPORTED";
/// 快照句柄映射无法解析（实体/地形/地面/车辆句柄在恢复世界中不存在）。
pub const PHYS_SNAPSHOT_HANDLE_UNRESOLVED: &str = "PHYS_SNAPSHOT_HANDLE_UNRESOLVED";
/// 恢复后车辆刚体状态与快照期望状态不一致（对齐 TS
/// `RACING_RESTORE_VEHICLE_STATE_MISMATCH` 语义：快照被改或字节来自
/// 另一世界）。
pub const PHYS_RESTORE_VEHICLE_STATE_MISMATCH: &str = "PHYS_RESTORE_VEHICLE_STATE_MISMATCH";
/// 通用校验失败（入参不合法）。
pub const PHYS_VALIDATION: &str = "PHYS_VALIDATION_ERROR";

impl PhysicsError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        PhysicsError {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for PhysicsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for PhysicsError {}

/// 三维向量（f32，Rapier Real 域）。TS 侧为 f64 number，跨界时按
/// f32 舍入（与 JS→WASM 转换一致）。
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Vec3 {
    pub const ZERO: Vec3 = Vec3 {
        x: 0.0,
        y: 0.0,
        z: 0.0,
    };

    pub fn new(x: f32, y: f32, z: f32) -> Self {
        Vec3 { x, y, z }
    }

    pub(crate) fn to_rapier(self) -> rapier3d::math::Vector {
        rapier3d::math::Vector::new(self.x, self.y, self.z)
    }

    pub(crate) fn from_rapier(v: rapier3d::math::Vector) -> Self {
        Vec3::new(v.x, v.y, v.z)
    }

    /// 数值逐字相等（快照车辆状态比对用；TS `===` 对 f32→f64 精确
    /// 提升后的数值相等，不区分 ±0，此处同义）。
    pub fn exact_eq(self, other: Vec3) -> bool {
        self.x == other.x && self.y == other.y && self.z == other.z
    }
}

/// 四元数（x,y,z,w；f32）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quat {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub w: f32,
}

impl Quat {
    pub const IDENTITY: Quat = Quat {
        x: 0.0,
        y: 0.0,
        z: 0.0,
        w: 1.0,
    };

    pub(crate) fn to_rapier(self) -> rapier3d::math::Rotation {
        rapier3d::math::Rotation::from_xyzw(self.x, self.y, self.z, self.w)
    }

    pub(crate) fn from_rapier(r: rapier3d::math::Rotation) -> Self {
        Quat {
            x: r.x,
            y: r.y,
            z: r.z,
            w: r.w,
        }
    }

    pub fn exact_eq(self, other: Quat) -> bool {
        self.x == other.x && self.y == other.y && self.z == other.z && self.w == other.w
    }
}

/// TS `eulerToQuat` 逐字移植（world.ts）：欧拉角（度）转四元数。
/// TS 在 f64 中计算后传给 WASM（f32 舍入）；此处同样 f64 计算、
/// 末端 cast f32。
pub(crate) fn euler_to_quat(e: Vec3) -> Quat {
    let d = std::f64::consts::PI / 180.0;
    let (ex, ey, ez) = (e.x as f64, e.y as f64, e.z as f64);
    let cx = ((ex * d) / 2.0).cos();
    let sx = ((ex * d) / 2.0).sin();
    let cy = ((ey * d) / 2.0).cos();
    let sy = ((ey * d) / 2.0).sin();
    let cz = ((ez * d) / 2.0).cos();
    let sz = ((ez * d) / 2.0).sin();
    Quat {
        x: (sx * cy * cz + cx * sy * sz) as f32,
        y: (cx * sy * cz - sx * cy * sz) as f32,
        z: (cx * cy * sz + sx * sy * cz) as f32,
        w: (cx * cy * cz - sx * sy * sz) as f32,
    }
}

/// TS `quatToEuler` 逐字移植（world.ts）：四元数转欧拉角（度）。
pub fn quat_to_euler(q: Quat) -> Vec3 {
    let r = 180.0 / std::f64::consts::PI;
    let (qx, qy, qz, qw) = (q.x as f64, q.y as f64, q.z as f64, q.w as f64);
    let sinr = 2.0 * (qw * qx + qy * qz);
    let cosr = 1.0 - 2.0 * (qx * qx + qy * qy);
    let x = sinr.atan2(cosr) * r;
    let sinp = 2.0 * (qw * qy - qz * qx);
    let y = if sinp.abs() >= 1.0 {
        sinp.signum() * 90.0
    } else {
        sinp.asin() * r
    };
    let siny = 2.0 * (qw * qz + qx * qy);
    let cosy = 1.0 - 2.0 * (qy * qy + qz * qz);
    let z = siny.atan2(cosy) * r;
    Vec3::new(x as f32, y as f32, z as f32)
}
