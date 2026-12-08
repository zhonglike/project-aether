//! G15-A A3 分叉尖峰 Rust 运行器：与 TS 运行器（native/tools/spike/
//! run-ts.mts）同规格、同 trace 形。用法：
//!   spike-runner <scenarios.json> <scenarioId> <runIndex> <out.json>

use std::process::ExitCode;

use aether_core_types::{canonical_stringify, parse_json, Map, Number, Value};
use aether_physics::{
    vehicle_spawn_y, DriverInput, PhysicsWorld, RaycastVehicle, Vec3, VehicleTuning,
};

fn num(x: f64) -> Value {
    Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn f32v(x: f32) -> Value {
    num(x as f64)
}

fn arr3(v: Vec3) -> Value {
    Value::Array(vec![f32v(v.x), f32v(v.y), f32v(v.z)])
}

fn obj(pairs: Vec<(&str, Value)>) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert(k.to_string(), v);
    }
    Value::Object(m)
}

fn get_f64(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(|x| x.as_f64()).unwrap_or(0.0)
}

fn get_arr3(v: &Value, key: &str) -> [f64; 3] {
    let a = v.get(key).and_then(|x| x.as_array());
    match a {
        Some(a) if a.len() == 3 => [
            a[0].as_f64().unwrap_or(0.0),
            a[1].as_f64().unwrap_or(0.0),
            a[2].as_f64().unwrap_or(0.0),
        ],
        _ => [0.0, 0.0, 0.0],
    }
}

fn box_entity(id: &str, pos: [f64; 3], size: [f64; 3], dynamic: bool) -> Value {
    let mut comps = Map::new();
    comps.insert(
        "Transform".to_string(),
        obj(vec![
            (
                "position",
                obj(vec![
                    ("x", num(pos[0])),
                    ("y", num(pos[1])),
                    ("z", num(pos[2])),
                ]),
            ),
            (
                "rotation",
                obj(vec![("x", num(0.0)), ("y", num(0.0)), ("z", num(0.0))]),
            ),
            (
                "scale",
                obj(vec![("x", num(1.0)), ("y", num(1.0)), ("z", num(1.0))]),
            ),
        ]),
    );
    comps.insert(
        "Collider".to_string(),
        obj(vec![
            ("shape", Value::String("box".to_string())),
            (
                "size",
                obj(vec![
                    ("x", num(size[0])),
                    ("y", num(size[1])),
                    ("z", num(size[2])),
                ]),
            ),
            ("isTrigger", Value::Bool(false)),
        ]),
    );
    if dynamic {
        comps.insert(
            "Rigidbody".to_string(),
            obj(vec![("mass", num(1.0)), ("kinematic", Value::Bool(false))]),
        );
    }
    obj(vec![
        ("id", Value::String(id.to_string())),
        ("name", Value::String(id.to_string())),
        ("parentId", Value::Null),
        ("tags", Value::Array(vec![])),
        ("components", Value::Object(comps)),
    ])
}

fn sphere_entity(id: &str, pos: [f64; 3], radius: f64) -> Value {
    let d = radius * 2.0;
    let mut comps = Map::new();
    comps.insert(
        "Transform".to_string(),
        obj(vec![
            (
                "position",
                obj(vec![
                    ("x", num(pos[0])),
                    ("y", num(pos[1])),
                    ("z", num(pos[2])),
                ]),
            ),
            (
                "rotation",
                obj(vec![("x", num(0.0)), ("y", num(0.0)), ("z", num(0.0))]),
            ),
            (
                "scale",
                obj(vec![("x", num(1.0)), ("y", num(1.0)), ("z", num(1.0))]),
            ),
        ]),
    );
    comps.insert(
        "Collider".to_string(),
        obj(vec![
            ("shape", Value::String("sphere".to_string())),
            (
                "size",
                obj(vec![("x", num(d)), ("y", num(d)), ("z", num(d))]),
            ),
            ("isTrigger", Value::Bool(false)),
        ]),
    );
    comps.insert(
        "Rigidbody".to_string(),
        obj(vec![("mass", num(1.0)), ("kinematic", Value::Bool(false))]),
    );
    obj(vec![
        ("id", Value::String(id.to_string())),
        ("name", Value::String(id.to_string())),
        ("parentId", Value::Null),
        ("tags", Value::Array(vec![])),
        ("components", Value::Object(comps)),
    ])
}

