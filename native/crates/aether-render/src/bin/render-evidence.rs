//! A4 渲染证据程序：三切片离屏出帧 + 设备丢失恢复证明。
//!
//! 运行（SwiftShader ICD，复用 A1 路径）：
//! VK_ICD_FILENAMES=<chrome>/vk_swiftshader_icd.json \
//!   cargo run -p aether-render --bin render-evidence -- --repo . \
//!   --out docs/evidence/g15a-a4/render
//!
//! 产出：slice-a/b/c PNG + evidence.json（适配器、构建报告、
//! 帧哈希、设备丢失恢复结果）。软件渲染永不作 GPU 证据。

use std::path::{Path, PathBuf};

use aether_assets::AssetStore;
use aether_core_types::{parse_json, sha256_hex, Map, Value};
use aether_ecs::EcsMirror;
use aether_render::scene::{framing_camera, CameraDef, RenderScene};
use aether_render::texture::parse_texture;
use aether_render::Renderer;

const WIDTH: u32 = 640;
const HEIGHT: u32 = 360;

fn num(x: f64) -> Value {
    Value::Number(aether_core_types::Number::from_f64(x).expect("finite"))
}

fn frame_hash(rgba: &[u8]) -> String {
    sha256_hex(rgba)
}

fn register_sample_assets(scene_path: &Path, store: &mut AssetStore) {
    let Some(assets_dir) = scene_path
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.join("assets"))
    else {
        return;
    };
    let index_path = assets_dir.join("index.json");
    let Ok(text) = std::fs::read_to_string(&index_path) else {
        return;
    };
    let Ok(index) = parse_json(&text) else {
        return;
    };
    if let Value::Object(map) = &index {
        for (id, file) in map {
            if let Value::String(file) = file {
                if let Ok(bytes) = std::fs::read(assets_dir.join(file)) {
                    let _ = store.register(id, &bytes);
                }
            }
        }
    }
}

fn load_scene(path: &Path) -> Result<Value, String> {
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    parse_json(&text).map_err(|e| format!("parse {}: {e}", path.display()))
}

