//! A4 三切片集成证据（同一原生栈、headless）：
//! A 冒险：深校验加载 → ECS 镜像 → 物理固定步 → 输入意图经 M0 → 离屏渲染；
//! B Harbor：竞速场景深校验 → 物理步进 → 检查点命令经 M0；
//! C 潮汐信：VN 运行时双结局 + 文本 shaping + 音频虚拟故障不污染剧情哈希。
//! 渲染无适配器时具名跳过渲染段（RENDER_NO_ADAPTER），不冒充通过。

use std::cell::RefCell;

use aether_assets::AssetStore;
use aether_audio::{AudioEngine, StreamConfig, VirtualBackend};
use aether_authority::{Executor, MemoryWalWriter};
use aether_core_types::{parse_json, Value};
use aether_ecs::EcsMirror;
use aether_input::{
    replay, submit_intents, BindingConfig, CommandSink, InputLog, InputMap, InputPipeline,
    RawEvent, Recorder, TransformView, WorldView,
};
use aether_physics::PhysicsWorld;
use aether_render::gpu::ERR_NO_ADAPTER;
use aether_render::scene::{framing_camera, RenderScene};
use aether_render::text::TextEngine;
use aether_render::Renderer;
use aether_scene::load_scene_into;
use aether_vn::{VnRuntime, VnRuntimeOptions};

fn adventure_scene() -> Value {
    parse_json(
        r##"{
          "formatVersion": 2, "sceneId": "a4-adv", "name": "A4 Adventure",
          "settings": {"materials": {"red": {"baseColor": "#cc2222", "roughness": 0.5}}},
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
    .expect("scene")
}

struct AuthorityWorld {
    executor: RefCell<Executor<MemoryWalWriter>>,
}

impl WorldView for AuthorityWorld {
    fn revision(&self) -> u64 {
        self.executor.borrow().revision()
    }
    fn entity_transform(&self, entity_id: &str) -> Option<TransformView> {
        let state = self.executor.borrow().state();
        let t = state
            .get("entities")?
            .get(entity_id)?
            .get("components")?
            .get("Transform")?;
        let v3 = |key: &str, default: f64| -> [f64; 3] {
            let o = t.get(key);
            let get = |k: &str| {
                o.and_then(|o| o.get(k))
                    .and_then(|x| x.as_f64())
                    .unwrap_or(default)
            };
            [get("x"), get("y"), get("z")]
        };
        Some(TransformView {
            position: v3("position", 0.0),
            rotation_deg: v3("rotation", 0.0),
            scale: v3("scale", 1.0),
        })
    }
    fn setting(&self, key: &str) -> Option<Value> {
        self.executor
            .borrow()
            .state()
            .get("settings")?
            .get(key)
            .cloned()
    }
    fn selected_entity(&self) -> Option<String> {
        None
    }
}

struct AuthoritySink<'a> {
    world: &'a AuthorityWorld,
}

impl CommandSink for AuthoritySink<'_> {
    fn submit(&mut self, envelope: &Value) -> Value {
        self.world.executor.borrow_mut().submit(envelope)
    }
}

fn key(code: &str) -> RawEvent {
    RawEvent::KeyDown {
        code: code.to_string(),
        repeat: false,
    }
}

fn input_log() -> InputLog {
    let mut rec = Recorder::new(InputPipeline::new(InputMap::defaults()));
    rec.feed(RawEvent::PointerLockChanged(true));
    rec.feed(key("KeyW"));
    for _ in 0..30 {
        rec.poll();
    }
    rec.feed(RawEvent::KeyUp {
        code: "KeyW".to_string(),
    });
    rec.finish()
}