fn make_scene(entities: Map<String, Value>) -> Value {
    obj(vec![
        ("formatVersion", num(2.0)),
        ("sceneId", Value::String("spike".to_string())),
        ("name", Value::String("spike".to_string())),
        ("settings", Value::Object(Map::new())),
        ("entities", Value::Object(entities)),
        ("terrain", obj(vec![("heights", Value::Object(Map::new()))])),
    ])
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 5 {
        eprintln!("usage: spike-runner <scenarios.json> <scenarioId> <runIndex> <out.json>");
        return ExitCode::from(2);
    }
    let spec_text = std::fs::read_to_string(&args[1]).expect("read scenarios.json");
    let spec = parse_json(&spec_text).expect("parse scenarios.json");
    let scenario_id = args[2].clone();
    let run_index: i64 = args[3].parse().expect("runIndex");
    let out_path = args[4].clone();
    let scenario = spec
        .get("scenarios")
        .and_then(|s| s.get(&scenario_id))
        .expect("scenario exists")
        .clone();
    let tuning = VehicleTuning::from_value(spec.get("tuningHarborBalanced").expect("tuning"))
        .expect("tuning fields");
    let gravity = get_arr3(&spec, "gravity");
    let ground = spec.get("ground").cloned().unwrap_or(Value::Null);
    let ground_y = get_f64(&ground, "y") as f32;
    let ground_friction = get_f64(&ground, "friction") as f32;
    let ground_half = get_f64(&ground, "halfExtent") as f32;

    let mut world = PhysicsWorld::new(Vec3::new(
        gravity[0] as f32,
        gravity[1] as f32,
        gravity[2] as f32,
    ));
    let kind = scenario
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut body_ids: Vec<String> = Vec::new();
    let mut vehicle: Option<RaycastVehicle> = None;

    match kind.as_str() {
        "stack" => {
            let mut entities = Map::new();
            for b in scenario.get("boxes").and_then(|v| v.as_array()).unwrap() {
                let id = b.get("id").and_then(|v| v.as_str()).unwrap().to_string();
                entities.insert(
                    id.clone(),
                    box_entity(&id, get_arr3(b, "position"), [1.0, 1.0, 1.0], true),
                );
                body_ids.push(id);
            }
            world.build_from_scene(&make_scene(entities));
            world.add_ground_plane(ground_y, ground_friction, ground_half);
        }
        "spheres" => {
            let mut entities = Map::new();
            let platform = scenario.get("platform").unwrap();
            let pid = platform
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap()
                .to_string();
            entities.insert(
                pid.clone(),
                box_entity(
                    &pid,
                    get_arr3(platform, "position"),
                    get_arr3(platform, "size"),
                    false,
                ),
            );
            body_ids.push(pid);
            for s in scenario.get("spheres").and_then(|v| v.as_array()).unwrap() {
                let id = s.get("id").and_then(|v| v.as_str()).unwrap().to_string();
                entities.insert(
                    id.clone(),
                    sphere_entity(&id, get_arr3(s, "position"), get_f64(s, "radius")),
                );
                body_ids.push(id);
            }
            world.build_from_scene(&make_scene(entities));
            world.add_ground_plane(ground_y, ground_friction, ground_half);
        }
        "vehicle" => {
            world.add_ground_plane(ground_y, ground_friction, ground_half);
            let spawn = get_arr3(&scenario, "spawn");
            let spawn_y = vehicle_spawn_y(&tuning, ground_y);
            vehicle = Some(RaycastVehicle::new(
                &mut world,
                tuning,
                Vec3::new(spawn[0] as f32, spawn_y, spawn[2] as f32),
                get_f64(&scenario, "yawDeg") as f32,
            ));
        }
        other => {
            eprintln!("unknown scenario kind {other}");
            return ExitCode::from(2);
        }
    }

    let steps = get_f64(&scenario, "steps") as u64;
    let sample_every = get_f64(&scenario, "sampleEvery") as u64;

    let take_sample =
        |world: &PhysicsWorld, vehicle: &Option<RaycastVehicle>, step: u64| -> Value {
            let mut bodies = Map::new();
            for id in &body_ids {
                if let Some(s) = world.get_body_state(id) {
                    bodies.insert(
                        id.clone(),
                        obj(vec![
                            ("pos", arr3(s.position)),
                            ("vel", arr3(s.linvel)),
                            (
                                "quat",
                                Value::Array(vec![
                                    f32v(s.quaternion.x),
                                    f32v(s.quaternion.y),
                                    f32v(s.quaternion.z),
                                    f32v(s.quaternion.w),
                                ]),
                            ),
                            ("angvel", arr3(s.angvel)),
                        ]),
                    );
                }
            }
            let contacts: Vec<Value> = world
                .active_contact_pairs()
                .into_iter()
                .map(|(a, b)| Value::Array(vec![Value::String(a), Value::String(b)]))
                .collect();
            let mut sample = vec![
                ("step", num(step as f64)),
                ("bodies", Value::Object(bodies)),
                ("contacts", Value::Array(contacts)),
                ("manifolds", num(world.contact_manifold_count() as f64)),
                ("sleeping", num(world.sleeping_body_count() as f64)),
            ];
            if let Some(v) = vehicle {
                let s = v.get_state(world);
                sample.push((
                    "vehicle",
                    obj(vec![
                        ("pos", arr3(s.position)),
                        (
                            "quat",
                            Value::Array(vec![
                                f32v(s.quaternion.x),
                                f32v(s.quaternion.y),
                                f32v(s.quaternion.z),
                                f32v(s.quaternion.w),
                            ]),
                        ),
                        ("vel", arr3(s.linvel)),
                        ("angvel", arr3(s.angvel)),
                        ("speedKmh", f32v(s.speed_kmh)),
                        ("groundedWheels", num(s.grounded_wheels as f64)),
                        ("headingDeg", f32v(v.heading_deg(world))),
                        ("forwardSpeed", f32v(v.forward_speed(world))),
                    ]),
                ));
            }
            obj(sample)
        };

    let mut samples: Vec<Value> = Vec::new();
    let mut events: Vec<Value> = Vec::new();
    let mut raw_events: Vec<Value> = Vec::new();
    samples.push(take_sample(&world, &vehicle, 0));

    for step in 1..=steps {
        if let Some(v) = vehicle.as_mut() {
            let mut input = DriverInput::default();
            if step <= get_f64(&scenario, "throttleUntilStep") as u64 {
                input.throttle = get_f64(&scenario, "throttle") as f32;
            }
            if step > get_f64(&scenario, "brakeFromStep") as u64 {
                input.brake = get_f64(&scenario, "brake") as f32;
            }
            if let Some(w) = scenario.get("steerWindow").and_then(|x| x.as_array()) {
                let (lo, hi) = (
                    w[0].as_f64().unwrap_or(0.0) as u64,
                    w[1].as_f64().unwrap_or(0.0) as u64,
                );
                if step >= lo && step <= hi {
                    input.steer = get_f64(&scenario, "steer") as f32;
                }
            }
            v.apply_input(input);
            v.update_fixed(&mut world);
        }
        world.step_fixed();
        for e in world.take_collisions() {
            events.push(obj(vec![
                ("step", num(step as f64)),
                ("a", Value::String(e.a)),
                ("b", Value::String(e.b)),
                ("started", Value::Bool(e.started)),
            ]));
        }
        for e in world.take_raw_events() {
            raw_events.push(obj(vec![
                ("step", num(e.step as f64)),
                ("a", Value::String(e.a)),
                ("b", Value::String(e.b)),
                ("started", Value::Bool(e.started)),
            ]));
        }
        if step % sample_every == 0 || step == steps {
            samples.push(take_sample(&world, &vehicle, step));
        }
    }

    let final_sample = samples.last().cloned().unwrap_or(Value::Null);
    let mut ordering: Vec<(String, f64)> = body_ids
        .iter()
        .filter_map(|id| {
            let y = final_sample
                .get("bodies")?
                .get(id)?
                .get("pos")?
                .as_array()?[1]
                .as_f64()?;
            Some((id.clone(), y))
        })
        .collect();
    ordering.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));

    let trace = obj(vec![
        ("scenario", Value::String(scenario_id.clone())),
        ("side", Value::String("rust".to_string())),
        ("run", num(run_index as f64)),
        (
            "rapierVersion",
            Value::String(rapier3d::VERSION.to_string()),
        ),
        (
            "solverIterations",
            num(world.num_solver_iterations() as f64),
        ),
        ("samples", Value::Array(samples.clone())),
        ("events", Value::Array(events.clone())),
        ("rawEvents", Value::Array(raw_events.clone())),
        (
            "final",
            obj(vec![
                (
                    "contacts",
                    final_sample.get("contacts").cloned().unwrap_or(Value::Null),
                ),
                (
                    "ordering",
                    Value::Array(
                        ordering
                            .into_iter()
                            .map(|(id, _)| Value::String(id))
                            .collect(),
                    ),
                ),
            ]),
        ),
    ]);
    std::fs::write(&out_path, canonical_stringify(&trace)).expect("write trace");
    println!(
        "rust {scenario_id} run {run_index}: {} samples, {} events, {} raw events",
        samples.len(),
        events.len(),
        raw_events.len()
    );
    ExitCode::SUCCESS
}
