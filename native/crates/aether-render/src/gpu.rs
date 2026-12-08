//! wgpu GPU 层：设备创建、资源上传、离屏渲染读回、设备丢失恢复。
//!
//! 四层证据分界（docs/g15a/RENDER_EVIDENCE_LAYERS.md）：
//! 本层在本机只能证明 L1 软件渲染（SwiftShader）与 L2 API 初始化；
//! L3 真实 GPU、L4 最终性能 NOT VERIFIED。软件适配器永不作
//! GPU 证据（HF-16）。
//!
//! 设备丢失恢复纪律：CPU 侧 [`RenderScene`] 是唯一重建源；
//! 丢失→丢弃全部 GPU 资源→重建 device→按同一场景重上传→
//! 继续渲染。渲染层不持有权威状态，恢复前后活世界权威哈希
//! 不变（由调用方以镜像哈希断言，本层不触权威）。

use std::borrow::Cow;
use std::ops::{Mul, Sub};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use aether_assets::AssetStore;

use crate::material::Color;
use crate::math::{Mat4, Vec3f};
use crate::scene::{CameraDef, LightKind, RenderScene};
use crate::texture::TextureData;

/// 无可用 wgpu 适配器。
pub const ERR_NO_ADAPTER: &str = "RENDER_NO_ADAPTER";
/// 设备创建失败。
pub const ERR_DEVICE_CREATE_FAILED: &str = "RENDER_DEVICE_CREATE_FAILED";
/// 设备已丢失（渲染前须 recover）。
pub const ERR_DEVICE_LOST: &str = "RENDER_DEVICE_LOST";
/// 资产句柄已失效（卸载后上传/校验具名拒绝）。
pub const ERR_STALE_HANDLE: &str = "RENDER_STALE_HANDLE";
/// 帧读回失败。
pub const ERR_READBACK_FAILED: &str = "RENDER_READBACK_FAILED";
/// 尚未上传场景。
pub const ERR_NO_SCENE: &str = "RENDER_NO_SCENE";

/// 渲染错误：`code` 具名；一切拒绝不崩溃、不改权威。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenderError {
    pub code: &'static str,
    pub message: String,
}

impl RenderError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        RenderError {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for RenderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for RenderError {}

/// 适配器信息（证据登记面）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdapterInfo {
    pub name: String,
    pub device_type: String,
    pub backend: String,
    /// CPU/软件适配器（SwiftShader 等）：永不作 GPU 证据。
    pub is_software: bool,
}

/// 离屏帧（RGBA8 sRGB 字节，行主序）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl Frame {
    pub fn png_bytes(&self) -> Vec<u8> {
        crate::texture::encode_png_rgba(self.width, self.height, &self.rgba)
    }
    /// 非背景像素占比（空白帧判定）。
    pub fn non_background_ratio(&self, bg: [u8; 3]) -> f64 {
        if self.rgba.is_empty() {
            return 0.0;
        }
        let total = (self.width * self.height) as usize;
        let mut non = 0usize;
        for px in self.rgba.as_chunks::<4>().0 {
            let d = (px[0] as i32 - bg[0] as i32).abs()
                + (px[1] as i32 - bg[1] as i32).abs()
                + (px[2] as i32 - bg[2] as i32).abs();
            if d > 24 {
                non += 1;
            }
        }
        non as f64 / total as f64
    }
}

/// 上传报告。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UploadReport {
    pub mesh_count: usize,
    pub texture_count: usize,
    pub draw_count: usize,
    pub device_generation: u64,
}

/// 恢复报告。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecoveryReport {
    pub device_generation: u64,
    pub reuploaded: UploadReport,
    pub adapter: AdapterInfo,
}

