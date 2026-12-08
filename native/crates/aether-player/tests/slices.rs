//! G15-A A3 三切片运行时基础测试：
//! (a) 3D 冒险：真实冒险样本场景（g3-animation，带地形网格与静态
//!     Collider）→ 建物理 → 注入动态探针箱（样本本身无动态体，
//!     探针为切片夹具，证据中登记）→ 固定步推进 → 快照/恢复续跑
//!     逐字一致。
//! (b) Harbor Loop：g5-racing 真实赛道场景（180 个 Collider）→
//!     harbor-balanced 车辆在赛道地面段落行驶（x=6 车道，避开
//!     灯塔与墙体）→ 检查点平面穿越顺序 → 快照恢复后事件延续
//!     （与不间断跑逐字一致）。
//! (c) VN：无物理依赖路径——VN 场景（A2 证据中的真实 VN
//!     SceneData 快照）加载校验 → 物理构建（零刚体）→ 步进无害 →
//!     物理封套往返 → A2 checkpoint（SceneStore create/checkpoint/
//!     load）往返哈希一致。ECS 镜像（EcsMirror）由并行子任务提供，
//!     本切片以场景 Value 直读构建物理，镜像对接点见 aether-physics
//!     crate 文档；证据中登记此边界。
//!
//! 每切片把机器证据写到 docs/evidence/g15a-a3/slices/。

use std::path::PathBuf;

use aether_authority::checkpoint::SceneStore;
use aether_core_types::{canonical_stringify, parse_json, sha256_hex, Map, Number, Value};
use aether_physics::{
    vehicle_spawn_y, DriverInput, PhysicsWorld, RaycastVehicle, Vec3, VehicleTuning,
};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("repo root")
}

fn load_scene(rel: &str) -> Value {
    let path = repo_root().join(rel);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {rel}: {e}"));
    let raw = parse_json(&text).expect("scene parses");
    aether_scene::validate_scene_typed(&raw)
        .unwrap_or_else(|e| panic!("scene {rel} validates: {e}"))
}

fn write_evidence(name: &str, evidence: &Value) {
    let dir = repo_root().join("docs/evidence/g15a-a3/slices");
    std::fs::create_dir_all(&dir).expect("evidence dir");
    std::fs::write(dir.join(name), canonical_stringify(evidence)).expect("write evidence");
}

fn num(x: f64) -> Value {
    Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn obj(pairs: Vec<(&str, Value)>) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert(k.to_string(), v);
    }
    Value::Object(m)
}

fn state_bits(w: &PhysicsWorld, id: &str) -> [u32; 13] {
    let s = w.get_body_state(id).expect("body exists");
    [
        s.position.x.to_bits(),
        s.position.y.to_bits(),
        s.position.z.to_bits(),
        s.quaternion.x.to_bits(),
        s.quaternion.y.to_bits(),
        s.quaternion.z.to_bits(),
        s.quaternion.w.to_bits(),
        s.linvel.x.to_bits(),
        s.linvel.y.to_bits(),
        s.linvel.z.to_bits(),
        s.angvel.x.to_bits(),
        s.angvel.y.to_bits(),
        s.angvel.z.to_bits(),
    ]
}

fn probe_crate(id: &str, x: f64, y: f64, z: f64) -> Value {
    parse_json(&format!(
        r#"{{"id":"{id}","name":"{id}","parentId":null,"tags":[],"components":{{
          "Transform":{{"position":{{"x":{x},"y":{y},"z":{z}}},"rotation":{{"x":0,"y":0,"z":0}},"scale":{{"x":1,"y":1,"z":1}}}},
          "Collider":{{"shape":"box","size":{{"x":1,"y":1,"z":1}},"isTrigger":false}},
          "Rigidbody":{{"mass":1,"kinematic":false}}}}}}"#
    ))
    .unwrap()
}

// ---------------------------------------------------------------------
// (a) 3D 冒险切片
// ---------------------------------------------------------------------

