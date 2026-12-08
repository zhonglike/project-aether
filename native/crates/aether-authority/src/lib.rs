//! M0 命令语义执行器（Rust 侧）：足迹/校验/应用/重基、幂等账本、权限 epoch、WAL 读写与哈希链校验、租约 fencing。A1 仅骨架+契约占位，不实现完整权威内核。不得依赖 render/audio/player/script 内部实现。
//!
//! A1 骨架：仅职责声明与边界占位，不含完整功能实现。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

/// 本 crate 的 A1 骨架标记：返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-authority"
}

/// 权威写入的唯一入口形状（A1 契约占位）：一切权威修改只能以命令信封经此接口提交。
/// A1 不实现命令执行；返回具名未实现错误，禁止静默成功。
pub fn submit_command_placeholder(_envelope_json: &str) -> Result<(), &'static str> {
    Err("NAT_NOT_IMPLEMENTED_A1")
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![
        aether_core_types::crate_name(),
        aether_scene::crate_name(),
        aether_ecs::crate_name(),
    ]
}
