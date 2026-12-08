//! 场景/命令/信封 Rust 类型镜像 + canonical 序列化 + SHA-256/CRC32（与 TS hash.ts/serialize.ts 逐字等价实现目标）。无内部依赖；纯函数，金标向量主场。
//!
//! A1 骨架：仅职责声明与边界占位，不含完整功能实现。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

/// 本 crate 的 A1 骨架标记：返回 crate 名，供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-core-types"
}
