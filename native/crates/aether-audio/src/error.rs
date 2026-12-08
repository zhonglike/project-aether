//! 音频具名错误：所有失败路径带稳定错误码，禁止 panic 与静默成功
//! （A2 尖峰口径：无设备时打开默认输出流应具名失败）。

/// 音频错误码（稳定协议面，测试与证据按码断言）。
pub mod err {
    /// 无可用输出设备（枚举为空或默认设备不存在）。
    pub const NO_DEVICE: &str = "AUDIO_NO_DEVICE";
    /// 设备在流式播放中消失且重连耗尽。
    pub const DEVICE_LOST: &str = "AUDIO_DEVICE_LOST";
    /// 打开/启动输出流失败（后端具名失败）。
    pub const STREAM_FAILED: &str = "AUDIO_STREAM_FAILED";
    /// 流配置非法（采样率/声道/缓冲帧数越界）。
    pub const INVALID_CONFIG: &str = "AUDIO_INVALID_CONFIG";
    /// 释放了不存在的场景音频资源。
    pub const UNKNOWN_SCENE: &str = "AUDIO_UNKNOWN_SCENE";
    /// 操作了不存在的 voice。
    pub const UNKNOWN_VOICE: &str = "AUDIO_UNKNOWN_VOICE";
    /// 后端未分类错误（消息保留后端原文）。
    pub const BACKEND_ERROR: &str = "AUDIO_BACKEND_ERROR";
    /// 当前不在 Streaming 状态却要求流式操作。
    pub const NOT_STREAMING: &str = "AUDIO_NOT_STREAMING";
}

/// 结构化具名错误（code + message）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioError {
    pub code: &'static str,
    pub message: String,
}

impl AudioError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    pub fn no_device(message: impl Into<String>) -> Self {
        Self::new(err::NO_DEVICE, message)
    }
}

impl std::fmt::Display for AudioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for AudioError {}

pub type AudioResult<T> = Result<T, AudioError>;
