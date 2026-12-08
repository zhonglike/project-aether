//! A4 意图→A2 命令路径集成测试（dev-dependency: aether-authority）。
//! 录制事件流重放两跑：意图序列哈希与权威结果哈希逐字一致；
//! 意图经 Executor::submit 命令路径生效（移动/交互/暂停/删除）。

use std::cell::RefCell;

use aether_authority::{Executor, MemoryWalWriter};
use aether_core_types::{parse_json, Value};
use aether_input::{
    intent_sequence_hash, replay, submit_intents, BindingConfig, CommandSink, FocusTarget,
    InputLog, InputMap, InputPipeline, Intent, RawEvent, Recorder, TransformView, WorldView,
    ERR_INTENT_NOT_COMMAND, ERR_INTENT_NO_TARGET,
};

fn key(code: &str) -> RawEvent {
    RawEvent::KeyDown {
        code: code.to_string(),
        repeat: false,
    }
}
fn key_up(code: &str) -> RawEvent {
    RawEvent::KeyUp {
        code: code.to_string(),
    }
}

fn initial_scene() -> Value {
    parse_json(
        r##"{
          "formatVersion": 2, "sceneId": "input-a4", "name": "Input A4",
          "settings": {},
          "entities": {
            "player": {"id":"player","name":"Player","parentId":null,"tags":[],
              "components":{"Transform":{"position":{"x":0,"y":0,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}}},
            "prop": {"id":"prop","name":"Prop","parentId":null,"tags":[],
              "components":{"Transform":{"position":{"x":2,"y":0,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}}}
          },
          "terrain": {"heights": {}}
        }"##,
    )
    .expect("scene")
}

fn script_log() -> InputLog {
    let mut rec = Recorder::new(InputPipeline::new(InputMap::defaults()));
    rec.feed(RawEvent::PointerLockChanged(true));
    rec.feed(key("KeyW"));
    for _ in 0..30 {
        rec.poll();
    }
    rec.feed(RawEvent::MouseMove { dx: 100.0, dy: 0.0 });
    rec.poll();
    rec.feed(key("Space"));
    rec.poll();
    rec.feed(key_up("Space"));
    rec.feed(key("KeyE"));
    rec.poll();
    rec.feed(key_up("KeyE"));
    rec.feed(key_up("KeyW"));
    rec.feed(key("KeyC"));
    rec.poll();
    rec.feed(key_up("KeyC"));
    rec.feed(RawEvent::SetFocusTarget(FocusTarget::Editor));
    rec.feed(key("Delete"));
    rec.poll();
    rec.feed(RawEvent::SetFocusTarget(FocusTarget::Player));
    rec.feed(key("Escape"));
    rec.poll();
    rec.finish()
}

struct AuthorityWorld {
    executor: RefCell<Executor<MemoryWalWriter>>,
    selected: RefCell<Option<String>>,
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
        self.selected.borrow().clone()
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

fn run_once(log: &InputLog) -> (Vec<Intent>, String, u64, Value) {
    let world = AuthorityWorld {
        executor: RefCell::new(Executor::new(initial_scene(), MemoryWalWriter::new())),
        selected: RefCell::new(Some("prop".to_string())),
    };
    let cfg = BindingConfig {
        actor: "owner".to_string(),
        player_entity: "player".to_string(),
        ..BindingConfig::default()
    };
    let outcome = replay(log, InputPipeline::new(InputMap::defaults()));
    let mut sink = AuthoritySink { world: &world };
    let report = submit_intents(&outcome.intents, &world, &mut sink, &cfg);
    assert!(
        report.rejected.is_empty(),
        "no intent should be rejected in script: {:?}",
        report.rejected
    );
    for (_, result) in &report.submitted {
        let status = result.get("status").and_then(|s| s.as_str()).unwrap_or("");
        assert_eq!(status, "committed", "command must commit: {result}");
    }
    let ex = world.executor.borrow();
    (outcome.intents, ex.state_hash(), ex.revision(), ex.state())
}

#[test]
fn replay_two_runs_authority_hash_identical() {
    let log = script_log();
    let (intents1, hash1, rev1, state1) = run_once(&log);
    let (intents2, hash2, rev2, _state2) = run_once(&log);
    assert_eq!(intents1, intents2);
    assert_eq!(
        intent_sequence_hash(&intents1),
        intent_sequence_hash(&intents2)
    );
    assert_eq!(hash1, hash2, "authority result hash must be identical");
    assert_eq!(rev1, rev2);
    assert!(rev1 > 0);

    // 权威效果断言：玩家已移动、交互计数、相机模式、prop 已删、已暂停
    let player_pos = state1["entities"]["player"]["components"]["Transform"]["position"].clone();
    let z = player_pos["z"].as_f64().expect("z");
    assert!(z < -1.0, "player must have moved forward (-Z), z={z}");
    assert_eq!(state1["settings"]["input.interactions"].as_f64(), Some(1.0));
    assert_eq!(
        state1["settings"]["runtime.cameraMode"].as_str(),
        Some("first")
    );
    assert_eq!(state1["settings"]["runtime.paused"].as_bool(), Some(true));
    assert!(
        state1["entities"].get("prop").is_none(),
        "editor delete must remove prop via authority command"
    );
    eprintln!("intent_hash={}", intent_sequence_hash(&intents1));
    eprintln!("authority_hash={hash1} revision={rev1}");
}

#[test]
fn unbindable_intents_named_rejection() {
    let world = AuthorityWorld {
        executor: RefCell::new(Executor::new(initial_scene(), MemoryWalWriter::new())),
        selected: RefCell::new(None),
    };
    let cfg = BindingConfig {
        actor: "owner".to_string(),
        player_entity: "player".to_string(),
        ..BindingConfig::default()
    };
    let mut sink = AuthoritySink { world: &world };
    let intents = vec![
        Intent::EditorUndo { step: 0 },
        Intent::EditorDeleteSelected { step: 0 },
    ];
    let report = submit_intents(&intents, &world, &mut sink, &cfg);
    assert_eq!(report.submitted.len(), 0);
    assert_eq!(report.rejected.len(), 2);
    assert_eq!(report.rejected[0].1.code, ERR_INTENT_NOT_COMMAND);
    assert_eq!(report.rejected[1].1.code, ERR_INTENT_NO_TARGET);
    // 拒绝零权威变化
    assert_eq!(world.executor.borrow().revision(), 0);
}
