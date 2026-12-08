//! 虚拟音频设备：确定性故障注入后端（时钟推进/缓冲欠载/设备消失）。
//!
//! 行为对齐 cpal 类后端在无设备 VM 上的预期口径（A2 尖峰）：
//! 设备缺席时枚举返回空集、打开默认输出具名失败；设备在流中消失
//! 产生 DeviceLost 事件。所有推进均由测试显式调用，不读系统时钟。

use crate::backend::{AudioBackend, BackendEvent, DeviceInfo, StreamConfig};
use crate::error::{err, AudioError, AudioResult};

#[derive(Debug, Clone)]
pub struct VirtualBackend {
    devices: Vec<DeviceInfo>,
    present: bool,
    open: bool,
    buffer_frames: u32,
    rendered: u64,
    pending: Vec<BackendEvent>,
}

impl VirtualBackend {
    /// 无设备虚拟主机（对齐无 /dev/snd 的 VM）。
    pub fn new_empty() -> Self {
        Self {
            devices: Vec::new(),
            present: false,
            open: false,
            buffer_frames: 0,
            rendered: 0,
            pending: Vec::new(),
        }
    }

    /// 单设备虚拟主机。
    pub fn with_device(id: &str, name: &str, channels: u16, sample_rates: Vec<u32>) -> Self {
        Self {
            devices: vec![DeviceInfo {
                id: id.to_string(),
                name: name.to_string(),
                is_default: true,
                channels,
                sample_rates,
            }],
            present: true,
            open: false,
            buffer_frames: 0,
            rendered: 0,
            pending: Vec::new(),
        }
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    /// 设备插拔注入：present=false 且流打开中 → DeviceLost 事件，
    /// 流随即失效（渲染停止）。
    pub fn set_present(&mut self, present: bool) {
        if self.present && !present && self.open {
            self.pending.push(BackendEvent::DeviceLost(
                "virtual device removed".to_string(),
            ));
            self.open = false;
        }
        self.present = present;
    }

    /// 欠载注入：下一次 poll_events 返回 Underrun。
    pub fn inject_underrun(&mut self, frames: u32) {
        self.pending.push(BackendEvent::Underrun { frames });
    }

    /// 时钟推进注入：渲染 n 个缓冲量子（设备在场且流打开时生效）。
    pub fn render_callbacks(&mut self, n: u32) {
        if self.open && self.present {
            self.rendered = self
                .rendered
                .saturating_add(n as u64 * self.buffer_frames as u64);
        }
    }
}

impl AudioBackend for VirtualBackend {
    fn enumerate_output_devices(&self) -> AudioResult<Vec<DeviceInfo>> {
        if self.present {
            Ok(self.devices.clone())
        } else {
            Ok(Vec::new())
        }
    }

    fn default_output_device(&self) -> AudioResult<DeviceInfo> {
        if !self.present {
            return Err(AudioError::no_device("virtual host has no output device"));
        }
        self.devices
            .iter()
            .find(|d| d.is_default)
            .or_else(|| self.devices.first())
            .cloned()
            .ok_or_else(|| AudioError::no_device("virtual host has no output device"))
    }

    fn open_output(&mut self, device_id: &str, config: &StreamConfig) -> AudioResult<()> {
        config.validate()?;
        if !self.present || !self.devices.iter().any(|d| d.id == device_id) {
            return Err(AudioError::new(
                err::NO_DEVICE,
                format!("virtual device {device_id} not available"),
            ));
        }
        self.open = true;
        self.buffer_frames = config.buffer_frames;
        self.rendered = 0;
        Ok(())
    }

    fn close_output(&mut self) {
        self.open = false;
    }

    fn poll_events(&mut self) -> Vec<BackendEvent> {
        std::mem::take(&mut self.pending)
    }

    fn frames_rendered(&self) -> u64 {
        self.rendered
    }
}
