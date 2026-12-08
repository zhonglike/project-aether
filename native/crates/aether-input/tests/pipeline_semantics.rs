//! A4 输入管线语义测试：边沿、焦点切换/失焦释放、焦点隔离、
//! look 锁定语义。

use aether_input::{
    derive_intents, Action, EditorAction, FocusTarget, InputMap, InputPipeline, Intent,
    MouseButton, RawEvent,
};

fn pipeline() -> InputPipeline {
    InputPipeline::new(InputMap::defaults())
}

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

#[test]
fn held_pressed_released_edges() {
    let mut p = pipeline();
    p.feed(&key("KeyW"));
    let s0 = p.poll(0);
    assert!(s0.is_held(Action::MoveForward));
    assert!(s0.was_pressed(Action::MoveForward));

    let s1 = p.poll(1);
    assert!(s1.is_held(Action::MoveForward));
    assert!(!s1.was_pressed(Action::MoveForward), "pressed edge clears");

    p.feed(&key_up("KeyW"));
    let s2 = p.poll(2);
    assert!(!s2.is_held(Action::MoveForward));
    assert!(s2.released.contains(&Action::MoveForward));
}

#[test]
fn key_repeat_does_not_retrigger_pressed() {
    let mut p = pipeline();
    p.feed(&key("Space"));
    let s0 = p.poll(0);
    assert!(s0.was_pressed(Action::Jump));
    p.feed(&RawEvent::KeyDown {
        code: "Space".to_string(),
        repeat: true,
    });
    let s1 = p.poll(1);
    assert!(s1.is_held(Action::Jump));
    assert!(!s1.was_pressed(Action::Jump), "repeat must not re-press");
}

#[test]
fn focus_lost_releases_keys_no_stuck_no_phantom() {
    let mut p = pipeline();
    p.feed(&key("KeyW"));
    p.feed(&RawEvent::PointerLockChanged(true));
    p.feed(&RawEvent::MouseMove { dx: 100.0, dy: 0.0 });
    let s0 = p.poll(0);
    assert!(s0.is_held(Action::MoveForward));
    assert!(s0.look_yaw != 0.0);

    // 失焦：全部释放，未 poll 的 look 丢弃
    p.feed(&key("KeyD"));
    p.feed(&RawEvent::MouseMove { dx: 50.0, dy: 0.0 });
    p.feed(&RawEvent::FocusLost);
    let s1 = p.poll(1);
    assert!(s1.held.is_empty(), "no stuck keys after focus lost");
    assert!(s1.pressed.is_empty());
    assert_eq!(s1.look_yaw, 0.0, "pending look discarded on focus lost");

    // 失焦期间的 KeyDown 不生效；重获焦点后无幻影 pressed
    p.feed(&key("KeyW"));
    p.feed(&RawEvent::FocusGained);
    p.feed(&key_up("KeyW")); // 对应失焦前那次按下（已被释放）
    let s2 = p.poll(2);
    assert!(s2.held.is_empty());
    assert!(s2.pressed.is_empty());
}

#[test]
fn focus_target_switch_releases_and_isolates() {
    let mut p = pipeline();
    p.feed(&key("KeyW"));
    let s0 = p.poll(0);
    assert!(s0.is_held(Action::MoveForward));

    // 切到编辑器：玩家键释放
    p.feed(&RawEvent::SetFocusTarget(FocusTarget::Editor));
    let s1 = p.poll(1);
    assert_eq!(s1.focus, FocusTarget::Editor);
    assert!(s1.held.is_empty(), "player keys released on focus switch");

    // 编辑器焦点：KeyW 不产玩家动作；Delete 产编辑器动作
    p.feed(&key("KeyW"));
    p.feed(&key("Delete"));
    let s2 = p.poll(2);
    assert!(s2.held.is_empty());
    assert!(s2.editor_pressed.contains(&EditorAction::DeleteSelected));
    let intents = derive_intents(&s2);
    assert_eq!(intents, vec![Intent::EditorDeleteSelected { step: 2 }]);

    // 切回玩家：Delete 不产编辑器意图
    p.feed(&RawEvent::SetFocusTarget(FocusTarget::Player));
    p.feed(&key("Delete"));
    let s3 = p.poll(3);
    assert!(s3.editor_pressed.is_empty());
    assert!(derive_intents(&s3).is_empty());
}

#[test]
fn editor_ctrl_bindings() {
    let mut p = pipeline();
    p.feed(&RawEvent::SetFocusTarget(FocusTarget::Editor));
    // 无 Ctrl 的 KeyZ 不触发 Undo
    p.feed(&key("KeyZ"));
    let s0 = p.poll(0);
    assert!(s0.editor_pressed.is_empty());
    p.feed(&key_up("KeyZ"));
    // Ctrl+Z → Undo
    p.feed(&RawEvent::ModifiersChanged(
        aether_input::event::Modifiers {
            ctrl: true,
            shift: false,
            alt: false,
            meta: false,
        },
    ));
    p.feed(&key("KeyZ"));
    let s1 = p.poll(1);
    assert!(s1.editor_pressed.contains(&EditorAction::Undo));
}

#[test]
fn look_only_when_locked_and_player_focus() {
    let mut p = pipeline();
    // 未锁定：look 不累积
    p.feed(&RawEvent::MouseMove { dx: 40.0, dy: 0.0 });
    let s0 = p.poll(0);
    assert_eq!(s0.look_yaw, 0.0);
    // 锁定后累积：右移→右转（yaw 负）
    p.feed(&RawEvent::PointerLockChanged(true));
    p.feed(&RawEvent::MouseMove {
        dx: 40.0,
        dy: -20.0,
    });
    let s1 = p.poll(1);
    assert!(s1.look_yaw < 0.0);
    assert!(s1.look_pitch > 0.0, "mouse up -> pitch up");
    // 解锁丢弃未消费 look
    p.feed(&RawEvent::MouseMove { dx: 40.0, dy: 0.0 });
    p.feed(&RawEvent::PointerLockChanged(false));
    let s2 = p.poll(2);
    assert_eq!(s2.look_yaw, 0.0);
}

#[test]
fn mouse_click_interact_intent() {
    let mut p = pipeline();
    p.feed(&RawEvent::MouseButton {
        button: MouseButton::Left,
        pressed: true,
    });
    let s0 = p.poll(0);
    assert!(s0.mouse_pressed.contains(&MouseButton::Left));
    assert_eq!(
        derive_intents(&s0),
        vec![Intent::PlayerInteract { step: 0 }]
    );
}

#[test]
fn move_intent_derivation() {
    let mut p = pipeline();
    p.feed(&key("KeyW"));
    p.feed(&key("ShiftLeft"));
    let s0 = p.poll(0);
    let intents = derive_intents(&s0);
    assert_eq!(intents.len(), 1);
    match &intents[0] {
        Intent::PlayerMove { move_z, sprint, .. } => {
            assert_eq!(*move_z, 1.0);
            assert!(*sprint);
        }
        other => panic!("expected PlayerMove, got {other:?}"),
    }
    // 静止步不产移动意图
    p.feed(&key_up("KeyW"));
    p.feed(&key_up("ShiftLeft"));
    let s1 = p.poll(1);
    assert!(derive_intents(&s1).is_empty());
}
