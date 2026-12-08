//! SIGKILL 恢复测试的子进程：建世界、步进、把快照封套写到文件，
//! 打印 READY 后长睡，等待父进程 SIGKILL。用法：
//!   phys-snapshot-child <envelope-path>

use aether_core_types::parse_json;
use aether_physics::{PhysicsWorld, Vec3};

pub const STACK_SCENE_JSON: &str = r#"{
  "formatVersion": 2, "sceneId": "sigkill", "name": "sigkill", "settings": {},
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
}"#;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out = &args[1];
    let scene = parse_json(STACK_SCENE_JSON).expect("scene parses");
    let mut world = PhysicsWorld::new(Vec3::new(0.0, -9.81, 0.0));
    world.build_from_scene(&scene);
    world.add_ground_plane(0.0, 1.0, 500.0);
    for _ in 0..300 {
        world.step_fixed();
    }
    let env = world.take_snapshot(vec![]).expect("snapshot");
    env.write_file(std::path::Path::new(out))
        .expect("write envelope");
    println!("READY");
    loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
    }
}