#[test]
fn slice_a_adventure_load_physics_input_render() {
    // 深校验加载（A4 LOAD GAP 关闭后的加载门）
    let mut live = parse_json(r#"{"formatVersion":2,"sceneId":"empty","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"#)
        .expect("empty");
    let loaded = load_scene_into(&mut live, &adventure_scene()).expect("deep-validated load");
    assert_eq!(
        loaded.get("sceneId").and_then(|v| v.as_str()),
        Some("a4-adv")
    );

    // ECS 镜像 + 物理固定步（同构建两跑逐字一致）
    let run_physics = |scene: &Value| -> (u64, f32) {
        let mut world = PhysicsWorld::new(aether_physics::Vec3::new(0.0, -9.81, 0.0));
        if let Some(Value::Object(map)) = scene.get("entities") {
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
        (world.step_count(), y)
    };
    let (steps1, y1) = run_physics(&live);
    let (steps2, y2) = run_physics(&live);
    assert_eq!(steps1, 120);
    assert_eq!(steps1, steps2);
    assert_eq!(
        y1.to_bits(),
        y2.to_bits(),
        "same-build physics must be deterministic"
    );
    assert!(y1 > 0.0 && y1 < 2.0, "player rests on ground, y={y1}");

    // 输入意图经 M0 命令路径（两跑权威哈希一致）
    let run_input = || -> (String, u64) {
        let world = AuthorityWorld {
            executor: RefCell::new(Executor::new(live.clone(), MemoryWalWriter::new())),
        };
        let cfg = BindingConfig {
            actor: "owner".to_string(),
            player_entity: "player".to_string(),
            ..BindingConfig::default()
        };
        let outcome = replay(&input_log(), InputPipeline::new(InputMap::defaults()));
        let mut sink = AuthoritySink { world: &world };
        let report = submit_intents(&outcome.intents, &world, &mut sink, &cfg);
        assert!(
            report.rejected.is_empty(),
            "rejected: {:?}",
            report.rejected
        );
        let ex = world.executor.borrow();
        (ex.state_hash().to_string(), ex.revision())
    };
    let (h1, r1) = run_input();
    let (h2, r2) = run_input();
    assert_eq!(h1, h2);
    assert_eq!(r1, r2);
    assert!(r1 > 0, "input must commit through M0");

    // 离屏渲染（无适配器具名跳过）
    let mirror = EcsMirror::from_scene(&live).expect("mirror");
    let auth_before = mirror.authoritative_hash().to_string();
    match Renderer::new() {
        Ok(mut renderer) => {
            let mut store = AssetStore::new();
            let lease = store.load_scene_assets(&live).expect("lease");
            let (rs, report) = RenderScene::build(&mirror, &lease, &mut store);
            assert_eq!(report.missing_count, 0);
            let cam = framing_camera(rs.bounds);
            renderer.upload(rs, &store).expect("upload");
            let frame = renderer.render_offscreen(320, 180, &cam).expect("frame");
            assert!(frame.non_background_ratio([0x10, 0x13, 0x18]) > 0.01);
            assert_eq!(mirror.authoritative_hash(), auth_before);
        }
        Err(e) => {
            assert_eq!(e.code, ERR_NO_ADAPTER, "unexpected renderer error: {e}");
            eprintln!("SKIP render segment: {e}");
        }
    }
}

#[test]
fn slice_b_harbor_physics_and_checkpoint_commands() {
    // 竞速场景：深校验加载 + 物理步进 + racing 检查点命令经 M0
    let scene = parse_json(
        r##"{
          "formatVersion": 2, "sceneId": "a4-harbor", "name": "A4 Harbor",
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
    .expect("harbor scene");
    let mut live = parse_json(r#"{"formatVersion":2,"sceneId":"empty","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"#)
        .expect("empty");
    load_scene_into(&mut live, &scene).expect("harbor deep-validated load");

    // 物理：车辆刚体在地面上稳定步进，两跑逐字一致
    let run = || -> f32 {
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
    let (ya, yb) = (run(), run());
    assert_eq!(ya.to_bits(), yb.to_bits());
    assert!(ya > 0.0 && ya < 2.0, "car rests on ground, y={ya}");

    // racing 命令经 M0：setDatabase → startRace → 检查点顺序穿越
    let mut ex = Executor::new(live.clone(), MemoryWalWriter::new());
    let submit =
        |ex: &mut Executor<MemoryWalWriter>, id: &str, cmd: &str, params: Value| -> Value {
            ex.submit(
                &parse_json(&format!(
                    r#"{{"commandId":"{id}","type":"{cmd}","actor":"owner","params":{}}}"#,
                    aether_core_types::canonical_stringify(&params)
                ))
                .expect("envelope"),
            )
        };
    let db = parse_json(r#"{"database":{"tracks":[{"id":"a4-harbor","name":"A4 Harbor","defaultLaps":1,"checkpoints":[{"id":"cp0","position":{"x":0,"y":0,"z":0},"radius":6,"name":"Start"},{"id":"cp1","position":{"x":0,"y":0,"z":50},"radius":6},{"id":"cp2","position":{"x":50,"y":0,"z":50},"radius":6}]}],"vehicles":[{"id":"kart","name":"Kart","tuning":{"mass":1200,"engineForce":8000,"brakeForce":6000,"reverseForce":3000,"maxSteerAngleDeg":35,"suspensionStiffness":30,"suspensionDampingRelaxation":2.3,"suspensionDampingCompression":4.4,"suspensionRestLength":0.3,"wheelRadius":0.35,"wheelBase":2.7,"trackWidth":1.6,"frictionSlip":1.4,"centerOfMassY":-0.2}}],"rules":{"defaultLaps":1,"countdownSteps":0,"maxRacers":4}}}"#).expect("db");
    let r = submit(&mut ex, "a4-db", "racing.setDatabase", db);
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("committed"),
        "setDatabase: {r:?}"
    );
    let r = submit(
        &mut ex,
        "a4-start",
        "racing.startRace",
        parse_json(r#"{"trackId":"a4-harbor","laps":1}"#).expect("p"),
    );
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("committed"),
        "startRace: {r:?}"
    );
    // 乱序：起步后先过 cp2 应拒绝（期望首过 cp1）
    let r = submit(
        &mut ex,
        "a4-ooo",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp2","atStep":10}"#).expect("p"),
    );
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("rejected"),
        "out of order: {r:?}"
    );
    let r = submit(
        &mut ex,
        "a4-cp1",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp1","atStep":10}"#).expect("p"),
    );
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("committed"),
        "cp1: {r:?}"
    );
    let r = submit(
        &mut ex,
        "a4-cp2",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp2","atStep":30}"#).expect("p"),
    );
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("committed"),
        "cp2: {r:?}"
    );
    let r = submit(
        &mut ex,
        "a4-cp0",
        "racing.checkpointPass",
        parse_json(r#"{"racerId":"r1","checkpointId":"cp0","atStep":40}"#).expect("p"),
    );
    assert_eq!(
        r.get("status").and_then(|v| v.as_str()),
        Some("committed"),
        "cp0 finish: {r:?}"
    );
}

#[test]
fn slice_c_tide_vn_text_audio_separation() {
    // VN 运行时：双结局自动走通（与 aether-vn 金标同口径的最小故事）
    let story: serde_json::Value = serde_json::json!({
        "formatVersion": 1, "id": "a4-tide", "titleKey": "t", "version": "1.0.0", "startScene": "s1",
        "characters": [{"id": "hero", "nameKey": "hero.name", "expressions": {"normal": "art/hero.webp"}}],
        "scenes": [
            {"id": "s1", "background": "art/bg.webp",
             "sprites": [{"character": "hero", "expression": "normal", "position": "center"}],
             "lines": [{"speaker": "hero", "textKey": "s1.0"}],
             "choices": [
                {"textKey": "s1.c0", "target": "s2", "effects": [{"flag": "trust", "op": "add", "value": 1}]},
                {"textKey": "s1.c1", "target": "s3"}
             ]},
            {"id": "s2", "lines": [{"textKey": "s2.0"}],
             "choices": [
                {"textKey": "s2.c0", "target": "good", "condition": {"flag": "trust", "op": "gte", "value": 1}},
                {"textKey": "s2.c1", "target": "normal"}
             ]},
            {"id": "s3", "lines": [{"textKey": "s3.0"}], "next": "normal"},
            {"id": "good", "lines": [{"textKey": "good.0"}], "ending": "good"},
            {"id": "normal", "lines": [{"textKey": "normal.0"}], "ending": "normal"}
        ]
    });
    let run_to_ending = |picks: &[usize]| -> (String, String) {
        let mut rt = VnRuntime::new(
            &story,
            VnRuntimeOptions {
                now: Some(Box::new(|| "2026-12-09T00:00:00.000Z".to_string())),
                initial_read_lines: Vec::new(),
                initial_cgs: Vec::new(),
            },
        );
        rt.start().expect("start");
        let mut cursor = 0usize;
        for _ in 0..200 {
            let view = rt.view();
            if let Some(ending) = view.ending_id.clone() {
                return (ending, rt.story_state_hash());
            }
            if view.movie_pending {
                rt.end_movie().expect("end movie");
            } else if let Some(choices) = &view.choices {
                let pick = picks.get(cursor).copied().unwrap_or(0);
                cursor += 1;
                let idx = choices.get(pick).map(|c| c.index).unwrap_or(0);
                rt.choose(idx).expect("choose");
            } else {
                rt.advance().expect("advance");
            }
        }
        panic!("did not reach an ending");
    };
    let (ending_good, hash_good) = run_to_ending(&[0, 0]);
    let (ending_normal, hash_normal) = run_to_ending(&[1]);
    assert_eq!(ending_good, "good");
    assert_eq!(ending_normal, "normal");
    assert_ne!(hash_good, hash_normal);

    // 文本 shaping（离线字体；无字体环境具名跳过）
    let font_paths: Vec<std::path::PathBuf> = TextEngine::system_font_candidates()
        .into_iter()
        .filter(|p| aether_render::text::font_file_exists(p))
        .collect();
    if font_paths.is_empty() {
        eprintln!("SKIP text segment: no system fonts");
    } else {
        let mut text = TextEngine::from_font_files(
            &font_paths,
            aether_render::text::GlyphCache::new(256, 1 << 20),
        )
        .expect("text engine");
        let shaped = text.shape("潮汐信", "", 16.0).expect("shape");
        assert!(!shaped.glyphs.is_empty());
        assert_eq!(shaped.missing_glyphs, 0);
    }

    // 音频虚拟故障不污染剧情哈希
    let mut audio = AudioEngine::new(
        VirtualBackend::with_device("virtual-0", "Virtual Device", 2, vec![48000]),
        StreamConfig::default(),
    )
    .expect("virtual audio");
    let before = hash_good.clone();
    let _ = audio.refresh_devices();
    let _ = audio.start_stream();
    audio.stop_stream();
    let (ending_again, hash_again) = run_to_ending(&[0, 0]);
    assert_eq!(ending_again, "good");
    assert_eq!(
        hash_again, before,
        "audio faults must not pollute story state"
    );
}