fn render_scene_value(
    renderer: &mut Renderer,
    store: &mut AssetStore,
    scene: &Value,
    camera: Option<CameraDef>,
) -> Result<(aether_render::Frame, Value), String> {
    let lease = store
        .load_scene_assets(scene)
        .map_err(|e| format!("load_scene_assets: {e}"))?;
    let mirror = EcsMirror::from_scene(scene).map_err(|e| format!("mirror: {e}"))?;
    let authoritative_before = mirror.authoritative_hash().to_string();
    let state_before = mirror.state_hash();
    let (render_scene, report) = RenderScene::build(&mirror, &lease, store);
    let fingerprint = render_scene.fingerprint();
    let cam = camera
        .or(render_scene.camera)
        .unwrap_or_else(|| framing_camera(render_scene.bounds));
    let upload = renderer
        .upload(render_scene, store)
        .map_err(|e| format!("upload: {e}"))?;
    let frame = renderer
        .render_offscreen(WIDTH, HEIGHT, &cam)
        .map_err(|e| format!("render: {e}"))?;

    // 设备丢失恢复证明：丢弃→重建→再渲染，帧逐字一致且
    // 活世界权威哈希不变（镜像未被渲染层触碰）。
    renderer.simulate_device_loss();
    let lost_render = renderer.render_offscreen(WIDTH, HEIGHT, &cam);
    let recovery = renderer
        .recover(store)
        .map_err(|e| format!("recover: {e}"))?;
    let frame2 = renderer
        .render_offscreen(WIDTH, HEIGHT, &cam)
        .map_err(|e| format!("render after recover: {e}"))?;
    let authoritative_after = mirror.authoritative_hash().to_string();
    let state_after = mirror.state_hash();

    let mut m = Map::new();
    m.insert("fingerprint".into(), Value::String(fingerprint));
    m.insert("drawCount".into(), num(report.draw_count as f64));
    m.insert("meshCount".into(), num(report.mesh_count as f64));
    m.insert("textureCount".into(), num(report.texture_count as f64));
    m.insert("lightCount".into(), num(report.light_count as f64));
    m.insert("missingCount".into(), num(report.missing_count as f64));
    m.insert(
        "issues".into(),
        Value::Array(
            report
                .issues
                .iter()
                .map(|i| {
                    let mut im = Map::new();
                    im.insert("code".into(), Value::String(i.code.to_string()));
                    im.insert(
                        "entity".into(),
                        i.entity.clone().map(Value::String).unwrap_or(Value::Null),
                    );
                    im.insert("message".into(), Value::String(i.message.clone()));
                    Value::Object(im)
                })
                .collect(),
        ),
    );
    m.insert(
        "materialIssues".into(),
        Value::Array(
            report
                .material_issues
                .iter()
                .map(|i| {
                    let mut im = Map::new();
                    im.insert("code".into(), Value::String(i.code.to_string()));
                    im.insert("material".into(), Value::String(i.material.clone()));
                    im.insert("message".into(), Value::String(i.message.clone()));
                    Value::Object(im)
                })
                .collect(),
        ),
    );
    m.insert("uploadDrawCount".into(), num(upload.draw_count as f64));
    m.insert("frameHash".into(), Value::String(frame_hash(&frame.rgba)));
    m.insert(
        "nonBackgroundRatio".into(),
        num(frame.non_background_ratio([0x10, 0x13, 0x18])),
    );
    let mut rec = Map::new();
    rec.insert(
        "renderWhileLostRejected".into(),
        Value::Bool(lost_render.is_err()),
    );
    rec.insert(
        "lostErrorCode".into(),
        Value::String(
            lost_render
                .err()
                .map(|e| e.code.to_string())
                .unwrap_or_default(),
        ),
    );
    rec.insert(
        "deviceGeneration".into(),
        num(recovery.device_generation as f64),
    );
    rec.insert(
        "frameIdenticalAfterRecovery".into(),
        Value::Bool(frame.rgba == frame2.rgba),
    );
    rec.insert(
        "authoritativeHashBefore".into(),
        Value::String(authoritative_before.clone()),
    );
    rec.insert(
        "authoritativeHashAfter".into(),
        Value::String(authoritative_after.clone()),
    );
    rec.insert(
        "authoritativeHashUnchanged".into(),
        Value::Bool(authoritative_before == authoritative_after && state_before == state_after),
    );
    m.insert("deviceLossRecovery".into(), Value::Object(rec));
    // 租约卸载（场景切换顺序演示：渲染资源随租约释放）
    let _ = store.unload_scene(lease);
    Ok((frame, Value::Object(m)))
}