fn block_on<F: std::future::Future>(fut: F) -> F::Output {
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

struct DeviceState {
    device: wgpu::Device,
    queue: wgpu::Queue,
    wgpu_adapter: wgpu::Adapter,
    adapter: AdapterInfo,
    lost_flag: Arc<AtomicBool>,
    frame_layout: wgpu::BindGroupLayout,
    /// 阴影通道专用布局（仅帧 uniform）：阴影纹理在该通道作深度附件，
    /// 不得同时以 RESOURCE 绑定（wgpu 独占用法冲突）。
    shadow_layout: wgpu::BindGroupLayout,
    material_layout: wgpu::BindGroupLayout,
    model_layout: wgpu::BindGroupLayout,
    pipeline_layout: wgpu::PipelineLayout,
    shader: wgpu::ShaderModule,
    pipelines: std::collections::HashMap<wgpu::TextureFormat, PipelineSet>,
    pipeline_shadow: wgpu::RenderPipeline,
    sampler: wgpu::Sampler,
    shadow_sampler: wgpu::Sampler,
    shadow_view: wgpu::TextureView,
    _shadow_texture: wgpu::Texture,
    white_view: wgpu::TextureView,
    _white_texture: wgpu::Texture,
}

struct GpuMesh {
    vertex: wgpu::Buffer,
    index: wgpu::Buffer,
    index_count: u32,
}

struct GpuDraw {
    mesh_index: usize,
    material_group: wgpu::BindGroup,
    model_group: wgpu::BindGroup,
    _model_uniform: wgpu::Buffer,
    transparent: bool,
    cast_shadow: bool,
    world_pos: Vec3f,
}

struct Uploaded {
    meshes: Vec<GpuMesh>,
    draws: Vec<GpuDraw>,
    frame_uniform: wgpu::Buffer,
    frame_group: wgpu::BindGroup,
    shadow_frame_group: wgpu::BindGroup,
    texture_count: usize,
    /// 纹理本体保活（bind group 引用其 view）。
    _textures: Vec<wgpu::Texture>,
}

struct PipelineSet {
    opaque: wgpu::RenderPipeline,
    transparent: wgpu::RenderPipeline,
}

fn vertex_layout() -> wgpu::VertexBufferLayout<'static> {
    wgpu::VertexBufferLayout {
        array_stride: 32,
        step_mode: wgpu::VertexStepMode::Vertex,
        attributes: &[
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x3,
                offset: 0,
                shader_location: 0,
            },
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x3,
                offset: 12,
                shader_location: 1,
            },
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x2,
                offset: 24,
                shader_location: 2,
            },
        ],
    }
}

fn primitive_state() -> wgpu::PrimitiveState {
    wgpu::PrimitiveState {
        topology: wgpu::PrimitiveTopology::TriangleList,
        strip_index_format: None,
        front_face: wgpu::FrontFace::Ccw,
        cull_mode: Some(wgpu::Face::Back),
        unclipped_depth: false,
        polygon_mode: wgpu::PolygonMode::Fill,
        conservative: false,
    }
}

fn make_pipeline_set(
    device: &wgpu::Device,
    shader: &wgpu::ShaderModule,
    layout: &wgpu::PipelineLayout,
    format: wgpu::TextureFormat,
) -> PipelineSet {
    let make = |label: &str, depth_write: bool, blend: Option<wgpu::BlendState>| {
        device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some(label),
            layout: Some(layout),
            vertex: wgpu::VertexState {
                module: shader,
                entry_point: "vs_main",
                buffers: &[vertex_layout()],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: shader,
                entry_point: "fs_main",
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: primitive_state(),
            depth_stencil: Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: depth_write,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
        })
    };
    PipelineSet {
        opaque: make("opaque", true, None),
        transparent: make("transparent", false, Some(wgpu::BlendState::ALPHA_BLENDING)),
    }
}

fn make_shadow_pipeline(
    device: &wgpu::Device,
    shader: &wgpu::ShaderModule,
    layout: &wgpu::PipelineLayout,
) -> wgpu::RenderPipeline {
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("shadow"),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module: shader,
            entry_point: "vs_shadow",
            buffers: &[vertex_layout()],
            compilation_options: Default::default(),
        },
        fragment: None,
        primitive: primitive_state(),
        depth_stencil: Some(wgpu::DepthStencilState {
            format: DEPTH_FORMAT,
            depth_write_enabled: true,
            depth_compare: wgpu::CompareFunction::Less,
            stencil: wgpu::StencilState::default(),
            bias: wgpu::DepthBiasState::default(),
        }),
        multisample: wgpu::MultisampleState::default(),
        multiview: None,
    })
}

const SHADOW_SIZE: u32 = 1024;
const COLOR_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8UnormSrgb;
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;

