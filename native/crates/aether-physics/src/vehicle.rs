//! RaycastVehicle：TS `packages/physics/src/vehicle.ts` 的 Rust 对齐实现。
//!
//! 约定（TS 头注逐项移植，已由 TS 侧探针对 rapier3d-compat 0.21
//! 验证）：
//! - 本地前向 +Z（index_forward_axis = 2，axle (-1,0,0)，悬挂方向
//!   (0,-1,0)）；heading phi = atan2(f.x, f.z)，phi=0 朝 +Z，
//!   phi=+90° 朝 +X。
//! - DriverInput.steer +1 = 右转（追尾相机视角），Rapier 转向角 =
//!   -steer * maxSteerAngle。
//! - Rapier 轮刹车是每步最大冲量而非力：brakeForce(N/轮) 换算
//!   impulse = brakeForce * brake * dt。
//! - Rapier 负引擎力在静止附近的死区（中等 frictionSlip 下无法
//!   起步倒车）：update() 在死区（|forwardSpeed| 近 0 且
//!   throttle<0）补等量底盘冲量。
//! - 空气阻力为车辆模型常数（二次阻力，1200kg 时系数 6.0，随
//!   质量缩放），非 tuning 字段。
//! - set_state 是传送（重生）；快照恢复不走 set_state，走世界
//!   快照 + rebind（见 snapshot 模块）。
//!
//! 数值域：TS 在 f64 中算标量（转向角/引擎力/刹车冲量/阻力冲量）
//! 后传 WASM（f32 舍入）；此处同样 f64 计算、末端 cast f32，
//! 使双侧差异只来自引擎本身而非 harness 算术域。

use aether_core_types::{sha256_hex, Map, Number, Value};
use rapier3d::control::{DynamicRayCastVehicleController, WheelTuning};
use rapier3d::dynamics::MassProperties;
use rapier3d::math::{Pose, Vector};
use rapier3d::prelude::{ColliderBuilder, RigidBodyBuilder, RigidBodyHandle};

use crate::world::{BodyState, PhysicsWorld, FIXED_DT};
use crate::{PhysicsError, Quat, Vec3, PHYS_SNAPSHOT_HANDLE_UNRESOLVED};

/// 车辆调校（TS `VehicleTuning` 字段逐项对齐，engine-core/racing.ts）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VehicleTuning {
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

impl VehicleTuning {
    /// 从场景 settings.racing 的 tuning Value 读取（字段名与 TS
    /// 一致）；任一字段缺失/非有限返回 None。
    pub fn from_value(v: &Value) -> Option<VehicleTuning> {
        let f = |k: &str| -> Option<f32> {
            let x = v.get(k)?.as_f64()?;
            if x.is_finite() {
                Some(x as f32)
            } else {
                None
            }
        };
        Some(VehicleTuning {
            mass: f("mass")?,
            engine_force: f("engineForce")?,
            brake_force: f("brakeForce")?,
            reverse_force: f("reverseForce")?,
            max_steer_angle_deg: f("maxSteerAngleDeg")?,
            suspension_stiffness: f("suspensionStiffness")?,
            suspension_damping_relaxation: f("suspensionDampingRelaxation")?,
            suspension_damping_compression: f("suspensionDampingCompression")?,
            suspension_rest_length: f("suspensionRestLength")?,
            wheel_radius: f("wheelRadius")?,
            wheel_base: f("wheelBase")?,
            track_width: f("trackWidth")?,
            friction_slip: f("frictionSlip")?,
            center_of_mass_y: f("centerOfMassY")?,
        })
    }

    /// 写回 Value（字段名与 TS 一致；快照封套 appLayer 用）。
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        let mut put = |k: &str, x: f32| {
            m.insert(
                k.to_string(),
                Number::from_f64(x as f64)
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
            );
        };
        put("mass", self.mass);
        put("engineForce", self.engine_force);
        put("brakeForce", self.brake_force);
        put("reverseForce", self.reverse_force);
        put("maxSteerAngleDeg", self.max_steer_angle_deg);
        put("suspensionStiffness", self.suspension_stiffness);
        put(
            "suspensionDampingRelaxation",
            self.suspension_damping_relaxation,
        );
        put(
            "suspensionDampingCompression",
            self.suspension_damping_compression,
        );
        put("suspensionRestLength", self.suspension_rest_length);
        put("wheelRadius", self.wheel_radius);
        put("wheelBase", self.wheel_base);
        put("trackWidth", self.track_width);
        put("frictionSlip", self.friction_slip);
        put("centerOfMassY", self.center_of_mass_y);
        Value::Object(m)
    }
}