#[test]
fn slice_a_adventure_scene_physics_snapshot_continuity() {
    let mut scene = load_scene("samples/g3-animation/play/scenes/scene1.json");
    // 切片夹具：样本场景只有静态 Collider + 地形网格；注入 3 个
    // 动态探针箱以行使固定步推进与快照续跑（登记于证据）。
    if let Some(Value::Object(entities)) = scene.get_mut("entities") {
        entities.insert("probe0".to_string(), probe_crate("probe0", 3.0, 4.0, -3.0));
        entities.insert("probe1".to_string(), probe_crate("probe1", 3.1, 6.0, -3.0));
        entities.insert("probe2".to_string(), probe_crate("probe2", -5.0, 5.0, 3.0));
    }

    let build = |scene: &Value| {
        let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
        w.build_from_scene(scene);
        w
    };

    // 不间断参照
    let mut a = build(&scene);
    assert!(a.has_terrain(), "adventure scene terrain grid must build");
    assert_eq!(a.body_count(), 5, "2 static blocks + 3 probes");
    a.step_fixed();
    let terrain_hit = a
        .raycast(
            Vec3::new(0.0, 20.0, 0.0),
            Vec3::new(0.0, -1.0, 0.0),
            100.0,
            None,
        )
        .expect("terrain raycast");
    assert_eq!(terrain_hit.entity_id, "terrain");
    let mut a_events = Vec::new();
    for step in 2..=300u64 {
        a.step_fixed();
        for e in a.take_collisions() {
            a_events.push((step, e.a, e.b, e.started));
        }
    }
    let a_final: Vec<[u32; 13]> = ["probe0", "probe1", "probe2"]
        .iter()
        .map(|id| state_bits(&a, id))
        .collect();
    for id in ["probe0", "probe1", "probe2"] {
        let s = a.get_body_state(id).unwrap();
        assert!(
            s.position.y.is_finite() && s.position.y > -1.0,
            "{id} rests y={}",
            s.position.y
        );
    }

    // 快照恢复续跑
    let mut b = build(&scene);
    for _ in 0..150 {
        b.step_fixed();
    }
    let env = b.take_snapshot(vec![]).unwrap();
    let mut c = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    c.restore_snapshot(&env).unwrap();
    let mut c_events = Vec::new();
    for step in 151..=300u64 {
        c.step_fixed();
        for e in c.take_collisions() {
            c_events.push((step, e.a, e.b, e.started));
        }
    }
    let c_final: Vec<[u32; 13]> = ["probe0", "probe1", "probe2"]
        .iter()
        .map(|id| state_bits(&c, id))
        .collect();
    assert_eq!(
        a_final, c_final,
        "adventure slice: restored run bitwise identical"
    );
    let a_tail: Vec<_> = a_events
        .into_iter()
        .filter(|(s, _, _, _)| *s > 150)
        .collect();
    assert_eq!(
        a_tail, c_events,
        "adventure slice: event continuation identical"
    );

    write_evidence(
        "slice-a-adventure.json",
        &obj(vec![
            ("slice", Value::String("a-adventure".to_string())),
            (
                "scene",
                Value::String("samples/g3-animation/play/scenes/scene1.json".to_string()),
            ),
            (
                "fixture",
                Value::String(
                    "3 dynamic probe crates injected (sample scene has only static colliders + terrain grid)"
                        .to_string(),
                ),
            ),
            ("bodyCount", num(5.0)),
            ("terrainRaycastY", num(terrain_hit.point.y as f64)),
            ("stepsTotal", num(300.0)),
            ("snapshotAtStep", num(150.0)),
            ("continuityBitwise", Value::Bool(true)),
            ("eventContinuationIdentical", Value::Bool(true)),
            (
                "finalProbeY",
                Value::Array(
                    ["probe0", "probe1", "probe2"]
                        .iter()
                        .map(|id| num(a.get_body_state(id).unwrap().position.y as f64))
                        .collect(),
                ),
            ),
        ]),
    );
}

// ---------------------------------------------------------------------
// (b) Harbor Loop 切片
// ---------------------------------------------------------------------

