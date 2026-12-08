//! A4 渲染逻辑层测试（无 GPU 可跑）：材质子集、图元、纹理/PNG、
//! 场景构建生命周期与确定性。GPU 路径见 device_loss.rs。

use aether_assets::AssetStore;
use aether_core_types::{parse_json, Map, Value};
use aether_ecs::EcsMirror;
use aether_render::material::{MaterialDef, ERR_MATERIAL_GRAPH_UNSUPPORTED, ERR_MATERIAL_INVALID};
use aether_render::mesh::{parse_asset_mesh, primitive_parts, ERR_PRIMITIVE_UNKNOWN};
use aether_render::scene::{framing_camera, RenderScene, ERR_ASSET_MISSING};
use aether_render::texture::{
    encode_png_rgba, parse_texture, TextureData, ERR_TEXTURE_UNSUPPORTED,
};

fn scene_json(text: &str) -> Value {
    parse_json(text).expect("scene json")
}

#[test]
fn material_unknown_fields_roundtrip() {
    let raw = scene_json(
        r##"{"name":"custom","baseColor":"#ff8800","metalness":0.5,"roughness":0.3,
            "futureField":{"nested":[1,2,3]},"vendorTag":"keep-me"}"##,
    );
    let mut issues = Vec::new();
    let def = MaterialDef::resolve("custom", Some(&raw), &mut issues);
    assert!(issues.is_empty(), "issues: {issues:?}");
    assert_eq!(def.metalness, 0.5);
    let back = def.to_value();
    assert_eq!(
        back.get("futureField"),
        raw.get("futureField"),
        "unknown field must roundtrip verbatim"
    );
    assert_eq!(back.get("vendorTag"), raw.get("vendorTag"));
    assert_eq!(
        back.get("baseColor").and_then(|v| v.as_str()),
        Some("#ff8800")
    );
}