/// 驾驶输入（TS `DriverInput` 对齐）。
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DriverInput {
    /// -1（全左）.. 1（全右）。
    pub steer: f32,
    /// -1（全倒车）.. 1（全油门）。
    pub throttle: f32,
    /// 0 .. 1。
    pub brake: f32,
}

pub const ZERO_INPUT: DriverInput = DriverInput {
    steer: 0.0,
    throttle: 0.0,
    brake: 0.0,
};

/// 车辆状态读数（TS `VehicleState` 对齐）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VehicleState {
    pub position: Vec3,
    pub quaternion: Quat,
    pub linvel: Vec3,
    pub angvel: Vec3,
    pub speed_kmh: f32,
    pub grounded_wheels: u32,
}

/// 二次阻力系数（N/(m/s)^2，1200kg 基准；随质量缩放）。
const DRAG_COEFF_PER_1200KG: f64 = 6.0;
/// 轮连接点相对底盘中心的高度。
const CONNECTION_Y: f32 = -0.2;
/// 底盘盒高；宽/长由 trackWidth/wheelBase 导出。
const CHASSIS_HEIGHT: f32 = 0.5;

/// 四元数前向向量（TS `forwardFromQuaternion` 移植，f64 计算）。
pub fn forward_from_quaternion(q: Quat) -> Vec3 {
    let (x, y, z, w) = (q.x as f64, q.y as f64, q.z as f64, q.w as f64);
    Vec3::new(
        (2.0 * (x * z + w * y)) as f32,
        (2.0 * (y * z - w * x)) as f32,
        (1.0 - 2.0 * (x * x + y * y)) as f32,
    )
}

/// 航向角（度）：0 = +Z，+90 = +X（TS `headingDegFromQuaternion`）。
pub fn heading_deg_from_quaternion(q: Quat) -> f32 {
    let f = forward_from_quaternion(q);
    ((f.x as f64).atan2(f.z as f64) * 180.0 / std::f64::consts::PI) as f32
}

/// 面向水平方向 (dx,dz) 的 yaw（度）（TS `yawDegForDirection`）。
pub fn yaw_deg_for_direction(dx: f32, dz: f32) -> f32 {
    ((dx as f64).atan2(dz as f64) * 180.0 / std::f64::consts::PI) as f32
}

/// yaw（度）对应的 Y 轴四元数（TS `quaternionForYawDeg`）。
pub fn quaternion_for_yaw_deg(yaw_deg: f32) -> Quat {
    let half = (yaw_deg as f64 * std::f64::consts::PI) / 360.0;
    Quat {
        x: 0.0,
        y: half.sin() as f32,
        z: 0.0,
        w: half.cos() as f32,
    }
}

/// 底盘中心出生高度（轮恰落 ground_y）（TS `vehicleSpawnY`）。
pub fn vehicle_spawn_y(tuning: &VehicleTuning, ground_y: f32) -> f32 {
    ground_y + tuning.wheel_radius + tuning.suspension_rest_length + 0.3
}

/// Raycast 车辆（TS `RaycastVehicle` 对齐；句柄域 API）。
pub struct RaycastVehicle {
    body: RigidBodyHandle,
    controller: DynamicRayCastVehicleController,
    tuning: VehicleTuning,
    input: DriverInput,
    clamps: u32,
}

