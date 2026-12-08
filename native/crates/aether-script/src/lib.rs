//! WASM Component 宿主（默认零能力+显式 WASI allowlist+五项配额）+ Rhai 接口位（G15-A 不启用）。只能经 authority 命令提交接口影响世界，不得持有场景可变引用。A1 仅接口骨架。
//!
//! A1 骨架：仅职责声明与边界占位，不含完整功能实现。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

/// 本 crate 的 A1 骨架标记：返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-script"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![
        aether_core_types::crate_name(),
        aether_authority::crate_name(),
    ]
}