fn create_device_state() -> Result<DeviceState, RenderError> {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::all(),
        ..Default::default()
    });
    let adapters = instance.enumerate_adapters(wgpu::Backends::all());
    let adapter = adapters.into_iter().next().ok_or_else(|| {
        RenderError::new(
            ERR_NO_ADAPTER,
            "no wgpu adapter available (no Vulkan ICD / no EGL in this environment)",
        )
    })?;
    let info = adapter.get_info();
    let adapter_info = AdapterInfo {
        name: info.name.clone(),
        device_type: format!("{:?}", info.device_type),
        backend: format!("{:?}", info.backend),
        is_software: matches!(info.device_type, wgpu::DeviceType::Cpu),
    };
    let (device, queue) = block_on(adapter.request_device(
        &wgpu::DeviceDescriptor {
            label: Some("aether-render"),
            required_features: wgpu::Features::empty(),
            required_limits: wgpu::Limits::downlevel_defaults(),
        },
        None,
    ))
    .map_err(|e| RenderError::new(ERR_DEVICE_CREATE_FAILED, format!("{e}")))?;

    let lost_flag = Arc::new(AtomicBool::new(false));
    {
        let flag = lost_flag.clone();
        device.set_device_lost_callback(move |_reason, _msg| {
            flag.store(true, Ordering::SeqCst);
        });
    }

    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("aether-pbr"),
        source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(include_str!("shader.wgsl"))),
    });

    let frame_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("frame"),
        entries: &[
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Depth,
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 2,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Comparison),
                count: None,
            },
        ],
    });
    let material_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("material"),
        entries: &[
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: true },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 2,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 3,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: true },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
        ],
    });
    let model_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("model"),
        entries: &[wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        }],
    });

    let shadow_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("shadow-frame"),
        entries: &[wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::VERTEX,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        }],
    });

    let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("aether-pipeline"),
        bind_group_layouts: &[&frame_layout, &material_layout, &model_layout],
        push_constant_ranges: &[],
    });
    let shadow_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("aether-shadow-pipeline"),
        bind_group_layouts: &[&shadow_layout, &material_layout, &model_layout],
        push_constant_ranges: &[],
    });

    let pipeline_shadow = make_shadow_pipeline(&device, &shader, &shadow_pipeline_layout);
    let mut pipelines = std::collections::HashMap::new();
    pipelines.insert(
        COLOR_FORMAT,
        make_pipeline_set(&device, &shader, &pipeline_layout, COLOR_FORMAT),
    );

    let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("linear-repeat"),
        address_mode_u: wgpu::AddressMode::Repeat,
        address_mode_v: wgpu::AddressMode::Repeat,
        address_mode_w: wgpu::AddressMode::Repeat,
        mag_filter: wgpu::FilterMode::Linear,
        min_filter: wgpu::FilterMode::Linear,
        mipmap_filter: wgpu::FilterMode::Linear,
        ..Default::default()
    });
    let shadow_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("shadow-compare"),
        compare: Some(wgpu::CompareFunction::LessEqual),
        ..Default::default()
    });

    let shadow_texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("shadow-map"),
        size: wgpu::Extent3d {
            width: SHADOW_SIZE,
            height: SHADOW_SIZE,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: DEPTH_FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
    });
    let shadow_view = shadow_texture.create_view(&wgpu::TextureViewDescriptor::default());

    let (white_texture, white_view) = upload_texture(&device, &queue, &TextureData::white_1x1());

    Ok(DeviceState {
        device,
        queue,
        wgpu_adapter: adapter,
        adapter: adapter_info,
        lost_flag,
        frame_layout,
        shadow_layout,
        material_layout,
        model_layout,
        pipeline_layout,
        shader,
        pipelines,
        pipeline_shadow,
        sampler,
        shadow_sampler,
        shadow_view,
        _shadow_texture: shadow_texture,
        white_view,
        _white_texture: white_texture,
    })
}

