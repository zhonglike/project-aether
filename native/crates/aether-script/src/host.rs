//! WASM Component 宿主（wasmtime 51.0.1 + wasmtime-wasi 51.0.1，
//! Apache-2.0 WITH LLVM-exception）：默认零能力、WASI 逐接口
//! allowlist、五项配额、Host API 仅经 M0 命令路径（aether-authority
//! Executor::submit）。脚本不持有场景可变引用；越权具名拒绝并
//! 入审计。隔离/配额任一不可证时按 Q-06 关闭脚本能力（见
//! docs/g15a/A4_WASM_ISOLATION.md 的证据结论）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use aether_authority::{Executor, MemoryWalWriter};
use aether_core_types::{Map, Value};
use wasmtime::component::{Component, HasData, Instance, Linker, ResourceTable};
use wasmtime::{Config, Engine, ResourceLimiter, Store, StoreContextMut, Trap};
use wasmtime_wasi::p2::bindings;
use wasmtime_wasi::p2::pipe::MemoryOutputPipe;
use wasmtime_wasi::{WasiCtx, WasiCtxView, WasiView};

use crate::audit::AuditLog;
use crate::error::{err, ScriptError, ScriptResult};
use crate::quotas::{cmd, status, ScriptGrant, ScriptQuotas, WasiAllowlist};

/// Host 接口名（guest 唯一世界影响面）。
pub const HOST_INTERFACE: &str = "aether:host/commands";

/// 内存配额限制器：grow 超限即具名 trap 并置 denied 标志供
/// 宿主分类（SCRIPT_MEMORY_QUOTA），不依赖 trap 文案猜测。
struct QuotaLimiter {
    memory_bytes: usize,
    denied_memory: bool,
    core_instances: usize,
    memories: usize,
}

impl ResourceLimiter for QuotaLimiter {
    fn memory_growing(
        &mut self,
        _current: usize,
        desired: usize,
        _maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        if desired > self.memory_bytes {
            self.denied_memory = true;
            return Err(wasmtime::Error::msg(format!(
                "aether memory quota exceeded: desired {desired} > limit {}",
                self.memory_bytes
            )));
        }
        Ok(true)
    }
    fn table_growing(
        &mut self,
        _current: usize,
        desired: usize,
        _maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        // 表元素上限与内存配额同量级封顶（防表炸弹绕过内存配额）。
        if desired > 1_000_000 {
            self.denied_memory = true;
            return Err(wasmtime::Error::msg(
                "aether table quota exceeded: desired > 1000000 elements",
            ));
        }
        Ok(true)
    }
    fn instances(&self) -> usize {
        self.core_instances
    }
    fn memories(&self) -> usize {
        self.memories
    }
    fn tables(&self) -> usize {
        self.memories * 4
    }
}

/// Executor 的 Send 包装（wasmtime 要求 Store 数据 Send）。
///
/// SAFETY: ScriptHost::new 在包装前把 Executor 内部两个 FnMut 盒
/// 替换为确定 Send 的值——uuid_gen 换为 os_random_uuid（fn 项）、
/// fence_check 换为调用方显式提供的 Send 闭包（或恒真闭包）——
/// 因此被包装的 Executor 实际只含 Send 值。包装后 Executor 仅经
/// ScriptHost 的 &mut 独占访问，不存在并发调用。set_uuid_generator/
/// set_fence_check 未经本包装对外暴露，前提由本模块封闭保证。
struct SendExecutor(Executor<MemoryWalWriter>);
// SAFETY: 见上方类型文档——构造时已替换全部非 Send 盒子为 Send 值，
// 且访问面被 ScriptHost 独占。
unsafe impl Send for SendExecutor {}

impl std::ops::Deref for SendExecutor {
    type Target = Executor<MemoryWalWriter>;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl std::ops::DerefMut for SendExecutor {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

struct HostState {
    executor: SendExecutor,
    actor: String,
    grant: ScriptGrant,
    audit: AuditLog,
    seq: u64,
    limiter: QuotaLimiter,
    wasi: WasiCtx,
    table: ResourceTable,
}

impl WasiView for HostState {
    fn ctx(&mut self) -> WasiCtxView<'_> {
        WasiCtxView {
            ctx: &mut self.wasi,
            table: &mut self.table,
        }
    }
}

impl HostState {
    fn hash_lo(&self) -> u64 {
        let hash = self.executor.state_hash();
        let bytes = hash.as_bytes();
        let mut buf = [0u8; 8];
        buf.copy_from_slice(&bytes[..8.min(bytes.len())]);
        u64::from_be_bytes(buf)
    }

