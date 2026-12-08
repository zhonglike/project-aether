//! winit 窗口冒烟：有显示环境时开窗呈现 wgpu 场景 30 帧后退出；
//! 无显示环境登记 NOT VERIFIED 并记录实际报错（本机 VM 无显示）。
//!
//! 运行：cargo run -p aether-render --bin window-smoke

use std::sync::Arc;

use aether_assets::AssetStore;
use aether_core_types::{Map, Value};
use aether_ecs::EcsMirror;
use aether_render::scene::RenderScene;
use aether_render::Renderer;
use winit::application::ApplicationHandler;
use winit::event::WindowEvent;
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::window::{Window, WindowId};

const TARGET_FRAMES: u32 = 30;

fn num(x: f64) -> Value {
    Value::Number(aether_core_types::Number::from_f64(x).expect("finite"))
}

fn smoke_scene() -> Value {
    let vec3 = |v: [f64; 3]| {
        let mut m = Map::new();
        m.insert("x".into(), num(v[0]));
        m.insert("y".into(), num(v[1]));
        m.insert("z".into(), num(v[2]));
        Value::Object(m)
    };
    let entity = |id: &str, name: &str, comps: Map<String, Value>| {
        let mut e = Map::new();
        e.insert("id".into(), Value::String(id.into()));
        e.insert("name".into(), Value::String(name.into()));
        e.insert("parentId".into(), Value::Null);
        e.insert("tags".into(), Value::Array(vec![]));
        e.insert("components".into(), Value::Object(comps));
        (id.to_string(), Value::Object(e))
    };
    let transform = |pos: [f64; 3], scale: [f64; 3]| {
        let mut tr = Map::new();
        tr.insert("position".into(), vec3(pos));
        tr.insert("rotation".into(), vec3([0.0, 0.0, 0.0]));
        tr.insert("scale".into(), vec3(scale));
        Value::Object(tr)
    };
    let mesh_renderer = |prim: &str, mat: &str| {
        let mut mr = Map::new();
        mr.insert("primitive".into(), Value::String(prim.into()));
        mr.insert("material".into(), Value::String(mat.into()));
        let mut mesh = Map::new();
        mesh.insert("assetId".into(), Value::String(String::new()));
        mr.insert("mesh".into(), Value::Object(mesh));
        Value::Object(mr)
    };
    let mut entities = Map::new();
    for (id, e) in [
        entity("box1", "Box", {
            let mut c = Map::new();
            c.insert(
                "Transform".into(),
                transform([0.0, 0.5, 0.0], [1.0, 1.0, 1.0]),
            );
            c.insert("MeshRenderer".into(), mesh_renderer("box", "plastic"));
            c
        }),
        entity("ball", "Ball", {
            let mut c = Map::new();
            c.insert(
                "Transform".into(),
                transform([1.6, 0.5, 0.4], [1.0, 1.0, 1.0]),
            );
            c.insert("MeshRenderer".into(), mesh_renderer("sphere", "gold"));
            c
        }),
        entity("sun", "Sun", {
            let mut c = Map::new();
            c.insert(
                "Transform".into(),
                transform([5.0, 8.0, 3.0], [1.0, 1.0, 1.0]),
            );
            let mut light = Map::new();
            light.insert("kind".into(), Value::String("directional".into()));
            light.insert("color".into(), Value::String("#fff2d8".into()));
            light.insert("intensity".into(), num(1.2));
            c.insert("Light".into(), Value::Object(light));
            c
        }),
    ] {
        entities.insert(id, e);
    }
    let mut scene = Map::new();
    scene.insert("formatVersion".into(), num(2.0));
    scene.insert("sceneId".into(), Value::String("window-smoke".into()));
    scene.insert("name".into(), Value::String("Window Smoke".into()));
    scene.insert("settings".into(), Value::Object(Map::new()));
    scene.insert("entities".into(), Value::Object(entities));
    let mut terrain = Map::new();
    terrain.insert("heights".into(), Value::Object(Map::new()));
    scene.insert("terrain".into(), Value::Object(terrain));
    Value::Object(scene)
}

struct App {
    window: Option<Arc<Window>>,
    surface: Option<wgpu::Surface<'static>>,
    renderer: Option<Renderer>,
    store: AssetStore,
    frames: u32,
    failed: Option<String>,
}

