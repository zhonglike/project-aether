//! 二进制：窗口/主循环/切片装配/N1-N2 形态切换/崩溃报告。A1 仅 headless 冒烟入口，winit 窗口在无显示环境登记为未验证。
//!
//! A1 骨架：仅职责声明与边界占位，不含完整功能实现。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

/// 本 crate 的 A1 骨架标记：返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-player"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![
        aether_core_types::crate_name(),
        aether_scene::crate_name(),
        aether_ecs::crate_name(),
        aether_authority::crate_name(),
        aether_assets::crate_name(),
        aether_physics::crate_name(),
        aether_render::crate_name(),
        aether_audio::crate_name(),
        aether_input::crate_name(),
        aether_vn::crate_name(),
        aether_racing::crate_name(),
        aether_script::crate_name(),
        aether_ipc::crate_name(),
    ]
}
