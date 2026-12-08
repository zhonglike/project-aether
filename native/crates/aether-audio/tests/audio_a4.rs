//! A4 音频虚拟设备测试：时钟推进/缓冲欠载/设备消失注入，证明
//! 音频故障不污染权威/剧情哈希；cpal 真实后端在本机（无设备）
//! 走空/具名错误路径。真实设备行为 NOT VERIFIED。

use aether_audio::{
    err, AudioBackend, AudioEngine, CpalBackend, DeviceState, EngineEvent, OutputClock,
    PlaybackState, ReconnectPolicy, StreamConfig, VirtualBackend,
};

fn config() -> StreamConfig {
    StreamConfig {
        sample_rate: 48_000,
        channels: 2,
        buffer_frames: 512,
    }
}

fn engine_with_device() -> AudioEngine<VirtualBackend> {
    let backend = VirtualBackend::with_device("virt-0", "Virtual Output", 2, vec![44_100, 48_000]);
    AudioEngine::with_policy(
        backend,
        config(),
        ReconnectPolicy {
            initial_backoff_ms: 100,
            max_backoff_ms: 400,
            max_attempts: 3,
        },
    )
    .expect("engine")
}

#[test]
fn clock_model_monotonic_position_and_drift() {
    let mut clock = OutputClock::new(48_000, 512);
    assert_eq!(clock.position_seconds(), 0.0);
    clock.advance_callback(512);
    clock.advance_callback(512);
    assert_eq!(clock.frames_rendered(), 1024);
    assert_eq!(clock.callbacks(), 2);
    let pos = clock.position_seconds();
    assert!((pos - 1024.0 / 48_000.0).abs() < 1e-12);
    // 墙钟 100ms 期望 4800 帧；已渲染 1024 → 漂移 -3776。
    assert_eq!(clock.expected_frames(100), 4800);
    assert_eq!(clock.drift_frames(100), -3776);
    // 缓冲量子时长 = 512/48000 s ≈ 10.667ms。
    assert!((clock.buffer_period_ms() - 10.666_666_7).abs() < 1e-6);
    // 欠载只计数、位置不回退。
    clock.record_underrun(256);
    assert_eq!(clock.frames_rendered(), 1024);
    assert_eq!(clock.underrun_events(), 1);
    assert_eq!(clock.underrun_frames(), 256);
}

#[test]
fn empty_host_start_is_named_no_device() {
    let mut engine = AudioEngine::new(VirtualBackend::new_empty(), config()).expect("engine");
    let devices = engine.refresh_devices().expect("enumerate");
    assert!(devices.is_empty());
    assert_eq!(engine.state(), DeviceState::NoDevice);
    let e = engine.start_stream().expect_err("must fail named");
    assert_eq!(e.code, err::NO_DEVICE);
    assert_eq!(engine.state(), DeviceState::NoDevice);
    assert_eq!(engine.last_error().map(|x| x.code), Some(err::NO_DEVICE));
}

#[test]
fn invalid_config_rejected_named() {
    let bad = StreamConfig {
        sample_rate: 0,
        channels: 2,
        buffer_frames: 512,
    };
    let e = match AudioEngine::new(VirtualBackend::new_empty(), bad) {
        Ok(_) => panic!("invalid config must be rejected"),
        Err(e) => e,
    };
    assert_eq!(e.code, err::INVALID_CONFIG);
}

#[test]
fn streaming_clock_advances_by_buffer_quanta() {
    let mut engine = engine_with_device();
    engine.refresh_devices().expect("enumerate");
    assert_eq!(engine.state(), DeviceState::Ready);
    engine.start_stream().expect("start");
    assert_eq!(engine.state(), DeviceState::Streaming);
    engine.backend_mut().render_callbacks(10);
    let report = engine.tick(100);
    assert_eq!(report.advanced_frames, 5120);
    assert_eq!(engine.clock().frames_rendered(), 5120);
    // 无新渲染时 tick 不前进。
    let report = engine.tick(110);
    assert_eq!(report.advanced_frames, 0);
    assert_eq!(engine.clock().frames_rendered(), 5120);
}

#[test]
fn underrun_injection_counted_stream_survives() {
    let mut engine = engine_with_device();
    engine.start_stream().expect("start");
    engine.backend_mut().render_callbacks(4);
    engine.tick(50);
    engine.backend_mut().inject_underrun(512);
    engine.backend_mut().render_callbacks(2);
    let report = engine.tick(60);
    assert!(report
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::Underrun { frames: 512 })));
    assert_eq!(engine.clock().underrun_events(), 1);
    assert_eq!(engine.clock().underrun_frames(), 512);
    assert_eq!(engine.state(), DeviceState::Streaming);
    // 欠载后位置继续单调前进。
    assert_eq!(engine.clock().frames_rendered(), 6 * 512);
}

