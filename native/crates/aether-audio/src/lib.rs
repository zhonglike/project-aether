//! 原生音频后端封装、音频时钟（与逻辑时钟分离）。A4 落地：cpal
//! 0.18.2 真实后端 + 虚拟设备故障注入 + 设备状态机（枚举/流式/
//! 丢失/重连退避）+ 场景音频资源释放 + 播放/剧情状态分离。
//! 真实设备行为 NOT VERIFIED（本 VM 无音频设备）；平台与许可证
//! 口径见 docs/g15a/A4_AUDIO_PLATFORM.md。
//!
//! 依赖边界由 `native/tools/check-deps.py` 自动检查：本 crate 只
//! 依赖 aether-core-types 与 cpal，不引用 aether-vn/aether-authority，
//! 音频状态在类型与依赖两个层面均无法进入剧情/权威哈希。

pub mod backend;
pub mod clock;
pub mod cpal_backend;
pub mod engine;
pub mod error;
pub mod virtual_backend;

pub use backend::{AudioBackend, BackendEvent, DeviceInfo, StreamConfig};
pub use clock::OutputClock;
pub use cpal_backend::CpalBackend;
pub use engine::{
    AudioEngine, DeviceState, EngineEvent, PlaybackState, ReconnectPolicy, ReleaseReport,
    SceneAudio, TickReport, Voice,
};
pub use error::{err, AudioError, AudioResult};
pub use virtual_backend::VirtualBackend;

/// 本 crate 名（workspace 冒烟与依赖图核对）。
pub fn crate_name() -> &'static str {
    "aether-audio"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name()]
}