fn vn_scene(repo: &Path, store: &mut AssetStore) -> Result<(Value, CameraDef), String> {
    // VN 背景纹理资产由预处理脚本生成（webp→AETHERTEX 原始格式，
    // 见 docs/evidence/g15a-a4/render/vn-prep.py 登记）。
    let bg_path = repo.join("docs/evidence/g15a-a4/render/vn-bg.aethertex");
    let sprite_path = repo.join("docs/evidence/g15a-a4/render/vn-sprite.aethertex");
    let bg_bytes =
        std::fs::read(&bg_path).map_err(|e| format!("read {}: {e}", bg_path.display()))?;
    let sprite_bytes =
        std::fs::read(&sprite_path).map_err(|e| format!("read {}: {e}", sprite_path.display()))?;
    let bg_tex = parse_texture(&bg_bytes).map_err(|c| format!("bg texture: {c}"))?;
    let sprite_tex = parse_texture(&sprite_bytes).map_err(|c| format!("sprite texture: {c}"))?;
    store
        .register("vn-bg", &bg_bytes)
        .map_err(|e| format!("register vn-bg: {e}"))?;
    store
        .register("vn-sprite", &sprite_bytes)
        .map_err(|e| format!("register vn-sprite: {e}"))?;

    let sprite_h = 5.6f64;
    let sprite_w = sprite_h * sprite_tex.width as f64 / sprite_tex.height as f64;
    let _ = bg_tex;

    let entity =
        |id: &str, name: &str, mat: &str, pos: [f64; 3], scale: [f64; 3]| -> (String, Value) {
            let mut mr = Map::new();
            mr.insert("primitive".into(), Value::String("plane".into()));
            mr.insert("material".into(), Value::String(mat.into()));
            let mut mesh = Map::new();
            mesh.insert("assetId".into(), Value::String(String::new()));
            mr.insert("mesh".into(), Value::Object(mesh));
            mr.insert("castShadow".into(), Value::Bool(false));
            mr.insert("receiveShadow".into(), Value::Bool(false));
            let vec3 = |v: [f64; 3]| {
                let mut m = Map::new();
                m.insert("x".into(), num(v[0]));
                m.insert("y".into(), num(v[1]));
                m.insert("z".into(), num(v[2]));
                Value::Object(m)
            };
            let mut tr = Map::new();
            tr.insert("position".into(), vec3(pos));
            tr.insert("rotation".into(), vec3([0.0, 0.0, 0.0]));
            tr.insert("scale".into(), vec3(scale));
            let mut comps = Map::new();
            comps.insert("MeshRenderer".into(), Value::Object(mr));
            comps.insert("Transform".into(), Value::Object(tr));
            let mut e = Map::new();
            e.insert("id".into(), Value::String(id.into()));
            e.insert("name".into(), Value::String(name.into()));
            e.insert("parentId".into(), Value::Null);
            e.insert("tags".into(), Value::Array(vec![]));
            e.insert("components".into(), Value::Object(comps));
            (id.to_string(), Value::Object(e))
        };

    let mat = |name: &str, tex: Option<&str>, opacity: f64, color: &str| -> (String, Value) {
        let mut m = Map::new();
        m.insert("name".into(), Value::String(name.into()));
        m.insert("baseColor".into(), Value::String(color.into()));
        m.insert("metalness".into(), num(0.0));
        m.insert("roughness".into(), num(1.0));
        m.insert("emissive".into(), Value::String("#000000".into()));
        m.insert("emissiveIntensity".into(), num(0.0));
        m.insert("opacity".into(), num(opacity));
        m.insert("unlit".into(), Value::Bool(true));
        if let Some(t) = tex {
            m.insert("mapAssetId".into(), Value::String(t.into()));
        }
        (name.to_string(), Value::Object(m))
    };

    let mut entities = Map::new();
    for (id, e) in [
        entity(
            "vn-bg-entity",
            "VN Background",
            "vnBg",
            [0.0, 0.0, 0.0],
            [16.0, 9.0, 1.0],
        ),
        entity(
            "vn-sprite-entity",
            "VN Sprite linxi",
            "vnSprite",
            [0.0, -1.4, 0.1],
            [sprite_w, sprite_h, 1.0],
        ),
        entity(
            "vn-panel-entity",
            "VN Dialogue Panel",
            "vnPanel",
            [0.0, -3.55, 0.2],
            [16.0, 1.9, 1.0],
        ),
    ] {
        entities.insert(id, e);
    }
    let mut materials = Map::new();
    for (n, m) in [
        mat("vnBg", Some("vn-bg"), 1.0, "#ffffff"),
        mat("vnSprite", Some("vn-sprite"), 1.0, "#ffffff"),
        mat("vnPanel", None, 0.78, "#0a0d14"),
    ] {
        materials.insert(n, m);
    }
    let mut settings = Map::new();
    settings.insert("materials".into(), Value::Object(materials));
    let mut scene = Map::new();
    scene.insert("formatVersion".into(), num(2.0));
    scene.insert("sceneId".into(), Value::String("a4-vn-render".into()));
    scene.insert(
        "name".into(),
        Value::String("VN background (Tide Letters ch1_open)".into()),
    );
    scene.insert("settings".into(), Value::Object(settings));
    scene.insert("entities".into(), Value::Object(entities));
    let mut terrain = Map::new();
    terrain.insert("heights".into(), Value::Object(Map::new()));
    scene.insert("terrain".into(), Value::Object(terrain));

    let camera = CameraDef {
        eye: aether_render::math::Vec3f::new(0.0, 0.0, 10.0),
        target: aether_render::math::Vec3f::ZERO,
        up: aether_render::math::Vec3f::new(0.0, 1.0, 0.0),
        fov_y_deg: 60.0,
        near: 0.1,
        far: 100.0,
    };
    Ok((Value::Object(scene), camera))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut repo = PathBuf::from(".");
    let mut out = PathBuf::from("docs/evidence/g15a-a4/render");
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--repo" => {
                repo = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--out" => {
                out = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            _ => i += 1,
        }
    }
    std::fs::create_dir_all(&out).expect("create out dir");

    let mut renderer = match Renderer::new() {
        Ok(r) => r,
        Err(e) => {
            println!("render-evidence: renderer unavailable: {e}");
            println!("GPU: NOT VERIFIED");
            std::process::exit(2);
        }
    };
    let adapter = renderer.adapter_info().expect("adapter");
    println!(
        "adapter name={} device_type={} backend={} software={}",
        adapter.name, adapter.device_type, adapter.backend, adapter.is_software
    );

    let mut store = AssetStore::new();
    let mut evidence = Map::new();
    evidence.insert(
        "evidenceClass".into(),
        Value::String(
            "L1 software rendering (SwiftShader Vulkan ICD) + L2 API init; GPU NOT VERIFIED".into(),
        ),
    );
    let mut adapter_v = Map::new();
    adapter_v.insert("name".into(), Value::String(adapter.name.clone()));
    adapter_v.insert(
        "deviceType".into(),
        Value::String(adapter.device_type.clone()),
    );
    adapter_v.insert("backend".into(), Value::String(adapter.backend.clone()));
    adapter_v.insert("isSoftware".into(), Value::Bool(adapter.is_software));
    evidence.insert("adapter".into(), Value::Object(adapter_v));
    evidence.insert("width".into(), num(WIDTH as f64));
    evidence.insert("height".into(), num(HEIGHT as f64));

    let slices: Vec<(&str, &str, PathBuf)> = vec![
        (
            "slice-a-adventure",
            "slice-a-adventure.png",
            repo.join("samples/g3-animation/play/scenes/scene1.json"),
        ),
        (
            "slice-b-harbor-loop",
            "slice-b-harbor-loop.png",
            repo.join("samples/g5-racing/play/scenes/scene1.json"),
        ),
    ];
    for (name, png_name, path) in &slices {
        // 样本资产注册：<scene>/../../assets/index.json（id→文件名），
        // 字节原样注册（glb 由渲染层具名拒绝并回退洋红，如实登记）。
        register_sample_assets(path, &mut store);
        match load_scene(path)
            .and_then(|scene| render_scene_value(&mut renderer, &mut store, &scene, None))
        {
            Ok((frame, mut info)) => {
                std::fs::write(out.join(png_name), frame.png_bytes()).expect("write png");
                if let Value::Object(ref mut m) = info {
                    m.insert("png".into(), Value::String(png_name.to_string()));
                    m.insert("scene".into(), Value::String(path.display().to_string()));
                }
                evidence.insert(name.to_string(), info);
                println!("{name}: rendered {png_name}");
            }
            Err(e) => {
                println!("{name}: FAILED {e}");
                evidence.insert(name.to_string(), Value::String(format!("FAILED: {e}")));
            }
        }
    }

    // VN 背景切片
    match vn_scene(&repo, &mut store)
        .and_then(|(scene, cam)| render_scene_value(&mut renderer, &mut store, &scene, Some(cam)))
    {
        Ok((frame, mut info)) => {
            std::fs::write(out.join("slice-c-vn-background.png"), frame.png_bytes())
                .expect("write png");
            if let Value::Object(ref mut m) = info {
                m.insert(
                    "png".into(),
                    Value::String("slice-c-vn-background.png".into()),
                );
                m.insert(
                    "scene".into(),
                    Value::String(
                        "VN presentation fixture (bg-lighthouse-interior + linxi sprite + dialogue panel)"
                            .into(),
                    ),
                );
            }
            evidence.insert("slice-c-vn-background".into(), info);
            println!("slice-c-vn-background: rendered");
        }
        Err(e) => {
            println!("slice-c-vn-background: FAILED {e}");
            evidence.insert(
                "slice-c-vn-background".into(),
                Value::String(format!("FAILED: {e}")),
            );
        }
    }

    let text = aether_core_types::canonical_stringify(&Value::Object(evidence));
    std::fs::write(out.join("evidence.json"), format!("{text}\n")).expect("write evidence.json");
    println!("evidence written to {}", out.display());
    println!("GPU: NOT VERIFIED (software path)");
}
