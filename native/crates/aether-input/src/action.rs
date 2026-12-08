//! 映射层：物理键码 → 命名动作。玩家动作与 TS
//! `packages/runtime/src/input.ts` 的 `ActionName`/`DEFAULT_BINDINGS`
//! 逐项对齐；编辑器动作独立成表（焦点隔离：同键在不同焦点
//! 产生不同语义）。

use std::collections::BTreeMap;

/// 玩家动作（TS ActionName 对齐）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Action {
    MoveForward,
    MoveBack,
    MoveLeft,
    MoveRight,
    Jump,
    Sprint,
    Interact,
    Pause,
    CameraToggle,
}

impl Action {
    pub fn name(self) -> &'static str {
        match self {
            Action::MoveForward => "moveForward",
            Action::MoveBack => "moveBack",
            Action::MoveLeft => "moveLeft",
            Action::MoveRight => "moveRight",
            Action::Jump => "jump",
            Action::Sprint => "sprint",
            Action::Interact => "interact",
            Action::Pause => "pause",
            Action::CameraToggle => "cameraToggle",
        }
    }
    pub fn from_name(s: &str) -> Option<Action> {
        Some(match s {
            "moveForward" => Action::MoveForward,
            "moveBack" => Action::MoveBack,
            "moveLeft" => Action::MoveLeft,
            "moveRight" => Action::MoveRight,
            "jump" => Action::Jump,
            "sprint" => Action::Sprint,
            "interact" => Action::Interact,
            "pause" => Action::Pause,
            "cameraToggle" => Action::CameraToggle,
            _ => return None,
        })
    }
    pub const ALL: [Action; 9] = [
        Action::MoveForward,
        Action::MoveBack,
        Action::MoveLeft,
        Action::MoveRight,
        Action::Jump,
        Action::Sprint,
        Action::Interact,
        Action::Pause,
        Action::CameraToggle,
    ];
}

/// 编辑器动作（编辑器焦点专属）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum EditorAction {
    DeleteSelected,
    Undo,
    Redo,
    Save,
}

impl EditorAction {
    pub fn name(self) -> &'static str {
        match self {
            EditorAction::DeleteSelected => "deleteSelected",
            EditorAction::Undo => "undo",
            EditorAction::Redo => "redo",
            EditorAction::Save => "save",
        }
    }
}

/// 编辑器绑定：键码 + 是否要求 Ctrl（Cmd 视为 Ctrl 等价由适配层归一）。
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct EditorBinding {
    pub code: String,
    pub ctrl: bool,
}

/// 输入映射表（玩家 + 编辑器）。
#[derive(Clone, Debug, PartialEq)]
pub struct InputMap {
    pub player: BTreeMap<String, Action>,
    pub editor: BTreeMap<EditorBinding, EditorAction>,
}

impl InputMap {
    /// TS DEFAULT_BINDINGS 对齐 + 编辑器默认表。
    pub fn defaults() -> InputMap {
        let mut player = BTreeMap::new();
        let mut bind = |code: &str, action: Action| {
            player.insert(code.to_string(), action);
        };
        bind("KeyW", Action::MoveForward);
        bind("ArrowUp", Action::MoveForward);
        bind("KeyS", Action::MoveBack);
        bind("ArrowDown", Action::MoveBack);
        bind("KeyA", Action::MoveLeft);
        bind("ArrowLeft", Action::MoveLeft);
        bind("KeyD", Action::MoveRight);
        bind("ArrowRight", Action::MoveRight);
        bind("Space", Action::Jump);
        bind("ShiftLeft", Action::Sprint);
        bind("ShiftRight", Action::Sprint);
        bind("KeyE", Action::Interact);
        bind("KeyF", Action::Interact);
        bind("Escape", Action::Pause);
        bind("KeyP", Action::Pause);
        bind("KeyC", Action::CameraToggle);
        bind("KeyV", Action::CameraToggle);

        let mut editor = BTreeMap::new();
        let mut ebind = |code: &str, ctrl: bool, action: EditorAction| {
            editor.insert(
                EditorBinding {
                    code: code.to_string(),
                    ctrl,
                },
                action,
            );
        };
        ebind("Delete", false, EditorAction::DeleteSelected);
        ebind("Backspace", false, EditorAction::DeleteSelected);
        ebind("KeyZ", true, EditorAction::Undo);
        ebind("KeyY", true, EditorAction::Redo);
        ebind("KeyS", true, EditorAction::Save);

        InputMap { player, editor }
    }

    pub fn action_for(&self, code: &str) -> Option<Action> {
        self.player.get(code).copied()
    }

    pub fn editor_action_for(&self, code: &str, ctrl: bool) -> Option<EditorAction> {
        self.editor
            .get(&EditorBinding {
                code: code.to_string(),
                ctrl,
            })
            .copied()
    }

    /// 重绑玩家键（M35 运行时改键对应面）。
    pub fn bind(&mut self, code: &str, action: Action) {
        self.player.insert(code.to_string(), action);
    }
}

impl Default for InputMap {
    fn default() -> Self {
        InputMap::defaults()
    }
}
