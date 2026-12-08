//! aether-physics 自动化测试：世界语义、车辆行为、快照封套
//! （连续性/损坏/版本/句柄/车辆不一致/SIGKILL/恢复中断保活）。

use aether_core_types::{parse_json, Value};
use aether_physics::{
    vehicle_spawn_y, BodyState, DriverInput, PhysicsWorld, RaycastVehicle, SnapshotEnvelope, Vec3,
    VehicleTuning, PHYS_RESTORE_VEHICLE_STATE_MISMATCH, PHYS_SNAPSHOT_CORRUPT,
    PHYS_SNAPSHOT_HANDLE_UNRESOLVED, PHYS_SNAPSHOT_VERSION_UNSUPPORTED,
};

fn tuning() -> VehicleTuning {
    VehicleTuning::from_value(
        &parse_json(
            r#"{"mass":1200,"engineForce":3000,"brakeForce":6500,"reverseForce":2000,
            "maxSteerAngleDeg":35,"suspensionStiffness":30,"suspensionDampingRelaxation":2.3,
            "suspensionDampingCompression":4.4,"suspensionRestLength":0.3,"wheelRadius":0.35,
            "wheelBase":2.7,"trackWidth":1.6,"frictionSlip":1.4,"centerOfMassY":-0.2}"#,
        )
        .unwrap(),
    )
    .unwrap()
}

