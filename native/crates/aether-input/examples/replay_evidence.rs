//! A4 输入重放证据程序：脚本事件流录制→重放两跑→权威哈希
//! 逐字一致，产出 docs/evidence/g15a-a4/input/replay.json。
//!
//! 运行：cargo run -p aether-input --example replay_evidence -- \
//!   --out docs/evidence/g15a-a4/input

use std::cell::RefCell;
use std::path::PathBuf;

use aether_authority::{Executor, MemoryWalWriter};
use aether_core_types::{canonical_stringify, parse_json, Map, Number, Value};
use aether_input::{
    intent_sequence_hash, replay, submit_intents, BindingConfig, CommandSink, FocusTarget,
    InputLog, InputMap, InputPipeline, RawEvent, Recorder, TransformView, WorldView,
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

fn num(x: f64) -> Value {
    Value::Number(Number::from_f64(x).expect("finite"))
}

fn run_once(log: &InputLog) -> (String, String, u64, usize, usize) {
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
    let ex = world.executor.borrow();
    (
        intent_sequence_hash(&outcome.intents),
        ex.state_hash(),
        ex.revision(),
        report.submitted.len(),
        report.rejected.len(),
    )
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut out = PathBuf::from("docs/evidence/g15a-a4/input");
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--out" {
            out = PathBuf::from(&args[i + 1]);
            i += 2;
        } else {
            i += 1;
        }
    }
    std::fs::create_dir_all(&out).expect("create out");

    let log = script_log();
    // 序列化往返后再重放（证明日志载体无损）
    let parsed = InputLog::from_value(&log.to_value()).expect("log roundtrip");
    assert_eq!(parsed.hash(), log.hash());

    let (ih1, ah1, rev1, sub1, rej1) = run_once(&parsed);
    let (ih2, ah2, rev2, sub2, rej2) = run_once(&parsed);

    let mut m = Map::new();
    m.insert(
        "evidenceClass".into(),
        Value::String("injected event stream replay (real device NOT VERIFIED)".into()),
    );
    m.insert("logHash".into(), Value::String(log.hash()));
    m.insert("totalSteps".into(), num(log.total_steps as f64));
    m.insert("eventCount".into(), num(log.events.len() as f64));
    m.insert("intentHashRun1".into(), Value::String(ih1.clone()));
    m.insert("intentHashRun2".into(), Value::String(ih2.clone()));
    m.insert("intentHashIdentical".into(), Value::Bool(ih1 == ih2));
    m.insert("authorityHashRun1".into(), Value::String(ah1.clone()));
    m.insert("authorityHashRun2".into(), Value::String(ah2.clone()));
    m.insert("authorityHashIdentical".into(), Value::Bool(ah1 == ah2));
    m.insert("revisionRun1".into(), num(rev1 as f64));
    m.insert("revisionRun2".into(), num(rev2 as f64));
    m.insert("submittedRun1".into(), num(sub1 as f64));
    m.insert("submittedRun2".into(), num(sub2 as f64));
    m.insert("rejectedRun1".into(), num(rej1 as f64));
    m.insert("rejectedRun2".into(), num(rej2 as f64));
    m.insert("inputLog".into(), log.to_value());
    let text = canonical_stringify(&Value::Object(m));
    std::fs::write(out.join("replay.json"), format!("{text}\n")).expect("write replay.json");
    println!("intent_hash={ih1}");
    println!("authority_hash={ah1} revision={rev1}");
    println!("identical={}", ih1 == ih2 && ah1 == ah2);
    println!("real input device: NOT VERIFIED (injected stream)");
}
