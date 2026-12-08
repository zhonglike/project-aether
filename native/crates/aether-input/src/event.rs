//! 原始事件层：与设备无关的归一化事件（winit 适配见
//! [`crate::winit_adapter`]）。键码用 DOM `e.code` 同名串
//! （`KeyW`/`Space`/`ShiftLeft`…），与 TS `InputMap` 绑定表同域。

/// 应用焦点目标：玩家（游戏输入）/ 编辑器（编辑输入）/ 无。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusTarget {
    Player,
    Editor,
    None,
}

impl FocusTarget {
    pub fn name(self) -> &'static str {
        match self {
            FocusTarget::Player => "player",
            FocusTarget::Editor => "editor",
            FocusTarget::None => "none",
        }
    }
    pub fn from_name(s: &str) -> Option<FocusTarget> {
        match s {
            "player" => Some(FocusTarget::Player),
            "editor" => Some(FocusTarget::Editor),
            "none" => Some(FocusTarget::None),
            _ => None,
        }
    }
}

/// 鼠标按键。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
    Other(u16),
}

impl MouseButton {
    pub fn name(self) -> String {
        match self {
            MouseButton::Left => "left".to_string(),
            MouseButton::Right => "right".to_string(),
            MouseButton::Middle => "middle".to_string(),
            MouseButton::Other(n) => format!("other{n}"),
        }
    }
    pub fn from_name(s: &str) -> Option<MouseButton> {
        match s {
            "left" => Some(MouseButton::Left),
            "right" => Some(MouseButton::Right),
            "middle" => Some(MouseButton::Middle),
            _ => s
                .strip_prefix("other")
                .and_then(|n| n.parse::<u16>().ok())
                .map(MouseButton::Other),
        }
    }
}

/// 修饰键状态。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Modifiers {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub meta: bool,
}

/// 原始归一化事件（设备→管线的唯一入口形状）。
#[derive(Clone, Debug, PartialEq)]
pub enum RawEvent {
    KeyDown {
        code: String,
        repeat: bool,
    },
    KeyUp {
        code: String,
    },
    MouseButton {
        button: MouseButton,
        pressed: bool,
    },
    /// 指针移动增量（像素；指针锁定/原始运动语义）。
    MouseMove {
        dx: f64,
        dy: f64,
    },
    /// 滚轮增量（行数语义，正=向下滚）。
    MouseWheel {
        dy: f64,
    },
    ModifiersChanged(Modifiers),
    PointerLockChanged(bool),
    /// 窗口获得 OS 焦点。
    FocusGained,
    /// 窗口失去 OS 焦点（管线释放全部按键，防卡键）。
    FocusLost,
    /// 应用焦点切换（编辑器/玩家；管线释放全部按键）。
    SetFocusTarget(FocusTarget),
}

impl RawEvent {
    /// 事件种类名（日志序列化用）。
    pub fn kind(&self) -> &'static str {
        match self {
            RawEvent::KeyDown { .. } => "keyDown",
            RawEvent::KeyUp { .. } => "keyUp",
            RawEvent::MouseButton { .. } => "mouseButton",
            RawEvent::MouseMove { .. } => "mouseMove",
            RawEvent::MouseWheel { .. } => "mouseWheel",
            RawEvent::ModifiersChanged(_) => "modifiers",
            RawEvent::PointerLockChanged(_) => "pointerLock",
            RawEvent::FocusGained => "focusGained",
            RawEvent::FocusLost => "focusLost",
            RawEvent::SetFocusTarget(_) => "setFocusTarget",
        }
    }
}