#[test]
fn device_loss_reconnect_with_backoff() {
    let mut engine = engine_with_device();
    engine.start_stream().expect("start");
    engine.backend_mut().render_callbacks(2);
    engine.tick(1_000);
    // 设备消失。
    engine.backend_mut().set_present(false);
    let report = engine.tick(1_100);
    assert!(report
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::DeviceLost { .. })));
    assert_eq!(
        report.state,
        DeviceState::Reconnecting {
            attempt: 1,
            retry_at_ms: 1_200
        }
    );
    // 退避未到：不尝试重连。
    let report = engine.tick(1_150);
    assert_eq!(
        report.state,
        DeviceState::Reconnecting {
            attempt: 1,
            retry_at_ms: 1_200
        }
    );
    // 到点尝试：设备仍缺席 → 失败并排下一次（退避 200ms）。
    let report = engine.tick(1_200);
    assert!(report.events.iter().any(|e| matches!(
        e,
        EngineEvent::ReconnectFailed {
            attempt: 1,
            code: err::NO_DEVICE
        }
    )));
    assert_eq!(
        report.state,
        DeviceState::Reconnecting {
            attempt: 2,
            retry_at_ms: 1_400
        }
    );
    // 设备回来，下一次尝试成功；时钟累计保留并记 reconnects。
    engine.backend_mut().set_present(true);
    let report = engine.tick(1_400);
    assert!(report
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::Reconnected { attempt: 2 })));
    assert_eq!(engine.state(), DeviceState::Streaming);
    assert_eq!(engine.clock().reconnects(), 1);
    assert_eq!(engine.clock().frames_rendered(), 1024);
    engine.backend_mut().render_callbacks(1);
    engine.tick(1_500);
    assert_eq!(engine.clock().frames_rendered(), 1536);
}

#[test]
fn reconnect_exhaustion_gives_up_named() {
    let mut engine = engine_with_device();
    engine.start_stream().expect("start");
    engine.backend_mut().set_present(false);
    engine.tick(0); // Lost → Reconnecting{1,100}
    engine.tick(100); // fail 1 → {2,300}
    engine.tick(300); // fail 2 → {3,700}（退避 400 封顶）
    let report = engine.tick(700); // fail 3 = max_attempts → GaveUp
    assert!(report.events.iter().any(|e| matches!(
        e,
        EngineEvent::GaveUp {
            code: err::DEVICE_LOST
        }
    )));
    assert_eq!(engine.state(), DeviceState::NoDevice);
    assert_eq!(engine.last_error().map(|x| x.code), Some(err::DEVICE_LOST));
}

#[test]
fn scene_switch_releases_previous_scene_resources() {
    let mut engine = engine_with_device();
    engine.start_stream().expect("start");
    engine.set_active_scene("harbor").expect("scene");
    engine.add_voice("harbor", "bgm", 48_000, true, 1_000_000);
    engine.add_voice("harbor", "se-wave", 4_800, false, 20_000);
    assert_eq!(engine.scene_stats("harbor"), Some((2, 1_020_000)));
    let report = engine.set_active_scene("vn-room").expect("switch");
    assert_eq!(report.voices_released, 2);
    assert_eq!(report.bytes_freed, 1_020_000);
    assert_eq!(engine.scene_stats("harbor"), None);
    assert_eq!(engine.active_scene(), Some("vn-room"));
    // 释放不存在场景具名拒绝。
    let e = engine.release_scene("harbor").expect_err("gone");
    assert_eq!(e.code, err::UNKNOWN_SCENE);
    // 同场景重复 set 不释放。
    engine.add_voice("vn-room", "voice-line", 96_000, false, 50_000);
    let report = engine.set_active_scene("vn-room").expect("same");
    assert_eq!(report.voices_released, 0);
    assert_eq!(engine.scene_stats("vn-room"), Some((1, 50_000)));
}

