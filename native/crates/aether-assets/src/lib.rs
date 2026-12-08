//! 资产包加载（glTF/KTX2/OGG/WAV/字体子集）、句柄簿记、引用计数、卸载与悬空防护。
//!
//! A1 骨架：仅职责声明与边界占位，不含完整功能实现。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

/// 本 crate 的 A1 骨架标记：返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-assets"
}

/// 直接依赖清单（workspace 冒烟核对；同时使依赖边在代码中可达）。
pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name()]
}
