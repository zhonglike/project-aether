//! 管线层：原始事件 → 焦点路由 → 输入状态快照（按固定步 poll）。
//!
//! 语义对齐 TS `InputSource`（held/pressed 边沿、poll 清边沿与
//! look 累积），并补焦点语义：
//! - OS 失焦（FocusLost）与应用焦点切换（SetFocusTarget）均
//!   释放全部按键/鼠标并丢弃未 poll 的 look 累积（防卡键与
//!   幻影转头；TS releaseAll 不清 look，此为登记差异——失焦期间
//!   的鼠标运动不应在重获焦点时突然生效）。
//! - 键重复事件（repeat=true）不重复触发 pressed 边沿。
//! - 玩家动作只在 Player 焦点产出，编辑器动作只在 Editor 焦点
//!   产出（同键焦点隔离）；None 焦点不产出任何动作。
//! - look 累积仅在指针锁定且 Player 焦点时生效（TS 指针锁定
//!   语义）；灵敏度 0.0025 rad/px（登记常量）。

use std::collections::BTreeSet;

use crate::action::{Action, EditorAction, InputMap};
use crate::event::{FocusTarget, Modifiers, MouseButton, RawEvent};

/// look 灵敏度（rad/px，登记常量；正负号：鼠标右移→右转
/// yaw 减小（右手系 +Y 向上），鼠标上移→上仰 pitch 增大）。
pub const LOOK_SENSITIVITY: f64 = 0.0025;

/// 一步的输入状态快照（意图派生的唯一输入）。
#[derive(Clone, Debug, PartialEq)]
pub struct InputSnapshot {
    pub step: u64,
    pub focus: FocusTarget,
    pub held: BTreeSet<Action>,
    pub pressed: BTreeSet<Action>,
    pub released: BTreeSet<Action>,
    pub editor_pressed: BTreeSet<EditorAction>,
    pub mouse_held: BTreeSet<MouseButton>,
    pub mouse_pressed: BTreeSet<MouseButton>,
    /// 本步 look 增量（弧度）。
    pub look_yaw: f64,
    pub look_pitch: f64,
    /// 本步滚轮增量（行）。
    pub wheel: f64,
}

impl InputSnapshot {
    pub fn is_held(&self, action: Action) -> bool {
        self.held.contains(&action)
    }
    pub fn was_pressed(&self, action: Action) -> bool {
        self.pressed.contains(&action)
    }
}

/// 输入管线（状态机；feed 事件、按步 poll 快照）。
pub struct InputPipeline {
    map: InputMap,
    focus: FocusTarget,
    window_focused: bool,
    held_keys: BTreeSet<String>,
    pressed_keys: BTreeSet<String>,
    released_keys: BTreeSet<String>,
    editor_pressed: BTreeSet<EditorAction>,
    held_mouse: BTreeSet<MouseButton>,
    pressed_mouse: BTreeSet<MouseButton>,
    modifiers: Modifiers,
    pointer_locked: bool,
    look_yaw: f64,
    look_pitch: f64,
    wheel: f64,
}

impl InputPipeline {
    pub fn new(map: InputMap) -> InputPipeline {
        InputPipeline {
            map,
            focus: FocusTarget::Player,
            window_focused: true,
            held_keys: BTreeSet::new(),
            pressed_keys: BTreeSet::new(),
            released_keys: BTreeSet::new(),
            editor_pressed: BTreeSet::new(),
            held_mouse: BTreeSet::new(),
            pressed_mouse: BTreeSet::new(),
            modifiers: Modifiers::default(),
            pointer_locked: false,
            look_yaw: 0.0,
            look_pitch: 0.0,
            wheel: 0.0,
        }
    }

    pub fn focus(&self) -> FocusTarget {
        self.focus
    }

    pub fn window_focused(&self) -> bool {
        self.window_focused
    }