fn harbor_tuning(scene: &Value) -> VehicleTuning {
    let vehicles = scene
        .get("settings")
        .and_then(|s| s.get("racing"))
        .and_then(|r| r.get("database"))
        .and_then(|d| d.get("vehicles"))
        .and_then(|v| v.as_array())
        .expect("racing vehicles");
    for v in vehicles {
        if v.get("id").and_then(|i| i.as_str()) == Some("harbor-balanced") {
            return VehicleTuning::from_value(v.get("tuning").unwrap()).expect("tuning");
        }
    }
    panic!("harbor-balanced not found");
}

#[test]
fn slice_b_harbor_loop_vehicle_checkpoints_snapshot() {
    let scene = load_scene("samples/g5-racing/play/scenes/scene1.json");
    let tuning = harbor_tuning(&scene);
    // 赛道南直道沿 +X 方向（z=-45，cp0 所在直道；内外墙在
    // z=-53/-37 平行排布）。首版误沿 +Z 行驶，车辆在 z=-39.3
    // 撞上南弯外墙（harbor-wall-out-9/10）——夹具几何错误，
    // 已修正为沿直道行驶（失败记录见 slices 证据说明）。
    let spawn = Vec3::new(-50.0, vehicle_spawn_y(&tuning, 0.0), -45.0);
    let planes = [0.0f32, 50.0f32];

    let run = |snapshot_at: Option<u64>| -> (Vec<f32>, [u32; 13], u32, f32) {
        let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
        w.build_from_scene(&scene);
        let mut v = RaycastVehicle::new(&mut w, tuning, spawn, 90.0);
        let mut crossings: Vec<f32> = Vec::new();
        let mut prev_x = spawn.x;
        for step in 1..=900u64 {
            v.apply_input(DriverInput {
                steer: 0.0,
                throttle: 1.0,
                brake: 0.0,
            });
            v.update_fixed(&mut w);
            w.step_fixed();
            let x = v.get_state(&w).position.x;
            for p in planes {
                if (prev_x - p) * (x - p) <= 0.0 && prev_x != x && !crossings.contains(&p) {
                    crossings.push(p);
                }
            }
            prev_x = x;
            if snapshot_at == Some(step) {
                let env = w.take_snapshot(vec![v.snapshot_meta(&w, "car")]).unwrap();
                let mut restored = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
                let vehicles = restored.restore_and_rebind_vehicles(&env).unwrap();
                v = vehicles.into_iter().next().unwrap().1;
                w = restored;
            }
        }
        let s = v.body_state(&w);
        let bits = [
            s.position.x.to_bits(),
            s.position.y.to_bits(),
            s.position.z.to_bits(),
            s.quaternion.x.to_bits(),
            s.quaternion.y.to_bits(),
            s.quaternion.z.to_bits(),
            s.quaternion.w.to_bits(),
            s.linvel.x.to_bits(),
            s.linvel.y.to_bits(),
            s.linvel.z.to_bits(),
            s.angvel.x.to_bits(),
            s.angvel.y.to_bits(),
            s.angvel.z.to_bits(),
        ];
        (
            crossings,
            bits,
            v.get_state(&w).grounded_wheels,
            v.get_state(&w).position.x,
        )
    };

    let (cross_a, bits_a, grounded_a, z_a) = run(None);
    let (cross_b, bits_b, grounded_b, z_b) = run(Some(450));
    assert_eq!(
        cross_a,
        vec![0.0, 50.0],
        "checkpoint planes crossed in order"
    );
    assert_eq!(
        cross_a, cross_b,
        "crossing order continues identically after restore"
    );
    assert_eq!(
        bits_a, bits_b,
        "harbor slice: restored run bitwise identical"
    );
    assert_eq!(grounded_a, grounded_b);
    assert!(
        z_a > 50.0 && z_b > 50.0,
        "vehicle travelled the straight: x={z_a}"
    );
    assert!(grounded_a >= 3, "grounded wheels {grounded_a}");

    write_evidence(
        "slice-b-harbor-loop.json",
        &obj(vec![
            ("slice", Value::String("b-harbor-loop".to_string())),
            (
                "scene",
                Value::String("samples/g5-racing/play/scenes/scene1.json".to_string()),
            ),
            ("vehicle", Value::String("harbor-balanced".to_string())),
            ("laneZ", num(-45.0)),
            ("spawnX", num(-50.0)),
            (
                "checkpointPlanesX",
                Value::Array(vec![num(0.0), num(50.0)]),
            ),
            (
                "fixtureFix",
                Value::String(
                    "first version drove +Z at x=6 and hit the south-curve outer wall (harbor-wall-out-9/10) at z=-39.3; corrected to the south straight (+X at z=-45)"
                        .to_string(),
                ),
            ),
            (
                "crossingOrder",
                Value::Array(cross_a.iter().map(|p| num(*p as f64)).collect()),
            ),
            ("stepsTotal", num(900.0)),
            ("snapshotAtStep", num(450.0)),
            ("continuityBitwise", Value::Bool(true)),
            ("finalX", num(z_a as f64)),
            ("groundedWheels", num(grounded_a as f64)),
        ]),
    );
}

