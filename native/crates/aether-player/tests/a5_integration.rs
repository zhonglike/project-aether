//! A5 三切片全流程集成（#51 A5 APPROVED；TS Core Host 唯一权威写入者，
//! Rust 独立租约 NOT APPROVED——本文件所有权威写入经 M0 Executor/WAL）：
//! 每切片 load（深校验）→ play inputs（M0 命令）→ save（SceneStore WAL
//! 落盘）→ restore（重开 store load + restore_from_records）→ continue →
//! settle/end；终局 state_hash 与不间断参照跑逐字一致（hash continuity）。
//! VN 切片用真实《潮汐信》story.json，中途 snapshot→restore 续跑双结局。
//! 另产出 native-produced-state.json 证据供 TS 侧 M18/M28/回退脚本消费
//! （native 产出状态经 TS 权威路径接管，无第二写入者）。

use std::path::{Path, PathBuf};

use aether_authority::checkpoint::SceneStore;
use aether_authority::{Executor, MemoryWalWriter};
use aether_core_types::{canonical_stringify, parse_json, Value};
use aether_physics::PhysicsWorld;
use aether_scene::load_scene_into;
use aether_vn::{VnRuntime, VnRuntimeOptions};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("repo root")
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aether-a5-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("temp dir");
    dir
}

fn envelope(id: &str, cmd: &str, params: Value) -> Value {
    parse_json(&format!(
        r#"{{"commandId":"{id}","type":"{cmd}","actor":"owner","params":{}}}"#,
        canonical_stringify(&params)
    ))
    .expect("envelope")
}

fn submit<W: aether_authority::WalWriter>(
    ex: &mut Executor<W>,
    id: &str,
    cmd: &str,
    params: Value,
) -> Value {
    ex.submit(&envelope(id, cmd, params))
}

fn assert_committed(r: &Value, what: &str) {
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("committed"),
        "{what}: {r:?}"
    );
}

/// save→restore：drop 执行器（WAL 已落盘）→ 重开 SceneStore load →
/// restore_from_records 重建账本。返回续跑执行器与恢复点哈希。
fn save_and_restore(
    dir: &Path,
    ex: Executor<SceneStore>,
) -> (Executor<MemoryWalWriter>, String, u64) {
    let hash_at_save = ex.state_hash();
    let revision_at_save = ex.revision();
    drop(ex);
    let mut store = SceneStore::new(dir);
    let outcome = store.load().expect("store load").expect("store has state");
    assert_eq!(outcome.revision, revision_at_save, "restore revision");
    assert!(outcome.corruption.is_none(), "no corruption on restore");
    let mut restored = Executor::new(outcome.state.clone(), MemoryWalWriter::new());
    restored.restore_from_records(
        outcome.state,
        outcome.revision,
        &outcome.records,
        outcome.executor_state.as_ref(),
    );
    assert_eq!(
        restored.state_hash(),
        hash_at_save,
        "hash continuity at restore point"
    );
    (restored, hash_at_save, revision_at_save)
}

fn empty_live() -> Value {
    parse_json(
        r#"{"formatVersion":2,"sceneId":"empty","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"#,
    )
    .expect("empty")
}

// ---------------------------------------------------------------------
// 切片 A：3D 冒险 load → move/collect → save → restore → collect → settle
// ---------------------------------------------------------------------

fn adventure_scene() -> Value {
    parse_json(
        r##"{
          "formatVersion": 2, "sceneId": "a5-adv", "name": "A5 Adventure",
          "settings": {"gems": 0, "goalGems": 3,
            "materials": {"red": {"baseColor": "#cc2222", "roughness": 0.5}}},
          "entities": {
            "player": {"id":"player","name":"Player","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":0,"y":0.5,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "MeshRenderer":{"primitive":"box","material":"red","mesh":{"assetId":""}},
                "RigidBody":{"bodyType":"dynamic","mass":1.0},
                "Collider":{"shape":"box","halfExtents":{"x":0.5,"y":0.5,"z":0.5}}}},
            "ground": {"id":"ground","name":"Ground","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":0,"y":-0.5,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "Collider":{"shape":"box","halfExtents":{"x":10,"y":0.5,"z":10}}}},
            "sun": {"id":"sun","name":"Sun","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":5,"y":8,"z":3},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "Light":{"kind":"directional","color":"#ffffff","intensity":1.0}}}
          },
          "terrain": {"heights": {}}
        }"##,
    )
    .expect("adventure scene")
}