    /// Host API submit：唯一世界影响路径。命令码→M0 信封→
    /// Executor::submit；越权/未知码在宿主层具名拒绝，执行器
    /// 拒绝原样入审计（执行器错误码保留在 detail）。
    fn submit(&mut self, code: u32, arg0: u32, arg1: i64) -> u32 {
        let hash_before = self.executor.state_hash();
        let revision = self.executor.revision();
        if !cmd::is_known(code) {
            self.audit.record(
                err::UNKNOWN_COMMAND,
                &self.actor.clone(),
                format!("unknown host command code {code}"),
                &hash_before,
                &hash_before,
                revision,
            );
            return status::UNKNOWN_COMMAND;
        }
        if !self.grant.allows(code) {
            self.audit.record(
                err::CAPABILITY_DENIED,
                &self.actor.clone(),
                format!(
                    "command {} (code {code}) not in script grant",
                    cmd::name(code)
                ),
                &hash_before,
                &hash_before,
                revision,
            );
            return status::CAPABILITY_DENIED;
        }
        let (ty, params) = build_command(code, arg0, arg1);
        self.seq += 1;
        let mut envelope = Map::new();
        envelope.insert(
            "commandId".to_string(),
            Value::String(format!("script-{}-{}", self.actor, self.seq)),
        );
        envelope.insert("actor".to_string(), Value::String(self.actor.clone()));
        envelope.insert(
            "baseRevision".to_string(),
            Value::Number(self.executor.revision().into()),
        );
        envelope.insert("type".to_string(), Value::String(ty.to_string()));
        envelope.insert("params".to_string(), params);
        let result = self.executor.submit(&Value::Object(envelope));
        let hash_after = self.executor.state_hash();
        let revision_after = self.executor.revision();
        match result.get("status").and_then(|v| v.as_str()) {
            Some("committed") => {
                self.audit.record(
                    err::COMMAND_COMMITTED,
                    &self.actor.clone(),
                    format!("{} committed at revision {revision_after}", cmd::name(code)),
                    &hash_before,
                    &hash_after,
                    revision_after,
                );
                status::COMMITTED
            }
            _ => {
                let code_str = result
                    .get("code")
                    .and_then(|v| v.as_str())
                    .unwrap_or("UNKNOWN");
                let message = result.get("message").and_then(|v| v.as_str()).unwrap_or("");
                self.audit.record(
                    err::EXECUTOR_REJECTED,
                    &self.actor.clone(),
                    format!(
                        "{} rejected by executor: {code_str}: {message}",
                        cmd::name(code)
                    ),
                    &hash_before,
                    &hash_after,
                    revision_after,
                );
                status::EXECUTOR_REJECTED
            }
        }
    }
}

fn build_command(code: u32, arg0: u32, arg1: i64) -> (&'static str, Value) {
    let mut params = Map::new();
    match code {
        cmd::INCREMENT_COUNTER => {
            params.insert(
                "key".to_string(),
                Value::String(format!("script_counter_{arg0}")),
            );
            params.insert("by".to_string(), Value::Number(arg1.into()));
            ("scene.incrementCounter", Value::Object(params))
        }
        cmd::CREATE_ENTITY => {
            params.insert(
                "entityId".to_string(),
                Value::String(format!("script_ent_{arg0}")),
            );
            params.insert(
                "name".to_string(),
                Value::String(format!("ScriptEnt{arg0}")),
            );
            ("entity.create", Value::Object(params))
        }
        cmd::DELETE_ENTITY => {
            params.insert(
                "entityId".to_string(),
                Value::String(format!("script_ent_{arg0}")),
            );
            ("entity.delete", Value::Object(params))
        }
        _ => {
            params.insert(
                "entityId".to_string(),
                Value::String(format!("script_ent_{arg0}")),
            );
            params.insert("name".to_string(), Value::String(format!("Renamed{arg1}")));
            ("entity.rename", Value::Object(params))
        }
    }
}

// WASI 逐接口链接的 HasData 标记（数据面与 wasmtime-wasi 内部
// add_to_linker_sync 使用的视图一致，但只链接被授予的接口组）。
struct HasIo;
impl HasData for HasIo {
    type Data<'a> = &'a mut ResourceTable;
}
struct HasClocks;
impl HasData for HasClocks {
    type Data<'a> = wasmtime_wasi::clocks::WasiClocksCtxView<'a>;
}
struct HasRandom;
impl HasData for HasRandom {
    type Data<'a> = &'a mut wasmtime_wasi::random::WasiRandomCtx;
}
struct HasCli;
impl HasData for HasCli {
    type Data<'a> = wasmtime_wasi::cli::WasiCliCtxView<'a>;
}

fn link_wasi_allowlist(
    linker: &mut Linker<HostState>,
    allowlist: &WasiAllowlist,
) -> ScriptResult<()> {
    let map = |e: wasmtime::Error| ScriptError::new(err::HOST_ERROR, format!("link WASI: {e}"));
    if allowlist.clocks || allowlist.stdio_capture {
        // io 基础接口（pollable/stream 资源面）：clocks 的
        // subscribe-* 与 stdio 的 stream 句柄依赖它。
        bindings::sync::io::error::add_to_linker::<HostState, HasIo>(linker, |t| t.ctx().table)
            .map_err(map)?;
        bindings::sync::io::poll::add_to_linker::<HostState, HasIo>(linker, |t| t.ctx().table)
            .map_err(map)?;
        bindings::sync::io::streams::add_to_linker::<HostState, HasIo>(linker, |t| t.ctx().table)
            .map_err(map)?;
    }
    if allowlist.clocks {
        bindings::clocks::wall_clock::add_to_linker::<HostState, HasClocks>(linker, |t| {
            wasmtime_wasi::clocks::WasiClocksView::clocks(t)
        })
        .map_err(map)?;
        bindings::clocks::monotonic_clock::add_to_linker::<HostState, HasClocks>(linker, |t| {
            wasmtime_wasi::clocks::WasiClocksView::clocks(t)
        })
        .map_err(map)?;
    }
    if allowlist.random {
        bindings::random::random::add_to_linker::<HostState, HasRandom>(linker, |t| {
            wasmtime_wasi::random::WasiRandomView::random(t)
        })
        .map_err(map)?;
    }
    if allowlist.stdio_capture {
        bindings::cli::stdin::add_to_linker::<HostState, HasCli>(linker, |t| {
            wasmtime_wasi::cli::WasiCliView::cli(t)
        })
        .map_err(map)?;
        bindings::cli::stdout::add_to_linker::<HostState, HasCli>(linker, |t| {
            wasmtime_wasi::cli::WasiCliView::cli(t)
        })
        .map_err(map)?;
        bindings::cli::stderr::add_to_linker::<HostState, HasCli>(linker, |t| {
            wasmtime_wasi::cli::WasiCliView::cli(t)
        })
        .map_err(map)?;
    }
    Ok(())
}

/// 一次 run 的报告（配额终止以 outcome_code 具名，不抛错丢失证据）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunReport {
    pub outcome_code: &'static str,
    pub guest_value: Option<u32>,
    pub fuel_consumed: u64,
    pub hash_before: String,
    pub hash_after: String,
    pub revision_before: u64,
    pub revision_after: u64,
    pub detail: String,
}

