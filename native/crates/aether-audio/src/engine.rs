//! 音频引擎：设备状态机（枚举/流式/丢失/重连退避）、播放状态、
//! 场景音频资源生命周期。
//!
//! 播放状态与 VN 剧情状态分离（#50 A4 硬口径）：本模块的
//! [`Voice`]/[`PlaybackState`] 只含音频域字段（位置帧/增益/循环），
//! 不引用任何剧情类型；剧情状态在 aether-vn，本 crate 不依赖它
//! （check-deps.py 方向检查）。设备故障（欠载/丢失/重连失败）只
//! 改本引擎状态，权威/剧情哈希由 aether-core-types 的 state_hash
//! 对剧情文档计算，音频路径无从触及——隔离由集成测试以哈希
//! 不变性证明（tests/audio_a4.rs）。

use aether_core_types::{Map, Value};

use crate::backend::{AudioBackend, BackendEvent, DeviceInfo, StreamConfig};
use crate::clock::OutputClock;
use crate::error::{err, AudioError, AudioResult};

/// 设备状态机状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceState {
    /// 无可用输出设备。
    NoDevice,
    /// 有设备、未开流。
    Ready,
    /// 输出流运行中。
    Streaming,
    /// 设备刚丢失（瞬时态，tick 内转入 Reconnecting）。
    Lost,
    /// 重连退避中：attempt 从 1 计，retry_at_ms 为注入时钟口径。
    Reconnecting { attempt: u32, retry_at_ms: u64 },
}

impl DeviceState {
    pub fn name(&self) -> &'static str {
        match self {
            DeviceState::NoDevice => "NoDevice",
            DeviceState::Ready => "Ready",
            DeviceState::Streaming => "Streaming",
            DeviceState::Lost => "Lost",
            DeviceState::Reconnecting { .. } => "Reconnecting",
        }
    }
}

/// 重连策略：指数退避封顶 + 最大尝试次数（耗尽后具名放弃）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReconnectPolicy {
    pub initial_backoff_ms: u64,
    pub max_backoff_ms: u64,
    pub max_attempts: u32,
}

impl Default for ReconnectPolicy {
    fn default() -> Self {
        Self {
            initial_backoff_ms: 100,
            max_backoff_ms: 5_000,
            max_attempts: 5,
        }
    }
}

impl ReconnectPolicy {
    /// 第 attempt 次（1 起）重试前的退避毫秒：initial * 2^(attempt-1)，封顶。
    pub fn backoff_ms(&self, attempt: u32) -> u64 {
        let shift = attempt.saturating_sub(1).min(20);
        self.initial_backoff_ms
            .saturating_mul(1u64 << shift)
            .min(self.max_backoff_ms)
    }
}

/// 播放状态（纯音频域：与剧情状态类型层面隔离）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaybackState {
    Playing,
    Paused,
    Stopped,
}

/// 一个播放 voice（场景音频资源的基本单位）。
#[derive(Debug, Clone, PartialEq)]
pub struct Voice {
    pub id: String,
    pub state: PlaybackState,
    pub position_frames: u64,
    pub length_frames: u64,
    pub looped: bool,
    pub gain: f32,
    pub buffer_bytes: usize,
}

/// 场景音频资源集合（场景切换时整组释放）。
#[derive(Debug, Clone, PartialEq)]
pub struct SceneAudio {
    pub scene_id: String,
    pub voices: Vec<Voice>,
}

impl SceneAudio {
    pub fn buffer_bytes(&self) -> usize {
        self.voices.iter().map(|v| v.buffer_bytes).sum()
    }
}

/// 场景资源释放报告。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReleaseReport {
    pub voices_released: usize,
    pub bytes_freed: usize,
}

/// tick 产生的引擎事件（证据与测试按此断言状态轨迹）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineEvent {
    Underrun { frames: u32 },
    DeviceLost { message: String },
    ReconnectScheduled { attempt: u32, retry_at_ms: u64 },
    Reconnected { attempt: u32 },
    ReconnectFailed { attempt: u32, code: &'static str },
    GaveUp { code: &'static str },
}

/// 一次 tick 的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickReport {
    pub events: Vec<EngineEvent>,
    pub state: DeviceState,
    /// 本 tick 内时钟前进的帧数。
    pub advanced_frames: u64,
}