impl RaycastVehicle {
    /// 新建车辆（底盘体 + 碰撞体 + 控制器 + 四轮）。
    pub fn new(
        world: &mut PhysicsWorld,
        tuning: VehicleTuning,
        spawn_position: Vec3,
        yaw_deg: f32,
    ) -> RaycastVehicle {
        let width = tuning.track_width + 0.4;
        let length = tuning.wheel_base + 0.9;
        let m = tuning.mass;
        // 底盘盒实体惯量（TS 同式，f64 计算后 cast）。
        let (mf, wf, lf, hf) = (m as f64, width as f64, length as f64, CHASSIS_HEIGHT as f64);
        let inertia = Vector::new(
            ((mf / 12.0) * (hf * hf + lf * lf)) as f32,
            ((mf / 12.0) * (wf * wf + lf * lf)) as f32,
            ((mf / 12.0) * (wf * wf + hf * hf)) as f32,
        );
        let rapier = world.rapier_world_mut();
        let desc = RigidBodyBuilder::dynamic()
            .pose(Pose::from_parts(
                spawn_position.to_rapier(),
                quaternion_for_yaw_deg(yaw_deg).to_rapier(),
            ))
            .ccd_enabled(true)
            .can_sleep(false)
            .additional_mass_properties(MassProperties::new(
                Vector::new(0.0, tuning.center_of_mass_y, 0.0),
                m,
                inertia,
            ));
        let body = rapier.insert_body(desc);
        rapier.insert_collider(
            ColliderBuilder::cuboid(width / 2.0, CHASSIS_HEIGHT / 2.0, length / 2.0)
                .density(0.0)
                .friction(0.4)
                .restitution(0.0),
            Some(body),
        );
        let mut vehicle = RaycastVehicle {
            body,
            controller: DynamicRayCastVehicleController::new(body),
            tuning,
            input: ZERO_INPUT,
            clamps: 0,
        };
        vehicle.setup_wheels();
        vehicle
    }

    /// 把车辆重绑到恢复世界中已有的底盘体（快照恢复；TS
    /// `RaycastVehicle.rebind` 对齐）。轮几何/参数按 tuning 重施；
    /// 控制器每步输出由刚体状态重算——这正是世界快照恢复逐字
    /// 连续的原因。
    pub fn rebind(
        world: &PhysicsWorld,
        tuning: VehicleTuning,
        body: RigidBodyHandle,
    ) -> Result<RaycastVehicle, PhysicsError> {
        if world.rapier_world().bodies.get(body).is_none() {
            let (idx, gen) = body.into_raw_parts();
            return Err(PhysicsError::new(
                PHYS_SNAPSHOT_HANDLE_UNRESOLVED,
                format!("RaycastVehicle.rebind: rigid body handle {idx}.{gen} not found in world"),
            ));
        }
        let mut vehicle = RaycastVehicle {
            body,
            controller: DynamicRayCastVehicleController::new(body),
            tuning,
            input: ZERO_INPUT,
            clamps: 0,
        };
        vehicle.setup_wheels();
        Ok(vehicle)
    }

    /// 底盘刚体句柄（快照簿记）。
    pub fn body_handle(&self) -> RigidBodyHandle {
        self.body
    }

    fn setup_wheels(&mut self) {
        let tuning = self.tuning;
        self.controller.index_forward_axis = 2;
        let direction = Vector::new(0.0, -1.0, 0.0);
        let axle = Vector::new(-1.0, 0.0, 0.0);
        let half_base = tuning.wheel_base / 2.0;
        let half_track = tuning.track_width / 2.0;
        // 索引 0,1 = 前轮（转向+驱动），2,3 = 后轮（驱动）。
        let wheel_positions = [
            Vector::new(half_track, CONNECTION_Y, half_base),
            Vector::new(-half_track, CONNECTION_Y, half_base),
            Vector::new(half_track, CONNECTION_Y, -half_base),
            Vector::new(-half_track, CONNECTION_Y, -half_base),
        ];
        // TS 逐项 setWheel* 覆盖的字段；其余（maxSuspensionForce /
        // sideFrictionStiffness）保持 Rapier 缺省——JS 绑定与 Rust
        // 同源缺省（WheelTuning::default）。
        let wheel_tuning = WheelTuning {
            suspension_stiffness: tuning.suspension_stiffness,
            suspension_compression: tuning.suspension_damping_compression,
            suspension_damping: tuning.suspension_damping_relaxation,
            friction_slip: tuning.friction_slip,
            max_suspension_travel: 0.25f32.max(tuning.suspension_rest_length),
            ..WheelTuning::default()
        };
        for pos in wheel_positions {
            self.controller.add_wheel(
                pos,
                direction,
                axle,
                tuning.suspension_rest_length,
                tuning.wheel_radius,
                &wheel_tuning,
            );
        }
    }