impl RunReport {
    pub fn hash_unchanged(&self) -> bool {
        self.hash_before == self.hash_after && self.revision_before == self.revision_after
    }
}

pub struct ScriptHost {
    engine: Engine,
    // Option 仅为 trap 后重建 Store 时移出状态（wasmtime 组件实例
    // trap 后 store 处于 entered 残留态，新实例会 CannotEnterComponent；
    // 重建 Store 是隔离恢复的确定性路径，状态/审计随 into_data 保留）。
    store: Option<Store<HostState>>,
    linker: Linker<HostState>,
    quotas: ScriptQuotas,
    instances: HashMap<u64, Instance>,
    next_instance: u64,
    stdout_pipe: MemoryOutputPipe,
    stderr_pipe: MemoryOutputPipe,
}

impl ScriptHost {
    /// 以给定执行器构建宿主。脚本 actor 被授予 scene.edit（M0
    /// 子集命令的唯一 capability）；scene.admin/scene.force-undo
    /// 等 owner 级能力永不授予脚本 actor。
    ///
    /// fence：租约 fencing 检查（fence #3）的 Send 闭包；None 表示
    /// 本嵌入不做租约 fencing（恒真），由调用方显式承担——宿主
    /// 不静默沿用执行器内既有 fence 盒（Send 前提封闭，见
    /// SendExecutor 文档）。uuid 生成统一换为 OS 随机源。
    pub fn new(
        mut executor: Executor<MemoryWalWriter>,
        actor: &str,
        grant: ScriptGrant,
        wasi: WasiAllowlist,
        quotas: ScriptQuotas,
        fence: Option<Box<dyn FnMut() -> bool + Send>>,
    ) -> ScriptResult<Self> {
        quotas.validate()?;
        wasi.validate()?;
        executor.permissions.grant(actor, "scene.edit");
        executor.set_uuid_generator(aether_authority::os_random_uuid);
        match fence {
            Some(f) => executor.set_fence_check(f),
            None => executor.set_fence_check(|| true),
        }

        let mut config = Config::new();
        config.consume_fuel(true);
        config.epoch_interruption(true);
        config.max_wasm_stack(quotas.stack_bytes);
        config.wasm_component_model(true);
        let engine = Engine::new(&config)
            .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("engine: {e}")))?;

        let stdout_pipe = MemoryOutputPipe::new(64 * 1024);
        let stderr_pipe = MemoryOutputPipe::new(64 * 1024);
        let mut builder = WasiCtx::builder();
        builder.allow_tcp(false);
        builder.allow_udp(false);
        builder.allow_ip_name_lookup(false);
        builder.stdout(stdout_pipe.clone());
        builder.stderr(stderr_pipe.clone());
        // stdin 默认关闭；env/args/preopens 默认空（不授予）。
        let wasi_ctx = builder.build();

        let state = HostState {
            executor: SendExecutor(executor),
            actor: actor.to_string(),
            grant,
            audit: AuditLog::new(),
            seq: 0,
            limiter: QuotaLimiter {
                memory_bytes: quotas.memory_bytes,
                denied_memory: false,
                core_instances: quotas.max_instances * 16 + 16,
                memories: quotas.max_instances * 4 + 4,
            },
            wasi: wasi_ctx,
            table: ResourceTable::new(),
        };
        let mut store = Store::new(&engine, state);
        store.limiter(|s| &mut s.limiter);

        let mut linker = Linker::new(&engine);
        {
            let mut host = linker
                .instance(HOST_INTERFACE)
                .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("linker: {e}")))?;
            host.func_wrap(
                "submit",
                |mut ctx: StoreContextMut<'_, HostState>, (code, arg0, arg1): (u32, u32, i64)| {
                    Ok((ctx.data_mut().submit(code, arg0, arg1),))
                },
            )
            .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("link submit: {e}")))?;
            host.func_wrap(
                "state-hash-lo",
                |ctx: StoreContextMut<'_, HostState>, ()| Ok((ctx.data().hash_lo(),)),
            )
            .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("link hash: {e}")))?;
            host.func_wrap("revision", |ctx: StoreContextMut<'_, HostState>, ()| {
                Ok((ctx.data().executor.revision(),))
            })
            .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("link revision: {e}")))?;
            host.func_wrap(
                "log",
                |mut ctx: StoreContextMut<'_, HostState>, (code,): (u32,)| {
                    let state = ctx.data_mut();
                    let hash = state.executor.state_hash();
                    let revision = state.executor.revision();
                    let actor = state.actor.clone();
                    state.audit.record(
                        err::GUEST_LOG,
                        &actor,
                        format!("guest log code {code}"),
                        &hash,
                        &hash,
                        revision,
                    );
                    Ok(())
                },
            )
            .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("link log: {e}")))?;
        }
        link_wasi_allowlist(&mut linker, &wasi)?;

        Ok(Self {
            engine,
            store: Some(store),
            linker,
            quotas,
            instances: HashMap::new(),
            next_instance: 0,
            stdout_pipe,
            stderr_pipe,
        })
    }

    /// 空场景便捷构造（测试/证据用；场景形状与 authority 测试一致）。
    pub fn with_empty_scene(
        actor: &str,
        grant: ScriptGrant,
        wasi: WasiAllowlist,
        quotas: ScriptQuotas,
    ) -> ScriptResult<Self> {
        let scene = aether_core_types::parse_json(
            r#"{"formatVersion":2,"sceneId":"script-scene","name":"ScriptScene","settings":{},"entities":{},"terrain":{"heights":{}}}"#,
        )
        .map_err(|e| ScriptError::new(err::HOST_ERROR, e))?;
        Self::new(
            Executor::new(scene, MemoryWalWriter::new()),
            actor,
            grant,
            wasi,
            quotas,
            None,
        )
    }

    pub fn state_hash(&self) -> String {
        self.store().data().executor.state_hash()
    }
    pub fn revision(&self) -> u64 {
        self.store().data().executor.revision()
    }
    pub fn executor_state(&self) -> Value {
        self.store().data().executor.state()
    }
    pub fn audit(&self) -> &AuditLog {
        &self.store().data().audit
    }
    pub fn live_instances(&self) -> usize {
        self.instances.len()
    }
    pub fn stdout_contents(&self) -> Vec<u8> {
        self.stdout_pipe.contents().to_vec()
    }
    pub fn stderr_contents(&self) -> Vec<u8> {
        self.stderr_pipe.contents().to_vec()
    }

    /// 宿主操作面：调整脚本 actor 的执行器 capability（测试执行器
    /// 层 PERMISSION_DENIED 用；guest 无此入口）。
    pub fn set_actor_capability(&mut self, capability: &str, granted: bool) {
        let state = self.store_mut().data_mut();
        let actor = state.actor.clone();
        if granted {
            state.executor.permissions.grant(&actor, capability);
        } else {
            state.executor.permissions.revoke(&actor, capability);
        }
    }

    fn store(&self) -> &Store<HostState> {
        self.store.as_ref().expect("store present")
    }

    fn store_mut(&mut self) -> &mut Store<HostState> {
        self.store.as_mut().expect("store present")
    }

    /// trap 后重建 Store：状态（含执行器与审计）经 into_data 保留，
    /// 全部存活实例句柄失效（旧 id 后续调用具名 UNKNOWN_INSTANCE）。
    fn rebuild_store(&mut self) {
        let engine = self.engine.clone();
        let state = self.store.take().expect("store present").into_data();
        let mut store = Store::new(&engine, state);
        store.limiter(|s| &mut s.limiter);
        self.store = Some(store);
        self.instances.clear();
    }

    fn audit_now(&mut self, code: &'static str, detail: String) {
        let state = self.store_mut().data_mut();
        let hash = state.executor.state_hash();
        let revision = state.executor.revision();
        let actor = state.actor.clone();
        state
            .audit
            .record(code, &actor, detail, &hash, &hash, revision);
    }

    /// 实例化组件（WAT 文本或二进制）。实例配额、缺失导入、非法
    /// 组件均具名拒绝并入审计。
    pub fn instantiate(&mut self, component_src: &str) -> ScriptResult<u64> {
        let component = match Component::new(&self.engine, component_src) {
            Ok(c) => c,
            Err(e) => {
                let detail = format!("invalid component: {e:?}");
                self.audit_now(err::INVALID_COMPONENT, detail.clone());
                return Err(ScriptError::new(err::INVALID_COMPONENT, detail));
            }
        };
        if self.instances.len() >= self.quotas.max_instances {
            let detail = format!(
                "instance quota exceeded: {} live >= max {}",
                self.instances.len(),
                self.quotas.max_instances
            );
            self.audit_now(err::INSTANCE_QUOTA, detail.clone());
            return Err(ScriptError::new(err::INSTANCE_QUOTA, detail));
        }
        let fuel = self.quotas.fuel;
        self.store_mut()
            .set_fuel(fuel)
            .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("set_fuel: {e}")))?;
        self.store_mut().data_mut().limiter.denied_memory = false;
        match self
            .linker
            .instantiate(self.store.as_mut().expect("store present"), &component)
        {
            Ok(instance) => {
                self.next_instance += 1;
                let id = self.next_instance;
                self.instances.insert(id, instance);
                Ok(id)
            }
            Err(e) => {
                let message = format!("{e}");
                let denied = self.store().data().limiter.denied_memory;
                let code = if denied {
                    err::MEMORY_QUOTA
                } else if message.contains("import") || message.contains("type mismatch") {
                    err::MISSING_IMPORT
                } else {
                    err::TRAP
                };
                self.audit_now(code, format!("instantiation failed: {message}"));
                if code == err::TRAP || code == err::MEMORY_QUOTA {
                    self.rebuild_store();
                }
                Err(ScriptError::new(code, message))
            }
        }
    }

    /// 调用实例的 run 导出（配额全开：fuel/epoch 时间/内存/栈）。
    pub fn call_run(&mut self, instance_id: u64) -> ScriptResult<RunReport> {
        let instance = *self.instances.get(&instance_id).ok_or_else(|| {
            ScriptError::new(
                err::UNKNOWN_INSTANCE,
                format!("instance {instance_id} not live"),
            )
        })?;
        let hash_before = self.state_hash();
        let revision_before = self.revision();
        let func = match instance
            .get_typed_func::<(), (u32,)>(self.store.as_mut().expect("store present"), "run")
        {
            Ok(f) => f,
            Err(e) => {
                let detail = format!("no run export: {e}");
                self.audit_now(err::NO_RUN_EXPORT, detail.clone());
                return Err(ScriptError::new(err::NO_RUN_EXPORT, detail));
            }
        };
        let fuel = self.quotas.fuel;
        self.store_mut()
            .set_fuel(fuel)
            .map_err(|e| ScriptError::new(err::HOST_ERROR, format!("set_fuel: {e}")))?;
        self.store_mut().data_mut().limiter.denied_memory = false;
        self.store_mut().set_epoch_deadline(1);
        self.store_mut().epoch_deadline_trap();

        let done = Arc::new(AtomicBool::new(false));
        let watchdog = {
            let done = Arc::clone(&done);
            let engine = self.engine.clone();
            let budget = Duration::from_millis(self.quotas.time_ms);
            std::thread::spawn(move || {
                let start = Instant::now();
                loop {
                    if done.load(Ordering::Relaxed) {
                        return;
                    }
                    if start.elapsed() >= budget {
                        engine.increment_epoch();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(1));
                }
            })
        };
        let result = func.call(self.store.as_mut().expect("store present"), ());
        done.store(true, Ordering::Relaxed);
        let _ = watchdog.join();

        let fuel_after = self.store().get_fuel().unwrap_or(0);
        let fuel_consumed = self.quotas.fuel.saturating_sub(fuel_after);
        let hash_after = self.state_hash();
        let revision_after = self.revision();
        let denied_memory = self.store().data().limiter.denied_memory;

        let (outcome_code, guest_value, detail) = match result {
            Ok((value,)) => (
                err::OK,
                Some(value),
                format!("run completed with value {value}"),
            ),
            Err(e) => {
                let code = classify_trap(&e, denied_memory);
                (code, None, format!("run terminated: {e}"))
            }
        };
        {
            let state = self.store_mut().data_mut();
            let actor = state.actor.clone();
            state.audit.record(
                outcome_code,
                &actor,
                format!("{detail}; fuel_consumed={fuel_consumed}"),
                &hash_before,
                &hash_after,
                revision_after,
            );
        }
        if outcome_code != err::OK {
            // trap 使组件实例进入 poisoned/entered 残留态；重建
            // Store 恢复宿主可用性（权威状态与审计已随状态保留，
            // 哈希不变性由上方报告字段证明）。
            self.rebuild_store();
        }
        Ok(RunReport {
            outcome_code,
            guest_value,
            fuel_consumed,
            hash_before,
            hash_after,
            revision_before,
            revision_after,
            detail,
        })
    }

    /// 释放实例（配额回收）。
    pub fn release(&mut self, instance_id: u64) -> ScriptResult<()> {
        if self.instances.remove(&instance_id).is_none() {
            return Err(ScriptError::new(
                err::UNKNOWN_INSTANCE,
                format!("instance {instance_id} not live"),
            ));
        }
        Ok(())
    }

    /// 便捷路径：实例化→run→释放。
    pub fn run_component(&mut self, component_src: &str) -> ScriptResult<RunReport> {
        let id = self.instantiate(component_src)?;
        let report = self.call_run(id);
        let _ = self.release(id);
        report
    }
}

fn classify_trap(error: &wasmtime::Error, denied_memory: bool) -> &'static str {
    if denied_memory {
        return err::MEMORY_QUOTA;
    }
    match error.downcast_ref::<Trap>() {
        Some(Trap::OutOfFuel) => err::FUEL_EXHAUSTED,
        Some(Trap::Interrupt) => err::TIME_QUOTA,
        Some(Trap::StackOverflow) => err::STACK_QUOTA,
        _ => err::TRAP,
    }
}