pub struct AudioEngine<B: AudioBackend> {
    backend: B,
    config: StreamConfig,
    state: DeviceState,
    clock: OutputClock,
    policy: ReconnectPolicy,
    opened_device: Option<String>,
    synced_frames: u64,
    last_error: Option<AudioError>,
    active_scene: Option<String>,
    scenes: Vec<SceneAudio>,
}

impl<B: AudioBackend> AudioEngine<B> {
    pub fn new(backend: B, config: StreamConfig) -> AudioResult<Self> {
        Self::with_policy(backend, config, ReconnectPolicy::default())
    }

    pub fn with_policy(
        backend: B,
        config: StreamConfig,
        policy: ReconnectPolicy,
    ) -> AudioResult<Self> {
        config.validate()?;
        Ok(Self {
            backend,
            config,
            state: DeviceState::NoDevice,
            clock: OutputClock::new(config.sample_rate, config.buffer_frames),
            policy,
            opened_device: None,
            synced_frames: 0,
            last_error: None,
            active_scene: None,
            scenes: Vec::new(),
        })
    }

    pub fn state(&self) -> DeviceState {
        self.state
    }
    pub fn clock(&self) -> &OutputClock {
        &self.clock
    }
    pub fn last_error(&self) -> Option<&AudioError> {
        self.last_error.as_ref()
    }
    pub fn active_scene(&self) -> Option<&str> {
        self.active_scene.as_deref()
    }
    pub fn backend(&self) -> &B {
        &self.backend
    }
    pub fn backend_mut(&mut self) -> &mut B {
        &mut self.backend
    }

    /// 刷新设备枚举：非流式态下据枚举结果更新 NoDevice/Ready。
    pub fn refresh_devices(&mut self) -> AudioResult<Vec<DeviceInfo>> {
        let devices = self.backend.enumerate_output_devices()?;
        match self.state {
            DeviceState::NoDevice | DeviceState::Ready => {
                self.state = if devices.is_empty() {
                    DeviceState::NoDevice
                } else {
                    DeviceState::Ready
                };
            }
            _ => {}
        }
        Ok(devices)
    }

    /// 打开默认输出设备并进入 Streaming；无设备具名失败且状态落
    /// NoDevice（不 panic、不伪造成功）。
    pub fn start_stream(&mut self) -> AudioResult<()> {
        let device = match self.backend.default_output_device() {
            Ok(d) => d,
            Err(e) => {
                self.state = DeviceState::NoDevice;
                self.last_error = Some(e.clone());
                return Err(e);
            }
        };
        self.open_on(&device.id)
    }

    fn open_on(&mut self, device_id: &str) -> AudioResult<()> {
        match self.backend.open_output(device_id, &self.config) {
            Ok(()) => {
                self.opened_device = Some(device_id.to_string());
                self.synced_frames = 0;
                self.state = DeviceState::Streaming;
                self.last_error = None;
                Ok(())
            }
            Err(e) => {
                self.state = if e.code == err::NO_DEVICE {
                    DeviceState::NoDevice
                } else {
                    DeviceState::Ready
                };
                self.last_error = Some(e.clone());
                Err(e)
            }
        }
    }

    /// 停止输出流（保留时钟累计与场景资源）。
    pub fn stop_stream(&mut self) {
        self.backend.close_output();
        self.opened_device = None;
        self.state = match self.backend.enumerate_output_devices() {
            Ok(devices) if !devices.is_empty() => DeviceState::Ready,
            _ => DeviceState::NoDevice,
        };
    }

