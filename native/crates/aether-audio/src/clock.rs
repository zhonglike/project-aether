//! 输出缓冲时钟模型：音频时钟独立于逻辑/剧情时钟（#50 A4 口径）。
//!
//! 模型：后端以固定缓冲帧数（buffer_frames）为量子周期性回调渲染；
//! 时钟以累计渲染帧数为唯一位置源，位置秒数 = frames / sample_rate。
//! 墙钟仅用于漂移测量（注入式，不读系统时钟，保证测试确定性）。
//! 不变量：frames_rendered 单调不减；欠载只计数、不回退位置。

/// 输出缓冲时钟。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputClock {
    sample_rate: u32,
    buffer_frames: u32,
    frames_rendered: u64,
    callbacks: u64,
    underrun_events: u64,
    underrun_frames: u64,
    reconnects: u64,
}

impl OutputClock {
    pub fn new(sample_rate: u32, buffer_frames: u32) -> Self {
        Self {
            sample_rate,
            buffer_frames,
            frames_rendered: 0,
            callbacks: 0,
            underrun_events: 0,
            underrun_frames: 0,
            reconnects: 0,
        }
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }
    pub fn buffer_frames(&self) -> u32 {
        self.buffer_frames
    }
    pub fn frames_rendered(&self) -> u64 {
        self.frames_rendered
    }
    pub fn callbacks(&self) -> u64 {
        self.callbacks
    }
    pub fn underrun_events(&self) -> u64 {
        self.underrun_events
    }
    pub fn underrun_frames(&self) -> u64 {
        self.underrun_frames
    }
    pub fn reconnects(&self) -> u64 {
        self.reconnects
    }

    /// 一次渲染回调完成 frames 帧：位置单调前进。
    pub fn advance_callback(&mut self, frames: u64) {
        self.frames_rendered = self.frames_rendered.saturating_add(frames);
        self.callbacks = self.callbacks.saturating_add(1);
    }

    /// 缓冲欠载：记录事件与欠载帧数；位置不回退（欠载帧以静默计，
    /// 不伪造已渲染）。
    pub fn record_underrun(&mut self, frames: u64) {
        self.underrun_events = self.underrun_events.saturating_add(1);
        self.underrun_frames = self.underrun_frames.saturating_add(frames);
    }

    /// 设备重连成功：计数；位置继续累计（断连间隙不计入已渲染帧）。
    pub fn record_reconnect(&mut self) {
        self.reconnects = self.reconnects.saturating_add(1);
    }

    /// 当前播放位置（秒）= 累计帧数 / 采样率。
    pub fn position_seconds(&self) -> f64 {
        if self.sample_rate == 0 {
            return 0.0;
        }
        self.frames_rendered as f64 / self.sample_rate as f64
    }

    /// 单个缓冲量子的时长（毫秒）。
    pub fn buffer_period_ms(&self) -> f64 {
        if self.sample_rate == 0 {
            return 0.0;
        }
        self.buffer_frames as f64 * 1000.0 / self.sample_rate as f64
    }

    /// 按墙钟流逝期望应渲染的帧数（漂移测量的参照）。
    pub fn expected_frames(&self, wall_elapsed_ms: u64) -> u64 {
        (self.sample_rate as u128 * wall_elapsed_ms as u128 / 1000) as u64
    }

    /// 漂移帧数 = 已渲染 − 期望（正=超前，负=落后）。
    pub fn drift_frames(&self, wall_elapsed_ms: u64) -> i64 {
        self.frames_rendered as i64 - self.expected_frames(wall_elapsed_ms) as i64
    }
}