    pub fn vehicle_tuning(&self) -> VehicleTuning {
        self.tuning
    }

    /// 至今被钳制/强制的输入字段数（故障证据）。
    pub fn input_clamp_count(&self) -> u32 {
        self.clamps
    }

    pub fn current_input(&self) -> DriverInput {
        self.input
    }

    fn clamp_field(&mut self, value: f32, min: f32, max: f32) -> f32 {
        if !value.is_finite() {
            self.clamps += 1;
            return 0.0;
        }
        if value < min {
            self.clamps += 1;
            return min;
        }
        if value > max {
            self.clamps += 1;
            return max;
        }
        value
    }

    /// 存入下一步 update() 的驾驶输入；越界字段钳制并计数。
    pub fn apply_input(&mut self, input: DriverInput) {
        let steer = self.clamp_field(input.steer, -1.0, 1.0);
        let throttle = self.clamp_field(input.throttle, -1.0, 1.0);
        let brake = self.clamp_field(input.brake, 0.0, 1.0);
        self.input = DriverInput {
            steer,
            throttle,
            brake,
        };
    }

    /// 沿底盘前向的有符号速度（m/s）。
    pub fn forward_speed(&self, world: &PhysicsWorld) -> f32 {
        let Some(body) = world.rapier_world().bodies.get(self.body) else {
            return 0.0;
        };
        let f = forward_from_quaternion(Quat::from_rapier(*body.rotation()));
        let v = body.linvel();
        // TS 在 f64 中点乘后返回；此处同义。
        ((v.x as f64) * (f.x as f64) + (v.y as f64) * (f.y as f64) + (v.z as f64) * (f.z as f64))
            as f32
    }

    pub fn heading_deg(&self, world: &PhysicsWorld) -> f32 {
        let Some(body) = world.rapier_world().bodies.get(self.body) else {
            return 0.0;
        };
        heading_deg_from_quaternion(Quat::from_rapier(*body.rotation()))
    }

    /// 施加已存输入并更新车辆控制器。每固定步在
    /// `PhysicsWorld::step_fixed()` 之前调用（TS `update(dt)` 对齐）。
    pub fn update(&mut self, world: &mut PhysicsWorld, dt: f32) {
        let t = self.tuning;
        let input = self.input;
        let dt64 = dt as f64;
        let steer_angle = (-(input.steer as f64)
            * (t.max_steer_angle_deg as f64)
            * (std::f64::consts::PI / 180.0)) as f32;
        let engine_force = (if input.throttle >= 0.0 {
            (t.engine_force as f64) * (input.throttle as f64)
        } else {
            (t.reverse_force as f64) * (input.throttle as f64)
        }) as f32;
        let brake_impulse = ((t.brake_force as f64) * (input.brake as f64) * dt64) as f32;
        for wheel in self.controller.wheels_mut() {
            wheel.engine_force = engine_force;
            wheel.brake = brake_impulse;
        }
        self.controller.wheels_mut()[0].steering = steer_angle;
        self.controller.wheels_mut()[1].steering = steer_angle;

        // 静止倒车死区（见模块头注）：补等量底盘冲量直至倒车滚动。
        if input.throttle < 0.0 {
            let fwd = self.forward_speed(world);
            if fwd > -0.5 && fwd < 0.05 {
                let body = &world.rapier_world().bodies[self.body];
                let f = forward_from_quaternion(Quat::from_rapier(*body.rotation()));
                let horiz = ((f.x as f64) * (f.x as f64) + (f.z as f64) * (f.z as f64)).sqrt();
                if horiz > 1e-6 {
                    let impulse = 4.0 * (t.reverse_force as f64) * (input.throttle as f64) * dt64;
                    let imp = Vector::new(
                        ((f.x as f64) / horiz * impulse) as f32,
                        0.0,
                        ((f.z as f64) / horiz * impulse) as f32,
                    );
                    world.rapier_world_mut().bodies[self.body].apply_impulse(imp, true);
                }
            }
        }
        // 二次空气阻力（车辆模型常数，见模块头注）。
        let v = world.rapier_world().bodies[self.body].linvel();
        let speed = ((v.x as f64).powi(2) + (v.y as f64).powi(2) + (v.z as f64).powi(2)).sqrt();
        if speed > 1e-6 {
            let k = DRAG_COEFF_PER_1200KG * ((t.mass as f64) / 1200.0) * speed * dt64;
            let imp = Vector::new(
                (-(v.x as f64) * k) as f32,
                (-(v.y as f64) * k) as f32,
                (-(v.z as f64) * k) as f32,
            );
            world.rapier_world_mut().bodies[self.body].apply_impulse(imp, true);
        }
        let queries = world.vehicle_queries(self.body);
        self.controller.update_vehicle(dt, queries);
    }

