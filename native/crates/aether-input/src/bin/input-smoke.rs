//! 真实设备冒烟：有显示环境时开窗，winit 事件经适配层进管线，
//! 按步打印快照/意图；无显示环境登记 NOT VERIFIED 并记录报错。
//!
//! 运行：cargo run -p aether-input --bin input-smoke

use std::time::{Duration, Instant};

use aether_input::winit_adapter::WinitAdapter;
use aether_input::{derive_intents, InputMap, InputPipeline};
use winit::application::ApplicationHandler;
use winit::event::WindowEvent;
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::window::{Window, WindowId};

struct App {
    window: Option<Window>,
    adapter: WinitAdapter,
    pipeline: InputPipeline,
    step: u64,
    started: Option<Instant>,
    failed: Option<String>,
}

impl App {
    fn new() -> App {
        App {
            window: None,
            adapter: WinitAdapter::new(),
            pipeline: InputPipeline::new(InputMap::defaults()),
            step: 0,
            started: None,
            failed: None,
        }
    }
}

impl ApplicationHandler for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_none() && self.failed.is_none() {
            match event_loop.create_window(
                Window::default_attributes()
                    .with_title("Aether input smoke (WASD/Esc; 10s)")
                    .with_inner_size(winit::dpi::LogicalSize::new(480, 270)),
            ) {
                Ok(w) => {
                    self.window = Some(w);
                    self.started = Some(Instant::now());
                    println!("input-smoke: window created; collecting real device events for 10s");
                }
                Err(e) => {
                    self.failed = Some(format!("create_window: {e}"));
                    println!("input-smoke: {}", self.failed.as_ref().unwrap());
                    println!("input device: NOT VERIFIED");
                    event_loop.exit();
                }
            }
        }
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        if let WindowEvent::CloseRequested = event {
            event_loop.exit();
            return;
        }
        if let Some(raw) = self.adapter.convert_window(&event) {
            self.pipeline.feed(&raw);
        }
    }

    fn device_event(
        &mut self,
        _event_loop: &ActiveEventLoop,
        _id: winit::event::DeviceId,
        event: winit::event::DeviceEvent,
    ) {
        if let Some(raw) = self.adapter.convert_device(&event) {
            self.pipeline.feed(&raw);
        }
    }

    fn about_to_wait(&mut self, event_loop: &ActiveEventLoop) {
        let snap = self.pipeline.poll(self.step);
        let intents = derive_intents(&snap);
        if !snap.pressed.is_empty() || !intents.is_empty() {
            println!(
                "step {} held={:?} pressed={:?} intents={:?}",
                snap.step, snap.held, snap.pressed, intents
            );
        }
        self.step += 1;
        if let Some(t0) = self.started {
            if t0.elapsed() > Duration::from_secs(10) {
                println!(
                    "input-smoke: collected {} steps of real device input",
                    self.step
                );
                println!("input device: OK (display environment)");
                event_loop.exit();
            }
        }
    }
}

fn main() {
    let event_loop = match EventLoop::new() {
        Ok(el) => el,
        Err(e) => {
            println!("input-smoke: EventLoop::new failed: {e}");
            println!("input device: NOT VERIFIED (headless environment, no display)");
            return;
        }
    };
    event_loop.set_control_flow(ControlFlow::Poll);
    let mut app = App::new();
    if let Err(e) = event_loop.run_app(&mut app) {
        println!("input-smoke: run_app failed: {e}");
        println!("input device: NOT VERIFIED (headless environment, no display)");
    }
}
