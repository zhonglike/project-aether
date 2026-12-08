//! 音频后端抽象：真实后端（cpal）与虚拟后端（故障注入）共用同一
//! trait，引擎状态机对两者行为一致。VM 无音频设备时真实后端走
//! 空枚举/具名错误路径，虚拟后端承担时钟/欠载/设备消失的确定性
//! 证明（真实设备一律 NOT VERIFIED，见 docs/g15a/A4_AUDIO_PLATFORM.md）。

use crate::error::{err, AudioError, AudioResult};

/// 输出流配置（引擎与后端共用同一校验口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamConfig {
    pub sample_rate: u32,
    pub channels: u16,
    pub buffer_frames: u32,
}

impl StreamConfig {
    pub fn validate(&self) -> AudioResult<()> {
        if self.sample_rate == 0 {
            return Err(AudioError::new(
                err::INVALID_CONFIG,
                "sample_rate must be > 0",
            ));
        }
        if self.channels == 0 || self.channels > 8 {
            return Err(AudioError::new(
                err::INVALID_CONFIG,
                format!("channels must be in 1..=8, got {}", self.channels),
            ));
        }
        if self.buffer_frames == 0 {
            return Err(AudioError::new(
                err::INVALID_CONFIG,
                "buffer_frames must be > 0",
            ));
        }
        Ok(())
    }
}

impl Default for StreamConfig {
    fn default() -> Self {
        Self {
            sample_rate: 48_000,
            channels: 2,
            buffer_frames: 512,
        }
    }
}

/// 输出设备信息（枚举结果的稳定形状）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub channels: u16,
    /// 支持的采样率端点集合（各配置区间的 min/max 去重排序）。
    pub sample_rates: Vec<u32>,
}

/// 后端异步事件（引擎在 tick 中消费）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackendEvent {
    /// 设备消失/流失效（消息保留后端原文）。
    DeviceLost(String),
    /// 缓冲欠载 frames 帧。
    Underrun { frames: u32 },
}

/// 音频后端契约。
///
/// 帧数口径：`frames_rendered` 是自最近一次 `open_output` 起后端
/// 实际渲染的累计帧数（真实后端由回调计数，虚拟后端由注入推进）。
pub trait AudioBackend {
    /// 枚举输出设备。无设备环境返回 Ok(空) 或具名错误，二者均合法，
    /// 禁止 panic。
    fn enumerate_output_devices(&self) -> AudioResult<Vec<DeviceInfo>>;
    /// 默认输出设备；不存在时具名 AUDIO_NO_DEVICE。
    fn default_output_device(&self) -> AudioResult<DeviceInfo>;
    /// 打开指定设备的输出流并开始渲染（静默/混音由上层填充语义，
    /// 本层只保证时钟与生命周期）。
    fn open_output(&mut self, device_id: &str, config: &StreamConfig) -> AudioResult<()>;
    /// 关闭输出流（幂等）。
    fn close_output(&mut self);
    /// 取出并清空待处理事件。
    fn poll_events(&mut self) -> Vec<BackendEvent>;
    /// 自最近一次 open 起累计渲染帧数。
    fn frames_rendered(&self) -> u64;
}