    /// 推进引擎：消费后端事件、同步时钟、驱动重连、推进 voice 位置。
    /// now_ms 为注入时钟（单调毫秒），保证重连轨迹确定性可测。
    pub fn tick(&mut self, now_ms: u64) -> TickReport {
        let mut events = Vec::new();
        for event in self.backend.poll_events() {
            match event {
                BackendEvent::Underrun { frames } => {
                    self.clock.record_underrun(frames as u64);
                    events.push(EngineEvent::Underrun { frames });
                }
                BackendEvent::DeviceLost(message) => {
                    events.push(EngineEvent::DeviceLost { message });
                    self.backend.close_output();
                    self.opened_device = None;
                    self.state = DeviceState::Lost;
                    let retry_at_ms = now_ms.saturating_add(self.policy.backoff_ms(1));
                    self.state = DeviceState::Reconnecting {
                        attempt: 1,
                        retry_at_ms,
                    };
                    events.push(EngineEvent::ReconnectScheduled {
                        attempt: 1,
                        retry_at_ms,
                    });
                }
            }
        }

        if let DeviceState::Reconnecting {
            attempt,
            retry_at_ms,
        } = self.state
        {
            if now_ms >= retry_at_ms {
                match self.try_reconnect() {
                    Ok(()) => {
                        self.clock.record_reconnect();
                        events.push(EngineEvent::Reconnected { attempt });
                    }
                    Err(e) => {
                        events.push(EngineEvent::ReconnectFailed {
                            attempt,
                            code: e.code,
                        });
                        self.last_error = Some(e);
                        if attempt >= self.policy.max_attempts {
                            self.state = DeviceState::NoDevice;
                            self.last_error = Some(AudioError::new(
                                err::DEVICE_LOST,
                                format!(
                                    "device lost; reconnect exhausted after {attempt} attempts"
                                ),
                            ));
                            events.push(EngineEvent::GaveUp {
                                code: err::DEVICE_LOST,
                            });
                        } else {
                            let next = attempt + 1;
                            let next_retry = now_ms.saturating_add(self.policy.backoff_ms(next));
                            self.state = DeviceState::Reconnecting {
                                attempt: next,
                                retry_at_ms: next_retry,
                            };
                            events.push(EngineEvent::ReconnectScheduled {
                                attempt: next,
                                retry_at_ms: next_retry,
                            });
                        }
                    }
                }
            }
        }

        let mut advanced = 0u64;
        if self.state == DeviceState::Streaming {
            let rendered = self.backend.frames_rendered();
            if rendered > self.synced_frames {
                advanced = rendered - self.synced_frames;
                self.synced_frames = rendered;
                self.clock.advance_callback(advanced);
                self.advance_voices(advanced);
            }
        }

        TickReport {
            events,
            state: self.state,
            advanced_frames: advanced,
        }
    }

    fn try_reconnect(&mut self) -> AudioResult<()> {
        let device = self.backend.default_output_device()?;
        self.backend.open_output(&device.id, &self.config)?;
        self.opened_device = Some(device.id);
        self.synced_frames = 0;
        self.state = DeviceState::Streaming;
        self.last_error = None;
        Ok(())
    }

    // ---- 场景音频资源 ----

    fn scene_mut(&mut self, scene_id: &str) -> &mut SceneAudio {
        if let Some(pos) = self.scenes.iter().position(|s| s.scene_id == scene_id) {
            &mut self.scenes[pos]
        } else {
            self.scenes.push(SceneAudio {
                scene_id: scene_id.to_string(),
                voices: Vec::new(),
            });
            self.scenes.last_mut().expect("scene just pushed")
        }
    }

    pub fn scene_stats(&self, scene_id: &str) -> Option<(usize, usize)> {
        self.scenes
            .iter()
            .find(|s| s.scene_id == scene_id)
            .map(|s| (s.voices.len(), s.buffer_bytes()))
    }

    /// 切换活动场景：旧场景音频资源整组释放，返回释放报告。
    pub fn set_active_scene(&mut self, scene_id: &str) -> AudioResult<ReleaseReport> {
        let mut report = ReleaseReport {
            voices_released: 0,
            bytes_freed: 0,
        };
        if let Some(prev) = self.active_scene.clone() {
            if prev != scene_id {
                report = self.release_scene(&prev)?;
            }
        }
        self.scene_mut(scene_id);
        self.active_scene = Some(scene_id.to_string());
        Ok(report)
    }

    /// 释放指定场景的全部音频资源（voice 与缓冲计数清零）。
    pub fn release_scene(&mut self, scene_id: &str) -> AudioResult<ReleaseReport> {
        let pos = self
            .scenes
            .iter()
            .position(|s| s.scene_id == scene_id)
            .ok_or_else(|| {
                AudioError::new(
                    err::UNKNOWN_SCENE,
                    format!("scene {scene_id} has no audio resources"),
                )
            })?;
        let scene = self.scenes.remove(pos);
        if self.active_scene.as_deref() == Some(scene_id) {
            self.active_scene = None;
        }
        Ok(ReleaseReport {
            voices_released: scene.voices.len(),
            bytes_freed: scene.buffer_bytes(),
        })
    }

    // ---- voice 播放控制（纯音频域）----