// ---------------------------------------------------------------------
// (c) VN 切片
// ---------------------------------------------------------------------

#[test]
fn slice_c_vn_no_physics_checkpoint_roundtrip() {
    // 真实 VN SceneData：A2 阶段 TS checkpoint 流程产出的 VN 场景
    // 快照（settings.vn.story/flags/choice/ending/affection）。
    let scene = load_scene("docs/evidence/g15a-a2/cp/ts-vn/snapshots/snap-7-98e41510.json");
    assert!(
        scene
            .get("settings")
            .and_then(|s| s.get("vn.story"))
            .is_some(),
        "VN scene carries vn.story"
    );

    // 物理构建：VN 场景无 Collider → 零刚体；步进与封套往返无害。
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.build_from_scene(&scene);
    assert_eq!(w.body_count(), 0, "VN scene builds zero physics bodies");
    for _ in 0..60 {
        w.step_fixed();
    }
    let env = w.take_snapshot(vec![]).unwrap();
    let mut restored = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    restored.restore_snapshot(&env).unwrap();
    assert_eq!(restored.body_count(), 0);
    assert_eq!(restored.step_count(), 60);

    // A2 checkpoint 往返：create → checkpoint(rev 1) → load，哈希一致。
    let dir = std::env::temp_dir().join(format!("aether-slice-c-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let mut store = SceneStore::new(&dir);
    store.create(&scene).expect("create store");
    store
        .checkpoint(&scene, 1, 0, None)
        .expect("checkpoint rev1");
    let outcome = store.load().expect("load").expect("store has state");
    assert_eq!(outcome.revision, 1);
    let before = sha256_hex(canonical_stringify(&scene).as_bytes());
    let after = sha256_hex(canonical_stringify(&outcome.state).as_bytes());
    assert_eq!(before, after, "checkpoint roundtrip state hash identical");
    let _ = std::fs::remove_dir_all(&dir);

    write_evidence(
        "slice-c-vn.json",
        &obj(vec![
            ("slice", Value::String("c-vn".to_string())),
            (
                "scene",
                Value::String(
                    "docs/evidence/g15a-a2/cp/ts-vn/snapshots/snap-7-98e41510.json".to_string(),
                ),
            ),
            ("physicsBodies", num(0.0)),
            ("physicsStepsHarmless", num(60.0)),
            ("physicsEnvelopeRoundtrip", Value::Bool(true)),
            ("checkpointRevision", num(1.0)),
            ("checkpointRoundtripHashIdentical", Value::Bool(true)),
            ("stateHash", Value::String(before)),
            (
                "ecsMirrorNote",
                Value::String(
                    "EcsMirror provided by parallel ECS subtask; this slice builds physics from scene Value directly (interface point documented in aether-physics crate docs)"
                        .to_string(),
                ),
            ),
        ]),
    );
}
