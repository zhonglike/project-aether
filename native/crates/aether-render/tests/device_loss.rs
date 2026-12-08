//! A4 设备丢失恢复测试（需 wgpu 适配器；本机经 SwiftShader ICD
//! 运行，见 render-evidence）。无适配器环境具名跳过
//! （RENDER_NO_ADAPTER），不冒充通过：证据以 evidence.json 为准。

use aether_assets::AssetStore;
use aether_core_types::{parse_json, Value};
use aether_ecs::EcsMirror;
use aether_render::gpu::{ERR_DEVICE_LOST, ERR_NO_ADAPTER, ERR_STALE_HANDLE};
use aether_render::scene::{framing_camera, RenderScene};
use aether_render::Renderer;

fn scene() -> Value {
    parse_json(
        r##"{
          "formatVersion": 2, "sceneId": "dl1", "name": "DL",
          "settings": {"materials": {"red": {"baseColor": "#cc2222", "roughness": 0.5}}},
          "entities": {
            "e-box": {"id":"e-box","name":"Box","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":0,"y":0.5,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "MeshRenderer":{"primitive":"box","material":"red","mesh":{"assetId":""}}}},
            "e-asset": {"id":"e-asset","name":"Asset","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":1.8,"y":0.5,"z":0},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "MeshRenderer":{"primitive":"box","material":"gold","mesh":{"assetId":"tri-mesh"}}}},
            "e-sun": {"id":"e-sun","name":"Sun","parentId":null,"tags":[],
              "components":{
                "Transform":{"position":{"x":5,"y":8,"z":3},"rotation":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
                "Light":{"kind":"directional","color":"#ffffff","intensity":1.0}}}
          },
          "terrain": {"heights": {}}
        }"##,
    )
    .expect("scene")
}

#[test]
fn device_loss_recovery_restores_rendering_and_keeps_authority_hash() {
    let mut renderer = match Renderer::new() {
        Ok(r) => r,
        Err(e) => {
            assert_eq!(e.code, ERR_NO_ADAPTER, "unexpected renderer error: {e}");
            eprintln!("SKIP device_loss test: {e} (run with SwiftShader ICD for evidence)");
            return;
        }
    };
    let adapter = renderer.adapter_info().expect("adapter");
    eprintln!(
        "adapter: {} {} software={}",
        adapter.name, adapter.device_type, adapter.is_software
    );

    let scene = scene();
    let mut store = AssetStore::new();
    store
        .register(
            "tri-mesh",
            br#"{"positions":[[-0.5,0,0],[0.5,0,0],[0,1,0]],"indices":[0,1,2]}"#,
        )
        .expect("register");
    let lease = store.load_scene_assets(&scene).expect("lease");
    let mirror = EcsMirror::from_scene(&scene).expect("mirror");
    let auth_before = mirror.authoritative_hash().to_string();
    let state_before = mirror.state_hash();

    let (rs, report) = RenderScene::build(&mirror, &lease, &mut store);
    assert_eq!(report.missing_count, 0);
    let cam = framing_camera(rs.bounds);
    renderer.upload(rs, &store).expect("upload");
    let frame1 = renderer.render_offscreen(320, 180, &cam).expect("frame1");
    assert!(
        frame1.non_background_ratio([0x10, 0x13, 0x18]) > 0.01,
        "frame must not be blank"
    );

    // 模拟丢失：渲染具名拒绝
    renderer.simulate_device_loss();
    assert!(renderer.is_lost());
    let err = renderer
        .render_offscreen(320, 180, &cam)
        .expect_err("render while lost must be rejected");
    assert_eq!(err.code, ERR_DEVICE_LOST);

    // 恢复：重建全部 GPU 资源后继续渲染，帧逐字一致
    let recovery = renderer.recover(&store).expect("recover");
    assert_eq!(recovery.reuploaded.draw_count, 2);
    let frame2 = renderer.render_offscreen(320, 180, &cam).expect("frame2");
    assert_eq!(
        frame1.rgba, frame2.rgba,
        "recovered frame must be identical"
    );

    // 活世界权威状态哈希不变（渲染层未触权威）
    assert_eq!(mirror.authoritative_hash(), auth_before);
    assert_eq!(mirror.state_hash(), state_before);

    // 卸载场景资产后：句柄校验具名拒绝（不崩溃）
    store.unload_scene(lease).expect("unload");
    let err = renderer
        .validate_live(&store)
        .expect_err("stale handle must be rejected");
    assert_eq!(err.code, ERR_STALE_HANDLE);

    // 重新上传同一场景（句柄已失效）具名拒绝
    let lease2 = store.load_scene_assets(&scene).expect("re-lease");
    let (rs2, _) = RenderScene::build(&mirror, &lease2, &mut store);
    // 新租约句柄有效：上传成功（generation 已递增，旧句柄不复活）
    renderer
        .upload(rs2, &store)
        .expect("re-upload with fresh lease");
    let frame3 = renderer.render_offscreen(320, 180, &cam).expect("frame3");
    assert_eq!(frame1.rgba, frame3.rgba);
}
