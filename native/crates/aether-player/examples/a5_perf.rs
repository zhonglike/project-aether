//! A5 Q-07 性能测量（VM CPU 口径，诚实登记）。
//!
//! 环境：1.5 核配额 VM、无 GPU。预登记目标（#47 Q-07）：1080p P95
//! ≤16.7ms / 最低 ≤33.3ms——GPU 帧时间在本机 NOT VERIFIED、不可评估，
//! 本程序只测 CPU 侧分量（场景加载深校验、ECS 镜像+RenderScene 构建、
//! 物理固定步、VN 推进+文本 shaping），原始样本全量落盘，不挑样本。
//! SwiftShader/软件渲染不作 GPU 证据（HF-16），本程序不跑渲染提交。
//!
//! 用法：cargo run --release --offline -p aether-player --example a5_perf
//! 输出：docs/evidence/g15a-a5/perf-raw.json + stdout 摘要。

use std::path::PathBuf;
use std::time::Instant;

use aether_assets::{collect_scene_asset_refs, AssetStore};
use aether_core_types::{canonical_stringify, parse_json, Value};
use aether_ecs::EcsMirror;
use aether_physics::PhysicsWorld;
use aether_render::scene::RenderScene;
use aether_render::text::TextEngine;
use aether_scene::load_scene_into;
use aether_vn::{VnRuntime, VnRuntimeOptions};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("repo root")
}

fn rss_kb() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("VmHWM:"))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse().ok())
        })
        .unwrap_or(0)
}

/// 计时闭包 n 次，返回每次毫秒原始样本（不丢弃、不预热剔除——首样本
/// 含冷缓存，如实保留并在摘要中单列 first）。
fn samples_ms(n: usize, mut f: impl FnMut()) -> Vec<f64> {
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let t = Instant::now();
        f();
        out.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    out
}

fn summarize(name: &str, samples: &[f64]) -> Value {
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let pct = |p: f64| -> f64 {
        let idx = ((sorted.len() as f64) * p).ceil() as usize;
        sorted[idx.saturating_sub(1).min(sorted.len() - 1)]
    };
    let mean = samples.iter().sum::<f64>() / samples.len() as f64;
    eprintln!(
        "{name}: n={} first={:.3}ms mean={:.3} p50={:.3} p95={:.3} p99={:.3} max={:.3}",
        samples.len(),
        samples[0],
        mean,
        pct(0.50),
        pct(0.95),
        pct(0.99),
        sorted[sorted.len() - 1]
    );
    parse_json(&format!(
        r#"{{"name":{name:?},"n":{},"firstMs":{},"meanMs":{},"p50Ms":{},"p95Ms":{},"p99Ms":{},"maxMs":{},"rawMs":{}}}"#,
        samples.len(),
        samples[0],
        mean,
        pct(0.50),
        pct(0.95),
        pct(0.99),
        sorted[sorted.len() - 1],
        canonical_stringify(&Value::Array(
            samples
                .iter()
                .map(|v| parse_json(&format!("{v}")).unwrap_or(Value::Null))
                .collect()
        ))
    ))
    .expect("summary json")
}

/// 样本场景引用 hero/robot 等资产 id 但无 contentHash、且资产字节不在
/// 场景文件内（A4 证据：glTF 解码未实现）。CPU 帧测量注册占位字节使
/// lease/RenderScene 构建走真实路径；占位不冒充真实资产解码成本，
/// 规模登记中明示。首跑未注册直接 load_scene_assets 以 ASSET_MISSING
/// panic（失败记录保留于 A5 报告）。
fn registered_store(scene: &Value) -> AssetStore {
    let mut store = AssetStore::new();
    for r in collect_scene_asset_refs(scene) {
        store
            .register(&r.asset_id, b"a5-perf-placeholder-asset-bytes")
            .expect("register placeholder asset");
    }
    store
}

fn load_sample(rel: &str) -> Value {
    let text = std::fs::read_to_string(repo_root().join(rel)).expect("sample readable");
    parse_json(&text).expect("sample parses")
}

fn entity_count(scene: &Value) -> usize {
    scene
        .get("entities")
        .and_then(|e| e.as_object())
        .map(|m| m.len())
        .unwrap_or(0)
}

