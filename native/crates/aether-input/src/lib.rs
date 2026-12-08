//! winit 输入归一化、输入边沿状态、输入日志录制/回放。
//!
//! A4 分层实现：原始事件（[`event`]）→ 映射（[`action`]）→
//! 焦点（编辑器/玩家）→ 输入状态快照（[`pipeline`]）→ 意图
//! （[`intent`]）→ A2 命令信封经 `CommandSink` 提交（执行器
//! 在 aether-authority；本 crate 库代码无权威引用、无直写
//! API，API 审查测试拦截）。日志录制/重放见 [`log`]，
//! winit 接触面见 [`winit_adapter`]。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

pub mod action;
pub mod event;
pub mod intent;
pub mod log;
pub mod pipeline;
pub mod winit_adapter;

pub use action::{Action, EditorAction, InputMap};
pub use event::{FocusTarget, MouseButton, RawEvent};
pub use intent::{
    bind_intent, derive_intents, intent_sequence_hash, submit_intents, BindingConfig, CommandSink,
    Intent, SubmitReport, TransformView, WorldView, ERR_INTENT_NOT_COMMAND, ERR_INTENT_NO_TARGET,
};
pub use log::{replay, InputLog, Recorder, ReplayOutcome};
pub use pipeline::{InputPipeline, InputSnapshot};

/// 本 crate 的 A1 骨架标记：返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-input"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name()]
}
