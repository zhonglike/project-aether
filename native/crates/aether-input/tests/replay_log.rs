//! A4 输入日志录制/重放测试：录制→序列化→解析→重放两跑，
//! 意图序列哈希逐字一致。

use aether_input::{
    intent_sequence_hash, replay, FocusTarget, InputLog, InputMap, InputPipeline, Intent,
    MouseButton, RawEvent, Recorder,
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

/// 脚本化事件流：移动+转头+跳+交互+暂停+相机+焦点切换删除。
fn record_script() -> (InputLog, Vec<Intent>) {
    let mut rec = Recorder::new(InputPipeline::new(InputMap::defaults()));
    let mut intents = Vec::new();
    let step = |rec: &mut Recorder, intents: &mut Vec<Intent>| {
        let snap = rec.poll();
        intents.extend(aether_input::derive_intents(&snap));
    };

    rec.feed(RawEvent::PointerLockChanged(true));
    rec.feed(key("KeyW"));
    for _ in 0..10 {
        step(&mut rec, &mut intents);
    }
    rec.feed(RawEvent::MouseMove {
        dx: 80.0,
        dy: -10.0,
    });
    step(&mut rec, &mut intents);
    rec.feed(key("Space"));
    step(&mut rec, &mut intents);
    rec.feed(key_up("Space"));
    rec.feed(key("KeyE"));
    step(&mut rec, &mut intents);
    rec.feed(key_up("KeyE"));
    rec.feed(key_up("KeyW"));
    rec.feed(key("KeyC"));
    step(&mut rec, &mut intents);
    rec.feed(key_up("KeyC"));
    rec.feed(RawEvent::MouseButton {
        button: MouseButton::Left,
        pressed: true,
    });
    step(&mut rec, &mut intents);
    rec.feed(RawEvent::SetFocusTarget(FocusTarget::Editor));
    rec.feed(key("Delete"));
    step(&mut rec, &mut intents);
    rec.feed(RawEvent::SetFocusTarget(FocusTarget::Player));
    rec.feed(key("Escape"));
    step(&mut rec, &mut intents);

    (rec.finish(), intents)
}

#[test]
fn record_replay_intent_hash_identical_two_runs() {
    let (log, recorded_intents) = record_script();
    assert!(!recorded_intents.is_empty());

    // 序列化往返
    let value = log.to_value();
    let parsed = InputLog::from_value(&value).expect("log roundtrip");
    assert_eq!(parsed.hash(), log.hash());
    assert_eq!(parsed, log);

    // 两跑重放：意图序列与哈希逐字一致，且与录制时一致
    let run1 = replay(&parsed, InputPipeline::new(InputMap::defaults()));
    let run2 = replay(&parsed, InputPipeline::new(InputMap::defaults()));
    assert_eq!(run1.intents, run2.intents);
    assert_eq!(run1.intents, recorded_intents);
    assert_eq!(
        intent_sequence_hash(&run1.intents),
        intent_sequence_hash(&run2.intents)
    );
    assert_eq!(
        intent_sequence_hash(&run1.intents),
        intent_sequence_hash(&recorded_intents)
    );
    assert_eq!(run1.snapshots.len(), log.total_steps as usize);
}

#[test]
fn log_rejects_malformed() {
    let bad = aether_core_types::parse_json(r#"{"format":"nope","totalSteps":1,"events":[]}"#)
        .expect("json");
    assert!(InputLog::from_value(&bad).is_err());
    let bad2 = aether_core_types::parse_json(
        r#"{"format":"aether-input-log/1","totalSteps":2,"events":[{"step":5,"kind":"keyDown","code":"KeyW"}]}"#,
    )
    .expect("json");
    assert!(InputLog::from_value(&bad2).is_err(), "step out of range");
    let bad3 = aether_core_types::parse_json(
        r#"{"format":"aether-input-log/1","totalSteps":3,"events":[{"step":2,"kind":"keyDown","code":"KeyW"},{"step":1,"kind":"keyUp","code":"KeyW"}]}"#,
    )
    .expect("json");
    assert!(InputLog::from_value(&bad3).is_err(), "non-monotonic steps");
}