impl App {
    fn new() -> App {
        App {
            window: None,
            surface: None,
            renderer: None,
            store: AssetStore::new(),
            frames: 0,
            failed: None,
        }
    }

    fn init(&mut self, event_loop: &ActiveEventLoop) {
        let window = match event_loop.create_window(
            Window::default_attributes()
                .with_title("Aether window smoke")
                .with_inner_size(winit::dpi::LogicalSize::new(640, 360)),
        ) {
            Ok(w) => Arc::new(w),
            Err(e) => {
                self.failed = Some(format!("create_window: {e}"));
                return;
            }
        };
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::all(),
            ..Default::default()
        });
        let surface = match instance.create_surface(window.clone()) {
            Ok(s) => s,
            Err(e) => {
                self.failed = Some(format!("create_surface: {e}"));
                return;
            }
        };
        let mut renderer = match Renderer::new() {
            Ok(r) => r,
            Err(e) => {
                self.failed = Some(format!("renderer: {e}"));
                return;
            }
        };
        // surface 配置需要 adapter；用 renderer 的 device 所在适配器
        // 信息仅登记，配置经 surface capabilities 协商（取首选 sRGB）。
        let scene = smoke_scene();
        let lease = match self.store.load_scene_assets(&scene) {
            Ok(l) => l,
            Err(e) => {
                self.failed = Some(format!("load_scene_assets: {e}"));
                return;
            }
        };
        let mirror = match EcsMirror::from_scene(&scene) {
            Ok(m) => m,
            Err(e) => {
                self.failed = Some(format!("mirror: {e}"));
                return;
            }
        };
        let (render_scene, _) = RenderScene::build(&mirror, &lease, &mut self.store);
        if let Err(e) = renderer.upload(render_scene, &self.store) {
            self.failed = Some(format!("upload: {e}"));
            return;
        }
        self.window = Some(window);
        self.surface = Some(surface);
        self.renderer = Some(renderer);
    }
}

impl ApplicationHandler for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_none() && self.failed.is_none() {
            self.init(event_loop);
            if let Some(err) = &self.failed {
                println!("window-smoke: init failed: {err}");
                println!("window: NOT VERIFIED");
                event_loop.exit();
            }
        }
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        match event {
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::RedrawRequested => {
                let (Some(window), Some(surface), Some(renderer)) =
                    (&self.window, &self.surface, &mut self.renderer)
                else {
                    return;
                };
                let size = window.inner_size();
                if size.width == 0 || size.height == 0 {
                    return;
                }
                match renderer.render_surface_frame(surface, size.width, size.height) {
                    Ok(()) => {
                        self.frames += 1;
                        if self.frames >= TARGET_FRAMES {
                            let adapter = renderer.adapter_info();
                            println!(
                                "window-smoke: rendered {} frames; adapter={:?}",
                                self.frames, adapter
                            );
                            println!("window: OK (display environment)");
                            event_loop.exit();
                        } else {
                            window.request_redraw();
                        }
                    }
                    Err(e) => {
                        println!("window-smoke: frame failed: {e}");
                        println!("window: NOT VERIFIED");
                        event_loop.exit();
                    }
                }
            }
            _ => {}
        }
    }

    fn about_to_wait(&mut self, _event_loop: &ActiveEventLoop) {
        if let Some(window) = &self.window {
            window.request_redraw();
        }
    }
}

fn main() {
    let event_loop = match EventLoop::new() {
        Ok(el) => el,
        Err(e) => {
            println!("window-smoke: EventLoop::new failed: {e}");
            println!("window: NOT VERIFIED (headless environment, no display)");
            println!("GPU: NOT VERIFIED");
            return;
        }
    };
    event_loop.set_control_flow(ControlFlow::Poll);
    let mut app = App::new();
    if let Err(e) = event_loop.run_app(&mut app) {
        println!("window-smoke: run_app failed: {e}");
        println!("window: NOT VERIFIED (headless environment, no display)");
    }
    if let Some(err) = &app.failed {
        println!("window-smoke: {err}");
        println!("window: NOT VERIFIED");
    }
    println!("GPU: NOT VERIFIED (window smoke is not GPU evidence)");
}