fn main() {
    let rss_start = rss_kb();
    let mut results: Vec<Value> = Vec::new();
    let mut scales: Vec<String> = Vec::new();

    // ---- 切片 A 冒险：真实 g3 样本场景 ----
    let adv_raw = load_sample("samples/g3-animation/play/scenes/scene1.json");
    scales.push(format!(
        "adventure=g3-animation scene1 entities={}",
        entity_count(&adv_raw)
    ));
    let load_samples = samples_ms(30, || {
        let mut live = parse_json(
            r#"{"formatVersion":2,"sceneId":"empty","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"#,
        )
        .unwrap();
        let _ = load_scene_into(&mut live, &adv_raw).expect("adv load");
        std::hint::black_box(&live);
    });
    results.push(summarize("adventure.loadDeepValidate", &load_samples));

    let mut adv_live = parse_json(
        r#"{"formatVersion":2,"sceneId":"empty","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"#,
    )
    .unwrap();
    load_scene_into(&mut adv_live, &adv_raw).expect("adv load once");
    let cpu_frame = samples_ms(200, || {
        let mirror = EcsMirror::from_scene(&adv_live).expect("mirror");
        let mut store = registered_store(&adv_live);
        let lease = store.load_scene_assets(&adv_live).expect("lease");
        let (rs, _report) = RenderScene::build(&mirror, &lease, &mut store);
        std::hint::black_box(rs.bounds);
    });
    results.push(summarize(
        "adventure.cpuFrameMirrorRenderSceneBuild",
        &cpu_frame,
    ));

    // 物理固定步：冒险场景 + 100 动态探针箱（登记规模）
    let mut phys_scene = adv_live.clone();
    if let Some(Value::Object(entities)) = phys_scene.get_mut("entities") {
        for i in 0..100 {
            let x = (i % 10) as f64 - 5.0;
            let z = (i / 10) as f64 - 5.0;
            let y = 2.0 + (i % 5) as f64;
            entities.insert(
                format!("probe{i}"),
                parse_json(&format!(
                    r#"{{"id":"probe{i}","name":"probe{i}","parentId":null,"tags":[],"components":{{"Transform":{{"position":{{"x":{x},"y":{y},"z":{z}}},"rotation":{{"x":0,"y":0,"z":0}},"scale":{{"x":1,"y":1,"z":1}}}},"Collider":{{"shape":"box","size":{{"x":1,"y":1,"z":1}},"isTrigger":false}},"Rigidbody":{{"mass":1,"kinematic":false}}}}}}"#
                ))
                .unwrap(),
            );
        }
    }
    scales.push("adventurePhysics=scene+100 dynamic probes; cpuFrameAssets=placeholder-registered (no decode)".to_string());
    let mut world = PhysicsWorld::new(aether_physics::Vec3::new(0.0, -9.81, 0.0));
    world.build_from_scene(&phys_scene);
    for _ in 0..60 {
        world.step_fixed();
    }
    let phys = samples_ms(600, || {
        world.step_fixed();
        std::hint::black_box(world.step_count());
    });
    results.push(summarize("adventure.physicsStepFixed100Bodies", &phys));

    // ---- 切片 B Harbor：真实 g5 样本场景 ----
    let harbor_raw = load_sample("samples/g5-racing/play/scenes/scene1.json");
    scales.push(format!(
        "harbor=g5-racing scene1 entities={}",
        entity_count(&harbor_raw)
    ));
    let load_samples = samples_ms(30, || {
        let mut live = parse_json(
            r#"{"formatVersion":2,"sceneId":"empty","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"#,
        )
        .unwrap();
        let _ = load_scene_into(&mut live, &harbor_raw).expect("harbor load");
        std::hint::black_box(&live);
    });
    results.push(summarize("harbor.loadDeepValidate", &load_samples));
    let mut harbor_live = parse_json(
        r#"{"formatVersion":2,"sceneId":"empty","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"#,
    )
    .unwrap();
    load_scene_into(&mut harbor_live, &harbor_raw).expect("harbor load once");
    let cpu_frame = samples_ms(200, || {
        let mirror = EcsMirror::from_scene(&harbor_live).expect("mirror");
        let mut store = registered_store(&harbor_live);
        let lease = store.load_scene_assets(&harbor_live).expect("lease");
        let (rs, _report) = RenderScene::build(&mirror, &lease, &mut store);
        std::hint::black_box(rs.bounds);
    });
    results.push(summarize(
        "harbor.cpuFrameMirrorRenderSceneBuild",
        &cpu_frame,
    ));
    let mut hworld = PhysicsWorld::new(aether_physics::Vec3::new(0.0, -9.81, 0.0));
    hworld.build_from_scene(&harbor_live);
    scales.push(format!("harborPhysics bodies={}", hworld.body_count()));
    for _ in 0..60 {
        hworld.step_fixed();
    }
    let phys = samples_ms(600, || {
        hworld.step_fixed();
        std::hint::black_box(hworld.step_count());
    });
    results.push(summarize("harbor.physicsStepFixed", &phys));

    // ---- 切片 C VN《潮汐信》：加载校验 + 推进帧 + 文本 shaping ----
    let story = load_sample("samples/vn-letters-of-the-tide/story.json");
    let load_samples = samples_ms(30, || {
        let r = aether_vn::validate_story(&story, &aether_vn::VnValidateOptions::default());
        std::hint::black_box(r.ok);
    });
    results.push(summarize("vn.loadValidateStory", &load_samples));

    let vn_frame = samples_ms(200, || {
        let mut rt = VnRuntime::new(
            &story,
            VnRuntimeOptions {
                now: Some(Box::new(|| "2026-12-17T00:00:00.000Z".to_string())),
                initial_read_lines: Vec::new(),
                initial_cgs: Vec::new(),
            },
        );
        rt.start().expect("start");
        for _ in 0..10 {
            let view = rt.view();
            if view.movie_pending {
                rt.end_movie().expect("movie");
            } else if view.choices.is_some() {
                rt.choose(0).expect("choose");
            } else if !rt.is_finished() {
                rt.advance().expect("advance");
            }
        }
        std::hint::black_box(rt.story_state_hash());
    });
    results.push(summarize("vn.cpuFrameStartAdvance10Hash", &vn_frame));

    let font_paths: Vec<PathBuf> = TextEngine::system_font_candidates()
        .into_iter()
        .filter(|p| aether_render::text::font_file_exists(p))
        .collect();
    if font_paths.is_empty() {
        eprintln!("vn.textShape: SKIP no system fonts (recorded)");
        scales.push("vnTextShape=SKIP no fonts".to_string());
    } else {
        let mut text = TextEngine::from_font_files(
            &font_paths,
            aether_render::text::GlyphCache::new(1024, 4 << 20),
        )
        .expect("text engine");
        let shape = samples_ms(200, || {
            let s = text
                .shape("潮汐信：以太引擎原生运行时文本帧测量", "", 16.0)
                .expect("shape");
            std::hint::black_box(s.glyphs.len());
        });
        results.push(summarize("vn.textShapeLine", &shape));
    }

    let rss_end = rss_kb();
    eprintln!("RSS VmHWM start={rss_start}KB end={rss_end}KB");
    let evidence = parse_json(&format!(
        r#"{{"format":"aether-a5-perf-raw","version":1,
        "environment":{{"host":"VM 1.5-core quota (4 vCPU visible), no GPU","gpuFrame":"NOT VERIFIED - not assessable without GPU host","target":"Q-07 pre-registered 1080p P95 <=16.7ms / min <=33.3ms (GPU frame target, NOT assessed here)","profile":"release","rssStartKb":{rss_start},"rssEndKb":{rss_end}}},
        "scales":{},"results":{}}}"#,
        canonical_stringify(&Value::Array(
            scales.iter().map(|s| Value::String(s.clone())).collect()
        )),
        canonical_stringify(&Value::Array(results))
    ))
    .expect("evidence json");
    let dir = repo_root().join("docs/evidence/g15a-a5");
    std::fs::create_dir_all(&dir).expect("evidence dir");
    std::fs::write(dir.join("perf-raw.json"), canonical_stringify(&evidence))
        .expect("write perf evidence");
    eprintln!("wrote docs/evidence/g15a-a5/perf-raw.json");
}