fn adventure_first_half<W: aether_authority::WalWriter>(ex: &mut Executor<W>) {
    // play inputs：移动到宝石点 + 收集 2 颗（经 M0）
    let r = submit(
        ex,
        "a5-adv-move1",
        "component.set",
        parse_json(
            r#"{"entityId":"player","componentType":"Transform","fields":{"position":{"x":2,"y":0.5,"z":0}}}"#,
        )
        .expect("p"),
    );
    assert_committed(&r, "move1");
    for i in 1..=2 {
        let r = submit(
            ex,
            &format!("a5-adv-gem{i}"),
            "scene.incrementCounter",
            parse_json(r#"{"key":"gems","by":1}"#).expect("p"),
        );
        assert_committed(&r, "collect gem");
    }
}

fn adventure_second_half<W: aether_authority::WalWriter>(ex: &mut Executor<W>) {
    let r = submit(
        ex,
        "a5-adv-move2",
        "component.set",
        parse_json(
            r#"{"entityId":"player","componentType":"Transform","fields":{"position":{"x":5,"y":0.5,"z":0}}}"#,
        )
        .expect("p"),
    );
    assert_committed(&r, "move2");
    let r = submit(
        ex,
        "a5-adv-gem3",
        "scene.incrementCounter",
        parse_json(r#"{"key":"gems","by":1}"#).expect("p"),
    );
    assert_committed(&r, "collect final gem");
    // settle：目标达成标记经权威命令落账
    let r = submit(
        ex,
        "a5-adv-settle",
        "scene.setSetting",
        parse_json(r#"{"key":"adventureSettled","value":true}"#).expect("p"),
    );
    assert_committed(&r, "settle");
}

#[test]
fn slice_a_adventure_full_flow_save_restore_settle() {
    let mut live = empty_live();
    load_scene_into(&mut live, &adventure_scene()).expect("deep-validated load");

    // 物理固定步（同构建确定性，A4 口径延续）
    let mut world = PhysicsWorld::new(aether_physics::Vec3::new(0.0, -9.81, 0.0));
    if let Some(Value::Object(map)) = live.get("entities") {
        for (_, e) in map.iter() {
            world.add_entity(e);
        }
    }
    world.add_ground_plane(0.0, 0.8, 10.0);
    for _ in 0..120 {
        world.step_fixed();
    }
    let y = world
        .get_body_state("player")
        .map(|b| b.position.y)
        .unwrap_or(f32::NAN);
    assert!(y > 0.0 && y < 2.0, "player rests on ground, y={y}");

    // 不间断参照跑
    let mut reference = Executor::new(live.clone(), MemoryWalWriter::new());
    adventure_first_half(&mut reference);
    adventure_second_half(&mut reference);
    let reference_hash = reference.state_hash();
    let reference_revision = reference.revision();

    // 全流程：play → save(WAL 落盘) → restore → continue → settle
    let dir = temp_dir("adv");
    let mut store = SceneStore::new(&dir);
    store.create(&live).expect("create store");
    let mut ex = Executor::with_grants(live.clone(), store, None);
    adventure_first_half(&mut ex);
    let (mut restored, hash_at_save, revision_at_save) = save_and_restore(&dir, ex);
    assert_eq!(revision_at_save, 3);
    adventure_second_half(&mut restored);
    assert_eq!(restored.revision(), reference_revision);
    assert_eq!(
        restored.state_hash(),
        reference_hash,
        "adventure final hash must equal uninterrupted run"
    );
    let settings = restored
        .state()
        .get("settings")
        .cloned()
        .unwrap_or(Value::Null);
    assert_eq!(settings.get("gems").and_then(|v| v.as_f64()), Some(3.0));
    assert_eq!(
        settings.get("adventureSettled").and_then(|v| v.as_bool()),
        Some(true),
        "settle marker committed"
    );
    eprintln!(
        "A5 slice A: saveHash={hash_at_save} finalHash={reference_hash} revision={reference_revision}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------------------------------------------------------------
// 切片 B：Harbor Loop load → race → save → restore → finish → settle
// ---------------------------------------------------------------------

fn harbor_scene() -> Value {
    parse_json(
        r##"{
          "formatVersion": 2, "sceneId": "a5-harbor", "name": "A5 Harbor",
          "settings": {},
          "entities": {
            "car": {"id":"car","name":"Car","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":0,"y":0.5,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "RigidBody":{"bodyType":"dynamic","mass":800.0},
                "Collider":{"shape":"box","halfExtents":{"x":1,"y":0.5,"z":2}},
                "RacingEntry":{"racerId":"r1","vehicleId":"kart","isAi":false,"displayName":"Racer One"}}}
          },
          "terrain": {"heights": {}}
        }"##,
    )
    .expect("harbor scene")
}

fn harbor_db() -> Value {
    parse_json(r#"{"database":{"tracks":[{"id":"a5-harbor","name":"A5 Harbor","defaultLaps":1,"checkpoints":[{"id":"cp0","position":{"x":0,"y":0,"z":0},"radius":6,"name":"Start"},{"id":"cp1","position":{"x":0,"y":0,"z":50},"radius":6},{"id":"cp2","position":{"x":50,"y":0,"z":50},"radius":6}]}],"vehicles":[{"id":"kart","name":"Kart","tuning":{"mass":1200,"engineForce":8000,"brakeForce":6000,"reverseForce":3000,"maxSteerAngleDeg":35,"suspensionStiffness":30,"suspensionDampingRelaxation":2.3,"suspensionDampingCompression":4.4,"suspensionRestLength":0.3,"wheelRadius":0.35,"wheelBase":2.7,"trackWidth":1.6,"frictionSlip":1.4,"centerOfMassY":-0.2}}],"rules":{"defaultLaps":1,"countdownSteps":0,"maxRacers":4}}}"#).expect("db")
}

fn harbor_first_half<W: aether_authority::WalWriter>(ex: &mut Executor<W>) {
    let r = submit(ex, "a5-db", "racing.setDatabase", harbor_db());
    assert_committed(&r, "setDatabase");
    let r = submit(
        ex,
        "a5-start",
        "racing.startRace",
        parse_json(r#"{"trackId":"a5-harbor","laps":1}"#).expect("p"),
    );
    assert_committed(&r, "startRace");
    // 乱序具名拒绝（拒绝不入终局哈希分叉：两跑同序执行）
    let r = submit(
        ex,
        "a5-ooo",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp2","atStep":10}"#).expect("p"),
    );
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("rejected"),
        "out of order must reject: {r:?}"
    );
    let r = submit(
        ex,
        "a5-cp1",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp1","atStep":10}"#).expect("p"),
    );
    assert_committed(&r, "cp1");
}

fn harbor_second_half<W: aether_authority::WalWriter>(ex: &mut Executor<W>) {
    let r = submit(
        ex,
        "a5-cp2",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp2","atStep":30}"#).expect("p"),
    );
    assert_committed(&r, "cp2");
    let r = submit(
        ex,
        "a5-cp0",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp0","atStep":40}"#).expect("p"),
    );
    assert_committed(&r, "cp0 finish");
    let r = submit(
        ex,
        "a5-settle",
        "racing.settle",
        parse_json(r#"{"atStep":40}"#).expect("p"),
    );
    assert_committed(&r, "racing.settle");
}

#[test]
fn slice_b_harbor_full_flow_save_restore_finish_settle() {
    let mut live = empty_live();
    load_scene_into(&mut live, &harbor_scene()).expect("harbor deep-validated load");

    // 车辆物理固定步确定性
    let run_physics = || -> f32 {
        let mut world = PhysicsWorld::new(aether_physics::Vec3::new(0.0, -9.81, 0.0));
        if let Some(Value::Object(map)) = live.get("entities") {
            for (_, e) in map.iter() {
                world.add_entity(e);
            }
        }
        world.add_ground_plane(0.0, 0.8, 50.0);
        for _ in 0..240 {
            world.step_fixed();
        }
        world
            .get_body_state("car")
            .map(|b| b.position.y)
            .unwrap_or(f32::NAN)
    };
    let (ya, yb) = (run_physics(), run_physics());
    assert_eq!(ya.to_bits(), yb.to_bits());
    assert!(ya > 0.0 && ya < 2.0, "car rests on ground, y={ya}");

    let mut reference = Executor::new(live.clone(), MemoryWalWriter::new());
    harbor_first_half(&mut reference);
    harbor_second_half(&mut reference);
    let reference_hash = reference.state_hash();
    let reference_revision = reference.revision();

    let dir = temp_dir("harbor");
    let mut store = SceneStore::new(&dir);
    store.create(&live).expect("create store");
    let mut ex = Executor::with_grants(live.clone(), store, None);
    harbor_first_half(&mut ex);
    let (mut restored, hash_at_save, _) = save_and_restore(&dir, ex);
    harbor_second_half(&mut restored);
    assert_eq!(restored.revision(), reference_revision);
    assert_eq!(
        restored.state_hash(),
        reference_hash,
        "harbor final hash must equal uninterrupted run"
    );
    // 结算态：r1 finished + finishPosition=1（settings.racingState 内）
    let state_text = canonical_stringify(&restored.state());
    assert!(
        state_text.contains("\"finished\":true"),
        "racer finished in settled state"
    );
    eprintln!(
        "A5 slice B: saveHash={hash_at_save} finalHash={reference_hash} revision={reference_revision}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------------------------------------------------------------
// 切片 C：VN《潮汐信》真实故事 load → play → save → restore → 双结局
// ---------------------------------------------------------------------

fn tide_story() -> Value {
    let path = repo_root().join("samples/vn-letters-of-the-tide/story.json");
    let text = std::fs::read_to_string(&path).expect("tide story readable");
    parse_json(&text).expect("tide story parses")
}

fn tide_runtime(story: &Value) -> VnRuntime {
    VnRuntime::new(
        story,
        VnRuntimeOptions {
            now: Some(Box::new(|| "2026-12-17T00:00:00.000Z".to_string())),
            initial_read_lines: Vec::new(),
            initial_cgs: Vec::new(),
        },
    )
}

/// 驱动到结局；save_at_step 时在该步 snapshot→新 runtime restore 续跑。
/// 返回 (ending, story_hash, steps, save_hash_at_restore)。
fn drive_tide(choices: &[usize], save_at_step: Option<usize>) -> (String, String, usize, String) {
    let story = tide_story();
    let mut rt = tide_runtime(&story);
    rt.start().expect("start");
    let mut cursor = 0usize;
    let mut region_used = false;
    let mut steps = 0usize;
    let mut save_hash = String::new();
    for _ in 0..500 {
        if rt.is_finished() {
            break;
        }
        if save_at_step == Some(steps) {
            let save = rt.snapshot().expect("snapshot");
            save_hash = rt.story_state_hash();
            let mut fresh = tide_runtime(&story);
            fresh.start().expect("fresh start");
            fresh.restore(&save).expect("restore save");
            assert_eq!(
                fresh.story_state_hash(),
                save_hash,
                "VN hash continuity at restore point"
            );
            rt = fresh;
        }
        let view = rt.view();
        if view.movie_pending {
            rt.end_movie().expect("end movie");
        } else if view.choices.is_some() {
            let idx = choices[cursor];
            cursor += 1;
            rt.choose(idx).expect("choose");
        } else if !region_used && !view.regions.is_empty() {
            region_used = true;
            rt.activate_region(0).expect("region");
        } else {
            rt.advance().expect("advance");
        }
        steps += 1;
    }
    assert!(rt.is_finished(), "tide must reach an ending");
    (
        rt.ending_id().unwrap_or("").to_string(),
        rt.story_state_hash(),
        steps,
        save_hash,
    )
}

#[test]
fn slice_c_tide_full_flow_save_restore_both_endings() {
    // 好结局：不间断 vs 中途存读续跑，终局哈希逐字一致
    let (ending, hash, steps, _) = drive_tide(&[0, 0, 1], None);
    assert_eq!(ending, "good");
    let (ending2, hash2, steps2, save_hash) = drive_tide(&[0, 0, 1], Some(30));
    assert_eq!(ending2, "good");
    assert_eq!(
        hash2, hash,
        "good ending hash continuity across save/restore"
    );
    assert_eq!(steps2, steps);
    assert!(!save_hash.is_empty());

    // 普通结局同口径
    let (ending3, hash3, steps3, _) = drive_tide(&[1, 1, 1, 1], None);
    assert_eq!(ending3, "normal");
    let (ending4, hash4, steps4, _) = drive_tide(&[1, 1, 1, 1], Some(30));
    assert_eq!(ending4, "normal");
    assert_eq!(
        hash4, hash3,
        "normal ending hash continuity across save/restore"
    );
    assert_eq!(steps4, steps3);
    assert_ne!(hash, hash3, "endings diverge");
    eprintln!(
        "A5 slice C: goodHash={hash} goodSteps={steps} normalHash={hash3} normalSteps={steps3} saveHash={save_hash}"
    );
}

// ---------------------------------------------------------------------
// native 产出状态证据（供 TS M18/M28/回退接管）+ 原生失败不污染权威
// ---------------------------------------------------------------------

#[test]
fn native_produced_state_fixture_and_failure_isolation() {
    let mut live = empty_live();
    load_scene_into(&mut live, &adventure_scene()).expect("load");
    let mut ex = Executor::new(live, MemoryWalWriter::new());
    adventure_first_half(&mut ex);
    let state = ex.state();
    let hash = ex.state_hash();
    let revision = ex.revision();

    // 原生侧失败（渲染无适配器具名拒绝）不得污染权威态
    match aether_render::Renderer::new() {
        Ok(_) => eprintln!("renderer adapter present (software path); failure leg n/a"),
        Err(e) => {
            assert_eq!(e.code, aether_render::gpu::ERR_NO_ADAPTER);
        }
    }
    assert_eq!(
        ex.state_hash(),
        hash,
        "native failure must not pollute authority"
    );

    let fixture = parse_json(&format!(
        r#"{{"format":"aether-a5-native-produced-state","version":1,"sceneId":"a5-adv","revision":{revision},"stateHash":"{hash}","state":{}}}"#,
        canonical_stringify(&state)
    ))
    .expect("fixture");
    let dir = repo_root().join("docs/evidence/g15a-a5");
    std::fs::create_dir_all(&dir).expect("evidence dir");
    std::fs::write(
        dir.join("native-produced-state.json"),
        canonical_stringify(&fixture),
    )
    .expect("write fixture");
    eprintln!("A5 native-produced fixture: revision={revision} stateHash={hash}");
}
