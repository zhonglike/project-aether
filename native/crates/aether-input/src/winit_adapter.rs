//! winit 事件归一化适配：winit 窗口/设备事件 → [`RawEvent`]。
//! 输入核心不依赖 winit 类型；本模块是唯一 winit 接触面
//! （与渲染层共用同一 winit 事件循环，player 组合时接线）。
//!
//! 键码：winit `KeyCode` 的 Debug 名与 DOM `e.code` 同名
//! （KeyW/Space/ShiftLeft/ArrowUp…），直接用作归一化键码。

use winit::event::{
    DeviceEvent, ElementState, MouseButton as WinitMouseButton, MouseScrollDelta, WindowEvent,
};
use winit::keyboard::PhysicalKey;

use crate::event::{Modifiers, MouseButton, RawEvent};

/// 有状态适配器（光标增量需上一位置）。
#[derive(Default)]
pub struct WinitAdapter {
    last_cursor: Option<(f64, f64)>,
}

impl WinitAdapter {
    pub fn new() -> WinitAdapter {
        WinitAdapter::default()
    }

    /// 转换窗口事件（无对应归一化事件时返回 None）。
    pub fn convert_window(&mut self, event: &WindowEvent) -> Option<RawEvent> {
        match event {
            WindowEvent::KeyboardInput { event: key, .. } => {
                let code = match key.physical_key {
                    PhysicalKey::Code(c) => format!("{c:?}"),
                    PhysicalKey::Unidentified(_) => return None,
                };
                match key.state {
                    ElementState::Pressed => Some(RawEvent::KeyDown {
                        code,
                        repeat: key.repeat,
                    }),
                    ElementState::Released => Some(RawEvent::KeyUp { code }),
                }
            }
            WindowEvent::ModifiersChanged(mods) => {
                let m = mods.state();
                Some(RawEvent::ModifiersChanged(Modifiers {
                    ctrl: m.control_key(),
                    shift: m.shift_key(),
                    alt: m.alt_key(),
                    meta: m.super_key(),
                }))
            }
            WindowEvent::MouseInput { state, button, .. } => {
                let button = match button {
                    WinitMouseButton::Left => MouseButton::Left,
                    WinitMouseButton::Right => MouseButton::Right,
                    WinitMouseButton::Middle => MouseButton::Middle,
                    WinitMouseButton::Back => MouseButton::Other(3),
                    WinitMouseButton::Forward => MouseButton::Other(4),
                    WinitMouseButton::Other(n) => MouseButton::Other(*n),
                };
                Some(RawEvent::MouseButton {
                    button,
                    pressed: *state == ElementState::Pressed,
                })
            }
            WindowEvent::CursorMoved { position, .. } => {
                let cur = (position.x, position.y);
                let delta = self.last_cursor.map(|(lx, ly)| (cur.0 - lx, cur.1 - ly));
                self.last_cursor = Some(cur);
                delta.map(|(dx, dy)| RawEvent::MouseMove { dx, dy })
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let dy = match delta {
                    MouseScrollDelta::LineDelta(_, y) => *y as f64,
                    MouseScrollDelta::PixelDelta(p) => p.y / 100.0,
                };
                // winit 正=向上滚；归一化正=向下滚
                Some(RawEvent::MouseWheel { dy: -dy })
            }
            WindowEvent::Focused(focused) => Some(if *focused {
                RawEvent::FocusGained
            } else {
                RawEvent::FocusLost
            }),
            _ => None,
        }
    }

    /// 转换设备事件（原始鼠标运动，指针锁定 look 的首选源）。
    pub fn convert_device(&mut self, event: &DeviceEvent) -> Option<RawEvent> {
        match event {
            DeviceEvent::MouseMotion { delta } => Some(RawEvent::MouseMove {
                dx: delta.0,
                dy: delta.1,
            }),
            _ => None,
        }
    }
}
