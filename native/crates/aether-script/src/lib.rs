//! WASM Component 宿主（默认零能力+显式 WASI allowlist+五项配额）+ Rhai 接口位（G15-A 不启用）。只能经 authority 命令提交接口影响世界，不得持有场景可变引用。
//!
//! A4 落地（wasmtime 51.0.1，Q-06 唯一批准脚本方向）：Host API
//! 仅经 M0 命令路径（Executor::submit）；WASI 逐接口 allowlist
//! 默认全关，filesystem/environment/network 永不授予；fuel/内存/
//! 栈/时间/实例数五项配额具名终止且入审计。隔离结论与逃逸测试
//! 证据见 docs/g15a/A4_WASM_ISOLATION.md。
//! 依赖边界由 `native/tools/check-deps.py` 自动检查。

pub mod audit;
pub mod error;
pub mod host;
pub mod quotas;
pub mod wat_fixtures;

pub use audit::{AuditLog, AuditRecord};
pub use error::{err, ScriptError, ScriptResult};
pub use host::{RunReport, ScriptHost, HOST_INTERFACE};
pub use quotas::{cmd, status, ScriptGrant, ScriptQuotas, WasiAllowlist};

/// Rhai 接口位（Q-06：接口预留、不启用；不得以 Rhai 降级替代
/// WASM Component 隔离结论）。
pub mod rhai_reserved {
    use crate::error::{err, ScriptError, ScriptResult};

    pub const ENABLED: bool = false;

    pub fn run_rhai(_source: &str) -> ScriptResult<()> {
        Err(ScriptError::new(
            err::RHAI_NOT_ENABLED,
            "Rhai is interface-reserved only in G15-A (Q-06); WASM Component is the only enabled script direction",
        ))
    }
}

/// 本 crate 名（workspace 冒烟与依赖图核对）。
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
