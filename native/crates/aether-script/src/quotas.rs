//! 五项配额与能力授予（#50 A4 WASM 口径）：默认零能力、WASI
//! 显式 allowlist（默认全关）、fuel/内存/栈/时间/实例数五项
//! 配额可测可审计。

use std::collections::BTreeSet;

use crate::error::{err, ScriptError, ScriptResult};

/// 五项资源配额。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScriptQuotas {
    /// wasmtime fuel 上限（指令计量）。
    pub fuel: u64,
    /// 线性内存上限（字节，ResourceLimiter 强制）。
    pub memory_bytes: usize,
    /// wasm 栈上限（字节，Config::max_wasm_stack）。
    pub stack_bytes: usize,
    /// 单次调用墙钟上限（毫秒，epoch 中断强制）。
    pub time_ms: u64,
    /// 并发存活组件实例上限（宿主注册表强制）。
    pub max_instances: usize,
}

impl Default for ScriptQuotas {
    fn default() -> Self {
        Self {
            fuel: 10_000_000,
            memory_bytes: 16 * 1024 * 1024,
            stack_bytes: 256 * 1024,
            time_ms: 1_000,
            max_instances: 4,
        }
    }
}

impl ScriptQuotas {
    pub fn validate(&self) -> ScriptResult<()> {
        if self.fuel == 0 {
            return Err(ScriptError::new(err::HOST_ERROR, "fuel quota must be > 0"));
        }
        if self.memory_bytes < 64 * 1024 {
            return Err(ScriptError::new(
                err::HOST_ERROR,
                "memory quota must be at least one wasm page (64KiB)",
            ));
        }
        if self.stack_bytes < 16 * 1024 {
            return Err(ScriptError::new(
                err::HOST_ERROR,
                "stack quota must be at least 16KiB",
            ));
        }
        if self.time_ms == 0 {
            return Err(ScriptError::new(err::HOST_ERROR, "time quota must be > 0"));
        }
        if self.max_instances == 0 {
            return Err(ScriptError::new(
                err::HOST_ERROR,
                "instance quota must be > 0",
            ));
        }
        Ok(())
    }
}

/// WASI allowlist（默认全关）。filesystem/environment/network 在
/// A4 永不授予：置 true 即具名拒绝（SCRIPT_WASI_NOT_GRANTABLE），
/// 不静默忽略。clocks/random/stdio_capture 可显式授予，授予方式
/// 是逐接口链接（未授予接口在 linker 中不存在，组件实例化即
/// 具名失败，而非运行时才拒绝）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WasiAllowlist {
    pub clocks: bool,
    pub random: bool,
    pub stdio_capture: bool,
    pub filesystem: bool,
    pub environment: bool,
    pub network: bool,
}

impl WasiAllowlist {
    pub fn validate(&self) -> ScriptResult<()> {
        let mut denied = Vec::new();
        if self.filesystem {
            denied.push("filesystem");
        }
        if self.environment {
            denied.push("environment");
        }
        if self.network {
            denied.push("network");
        }
        if denied.is_empty() {
            Ok(())
        } else {
            Err(ScriptError::new(
                err::WASI_NOT_GRANTABLE,
                format!(
                    "WASI capabilities not grantable in A4: {}",
                    denied.join(", ")
                ),
            ))
        }
    }

    /// 已授予的接口组名（审计与证据用）。
    pub fn granted_groups(&self) -> Vec<&'static str> {
        let mut out = Vec::new();
        if self.clocks {
            out.push("clocks");
        }
        if self.random {
            out.push("random");
        }
        if self.stdio_capture {
            out.push("stdio_capture");
        }
        out
    }
}

/// Host 命令码（guest 可见的全部世界影响面）。
pub mod cmd {
    pub const INCREMENT_COUNTER: u32 = 1;
    pub const CREATE_ENTITY: u32 = 2;
    pub const DELETE_ENTITY: u32 = 3;
    pub const RENAME_ENTITY: u32 = 4;

    pub fn is_known(code: u32) -> bool {
        matches!(
            code,
            INCREMENT_COUNTER | CREATE_ENTITY | DELETE_ENTITY | RENAME_ENTITY
        )
    }

    pub fn name(code: u32) -> &'static str {
        match code {
            INCREMENT_COUNTER => "scene.incrementCounter",
            CREATE_ENTITY => "entity.create",
            DELETE_ENTITY => "entity.delete",
            RENAME_ENTITY => "entity.rename",
            _ => "<unknown>",
        }
    }
}

/// 脚本命令能力授予：默认仅计数器递增（最小权限）；其余命令
/// 须显式授予，越权提交具名拒绝并入审计。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptGrant {
    pub allowed_commands: BTreeSet<u32>,
}

impl Default for ScriptGrant {
    fn default() -> Self {
        Self {
            allowed_commands: BTreeSet::from([cmd::INCREMENT_COUNTER]),
        }
    }
}

impl ScriptGrant {
    pub fn allowing(codes: &[u32]) -> Self {
        Self {
            allowed_commands: codes.iter().copied().collect(),
        }
    }
    pub fn allows(&self, code: u32) -> bool {
        self.allowed_commands.contains(&code)
    }
}

/// submit 返回给 guest 的状态码。
pub mod status {
    pub const COMMITTED: u32 = 0;
    pub const CAPABILITY_DENIED: u32 = 1;
    pub const UNKNOWN_COMMAND: u32 = 2;
    pub const EXECUTOR_REJECTED: u32 = 3;
}
