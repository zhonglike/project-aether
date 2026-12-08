//! VN 运行时 Rust 镜像（事件机、存档校验、双结局路径）。A4 原生 VN
//! 运行时：与 TS `packages/visual-novel` 语义逐项对齐（故事格式 v1、
//! 运行时状态机、存档 SHA-256 与 SAVE_* 拒绝码、结局结算、backlog/
//! 选项/信任门控）。
//!
//! 边界：剧情权威状态不绕 M0 语义——本运行时是纯逻辑状态机，存档经
//! 既有存档/checkpoint 路径持久化（snapshot 值可嵌入 checkpoint 并以
//! core `state_hash` 验稳）；音频播放状态与剧情权威状态分离。依赖边
//! 界由 `native/tools/check-deps.py` 自动检查。

pub mod flags;
pub mod macros;
pub mod model;
pub mod runtime;
pub mod validate;

pub use flags::{apply_effects, eval_condition, flags_from_value, flags_to_value, FlagStore};
pub use macros::{expand_macros, MacroIssue};
pub use model::{
    caps, parse_target, Bgm, Cg, Character, Choice, Condition, Ending, FlagEffect, FlagValue, Line,
    Macro, Movie, Region, Scene, SpritePlacement, Story, VN_FORMAT_VERSION, VN_RULE_PATTERNS,
};
pub use runtime::{
    auto_delay_ms, iso_from_unix, slot_meta, voice_for, AudioPlayback, BacklogEntry, SkipMode,
    VisibleChoice, VnError, VnEvent, VnResult, VnRuntime, VnRuntimeOptions, VnView,
};
pub use validate::{
    check_asset_files, story_asset_refs, story_text_keys, validate_story, VnIssue,
    VnValidateOptions, VnValidationResult,
};

/// 返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-vn"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name(), aether_scene::crate_name()]
}
