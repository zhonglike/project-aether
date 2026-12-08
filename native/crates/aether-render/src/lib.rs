//! wgpu 渲染：PBR、GPU 骨骼蒙皮、2D 批渲染、文本/HUD、后处理基础。呈现层，永不回写权威。A1 含软件适配器冒烟（永不作 GPU 证据，HF-16）。
//!
//! A4 增补文本层（[`text`]）：cosmic-text shaping/回退 + 有界字形
//! 缓存，供 VN/HUD 呈现消费。文本落呈现层而非 aether-vn：VN 只
//! 产出字符串与剧情状态，shaping 结果经 player 组合进入呈现，
//! 依赖方向不变（check-deps.py）。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

pub mod text;

// A4 Rendering 工作包：wgpu 场景管线（呈现层，永不回写权威）。
// 结构：math（渲染数学）→ material（TS PBR 基础面）→ mesh
// （图元/资产网格）→ scene（ECS 镜像→渲染场景，A3 generation
// 句柄衔接）→ gpu（上传/离屏读回/设备丢失恢复）→ compare
// （预登记容差对照）。四层证据分界见
// docs/g15a/RENDER_EVIDENCE_LAYERS.md。
pub mod compare;
pub mod gpu;
pub mod material;
pub mod math;
pub mod mesh;
pub mod scene;
pub mod texture;

pub use gpu::{AdapterInfo, Frame, RecoveryReport, RenderError, Renderer, UploadReport};
pub use scene::{framing_camera, BuildReport, CameraDef, RenderScene};

/// 本 crate 的 A1 骨架标记：返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-render"
}

/// 软件渲染冒烟（HF-16）：枚举全部 wgpu 适配器；有适配器时建 device/queue 并清屏一帧（离屏纹理）。
/// 软件/CPU 适配器永不作 GPU 证据。无适配器环境如实登记 none。
pub fn smoke_adapter_report() -> String {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::all(),
        ..Default::default()
    });
    let adapters = instance.enumerate_adapters(wgpu::Backends::all());
    if adapters.is_empty() {
        return "adapter: none (no wgpu adapter available in this environment; no Vulkan ICD / no EGL) GPU: NOT VERIFIED".to_string();
    }
    let mut lines = Vec::new();
    for adapter in &adapters {
        let info = adapter.get_info();
        lines.push(format!(
            "adapter name={} vendor={} device_type={:?} backend={:?}",
            info.name, info.vendor, info.device_type, info.backend
        ));
    }
    let adapter = &adapters[0];
    match pollster_block_on(adapter.request_device(
        &wgpu::DeviceDescriptor {
            label: Some("a1-smoke"),
            required_features: wgpu::Features::empty(),
            required_limits: wgpu::Limits::downlevel_defaults(),
        },
        None,
    )) {
        Ok((device, queue)) => {
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("a1-smoke-clear"),
                size: wgpu::Extent3d {
                    width: 64,
                    height: 64,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            });
            let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
            let mut encoder =
                device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
            {
                let _pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("a1-smoke-clear"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &view,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
            }
            queue.submit(Some(encoder.finish()));
            lines.push("device/queue: OK; clear one frame (offscreen 64x64): OK".to_string());
        }
        Err(e) => lines.push(format!("device/queue: FAILED ({e})")),
    }
    lines.push("GPU: NOT VERIFIED (software/fallback path)".to_string());
    lines.join("\n")
}

fn pollster_block_on<F: std::future::Future>(fut: F) -> F::Output {
    // A1 冒烟用最小阻塞执行器，避免引入额外运行时依赖。
    use std::task::{Context, Poll};
    let waker = std::task::Waker::noop();
    let mut cx = Context::from_waker(waker);
    let mut fut = Box::pin(fut);
    loop {
        if let Poll::Ready(v) = fut.as_mut().poll(&mut cx) {
            return v;
        }
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![
        aether_core_types::crate_name(),
        aether_ecs::crate_name(),
        aether_assets::crate_name(),
    ]
}