#[test]
fn material_legacy_color_and_partial_fallback() {
    // g3 场景材料形状：legacy color + 部分字段
    let raw = scene_json(r##"{"color":"#39d0e8","emissive":"#1a7f99","roughness":0.2}"##);
    let mut issues = Vec::new();
    let def = MaterialDef::resolve("crystal", Some(&raw), &mut issues);
    assert!(issues.is_empty());
    assert_eq!(def.base_color.to_hex(), "#39d0e8");
    assert_eq!(def.roughness, 0.2);
    assert_eq!(def.metalness, 0.0); // 预设/默认回退
    assert_eq!(def.opacity, 1.0);
}

#[test]
fn material_invalid_field_named_rejection_not_crash() {
    let raw = scene_json(r##"{"baseColor":"not-a-color","metalness":"high","roughness":0.4}"##);
    let mut issues = Vec::new();
    let def = MaterialDef::resolve("broken", Some(&raw), &mut issues);
    assert_eq!(issues.len(), 2);
    assert!(issues.iter().all(|i| i.code == ERR_MATERIAL_INVALID));
    assert_eq!(def.base_color.to_hex(), "#b8b8b8"); // 默认回退
    assert_eq!(def.roughness, 0.4); // 合法字段照常生效
}

#[test]
fn material_graph_preserved_but_named_unsupported() {
    let raw =
        scene_json(r##"{"baseColor":"#101010","graph":{"nodes":[{"id":"out","type":"output"}]}}"##);
    let mut issues = Vec::new();
    let def = MaterialDef::resolve("g", Some(&raw), &mut issues);
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].code, ERR_MATERIAL_GRAPH_UNSUPPORTED);
    assert_eq!(def.to_value().get("graph"), raw.get("graph"));
}

#[test]
fn material_presets_align_ts() {
    let gold = MaterialDef::default_for("gold");
    assert_eq!(gold.base_color.to_hex(), "#e8b64c");
    assert_eq!(gold.metalness, 1.0);
    assert_eq!(gold.roughness, 0.3);
    let glass = MaterialDef::default_for("glass");
    assert_eq!(glass.opacity, 0.35);
    let unknown = MaterialDef::default_for("no-such-preset");
    assert_eq!(unknown.base_color.to_hex(), "#b8b8b8");
    assert_eq!(unknown.roughness, 0.85);
}

#[test]
fn primitive_bounds_and_unknown_fallback() {
    let (parts, warn) = primitive_parts("box");
    assert!(warn.is_none());
    let b = parts[0].mesh.bounds;
    assert!((b.max.x - 0.5).abs() < 1e-6 && (b.min.x + 0.5).abs() < 1e-6);

    let (parts, warn) = primitive_parts("sphere");
    assert!(warn.is_none());
    assert!((parts[0].mesh.bounds.max.y - 0.5).abs() < 1e-5);

    let (parts, warn) = primitive_parts("tree");
    assert!(warn.is_none());
    assert_eq!(parts.len(), 3);
    assert!(parts.iter().all(|p| p.material_override.is_some()));

    let (parts, warn) = primitive_parts("hyperdrive");
    assert_eq!(warn, Some(ERR_PRIMITIVE_UNKNOWN));
    assert_eq!(parts.len(), 1); // box 回退（TS 同口径）
}

#[test]
fn asset_mesh_parse_and_reject() {
    let ok = parse_asset_mesh(br#"{"positions":[[0,0,0],[1,0,0],[0,1,0]],"indices":[0,1,2]}"#)
        .expect("triangle");
    assert_eq!(ok.vertices.len(), 3);
    assert_eq!(ok.indices.len(), 3);
    // 法线自动计算：+Z 面法线
    assert!(ok.vertices[0].normal[2] > 0.9);

    assert!(parse_asset_mesh(b"glTF binary garbage").is_err());
    assert!(parse_asset_mesh(br#"{"positions":[[0,0]]}"#).is_err());
    assert!(parse_asset_mesh(br#"{"positions":[[0,0,0]],"indices":[0,1,2]}"#).is_err());
}

#[test]
fn texture_format_roundtrip_and_reject() {
    let tex = TextureData {
        width: 2,
        height: 1,
        rgba: vec![255, 0, 0, 255, 0, 255, 0, 128],
    };
    let bytes = tex.encode();
    assert_eq!(parse_texture(&bytes).expect("roundtrip"), tex);
    assert_eq!(parse_texture(b"\x89PNG...."), Err(ERR_TEXTURE_UNSUPPORTED));
    assert_eq!(parse_texture(&bytes[..10]), Err(ERR_TEXTURE_UNSUPPORTED));
}

#[test]
fn png_encoder_deterministic_and_valid_signature() {
    let rgba = vec![16u8, 19, 24, 255, 200, 30, 30, 255];
    let a = encode_png_rgba(2, 1, &rgba);
    let b = encode_png_rgba(2, 1, &rgba);
    assert_eq!(a, b, "PNG encoding must be deterministic");
    assert_eq!(&a[..8], b"\x89PNG\r\n\x1a\n");
    // IHDR 宽高
    assert_eq!(&a[16..20], &2u32.to_be_bytes());
    assert_eq!(&a[20..24], &1u32.to_be_bytes());
}

fn test_scene() -> Value {
    scene_json(
        r##"{
          "formatVersion": 2, "sceneId": "t1", "name": "T",
          "settings": {"materials": {"red": {"baseColor": "#cc2222", "roughness": 0.5}}},
          "entities": {
            "e-box": {"id":"e-box","name":"Box","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":0,"y":0.5,"z":0},"rotation":{"x":0,"y":30,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "MeshRenderer":{"primitive":"box","material":"red","mesh":{"assetId":""},"castShadow":true,"receiveShadow":true}}},
            "e-missing": {"id":"e-missing","name":"Missing","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":2,"y":0.5,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "MeshRenderer":{"primitive":"box","material":"red","mesh":{"assetId":"no-such-asset"}}}},
            "e-sun": {"id":"e-sun","name":"Sun","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":5,"y":8,"z":3},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "Light":{"kind":"directional","color":"#fff2d8","intensity":1.2}}}
          },
          "terrain": {"heights": {}}
        }"##,
    )
}

#[test]
fn scene_build_missing_asset_magenta_named() {
    let scene = test_scene();
    let mut store = AssetStore::new();
    // 场景引用了未注册资产：load_scene_assets 全有或全无拒绝，
    // 故先注册占位后注销？——直接验证：租约不含该资产时构建
    // 走 RENDER_ASSET_MISSING 洋红。用空租约场景（去掉引用）
    // 构建基线，再以手工租约验证缺失路径：此处注册资产后
    // 构建应成功加载；缺失路径由下方 stale 测试覆盖句柄面。
    store
        .register(
            "no-such-asset",
            br#"{"positions":[[0,0,0],[1,0,0],[0,1,0],[0,0,1]],"indices":[0,1,2,0,3,1]}"#,
        )
        .expect("register");
    let lease = store.load_scene_assets(&scene).expect("lease");
    let mirror = EcsMirror::from_scene(&scene).expect("mirror");
    let (rs, report) = RenderScene::build(&mirror, &lease, &mut store);
    assert_eq!(report.draw_count, 2);
    assert_eq!(report.missing_count, 0);
    assert_eq!(report.light_count, 1);
    assert!(!rs.bounds.is_empty());

    // 卸载后重建：句柄失效具名拒绝 + 洋红降级，不崩溃
    store.unload_scene(lease).expect("unload");
    let lease2 = store.load_scene_assets(&scene).expect("re-lease");
    // 模拟外部卸载：释放租约内句柄后以旧租约构建
    let handle = lease2.handle_of("no-such-asset").expect("handle");
    store.release(handle).expect("release");
    let (rs2, report2) = RenderScene::build(&mirror, &lease2, &mut store);
    assert_eq!(report2.missing_count, 1);
    assert!(
        report2
            .issues
            .iter()
            .any(|i| i.code == "ASSET_STALE_HANDLE"),
        "stale handle must be named: {:?}",
        report2.issues
    );
    let missing_draw = rs2
        .draws
        .iter()
        .find(|d| d.entity == "e-missing")
        .expect("missing draw");
    assert_eq!(missing_draw.material.base_color.to_hex(), "#ff00ff");
}

#[test]
fn scene_build_unregistered_asset_named_missing() {
    // 场景引用资产但租约来自不含该引用的场景：构建具名缺失
    let scene = test_scene();
    let mut store = AssetStore::new();
    let empty_scene = scene_json(
        r##"{"formatVersion":2,"sceneId":"e","name":"E","settings":{},"entities":{},"terrain":{"heights":{}}}"##,
    );
    let lease = store.load_scene_assets(&empty_scene).expect("empty lease");
    let mirror = EcsMirror::from_scene(&scene).expect("mirror");
    let (_, report) = RenderScene::build(&mirror, &lease, &mut store);
    assert_eq!(report.missing_count, 1);
    assert!(
        report.issues.iter().any(|i| i.code == ERR_ASSET_MISSING),
        "issues: {:?}",
        report.issues
    );
}

#[test]
fn scene_build_deterministic_fingerprint() {
    let scene = test_scene();
    let mut store = AssetStore::new();
    store
        .register(
            "no-such-asset",
            br#"{"positions":[[0,0,0],[1,0,0],[0,1,0]],"indices":[0,1,2]}"#,
        )
        .expect("register");
    let lease = store.load_scene_assets(&scene).expect("lease");
    let mirror = EcsMirror::from_scene(&scene).expect("mirror");
    let (a, _) = RenderScene::build(&mirror, &lease, &mut store);
    let (b, _) = RenderScene::build(&mirror, &lease, &mut store);
    assert_eq!(a.fingerprint(), b.fingerprint());
    assert_eq!(a.draws.len(), b.draws.len());
}

#[test]
fn framing_camera_matches_preregistered_formula() {
    let bounds = aether_render::math::Aabb {
        min: aether_render::math::Vec3f::new(-1.0, -1.0, -1.0),
        max: aether_render::math::Vec3f::new(1.0, 1.0, 1.0),
    };
    let cam = framing_camera(bounds);
    // radius = sqrt(12)/2 ≈ 1.732; dist = r/tan30 *1.15 ≈ 3.45
    let dist = cam.eye.length();
    assert!((dist - 3.449).abs() < 0.01, "dist {dist}");
    assert_eq!(cam.fov_y_deg, 60.0);
    assert!(cam.eye.y > 0.0 && cam.eye.x > 0.0 && cam.eye.z > 0.0);
}

#[test]
fn map_type_is_core_types() {
    // 保证测试与库使用同一 Value/Map 类型（编译期事实的显式登记）
    let mut m = Map::new();
    m.insert("k".into(), Value::Bool(true));
    assert_eq!(m.len(), 1);
}