fn upload_texture(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    tex: &TextureData,
) -> (wgpu::Texture, wgpu::TextureView) {
    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("aether-texture"),
        size: wgpu::Extent3d {
            width: tex.width,
            height: tex.height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8UnormSrgb,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(
        wgpu::ImageCopyTexture {
            texture: &texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        &tex.rgba,
        wgpu::ImageDataLayout {
            offset: 0,
            bytes_per_row: Some(tex.width * 4),
            rows_per_image: Some(tex.height),
        },
        wgpu::Extent3d {
            width: tex.width,
            height: tex.height,
            depth_or_array_layers: 1,
        },
    );
    let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
    (texture, view)
}

fn make_buffer(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    label: &str,
    bytes: &[u8],
    usage: wgpu::BufferUsages,
) -> wgpu::Buffer {
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some(label),
        size: bytes.len().max(4) as u64,
        usage: usage | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    if !bytes.is_empty() {
        queue.write_buffer(&buffer, 0, bytes);
    }
    buffer
}

fn f32_bytes(vals: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vals.len() * 4);
    for v in vals {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// 渲染器：设备状态 + 已上传场景 + CPU 侧保留场景（恢复源）。
/// 一帧渲染目标（颜色/深度视图+尺寸+相机+格式）。
struct PassTarget<'a> {
    color_view: &'a wgpu::TextureView,
    depth_view: &'a wgpu::TextureView,
    width: u32,
    height: u32,
    camera: &'a CameraDef,
    format: wgpu::TextureFormat,
}

pub struct Renderer {
    state: Option<DeviceState>,
    uploaded: Option<Uploaded>,
    scene: Option<RenderScene>,
    device_generation: u64,
    depth_cache: Option<(u32, u32, wgpu::Texture)>,
}

impl Renderer {
    /// 创建渲染器（枚举适配器并建 device；无适配器具名拒绝）。
    pub fn new() -> Result<Renderer, RenderError> {
        let state = create_device_state()?;
        Ok(Renderer {
            state: Some(state),
            uploaded: None,
            scene: None,
            device_generation: 1,
            depth_cache: None,
        })
    }

    pub fn adapter_info(&self) -> Option<AdapterInfo> {
        self.state.as_ref().map(|s| s.adapter.clone())
    }

    pub fn device_generation(&self) -> u64 {
        self.device_generation
    }

    pub fn is_lost(&self) -> bool {
        match &self.state {
            None => true,
            Some(s) => s.lost_flag.load(Ordering::SeqCst),
        }
    }

    /// 校验保留场景的资产句柄仍存活（卸载后具名拒绝）。
    pub fn validate_live(&self, store: &AssetStore) -> Result<(), RenderError> {
        let Some(scene) = &self.scene else {
            return Err(RenderError::new(ERR_NO_SCENE, "no scene uploaded"));
        };
        for draw in &scene.draws {
            if let Some(h) = draw.asset_handle {
                if !store.is_handle_live(h) {
                    return Err(RenderError::new(
                        ERR_STALE_HANDLE,
                        format!(
                            "entity {} asset handle slot {} generation {} is stale (unloaded)",
                            draw.entity,
                            h.slot(),
                            h.generation()
                        ),
                    ));
                }
            }
        }
        for (asset_id, (h, _)) in &scene.textures {
            if !store.is_handle_live(*h) {
                return Err(RenderError::new(
                    ERR_STALE_HANDLE,
                    format!("texture {asset_id} handle is stale (unloaded)"),
                ));
            }
        }
        Ok(())
    }

    /// 上传场景到 GPU（先校验句柄存活，失效具名拒绝且不改现状）。
    pub fn upload(
        &mut self,
        scene: RenderScene,
        store: &AssetStore,
    ) -> Result<UploadReport, RenderError> {
        if self.is_lost() {
            return Err(RenderError::new(
                ERR_DEVICE_LOST,
                "device is lost; call recover() before upload",
            ));
        }
        // validate-then-swap：先校验全部句柄，失败零变化
        for draw in &scene.draws {
            if let Some(h) = draw.asset_handle {
                if !store.is_handle_live(h) {
                    return Err(RenderError::new(
                        ERR_STALE_HANDLE,
                        format!(
                            "entity {} asset handle slot {} generation {} is stale (unloaded)",
                            draw.entity,
                            h.slot(),
                            h.generation()
                        ),
                    ));
                }
            }
        }
        for (asset_id, (h, _)) in &scene.textures {
            if !store.is_handle_live(*h) {
                return Err(RenderError::new(
                    ERR_STALE_HANDLE,
                    format!("texture {asset_id} handle is stale (unloaded)"),
                ));
            }
        }
        let report = self.upload_inner(&scene)?;
        self.scene = Some(scene);
        Ok(report)
    }

    fn upload_inner(&mut self, scene: &RenderScene) -> Result<UploadReport, RenderError> {
        let state = self
            .state
            .as_ref()
            .ok_or_else(|| RenderError::new(ERR_DEVICE_LOST, "no device"))?;
        let device = &state.device;
        let queue = &state.queue;

        let mut meshes = Vec::with_capacity(scene.meshes.len());
        for mesh in &scene.meshes {
            let vertex = make_buffer(
                device,
                queue,
                "mesh-vertex",
                &mesh.vertex_bytes(),
                wgpu::BufferUsages::VERTEX,
            );
            let index = make_buffer(
                device,
                queue,
                "mesh-index",
                &mesh.index_bytes(),
                wgpu::BufferUsages::INDEX,
            );
            meshes.push(GpuMesh {
                vertex,
                index,
                index_count: mesh.indices.len() as u32,
            });
        }

        // 纹理上传（保留 Texture 对象于 bind group 生命周期内：
        // wgpu bind group 持有引用计数，Texture 本体可丢弃句柄）
        let mut texture_views: std::collections::BTreeMap<String, wgpu::TextureView> =
            std::collections::BTreeMap::new();
        let mut texture_objs: Vec<wgpu::Texture> = Vec::new();
        for (asset_id, (_, tex)) in &scene.textures {
            let (obj, view) = upload_texture(device, queue, tex);
            texture_objs.push(obj);
            texture_views.insert(asset_id.clone(), view);
        }
        let texture_count = texture_views.len();
        // Texture 对象须活到渲染完成：存入 Uploaded 的保留区
        // （此处借用局部变量，函数尾转移所有权）
        let mut keep_textures = texture_objs;

        let frame_uniform = make_buffer(
            device,
            queue,
            "frame-uniform",
            &vec![0u8; 416],
            wgpu::BufferUsages::UNIFORM,
        );
        let frame_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("frame-group"),
            layout: &state.frame_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: frame_uniform.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&state.shadow_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&state.shadow_sampler),
                },
            ],
        });
        let shadow_frame_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("shadow-frame-group"),
            layout: &state.shadow_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: frame_uniform.as_entire_binding(),
            }],
        });

        let mut draws = Vec::with_capacity(scene.draws.len());
        for draw in &scene.draws {
            let mat = &draw.material;
            let base = mat.base_color.to_linear();
            let emi = mat.emissive.to_linear();
            let has_map = mat
                .map_asset_id
                .as_ref()
                .map(|id| texture_views.contains_key(id))
                .unwrap_or(false);
            let has_rough = mat
                .roughness_map_asset_id
                .as_ref()
                .map(|id| texture_views.contains_key(id))
                .unwrap_or(false);
            let mat_vals: [f32; 12] = [
                base[0],
                base[1],
                base[2],
                mat.opacity,
                emi[0] * mat.emissive_intensity,
                emi[1] * mat.emissive_intensity,
                emi[2] * mat.emissive_intensity,
                mat.metalness,
                mat.roughness,
                if mat.unlit { 1.0 } else { 0.0 },
                if has_map { 1.0 } else { 0.0 },
                if has_rough { 1.0 } else { 0.0 },
            ];
            let mat_buffer = make_buffer(
                device,
                queue,
                "material-uniform",
                &f32_bytes(&mat_vals),
                wgpu::BufferUsages::UNIFORM,
            );
            let base_view = mat
                .map_asset_id
                .as_ref()
                .and_then(|id| texture_views.get(id))
                .unwrap_or(&state.white_view);
            let rough_view = mat
                .roughness_map_asset_id
                .as_ref()
                .and_then(|id| texture_views.get(id))
                .unwrap_or(&state.white_view);
            let material_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("material-group"),
                layout: &state.material_layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: mat_buffer.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(base_view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::Sampler(&state.sampler),
                    },
                    wgpu::BindGroupEntry {
                        binding: 3,
                        resource: wgpu::BindingResource::TextureView(rough_view),
                    },
                ],
            });
            // 材质 uniform buffer 由 bind group 引用计数保活；
            // 句柄丢弃安全（wgpu 内部 Arc）。为可读性保留注释。
            let _ = &mat_buffer;

            let nm = draw.world.normal_matrix();
            let mut model_vals: Vec<f32> = Vec::with_capacity(32);
            model_vals.extend_from_slice(&draw.world.0);
            model_vals.extend_from_slice(&nm);
            model_vals.extend_from_slice(&[
                if draw.receive_shadow { 1.0 } else { 0.0 },
                0.0,
                0.0,
                0.0,
            ]);
            let model_uniform = make_buffer(
                device,
                queue,
                "model-uniform",
                &f32_bytes(&model_vals),
                wgpu::BufferUsages::UNIFORM,
            );
            let model_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("model-group"),
                layout: &state.model_layout,
                entries: &[wgpu::BindGroupEntry {
                    binding: 0,
                    resource: model_uniform.as_entire_binding(),
                }],
            });
            // 透明判定：材质 opacity<1，或基础纹理含透明像素
            // （VN 立绘 alpha 通道；对齐 TS transparent 贴图语义）。
            let tex_transparent = mat
                .map_asset_id
                .as_ref()
                .and_then(|id| scene.textures.get(id))
                .map(|(_, t)| t.has_transparency())
                .unwrap_or(false);
            draws.push(GpuDraw {
                mesh_index: draw.mesh_index,
                material_group,
                model_group,
                _model_uniform: model_uniform,
                transparent: mat.is_transparent() || tex_transparent,
                cast_shadow: draw.cast_shadow,
                world_pos: draw.world.transform_point(Vec3f::ZERO),
            });
        }

        // keep_textures 所有权转移到 Uploaded（字段 _textures）
        let uploaded = Uploaded {
            meshes,
            draws,
            frame_uniform,
            frame_group,
            shadow_frame_group,
            texture_count,
            _textures: std::mem::take(&mut keep_textures),
        };
        let report = UploadReport {
            mesh_count: uploaded.meshes.len(),
            texture_count: uploaded.texture_count,
            draw_count: uploaded.draws.len(),
            device_generation: self.device_generation,
        };
        self.uploaded = Some(uploaded);
        Ok(report)
    }

    fn frame_uniform_bytes(&self, scene: &RenderScene, camera: &CameraDef, aspect: f32) -> Vec<u8> {
        let vp = camera.view_proj(aspect);
        // 阴影光 VP：方向光拟合 bounds（TS 固定 ±20 盒的登记差异）
        let light_vp = compute_light_vp(scene);
        let sky = Color::parse_hex("#cfe4ff")
            .unwrap_or(Color::WHITE)
            .to_linear();
        let ground = Color::parse_hex("#2a2118")
            .unwrap_or(Color::BLACK)
            .to_linear();
        let mut vals: Vec<f32> = Vec::with_capacity(104);
        vals.extend_from_slice(&vp.0);
        vals.extend_from_slice(&light_vp.0);
        vals.extend_from_slice(&[camera.eye.x, camera.eye.y, camera.eye.z, 1.0]);
        vals.extend_from_slice(&[sky[0], sky[1], sky[2], 0.55]);
        vals.extend_from_slice(&[ground[0], ground[1], ground[2], 0.0]);
        for i in 0..5 {
            if let Some(light) = scene.lights.get(i) {
                let (kind, range, decay, cos_in, cos_out) = match light.kind {
                    LightKind::Directional => (0.0, 0.0, 0.0, 0.0, 0.0),
                    LightKind::Point => (1.0, 30.0, 1.6, 0.0, 0.0),
                    LightKind::Spot => (
                        2.0,
                        40.0,
                        1.6,
                        (std::f32::consts::PI / 5.0 * 0.6).cos(),
                        (std::f32::consts::PI / 5.0).cos(),
                    ),
                };
                let pod = match light.kind {
                    LightKind::Directional => light.direction,
                    _ => light.position,
                };
                vals.extend_from_slice(&[pod.x, pod.y, pod.z, kind]);
                vals.extend_from_slice(&[
                    light.color_linear[0],
                    light.color_linear[1],
                    light.color_linear[2],
                    range,
                ]);
                vals.extend_from_slice(&[cos_in, cos_out, decay, 1.0]);
            } else {
                vals.extend_from_slice(&[0.0; 12]);
            }
        }
        f32_bytes(&vals)
    }

    fn render_passes(&mut self, encoder: &mut wgpu::CommandEncoder, target: &PassTarget<'_>) {
        let PassTarget {
            color_view,
            depth_view,
            width,
            height,
            camera,
            format,
        } = *target;
        // 按目标格式懒建管线集（离屏 sRGB / 窗口 surface 格式）
        {
            let state = self.state.as_mut().expect("state checked");
            if !state.pipelines.contains_key(&format) {
                let set =
                    make_pipeline_set(&state.device, &state.shader, &state.pipeline_layout, format);
                state.pipelines.insert(format, set);
            }
        }
        let scene = self.scene.as_ref().expect("scene checked");
        let aspect = width as f32 / height.max(1) as f32;
        let frame_bytes = self.frame_uniform_bytes(scene, camera, aspect);
        let state = self.state.as_ref().expect("state checked");
        let uploaded = self.uploaded.as_ref().expect("uploaded checked");
        state
            .queue
            .write_buffer(&uploaded.frame_uniform, 0, &frame_bytes);

        // 阴影 pass
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("shadow"),
                color_attachments: &[],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &state.shadow_view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&state.pipeline_shadow);
            pass.set_bind_group(0, &uploaded.shadow_frame_group, &[]);
            // 阴影 shader 只用 group0/2；group1 绑首个材质组占位
            if let Some(first) = uploaded.draws.first() {
                pass.set_bind_group(1, &first.material_group, &[]);
            }
            for draw in &uploaded.draws {
                if !draw.cast_shadow {
                    continue;
                }
                let mesh = &uploaded.meshes[draw.mesh_index];
                pass.set_bind_group(2, &draw.model_group, &[]);
                pass.set_vertex_buffer(0, mesh.vertex.slice(..));
                pass.set_index_buffer(mesh.index.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..mesh.index_count, 0, 0..1);
            }
        }

        // sRGB 目标：clear 值按线性写入并由硬件转 sRGB，
        // 故背景色须先转线性（与 Three setClearColor 语义一致）。
        let bg = scene.background.to_linear();
        let clear = wgpu::Color {
            r: bg[0] as f64,
            g: bg[1] as f64,
            b: bg[2] as f64,
            a: 1.0,
        };
        // 主 pass：不透明
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("main-opaque"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: color_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(clear),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: depth_view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&state.pipelines[&format].opaque);
            pass.set_bind_group(0, &uploaded.frame_group, &[]);
            for draw in &uploaded.draws {
                if draw.transparent {
                    continue;
                }
                let mesh = &uploaded.meshes[draw.mesh_index];
                pass.set_bind_group(1, &draw.material_group, &[]);
                pass.set_bind_group(2, &draw.model_group, &[]);
                pass.set_vertex_buffer(0, mesh.vertex.slice(..));
                pass.set_index_buffer(mesh.index.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..mesh.index_count, 0, 0..1);
            }
        }
        // 透明 pass：远→近
        let mut transparent: Vec<&GpuDraw> =
            uploaded.draws.iter().filter(|d| d.transparent).collect();
        transparent.sort_by(|a, b| {
            let da = a.world_pos.sub(camera.eye).length();
            let db = b.world_pos.sub(camera.eye).length();
            db.partial_cmp(&da).unwrap_or(std::cmp::Ordering::Equal)
        });
        if !transparent.is_empty() {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("main-transparent"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: color_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Load,
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: depth_view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Load,
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&state.pipelines[&format].transparent);
            pass.set_bind_group(0, &uploaded.frame_group, &[]);
            for draw in transparent {
                let mesh = &uploaded.meshes[draw.mesh_index];
                pass.set_bind_group(1, &draw.material_group, &[]);
                pass.set_bind_group(2, &draw.model_group, &[]);
                pass.set_vertex_buffer(0, mesh.vertex.slice(..));
                pass.set_index_buffer(mesh.index.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..mesh.index_count, 0, 0..1);
            }
        }
    }

    fn depth_view(&mut self, width: u32, height: u32) -> wgpu::TextureView {
        let need = match &self.depth_cache {
            Some((w, h, _)) => *w != width || *h != height,
            None => true,
        };
        if need {
            let texture = {
                let state = self.state.as_ref().expect("state checked");
                state.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("main-depth"),
                    size: wgpu::Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: DEPTH_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                    view_formats: &[],
                })
            };
            self.depth_cache = Some((width, height, texture));
        }
        self.depth_cache
            .as_ref()
            .expect("depth cached")
            .2
            .create_view(&wgpu::TextureViewDescriptor::default())
    }

    /// 离屏渲染一帧并读回（软件适配器亦可；永不作 GPU 证据）。
    pub fn render_offscreen(
        &mut self,
        width: u32,
        height: u32,
        camera: &CameraDef,
    ) -> Result<Frame, RenderError> {
        if self.is_lost() {
            return Err(RenderError::new(
                ERR_DEVICE_LOST,
                "device is lost; call recover() before rendering",
            ));
        }
        if self.uploaded.is_none() || self.scene.is_none() {
            return Err(RenderError::new(ERR_NO_SCENE, "no scene uploaded"));
        }
        let depth_view = self.depth_view(width, height);
        let bytes_per_row = align256(width * 4);
        let (texture, view, mut encoder, buffer) = {
            let state = self.state.as_ref().expect("state checked");
            let texture = state.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("offscreen-color"),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: COLOR_FORMAT,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
            let encoder = state
                .device
                .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
            let buffer = state.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("readback"),
                size: (bytes_per_row * height) as u64,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            (texture, view, encoder, buffer)
        };
        self.render_passes(
            &mut encoder,
            &PassTarget {
                color_view: &view,
                depth_view: &depth_view,
                width,
                height,
                camera,
                format: COLOR_FORMAT,
            },
        );

        encoder.copy_texture_to_buffer(
            wgpu::ImageCopyTexture {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::ImageCopyBuffer {
                buffer: &buffer,
                layout: wgpu::ImageDataLayout {
                    offset: 0,
                    bytes_per_row: Some(bytes_per_row),
                    rows_per_image: Some(height),
                },
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        {
            let state = self.state.as_ref().expect("state checked");
            state.queue.submit(Some(encoder.finish()));
        }

        let slice = buffer.slice(..);
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), wgpu::BufferAsyncError>>();
        slice.map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        {
            let state = self.state.as_ref().expect("state checked");
            state.device.poll(wgpu::Maintain::Wait);
        }
        let mapped: Result<(), wgpu::BufferAsyncError> = rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|_| RenderError::new(ERR_READBACK_FAILED, "map_async timed out"))?;
        mapped.map_err(|e| RenderError::new(ERR_READBACK_FAILED, format!("{e:?}")))?;
        let data = slice.get_mapped_range();
        let mut rgba = Vec::with_capacity((width * height * 4) as usize);
        for y in 0..height as usize {
            let start = y * bytes_per_row as usize;
            rgba.extend_from_slice(&data[start..start + (width * 4) as usize]);
        }
        drop(data);
        buffer.unmap();
        Ok(Frame {
            width,
            height,
            rgba,
        })
    }

    /// 渲染到外部 view（窗口 surface 呈现路径；窗口冒烟用）。
    /// 调用方负责 surface 获取/呈现与格式协商。
    pub fn render_to_view(
        &mut self,
        view: &wgpu::TextureView,
        format: wgpu::TextureFormat,
        width: u32,
        height: u32,
        camera: &CameraDef,
    ) -> Result<(), RenderError> {
        if self.is_lost() {
            return Err(RenderError::new(
                ERR_DEVICE_LOST,
                "device is lost; call recover() before rendering",
            ));
        }
        if self.uploaded.is_none() || self.scene.is_none() {
            return Err(RenderError::new(ERR_NO_SCENE, "no scene uploaded"));
        }
        let depth_view = self.depth_view(width, height);
        let state = self.state.as_ref().expect("state checked");
        let mut encoder = state
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
        self.render_passes(
            &mut encoder,
            &PassTarget {
                color_view: view,
                depth_view: &depth_view,
                width,
                height,
                camera,
                format,
            },
        );
        let state = self.state.as_ref().expect("state checked");
        state.queue.submit(Some(encoder.finish()));
        Ok(())
    }

    /// 窗口 surface 呈现一帧（配置 surface→取帧→渲染→present）。
    /// 相机取场景相机或构图相机。窗口冒烟用；真实显示环境
    /// 证据等级见四层分界（本机 NOT VERIFIED）。
    pub fn render_surface_frame(
        &mut self,
        surface: &wgpu::Surface<'static>,
        width: u32,
        height: u32,
    ) -> Result<(), RenderError> {
        if self.is_lost() {
            return Err(RenderError::new(
                ERR_DEVICE_LOST,
                "device is lost; call recover() before rendering",
            ));
        }
        let scene = self
            .scene
            .as_ref()
            .ok_or_else(|| RenderError::new(ERR_NO_SCENE, "no scene uploaded"))?;
        let camera = scene
            .camera
            .unwrap_or_else(|| crate::scene::framing_camera(scene.bounds));
        let state = self.state.as_ref().expect("state checked");
        let caps = surface.get_capabilities(&state.wgpu_adapter);
        let format = caps
            .formats
            .iter()
            .copied()
            .find(|f| f.is_srgb())
            .unwrap_or(caps.formats[0]);
        let config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            width: width.max(1),
            height: height.max(1),
            present_mode: wgpu::PresentMode::Fifo,
            alpha_mode: caps.alpha_modes[0],
            view_formats: vec![],
            desired_maximum_frame_latency: 2,
        };
        surface.configure(&state.device, &config);
        let frame = surface
            .get_current_texture()
            .map_err(|e| RenderError::new(ERR_READBACK_FAILED, format!("surface frame: {e:?}")))?;
        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        self.render_to_view(&view, format, width.max(1), height.max(1), &camera)?;
        frame.present();
        Ok(())
    }

    /// 模拟设备丢失：丢弃全部 GPU 资源并置丢失态
    /// （真实驱动丢失走 set_device_lost_callback 同一恢复路径；
    /// 本模拟以丢弃 device 等价触发，登记为模拟证据）。
    pub fn simulate_device_loss(&mut self) {
        self.uploaded = None;
        self.depth_cache = None;
        self.state = None;
        self.device_generation += 1;
    }

    /// 设备丢失恢复：重建 device 并按保留的 CPU 场景全量重上传。
    pub fn recover(&mut self, store: &AssetStore) -> Result<RecoveryReport, RenderError> {
        let scene = self
            .scene
            .clone()
            .ok_or_else(|| RenderError::new(ERR_NO_SCENE, "no retained scene to recover"))?;
        self.validate_live(store)?;
        self.state = Some(create_device_state()?);
        self.depth_cache = None;
        let reuploaded = self.upload_inner(&scene)?;
        let adapter = self
            .adapter_info()
            .ok_or_else(|| RenderError::new(ERR_DEVICE_LOST, "adapter missing after recover"))?;
        Ok(RecoveryReport {
            device_generation: self.device_generation,
            reuploaded,
            adapter,
        })
    }
}

fn align256(n: u32) -> u32 {
    (n + 255) & !255
}

fn compute_light_vp(scene: &RenderScene) -> Mat4 {
    let Some(dir_light) = scene
        .lights
        .iter()
        .find(|l| l.kind == LightKind::Directional)
    else {
        return Mat4::IDENTITY;
    };
    let center = if scene.bounds.is_empty() {
        Vec3f::ZERO
    } else {
        scene.bounds.center()
    };
    let radius = if scene.bounds.is_empty() {
        10.0
    } else {
        scene.bounds.radius().max(1.0)
    };
    let dir = dir_light.direction.normalized();
    let eye = center.sub(dir.scale(radius * 2.0));
    let up = if dir.y.abs() > 0.99 {
        Vec3f::new(1.0, 0.0, 0.0)
    } else {
        Vec3f::new(0.0, 1.0, 0.0)
    };
    let view = Mat4::look_at(eye, center, up);
    let proj = Mat4::ortho(-radius, radius, -radius, radius, 0.1, radius * 4.0 + 10.0);
    proj.mul(view)
}