fn stack_scene() -> Value {
    parse_json(
        r#"{
  "formatVersion": 2, "sceneId": "stack", "name": "stack", "settings": {},
  "entities": {
    "box0": {"id":"box0","name":"box0","parentId":null,"tags":[],"components":{
      "Transform":{"position":{"x":0.05,"y":1.6,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
      "Collider":{"shape":"box","size":{"x":1,"y":1,"z":1},"isTrigger":false},
      "Rigidbody":{"mass":1,"kinematic":false}}},
    "box1": {"id":"box1","name":"box1","parentId":null,"tags":[],"components":{
      "Transform":{"position":{"x":-0.05,"y":2.6,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
      "Collider":{"shape":"box","size":{"x":1,"y":1,"z":1},"isTrigger":false},
      "Rigidbody":{"mass":1,"kinematic":false}}},
    "box2": {"id":"box2","name":"box2","parentId":null,"tags":[],"components":{
      "Transform":{"position":{"x":0.05,"y":3.6,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
      "Collider":{"shape":"box","size":{"x":1,"y":1,"z":1},"isTrigger":false},
      "Rigidbody":{"mass":1,"kinematic":false}}}
  },
  "terrain": {"heights": {}}
}"#,
    )
    .unwrap()
}

fn stack_world() -> PhysicsWorld {
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.build_from_scene(&stack_scene());
    w.add_ground_plane(0.0, 1.0, 500.0);
    w
}

fn bits(s: &BodyState) -> [u32; 13] {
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

#[test]
fn stack_falls_and_rests_in_order() {
    let mut w = stack_world();
    for _ in 0..600 {
        w.step_fixed();
    }
    let y0 = w.get_body_state("box0").unwrap().position.y;
    let y1 = w.get_body_state("box1").unwrap().position.y;
    let y2 = w.get_body_state("box2").unwrap().position.y;
    assert!(y0 < y1 && y1 < y2, "ordering y0={y0} y1={y1} y2={y2}");
    assert!((y0 - 0.5).abs() < 0.05, "box0 rests on ground y={y0}");
    let pairs = w.active_contact_pairs();
    assert!(
        pairs.contains(&("box0".to_string(), "ground".to_string())),
        "box0-ground contact expected, got {pairs:?}"
    );
    assert!(w.body_count() == 3);
}

#[test]
fn step_accumulator_caps_frame_dt() {
    let mut w = stack_world();
    assert_eq!(w.step(1.0 / 30.0), 2);
    assert_eq!(w.step(1.0), 15, "0.25s cap / (1/60) = 15 steps");
    assert_eq!(w.step_count(), 17);
}

#[test]
fn snapshot_restore_continuity_bitwise() {
    // 不间断跑
    let mut a = stack_world();
    let mut a_states = Vec::new();
    let mut a_events = Vec::new();
    for step in 1..=600 {
        a.step_fixed();
        for e in a.take_collisions() {
            a_events.push((step, e.a, e.b, e.started));
        }
        if step % 60 == 0 {
            a_states.push((
                step,
                bits(&a.get_body_state("box0").unwrap()),
                bits(&a.get_body_state("box2").unwrap()),
            ));
        }
    }
    // 中途快照 → 新世界恢复续跑
    let mut b = stack_world();
    for _ in 0..300 {
        b.step_fixed();
    }
    let env = b.take_snapshot(vec![]).unwrap();
    let mut c = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    c.restore_snapshot(&env).unwrap();
    assert_eq!(c.step_count(), 300);
    let mut c_states = Vec::new();
    let mut c_events = Vec::new();
    for step in 301..=600 {
        c.step_fixed();
        for e in c.take_collisions() {
            c_events.push((step, e.a, e.b, e.started));
        }
        if step % 60 == 0 {
            c_states.push((
                step,
                bits(&c.get_body_state("box0").unwrap()),
                bits(&c.get_body_state("box2").unwrap()),
            ));
        }
    }
    let a_tail: Vec<_> = a_states.into_iter().filter(|(s, _, _)| *s > 300).collect();
    assert_eq!(a_tail, c_states, "restored run must be bitwise identical");
    let a_events_tail: Vec<_> = a_events
        .into_iter()
        .filter(|(s, _, _, _)| *s > 300)
        .collect();
    assert_eq!(
        a_events_tail, c_events,
        "event sequence must continue identically"
    );
}

#[test]
fn snapshot_vehicle_continuity_bitwise() {
    let t = tuning();
    let drive = |w: &mut PhysicsWorld, v: &mut RaycastVehicle, steps: u32, throttle: f32| {
        for _ in 0..steps {
            v.apply_input(DriverInput {
                steer: 0.2,
                throttle,
                brake: 0.0,
            });
            v.update_fixed(w);
            w.step_fixed();
        }
    };
    // 不间断
    let mut a = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    a.add_ground_plane(0.0, 1.0, 500.0);
    let mut va = RaycastVehicle::new(
        &mut a,
        t,
        Vec3::new(0.0, vehicle_spawn_y(&t, 0.0), 0.0),
        0.0,
    );
    drive(&mut a, &mut va, 600, 1.0);
    let a_final = bits(&va.body_state(&a));
    let a_grounded = va.get_state(&a).grounded_wheels;

    // 快照恢复续跑
    let mut b = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    b.add_ground_plane(0.0, 1.0, 500.0);
    let mut vb = RaycastVehicle::new(
        &mut b,
        t,
        Vec3::new(0.0, vehicle_spawn_y(&t, 0.0), 0.0),
        0.0,
    );
    drive(&mut b, &mut vb, 300, 1.0);
    let env = b.take_snapshot(vec![vb.snapshot_meta(&b, "car")]).unwrap();
    let mut c = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    let vehicles = c.restore_and_rebind_vehicles(&env).unwrap();
    assert_eq!(vehicles.len(), 1);
    let mut vc = vehicles.into_iter().next().unwrap().1;
    drive(&mut c, &mut vc, 300, 1.0);
    assert_eq!(bits(&vc.body_state(&c)), a_final);
    assert_eq!(vc.get_state(&c).grounded_wheels, a_grounded);
    assert!(
        a_grounded >= 3,
        "vehicle should be grounded, got {a_grounded}"
    );
}

#[test]
fn snapshot_corrupt_bytes_fail_closed() {
    let mut w = stack_world();
    for _ in 0..120 {
        w.step_fixed();
    }
    let env = w.take_snapshot(vec![]).unwrap();
    let bytes = env.to_bytes().unwrap();

    // 截断
    let truncated = &bytes[..bytes.len() / 2];
    let err = SnapshotEnvelope::from_bytes(truncated).unwrap_err();
    assert_eq!(err.code, PHYS_SNAPSHOT_CORRUPT, "{err}");

    // 魔数损坏
    let mut bad_magic = bytes.clone();
    bad_magic[0] ^= 0xff;
    let err = SnapshotEnvelope::from_bytes(&bad_magic).unwrap_err();
    assert_eq!(err.code, PHYS_SNAPSHOT_CORRUPT, "{err}");

    // payload 翻字节 → checksum 不符
    let mut env2 = env.clone();
    env2.payload[10] ^= 0xff;
    let mut target = stack_world();
    let before = bits(&target.get_body_state("box0").unwrap());
    let err = target.restore_snapshot(&env2).unwrap_err();
    assert_eq!(err.code, PHYS_SNAPSHOT_CORRUPT, "{err}");
    // 活世界未受污染
    assert_eq!(bits(&target.get_body_state("box0").unwrap()), before);
    target.step_fixed();
}

#[test]
fn snapshot_version_unsupported_fail_closed() {
    let mut w = stack_world();
    for _ in 0..60 {
        w.step_fixed();
    }
    let env = w.take_snapshot(vec![]).unwrap();

    let mut v = env.clone();
    v.envelope_version = 99;
    let mut target = stack_world();
    assert_eq!(
        target.restore_snapshot(&v).unwrap_err().code,
        PHYS_SNAPSHOT_VERSION_UNSUPPORTED
    );

    let mut v = env.clone();
    v.rapier_version = "0.0.0".to_string();
    v.reseal();
    assert_eq!(
        target.restore_snapshot(&v).unwrap_err().code,
        PHYS_SNAPSHOT_VERSION_UNSUPPORTED
    );

    let mut v = env.clone();
    v.build_fingerprint = "deadbeef".to_string();
    v.reseal();
    assert_eq!(
        target.restore_snapshot(&v).unwrap_err().code,
        PHYS_SNAPSHOT_VERSION_UNSUPPORTED
    );

    let mut v = env.clone();
    v.fixed_dt = 1.0 / 30.0;
    v.reseal();
    assert_eq!(
        target.restore_snapshot(&v).unwrap_err().code,
        PHYS_SNAPSHOT_VERSION_UNSUPPORTED
    );
}

#[test]
fn snapshot_handle_unresolved_and_live_world_intact() {
    let mut w = stack_world();
    for _ in 0..300 {
        w.step_fixed();
    }
    let mut env = w.take_snapshot(vec![]).unwrap();
    // 嫁接：把 box1 的 body 句柄换成不存在的句柄并重封 checksum
    env.entity_bodies[1].body = 9999u64; // index 9999, generation 0
    env.reseal();

    let mut target = stack_world();
    for _ in 0..50 {
        target.step_fixed();
    }
    let before = bits(&target.get_body_state("box1").unwrap());
    let err = target.restore_snapshot(&env).unwrap_err();
    assert_eq!(err.code, PHYS_SNAPSHOT_HANDLE_UNRESOLVED, "{err}");
    // 恢复中途失败：活世界完好且可继续步进
    assert_eq!(bits(&target.get_body_state("box1").unwrap()), before);
    assert_eq!(target.step_count(), 50);
    target.step_fixed();
    assert_eq!(target.step_count(), 51);
}

#[test]
fn snapshot_vehicle_state_mismatch_fail_closed() {
    let t = tuning();
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.add_ground_plane(0.0, 1.0, 500.0);
    let mut v = RaycastVehicle::new(
        &mut w,
        t,
        Vec3::new(0.0, vehicle_spawn_y(&t, 0.0), 0.0),
        0.0,
    );
    for _ in 0..120 {
        v.apply_input(DriverInput {
            steer: 0.0,
            throttle: 1.0,
            brake: 0.0,
        });
        v.update_fixed(&mut w);
        w.step_fixed();
    }
    let mut env = w.take_snapshot(vec![v.snapshot_meta(&w, "car")]).unwrap();
    // 篡改期望状态并重封 checksum（模拟快照被改）
    env.app_layer.vehicles[0].expected_state.position[2] += 1.0;
    env.reseal();
    let mut target = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    let err = target.restore_snapshot(&env).unwrap_err();
    assert_eq!(err.code, PHYS_RESTORE_VEHICLE_STATE_MISMATCH, "{err}");
    assert_eq!(target.body_count(), 0, "live world untouched");
}

#[test]
fn snapshot_handle_residue_removed_entity_stays_removed() {
    let mut w = stack_world();
    for _ in 0..120 {
        w.step_fixed();
    }
    let removed_handle = w.rapier_world().bodies.iter().count();
    w.remove_entity("box2");
    assert_eq!(w.body_count(), 2);
    let env = w.take_snapshot(vec![]).unwrap();
    let mut c = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    c.restore_snapshot(&env).unwrap();
    assert_eq!(c.body_count(), 2);
    assert!(c.get_body_state("box2").is_none());
    assert_eq!(c.rapier_world().bodies.iter().count(), removed_handle - 1);
    // 恢复后句柄映射完整：剩余实体状态逐字一致
    for _ in 0..60 {
        w.step_fixed();
        c.step_fixed();
    }
    assert_eq!(
        bits(&w.get_body_state("box0").unwrap()),
        bits(&c.get_body_state("box0").unwrap())
    );
}

#[test]
fn sigkill_recovery_from_envelope_file() {
    let dir = std::env::temp_dir().join(format!("aether-phys-sigkill-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("envelope.bin");
    let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_phys-snapshot-child"))
        .arg(&path)
        .spawn()
        .expect("spawn child");
    // 等待封套文件出现（带超时）
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while !path.exists() {
        assert!(
            std::time::Instant::now() < deadline,
            "child did not write envelope in time"
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    std::thread::sleep(std::time::Duration::from_millis(200));
    child.kill().expect("SIGKILL child");
    let _ = child.wait();

    let env = SnapshotEnvelope::read_file(&path).expect("envelope readable after SIGKILL");
    assert_eq!(env.app_layer.step_count, 300);
    let mut recovered = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    recovered.restore_snapshot(&env).unwrap();
    for _ in 0..120 {
        recovered.step_fixed();
    }
    // 进程内不间断参照（同构造、同 420 步）
    let mut reference = stack_world();
    for _ in 0..420 {
        reference.step_fixed();
    }
    assert_eq!(
        bits(&recovered.get_body_state("box0").unwrap()),
        bits(&reference.get_body_state("box0").unwrap())
    );
    assert_eq!(
        bits(&recovered.get_body_state("box2").unwrap()),
        bits(&reference.get_body_state("box2").unwrap())
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn heightfield_raycast_and_rest() {
    // 5x5 网格，cell=2，origin=(-4,-4)，高度 = 2 + 0.25*x（缓坡；
    // 陡坡会让箱子滑下地形边缘，不适合「静止」断言）
    let mut tiles = String::new();
    // tileSize 32 → 单 tile "0,0"，行主序 25 个：h = 2 + 0.25x
    let mut vals = Vec::new();
    for _z in 0..5 {
        for x in 0..5 {
            vals.push((2.0 + 0.25 * x as f64).to_string());
        }
    }
    tiles.push_str(&vals.join(","));
    let scene_json = format!(
        r#"{{
  "formatVersion": 2, "sceneId": "hf", "name": "hf", "settings": {{}},
  "entities": {{
    "crate": {{"id":"crate","name":"crate","parentId":null,"tags":[],"components":{{
      "Transform":{{"position":{{"x":2,"y":6,"z":0}},"rotation":{{"x":0,"y":0,"z":0}},"scale":{{"x":1,"y":1,"z":1}}}},
      "Collider":{{"shape":"box","size":{{"x":1,"y":1,"z":1}},"isTrigger":false}},
      "Rigidbody":{{"mass":1,"kinematic":false}}}}}}
  }},
  "terrain": {{"heights": {{}}, "grid": {{"width":5,"depth":5,"cellSize":2,"originX":-4,"originZ":-4,"tileSize":32,"tiles":{{"0,0":[{tiles}]}}}}}}
}}"#
    );
    let scene = parse_json(&scene_json).unwrap();
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.build_from_scene(&scene);
    assert!(w.has_terrain());
    w.step_fixed(); // 查询 BVH 在首步后才建（TS 同：步前 raycast 返回 null）
                    // 世界 (2,*,0) 对应顶点 x=3 → 高度 2.75
    let hit = w
        .raycast(
            Vec3::new(2.0, 10.0, 0.0),
            Vec3::new(0.0, -1.0, 0.0),
            100.0,
            Some("crate"),
        )
        .expect("terrain hit");
    assert_eq!(hit.entity_id, "terrain");
    assert!((hit.point.y - 2.75).abs() < 0.05, "hit y={}", hit.point.y);
    for _ in 0..300 {
        w.step_fixed();
    }
    let s = w.get_body_state("crate").unwrap();
    assert!(
        s.position.y > 3.0 && s.position.y < 3.9,
        "crate rests on slope y={} x={}",
        s.position.y,
        s.position.x
    );
}

#[test]
fn raycast_exclude_and_ground_returns_none() {
    let mut w = stack_world();
    for _ in 0..300 {
        w.step_fixed();
    }
    let hit = w
        .raycast(
            Vec3::new(0.0, 10.0, 0.0),
            Vec3::new(0.0, -1.0, 0.0),
            100.0,
            None,
        )
        .expect("box hit");
    assert!(hit.entity_id.starts_with("box"), "hit {}", hit.entity_id);
    // 排除全部盒子后只剩地面平面：TS 规则返回 None（地面无实体映射）
    let hit2 = w.raycast(
        Vec3::new(20.0, 10.0, 0.0),
        Vec3::new(0.0, -1.0, 0.0),
        100.0,
        None,
    );
    assert!(
        hit2.is_none(),
        "ground plane hit must return None (TS parity)"
    );
}

#[test]
fn character_movement_flat_and_wall() {
    let scene = parse_json(
        r#"{
  "formatVersion": 2, "sceneId": "cc", "name": "cc", "settings": {},
  "entities": {
    "hero": {"id":"hero","name":"hero","parentId":null,"tags":[],"components":{
      "Transform":{"position":{"x":0,"y":0.76,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
      "Collider":{"shape":"capsule","size":{"x":0.6,"y":1.8,"z":0.6},"isTrigger":false},
      "Rigidbody":{"mass":1,"kinematic":true}}},
    "wall": {"id":"wall","name":"wall","parentId":null,"tags":[],"components":{
      "Transform":{"position":{"x":1.0,"y":1.5,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
      "Collider":{"shape":"box","size":{"x":0.5,"y":3,"z":3},"isTrigger":false}}}
  },
  "terrain": {"heights": {}}
}"#,
    )
    .unwrap();
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.build_from_scene(&scene);
    w.add_ground_plane(0.0, 1.0, 500.0);
    for _ in 0..30 {
        w.step_fixed();
    }
    // 平地向 -x 移动：应基本全量通过
    let m = w.compute_character_movement("hero", Vec3::new(-0.5, 0.0, 0.0));
    assert!(m.x < -0.4, "flat movement x={}", m.x);
    // 向 +x 撞墙（墙面在 x=0.75，胶囊半径 0.3）：移动量被截断
    let m2 = w.compute_character_movement("hero", Vec3::new(0.5, 0.0, 0.0));
    assert!(
        m2.x < 0.45 && m2.x > 0.2,
        "wall-blocked movement x={}",
        m2.x
    );
    // 不存在的实体返回 desired
    let m3 = w.compute_character_movement("nope", Vec3::new(1.0, 2.0, 3.0));
    assert_eq!(m3, Vec3::new(1.0, 2.0, 3.0));
}

#[test]
fn bridge_deck_supports_box() {
    let scene = parse_json(
        r#"{
  "formatVersion": 2, "sceneId": "bridge", "name": "bridge", "settings": {},
  "entities": {
    "bridge1": {"id":"bridge1","name":"bridge1","parentId":null,"tags":[],"components":{
      "Transform":{"position":{"x":0,"y":0,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
      "Bridge":{"from":{"x":0,"z":-5},"to":{"x":0,"z":5},"deckHeight":2,"width":3}}},
    "crate": {"id":"crate","name":"crate","parentId":null,"tags":[],"components":{
      "Transform":{"position":{"x":0,"y":4,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
      "Collider":{"shape":"box","size":{"x":1,"y":1,"z":1},"isTrigger":false},
      "Rigidbody":{"mass":1,"kinematic":false}}}
  },
  "terrain": {"heights": {}}
}"#,
    )
    .unwrap();
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.build_from_scene(&scene);
    w.step_fixed();
    let hit = w
        .raycast(
            Vec3::new(0.0, 10.0, 3.0),
            Vec3::new(0.0, -1.0, 0.0),
            100.0,
            None,
        )
        .expect("deck hit");
    assert_eq!(hit.entity_id, "bridge1");
    assert!(
        (hit.point.y - 2.0).abs() < 0.05,
        "deck top y={}",
        hit.point.y
    );
    for _ in 0..300 {
        w.step_fixed();
    }
    let s = w.get_body_state("crate").unwrap();
    assert!(
        (s.position.y - 2.5).abs() < 0.1,
        "crate rests on deck y={}",
        s.position.y
    );
}

#[test]
fn vehicle_reverse_deadzone_and_brake() {
    let t = tuning();
    // 静止倒车：死区补充冲量应使车辆后退
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.add_ground_plane(0.0, 1.0, 500.0);
    let mut v = RaycastVehicle::new(
        &mut w,
        t,
        Vec3::new(0.0, vehicle_spawn_y(&t, 0.0), 0.0),
        0.0,
    );
    for _ in 0..180 {
        v.apply_input(DriverInput {
            steer: 0.0,
            throttle: -1.0,
            brake: 0.0,
        });
        v.update_fixed(&mut w);
        w.step_fixed();
    }
    let s = v.get_state(&w);
    assert!(
        s.position.z < -1.0,
        "reverse from standstill z={}",
        s.position.z
    );
    assert!(v.forward_speed(&w) < 0.0);

    // 前进后刹车停住
    let mut w2 = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w2.add_ground_plane(0.0, 1.0, 500.0);
    let mut v2 = RaycastVehicle::new(
        &mut w2,
        t,
        Vec3::new(0.0, vehicle_spawn_y(&t, 0.0), 0.0),
        0.0,
    );
    for _ in 0..300 {
        v2.apply_input(DriverInput {
            steer: 0.0,
            throttle: 1.0,
            brake: 0.0,
        });
        v2.update_fixed(&mut w2);
        w2.step_fixed();
    }
    let speed_mid = v2.get_state(&w2).speed_kmh;
    assert!(speed_mid > 30.0, "accelerated speed {speed_mid} km/h");
    for _ in 0..300 {
        v2.apply_input(DriverInput {
            steer: 0.0,
            throttle: 0.0,
            brake: 1.0,
        });
        v2.update_fixed(&mut w2);
        w2.step_fixed();
    }
    let speed_end = v2.get_state(&w2).speed_kmh;
    assert!(speed_end < 2.0, "braked to stop, speed {speed_end} km/h");
    assert!(v2.get_state(&w2).position.z > 20.0, "travelled forward");
}

#[test]
fn vehicle_input_clamps_counted() {
    let t = tuning();
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.add_ground_plane(0.0, 1.0, 500.0);
    let mut v = RaycastVehicle::new(
        &mut w,
        t,
        Vec3::new(0.0, vehicle_spawn_y(&t, 0.0), 0.0),
        0.0,
    );
    v.apply_input(DriverInput {
        steer: 5.0,
        throttle: f32::NAN,
        brake: -1.0,
    });
    assert_eq!(v.input_clamp_count(), 3);
    let input = v.current_input();
    assert_eq!(input.steer, 1.0);
    assert_eq!(input.throttle, 0.0);
    assert_eq!(input.brake, 0.0);
}

#[test]
fn vehicle_steer_right_turns_right() {
    // steer=+1 为右转：面向 +Z 时右转朝 -X（追尾相机约定），
    // heading 应变为负（朝 -X 方向 phi<0）。
    let t = tuning();
    let mut w = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    w.add_ground_plane(0.0, 1.0, 500.0);
    let mut v = RaycastVehicle::new(
        &mut w,
        t,
        Vec3::new(0.0, vehicle_spawn_y(&t, 0.0), 0.0),
        0.0,
    );
    for _ in 0..150 {
        v.apply_input(DriverInput {
            steer: 1.0,
            throttle: 1.0,
            brake: 0.0,
        });
        v.update_fixed(&mut w);
        w.step_fixed();
    }
    let heading = v.heading_deg(&w);
    assert!(
        heading < -20.0 && heading > -170.0,
        "right turn heading={heading} (full-lock circle wraps past -180 with longer runs; TS probe at 360 steps reads +105.6)"
    );
    assert!(v.get_state(&w).position.x < -1.0, "moved toward -X");
}
