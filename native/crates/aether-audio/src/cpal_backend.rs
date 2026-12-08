//! cpal 真实后端（0.18.2，Apache-2.0）：设备枚举/默认设备/输出流。
//!
//! 平台后端由 cpal 按 cfg 选择：Linux ALSA、Windows WASAPI、
//! macOS CoreAudio（兼容矩阵见 docs/g15a/A4_AUDIO_PLATFORM.md）。
//! 本 VM 无音频设备（/dev/snd 不存在）：枚举与打开走空/具名错误
//! 路径并实测记录；真实设备行为 NOT VERIFIED。
//!
//! 回调只做两件事：填充静默、累计渲染帧数（原子计数）。混音/解码
//! 属上层，不在本后端伪造。错误回调记录后端错误，poll_events 将
//! DeviceNotAvailable/StreamInvalidated 映射为 DeviceLost 事件。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use crate::backend::{AudioBackend, BackendEvent, DeviceInfo, StreamConfig};
use crate::error::{err, AudioError, AudioResult};

pub struct CpalBackend {
    stream: Option<cpal::Stream>,
    rendered: Arc<AtomicU64>,
    stream_error: Arc<Mutex<Option<String>>>,
}

impl CpalBackend {
    pub fn new() -> Self {
        Self {
            stream: None,
            rendered: Arc::new(AtomicU64::new(0)),
            stream_error: Arc::new(Mutex::new(None)),
        }
    }
}

impl Default for CpalBackend {
    fn default() -> Self {
        Self::new()
    }
}

fn device_info(device: &cpal::Device, default_id: Option<&str>) -> DeviceInfo {
    let id = device
        .id()
        .map(|d| d.to_string())
        .unwrap_or_else(|_| "<unknown-id>".to_string());
    let name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| "<unknown>".to_string());
    let is_default = default_id == Some(id.as_str());
    let channels = device
        .default_output_config()
        .map(|c| c.channels())
        .unwrap_or(0);
    let mut sample_rates: Vec<u32> = Vec::new();
    if let Ok(configs) = device.supported_output_configs() {
        for range in configs {
            for sr in [range.min_sample_rate(), range.max_sample_rate()] {
                if !sample_rates.contains(&sr) {
                    sample_rates.push(sr);
                }
            }
        }
    }
    sample_rates.sort_unstable();
    DeviceInfo {
        id,
        name,
        is_default,
        channels,
        sample_rates,
    }
}

fn map_cpal_error(context: &str, e: cpal::Error) -> AudioError {
    let code = match e.kind() {
        cpal::ErrorKind::DeviceNotAvailable => err::NO_DEVICE,
        cpal::ErrorKind::StreamInvalidated => err::DEVICE_LOST,
        _ => err::STREAM_FAILED,
    };
    AudioError::new(code, format!("{context}: {e}"))
}

impl AudioBackend for CpalBackend {
    fn enumerate_output_devices(&self) -> AudioResult<Vec<DeviceInfo>> {
        let host = cpal::default_host();
        let default_id = host
            .default_output_device()
            .and_then(|d| d.id().ok())
            .map(|d| d.to_string());
        let devices = host
            .output_devices()
            .map_err(|e| map_cpal_error("enumerate output devices", e))?;
        Ok(devices
            .map(|d| device_info(&d, default_id.as_deref()))
            .collect())
    }

    fn default_output_device(&self) -> AudioResult<DeviceInfo> {
        let host = cpal::default_host();
        let device = host
            .default_output_device()
            .ok_or_else(|| AudioError::no_device("cpal: no default output device"))?;
        let id = device.id().ok().map(|d| d.to_string());
        Ok(device_info(&device, id.as_deref()))
    }

    fn open_output(&mut self, device_id: &str, config: &StreamConfig) -> AudioResult<()> {
        config.validate()?;
        self.close_output();
        let host = cpal::default_host();
        let devices = host
            .output_devices()
            .map_err(|e| map_cpal_error("enumerate output devices", e))?;
        let mut target: Option<cpal::Device> = None;
        for device in devices {
            if device.id().map(|d| d.to_string()).ok().as_deref() == Some(device_id) {
                target = Some(device);
                break;
            }
        }
        let device = match target {
            Some(d) => d,
            None => {
                // 默认设备可能不出现在枚举中（ALSA 无声卡时
                // alsa:default 为幻影默认）：id 匹配时直接以默认
                // 设备对象建流，让后端给出真实建流错误。
                let default = host
                    .default_output_device()
                    .filter(|d| d.id().map(|i| i.to_string()).ok().as_deref() == Some(device_id));
                match default {
                    Some(d) => d,
                    None => {
                        return Err(AudioError::no_device(format!(
                            "cpal: device {device_id} not found"
                        )))
                    }
                }
            }
        };
        let stream_config = cpal::StreamConfig {
            channels: config.channels,
            sample_rate: config.sample_rate,
            buffer_size: cpal::BufferSize::Fixed(config.buffer_frames),
        };
        let rendered = Arc::clone(&self.rendered);
        let channels = config.channels as u64;
        let error_slot = Arc::clone(&self.stream_error);
        let stream = device
            .build_output_stream(
                stream_config,
                move |data: &mut [f32], _info: &cpal::OutputCallbackInfo| {
                    for sample in data.iter_mut() {
                        *sample = 0.0;
                    }
                    let frames = (data.len() as u64).checked_div(channels).unwrap_or(0);
                    rendered.fetch_add(frames, Ordering::Relaxed);
                },
                move |e: cpal::Error| {
                    if let Ok(mut slot) = error_slot.lock() {
                        *slot = Some(e.to_string());
                    }
                },
                None,
            )
            .map_err(|e| map_cpal_error("build output stream", e))?;
        stream
            .play()
            .map_err(|e| map_cpal_error("play output stream", e))?;
        self.rendered.store(0, Ordering::Relaxed);
        if let Ok(mut slot) = self.stream_error.lock() {
            *slot = None;
        }
        self.stream = Some(stream);
        Ok(())
    }

    fn close_output(&mut self) {
        if let Some(stream) = self.stream.take() {
            let _ = stream.pause();
            drop(stream);
        }
    }

    fn poll_events(&mut self) -> Vec<BackendEvent> {
        let taken = self
            .stream_error
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        match taken {
            Some(message) => vec![BackendEvent::DeviceLost(message)],
            None => Vec::new(),
        }
    }

    fn frames_rendered(&self) -> u64 {
        self.rendered.load(Ordering::Relaxed)
    }
}