#[test]
fn voice_playback_advances_and_loops_or_stops() {
    let mut engine = engine_with_device();
    engine.start_stream().expect("start");
    engine.set_active_scene("s").expect("scene");
    engine.add_voice("s", "loop-bgm", 1024, true, 100);
    engine.add_voice("s", "oneshot", 1024, false, 100);
    // 未知 voice 具名拒绝。
    let e = engine.play_voice("nope").expect_err("unknown");
    assert_eq!(e.code, err::UNKNOWN_VOICE);
    engine.play_voice("loop-bgm").expect("play");
    engine.play_voice("oneshot").expect("play");
    engine.backend_mut().render_callbacks(3); // 1536 帧
    engine.tick(50);
    // 循环 voice 回绕到 512；一次性 voice 停在末尾并 Stopped。
    assert_eq!(
        engine.voice_state("loop-bgm"),
        Some((PlaybackState::Playing, 512))
    );
    assert_eq!(
        engine.voice_state("oneshot"),
        Some((PlaybackState::Stopped, 1024))
    );
    // 暂停后不再前进。
    engine.pause_voice("loop-bgm").expect("pause");
    engine.backend_mut().render_callbacks(2);
    engine.tick(60);
    assert_eq!(
        engine.voice_state("loop-bgm"),
        Some((PlaybackState::Paused, 512))
    );
    // 停流后 play 具名拒绝。
    engine.stop_stream();
    let e = engine.play_voice("loop-bgm").expect_err("not streaming");
    assert_eq!(e.code, err::NOT_STREAMING);
}

/// 核心隔离证明：音频故障全流程（欠载/设备消失/重连耗尽/场景
/// 切换释放）前后，剧情文档的权威哈希（core-types state_hash）
/// 逐字不变；同时音频快照哈希确实变化（证明非空转）。
#[test]
fn audio_faults_never_pollute_story_hash() {
    let story = aether_core_types::parse_json(
        r#"{"story":{"node":"ch1_5","flags":{"met":true,"rain":false},"affection":42,"ending":null},"scene":{"sceneId":"vn-room"}}"#,
    )
    .expect("story json");
    let story_hash_before = aether_core_types::state_hash(&story);
    let story_canonical_before = aether_core_types::canonical_stringify(&story);

    let mut engine = engine_with_device();
    engine.start_stream().expect("start");
    engine.set_active_scene("vn-room").expect("scene");
    engine.add_voice("vn-room", "bgm", 48_000, true, 123_456);
    engine.play_voice("bgm").expect("play");
    let audio_hash_start = aether_core_types::state_hash(&engine.snapshot_json());

    // 故障注入全流程。
    engine.backend_mut().render_callbacks(8);
    engine.tick(100);
    engine.backend_mut().inject_underrun(1024);
    engine.tick(120);
    engine.backend_mut().set_present(false);
    engine.tick(200);
    engine.tick(300);
    engine.tick(500);
    engine.tick(900); // 重连耗尽 → NoDevice
    assert_eq!(engine.state(), DeviceState::NoDevice);
    let report = engine.set_active_scene("harbor").expect("switch");
    assert_eq!(report.bytes_freed, 123_456);

    // 剧情哈希不变；剧情文档不含任何音频域字段。
    assert_eq!(aether_core_types::state_hash(&story), story_hash_before);
    assert_eq!(
        aether_core_types::canonical_stringify(&story),
        story_canonical_before
    );
    for audio_field in ["underrun", "framesRendered", "deviceState", "bufferBytes"] {
        assert!(
            !story_canonical_before.contains(audio_field),
            "story doc must not contain audio field {audio_field}"
        );
    }
    // 音频快照确实变了（隔离证明非空转）。
    let audio_hash_after = aether_core_types::state_hash(&engine.snapshot_json());
    assert_ne!(audio_hash_start, audio_hash_after);
    // 依赖面：audio 只依赖 core-types（无 vn/authority 边）。
    assert_eq!(aether_audio::dependency_names(), vec!["aether-core-types"]);
}

/// cpal 真实后端：本机枚举不得 panic；结果为 Ok(列表) 或具名
/// 错误；默认设备与打开尝试同理。本 VM 无设备，预期空/具名失败
/// （实测记录入 docs/evidence/g15a-a4/audio/）。
#[test]
fn cpal_backend_enumeration_never_panics() {
    let mut backend = CpalBackend::new();
    match backend.enumerate_output_devices() {
        Ok(devices) => {
            for d in &devices {
                assert!(!d.name.is_empty());
            }
            if devices.is_empty() {
                let e = backend.default_output_device().expect_err("no device");
                assert_eq!(e.code, err::NO_DEVICE);
            }
        }
        Err(e) => {
            assert!(
                [err::NO_DEVICE, err::STREAM_FAILED, err::BACKEND_ERROR].contains(&e.code),
                "named error expected, got {}",
                e.code
            );
        }
    }
    // 打开不存在的设备具名失败（不 panic）。
    let e = backend
        .open_output("aether-nonexistent-device", &config())
        .expect_err("bogus device");
    assert_eq!(e.code, err::NO_DEVICE);
    backend.close_output();
    assert_eq!(backend.frames_rendered(), 0);
}