    /// 便捷：以 FIXED_DT 更新（车辆模式的标准步进）。
    pub fn update_fixed(&mut self, world: &mut PhysicsWorld) {
        self.update(world, FIXED_DT);
    }

    pub fn get_state(&self, world: &PhysicsWorld) -> VehicleState {
        let body = &world.rapier_world().bodies[self.body];
        let p = body.translation();
        let q = Quat::from_rapier(*body.rotation());
        let v = body.linvel();
        let w = body.angvel();
        let grounded = self
            .controller
            .wheels()
            .iter()
            .filter(|wheel| wheel.raycast_info().is_in_contact)
            .count() as u32;
        let speed = ((v.x as f64).powi(2) + (v.y as f64).powi(2) + (v.z as f64).powi(2)).sqrt();
        VehicleState {
            position: Vec3::from_rapier(p),
            quaternion: q,
            linvel: Vec3::from_rapier(v),
            angvel: Vec3::from_rapier(w),
            speed_kmh: (speed * 3.6) as f32,
            grounded_wheels: grounded,
        }
    }

    /// 底盘原始状态（快照期望状态比对用）。
    pub fn body_state(&self, world: &PhysicsWorld) -> BodyState {
        world
            .body_state_of(self.body)
            .expect("vehicle body must exist in its world")
    }

    /// 传送底盘（重生；TS `setState` 对齐）。传送使该体的接触
    /// warm-start 失效——连续性恢复走世界快照 + rebind。
    pub fn set_state(&mut self, world: &mut PhysicsWorld, state: &BodyState) {
        let body = &mut world.rapier_world_mut().bodies[self.body];
        body.set_translation(state.position.to_rapier(), true);
        body.set_rotation(state.quaternion.to_rapier(), true);
        body.set_linvel(state.linvel.to_rapier(), true);
        body.set_angvel(state.angvel.to_rapier(), true);
        body.wake_up(true);
    }

    /// 状态哈希：刚体状态量化到 1e-4 后 sha256（TS `stateHash`
    /// 对齐，确定性证据）。
    pub fn state_hash(&self, world: &PhysicsWorld) -> String {
        let s = self.get_state(world);
        let q = |v: f32| -> String {
            let v = v as f64;
            format!("{:.4}", (v * 1e4).round() / 1e4)
        };
        let parts: Vec<String> = [
            s.position.x,
            s.position.y,
            s.position.z,
            s.quaternion.x,
            s.quaternion.y,
            s.quaternion.z,
            s.quaternion.w,
            s.linvel.x,
            s.linvel.y,
            s.linvel.z,
            s.angvel.x,
            s.angvel.y,
            s.angvel.z,
        ]
        .iter()
        .map(|v| q(*v))
        .collect();
        sha256_hex(parts.join(",").as_bytes())
    }

    /// 从世界移除底盘体（TS `dispose` 对齐；Rust 控制器随
    /// RaycastVehicle 一并丢弃，无独立注销面）。
    pub fn dispose(self, world: &mut PhysicsWorld) {
        let w = world.rapier_world_mut();
        w.bodies.remove(
            self.body,
            &mut w.islands,
            &mut w.colliders,
            &mut w.impulse_joints,
            &mut w.multibody_joints,
            &mut w.soft_bodies,
            true,
        );
    }
}
