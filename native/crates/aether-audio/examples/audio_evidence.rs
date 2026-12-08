//! A4 音频证据生成器：cpal 本机枚举实测 + 虚拟设备故障注入轨迹。
//! 输出重定向入 docs/evidence/g15a-a4/audio/（协调者/CI 可复跑）。

use aether_audio::{
    AudioBackend, AudioEngine, CpalBackend, ReconnectPolicy, StreamConfig, VirtualBackend,
};

fn main() {
    let config = StreamConfig {
        sample_rate: 48_000,
        channels: 2,
        buffer_frames: 512,
    };

    println!("== cpal backend on this host ==");
    let mut cpal = CpalBackend::new();
    match cpal.enumerate_output_devices() {
        Ok(devices) => {
            println!("enumerate_output_devices: Ok({} devices)", devices.len());
            for d in &devices {
                println!(
                    "  device id={} name={} default={} channels={} sample_rates={:?}",
                    d.id, d.name, d.is_default, d.channels, d.sample_rates
                );
            }
        }
        Err(e) => println!("enumerate_output_devices: Err({e})"),
    }
    match cpal.default_output_device() {
        Ok(d) => {
            println!("default_output_device: Ok({} / {})", d.id, d.name);
            match cpal.open_output(&d.id, &config) {
                Ok(()) => println!("open_output(default): Ok (stream opened)"),
                Err(e) => println!("open_output(default): Err({e})"),
            }
            cpal.close_output();
        }
        Err(e) => println!("default_output_device: Err({e})"),
    }
    match cpal.open_output("aether-nonexistent-device", &config) {
        Ok(()) => println!("open_output(bogus): Ok (unexpected)"),
        Err(e) => println!("open_output(bogus): Err({e})"),
    }
    println!("real audio device: NOT VERIFIED (host has no /dev/snd)");

    println!("\n== virtual device fault-injection trace ==");
    let story = aether_core_types::parse_json(
        r#"{"story":{"node":"ch1_5","flags":{"met":true},"affection":42},"scene":{"sceneId":"vn-room"}}"#,
    )
    .expect("story json");
    let story_hash_before = aether_core_types::state_hash(&story);
    println!("story_hash_before: {story_hash_before}");

    let backend = VirtualBackend::with_device("virt-0", "Virtual Output", 2, vec![44_100, 48_000]);
    let mut engine = AudioEngine::with_policy(
        backend,
        config,
        ReconnectPolicy {
            initial_backoff_ms: 100,
            max_backoff_ms: 400,
            max_attempts: 3,
        },
    )
    .expect("engine");
    engine.start_stream().expect("start");
    engine.set_active_scene("vn-room").expect("scene");
    engine.add_voice("vn-room", "bgm", 48_000, true, 123_456);
    engine.play_voice("bgm").expect("play");
    let audio_hash_start = aether_core_types::state_hash(&engine.snapshot_json());
    println!("audio_snapshot_hash_start: {audio_hash_start}");

    engine.backend_mut().render_callbacks(8);
    let r = engine.tick(100);
    println!(
        "t=100 render 8 quanta: advanced={} state={:?} frames={}",
        r.advanced_frames,
        r.state,
        engine.clock().frames_rendered()
    );
    engine.backend_mut().inject_underrun(1024);
    let r = engine.tick(120);
    println!(
        "t=120 underrun injected: events={:?} underruns={}/{} frames={}",
        r.events,
        engine.clock().underrun_events(),
        engine.clock().underrun_frames(),
        engine.clock().frames_rendered()
    );
    engine.backend_mut().set_present(false);
    for now in [200u64, 300, 500, 900] {
        let r = engine.tick(now);
        println!(
            "t={now} device absent: state={:?} events={:?}",
            r.state, r.events
        );
    }
    let report = engine.set_active_scene("harbor").expect("switch");
    println!(
        "scene switch vn-room->harbor: released voices={} bytes={}",
        report.voices_released, report.bytes_freed
    );
    let audio_hash_after = aether_core_types::state_hash(&engine.snapshot_json());
    let story_hash_after = aether_core_types::state_hash(&story);
    println!("audio_snapshot_hash_after: {audio_hash_after}");
    println!("story_hash_after: {story_hash_after}");
    println!(
        "story_hash_unchanged: {}",
        story_hash_before == story_hash_after
    );
    println!(
        "audio_snapshot_changed: {}",
        audio_hash_start != audio_hash_after
    );
    println!(
        "clock: frames={} position_s={:.6} drift@1000ms={} reconnects={}",
        engine.clock().frames_rendered(),
        engine.clock().position_seconds(),
        engine.clock().drift_frames(1000),
        engine.clock().reconnects()
    );
}