    /// 释放全部按键/鼠标与未消费累积（失焦/焦点切换语义）。
    pub fn release_all(&mut self) {
        self.held_keys.clear();
        self.pressed_keys.clear();
        self.released_keys.clear();
        self.editor_pressed.clear();
        self.held_mouse.clear();
        self.pressed_mouse.clear();
        self.look_yaw = 0.0;
        self.look_pitch = 0.0;
        self.wheel = 0.0;
    }

    /// 运行时改键（TS setMap 语义：换表即释放全部按键）。
    pub fn set_map(&mut self, map: InputMap) {
        self.map = map;
        self.release_all();
    }

    pub fn map(&self) -> &InputMap {
        &self.map
    }

    /// 喂入一个原始事件。
    pub fn feed(&mut self, event: &RawEvent) {
        match event {
            RawEvent::FocusGained => {
                self.window_focused = true;
            }
            RawEvent::FocusLost => {
                self.window_focused = false;
                self.release_all();
            }
            RawEvent::SetFocusTarget(target) => {
                if *target != self.focus {
                    self.focus = *target;
                    self.release_all();
                }
            }
            RawEvent::ModifiersChanged(m) => {
                self.modifiers = *m;
            }
            RawEvent::PointerLockChanged(locked) => {
                self.pointer_locked = *locked;
                if !locked {
                    self.look_yaw = 0.0;
                    self.look_pitch = 0.0;
                }
            }
            RawEvent::KeyDown { code, repeat } => {
                if !self.window_focused {
                    return;
                }
                let already = self.held_keys.contains(code);
                if !already {
                    self.held_keys.insert(code.clone());
                    if !repeat {
                        self.pressed_keys.insert(code.clone());
                        if self.focus == FocusTarget::Editor {
                            let ctrl = self.modifiers.ctrl || self.modifiers.meta;
                            if let Some(ea) = self.map.editor_action_for(code, ctrl) {
                                self.editor_pressed.insert(ea);
                            }
                        }
                    }
                }
            }
            RawEvent::KeyUp { code } => {
                if self.held_keys.remove(code) {
                    self.released_keys.insert(code.clone());
                }
            }
            RawEvent::MouseButton { button, pressed } => {
                if !self.window_focused {
                    return;
                }
                if *pressed {
                    if self.held_mouse.insert(*button) {
                        self.pressed_mouse.insert(*button);
                    }
                } else {
                    self.held_mouse.remove(button);
                }
            }
            RawEvent::MouseMove { dx, dy } => {
                if self.window_focused && self.pointer_locked && self.focus == FocusTarget::Player {
                    self.look_yaw -= dx * LOOK_SENSITIVITY;
                    self.look_pitch -= dy * LOOK_SENSITIVITY;
                }
            }
            RawEvent::MouseWheel { dy } => {
                if self.window_focused {
                    self.wheel += dy;
                }
            }
        }
    }

    /// 取出本步快照并清边沿/累积（held 保持）。
    pub fn poll(&mut self, step: u64) -> InputSnapshot {
        let mut held = BTreeSet::new();
        let mut pressed = BTreeSet::new();
        let mut released = BTreeSet::new();
        if self.focus == FocusTarget::Player {
            for code in &self.held_keys {
                if let Some(a) = self.map.action_for(code) {
                    held.insert(a);
                }
            }
            for code in &self.pressed_keys {
                if let Some(a) = self.map.action_for(code) {
                    pressed.insert(a);
                }
            }
            for code in &self.released_keys {
                if let Some(a) = self.map.action_for(code) {
                    released.insert(a);
                }
            }
        }
        let snapshot = InputSnapshot {
            step,
            focus: self.focus,
            held,
            pressed,
            released,
            editor_pressed: std::mem::take(&mut self.editor_pressed),
            mouse_held: self.held_mouse.clone(),
            mouse_pressed: std::mem::take(&mut self.pressed_mouse),
            look_yaw: self.look_yaw,
            look_pitch: self.look_pitch,
            wheel: self.wheel,
        };
        self.pressed_keys.clear();
        self.released_keys.clear();
        self.look_yaw = 0.0;
        self.look_pitch = 0.0;
        self.wheel = 0.0;
        snapshot
    }
}