    pub fn add_voice(
        &mut self,
        scene_id: &str,
        voice_id: &str,
        length_frames: u64,
        looped: bool,
        buffer_bytes: usize,
    ) {
        let scene = self.scene_mut(scene_id);
        scene.voices.push(Voice {
            id: voice_id.to_string(),
            state: PlaybackState::Stopped,
            position_frames: 0,
            length_frames,
            looped,
            gain: 1.0,
            buffer_bytes,
        });
    }

    fn voice_mut(&mut self, voice_id: &str) -> AudioResult<&mut Voice> {
        for scene in &mut self.scenes {
            if let Some(v) = scene.voices.iter_mut().find(|v| v.id == voice_id) {
                return Ok(v);
            }
        }
        Err(AudioError::new(
            err::UNKNOWN_VOICE,
            format!("voice {voice_id} not found"),
        ))
    }

    pub fn play_voice(&mut self, voice_id: &str) -> AudioResult<()> {
        if self.state != DeviceState::Streaming {
            return Err(AudioError::new(
                err::NOT_STREAMING,
                "cannot play voice while output stream is not running",
            ));
        }
        let v = self.voice_mut(voice_id)?;
        v.state = PlaybackState::Playing;
        Ok(())
    }

    pub fn pause_voice(&mut self, voice_id: &str) -> AudioResult<()> {
        let v = self.voice_mut(voice_id)?;
        v.state = PlaybackState::Paused;
        Ok(())
    }

    pub fn stop_voice(&mut self, voice_id: &str) -> AudioResult<()> {
        let v = self.voice_mut(voice_id)?;
        v.state = PlaybackState::Stopped;
        v.position_frames = 0;
        Ok(())
    }

    pub fn seek_voice(&mut self, voice_id: &str, position_frames: u64) -> AudioResult<()> {
        let v = self.voice_mut(voice_id)?;
        v.position_frames = if v.length_frames == 0 {
            0
        } else {
            position_frames.min(v.length_frames)
        };
        Ok(())
    }

    pub fn voice_state(&self, voice_id: &str) -> Option<(PlaybackState, u64)> {
        self.scenes
            .iter()
            .flat_map(|s| s.voices.iter())
            .find(|v| v.id == voice_id)
            .map(|v| (v.state, v.position_frames))
    }

    fn advance_voices(&mut self, frames: u64) {
        for scene in &mut self.scenes {
            for v in &mut scene.voices {
                if v.state != PlaybackState::Playing {
                    continue;
                }
                v.position_frames = v.position_frames.saturating_add(frames);
                if v.length_frames > 0 && v.position_frames >= v.length_frames {
                    if v.looped {
                        v.position_frames %= v.length_frames;
                    } else {
                        v.position_frames = v.length_frames;
                        v.state = PlaybackState::Stopped;
                    }
                }
            }
        }
    }

    /// 音频域状态快照（仅音频字段；供隔离测试证明其与剧情哈希
    /// 分离——本快照永不并入剧情/权威文档）。
    pub fn snapshot_json(&self) -> Value {
        let mut clock = Map::new();
        clock.insert(
            "framesRendered".to_string(),
            Value::Number(self.clock.frames_rendered().into()),
        );
        clock.insert(
            "underrunEvents".to_string(),
            Value::Number(self.clock.underrun_events().into()),
        );
        clock.insert(
            "underrunFrames".to_string(),
            Value::Number(self.clock.underrun_frames().into()),
        );
        clock.insert(
            "reconnects".to_string(),
            Value::Number(self.clock.reconnects().into()),
        );
        let scenes: Vec<Value> = self
            .scenes
            .iter()
            .map(|s| {
                let mut m = Map::new();
                m.insert("sceneId".to_string(), Value::String(s.scene_id.clone()));
                m.insert(
                    "voices".to_string(),
                    Value::Number((s.voices.len() as u64).into()),
                );
                m.insert(
                    "bufferBytes".to_string(),
                    Value::Number((s.buffer_bytes() as u64).into()),
                );
                Value::Object(m)
            })
            .collect();
        let mut root = Map::new();
        root.insert(
            "deviceState".to_string(),
            Value::String(self.state.name().to_string()),
        );
        root.insert("clock".to_string(), Value::Object(clock));
        root.insert("scenes".to_string(), Value::Array(scenes));
        root.insert(
            "activeScene".to_string(),
            self.active_scene
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        Value::Object(root)
    }
}
