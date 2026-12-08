//! 脚本宿主具名错误与终止码（Q-06：隔离/配额不可证即关闭脚本
//! 能力；所有拒绝与终止必须具名且入审计）。

/// 脚本错误/终止码（稳定协议面）。
pub mod err {
    pub const OK: &str = "SCRIPT_OK";
    pub const FUEL_EXHAUSTED: &str = "SCRIPT_FUEL_EXHAUSTED";
    pub const MEMORY_QUOTA: &str = "SCRIPT_MEMORY_QUOTA";
    pub const STACK_QUOTA: &str = "SCRIPT_STACK_QUOTA";
    pub const TIME_QUOTA: &str = "SCRIPT_TIME_QUOTA";
    pub const INSTANCE_QUOTA: &str = "SCRIPT_INSTANCE_QUOTA_EXCEEDED";
    pub const CAPABILITY_DENIED: &str = "SCRIPT_CAPABILITY_DENIED";
    pub const UNKNOWN_COMMAND: &str = "SCRIPT_UNKNOWN_COMMAND";
    pub const EXECUTOR_REJECTED: &str = "SCRIPT_EXECUTOR_REJECTED";
    pub const COMMAND_COMMITTED: &str = "SCRIPT_COMMAND_COMMITTED";
    pub const MISSING_IMPORT: &str = "SCRIPT_MISSING_IMPORT";
    pub const INVALID_COMPONENT: &str = "SCRIPT_INVALID_COMPONENT";
    pub const TRAP: &str = "SCRIPT_TRAP";
    pub const WASI_NOT_GRANTABLE: &str = "SCRIPT_WASI_NOT_GRANTABLE";
    pub const RHAI_NOT_ENABLED: &str = "SCRIPT_RHAI_NOT_ENABLED";
    pub const HOST_ERROR: &str = "SCRIPT_HOST_ERROR";
    pub const GUEST_LOG: &str = "SCRIPT_GUEST_LOG";
    pub const UNKNOWN_INSTANCE: &str = "SCRIPT_UNKNOWN_INSTANCE";
    pub const NO_RUN_EXPORT: &str = "SCRIPT_NO_RUN_EXPORT";
}

/// 结构化具名错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptError {
    pub code: &'static str,
    pub message: String,
}

impl ScriptError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for ScriptError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for ScriptError {}

pub type ScriptResult<T> = Result<T, ScriptError>;
