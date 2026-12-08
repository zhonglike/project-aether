//! A4 WASM 隔离与逃逸测试（Q-06）：默认零能力、WASI allowlist、
//! 五项配额具名终止、Host API 仅经 M0 命令路径、配额耗尽后
//! 权威哈希不变。任一不可证则按 Q-06 关闭脚本能力——本文件即
//! 证明面。

use aether_script::quotas::{cmd, status};
use aether_script::{
    err, rhai_reserved, wat_fixtures, ScriptGrant, ScriptHost, ScriptQuotas, WasiAllowlist,
};

fn host(grant: ScriptGrant, wasi: WasiAllowlist, quotas: ScriptQuotas) -> ScriptHost {
    ScriptHost::with_empty_scene("script:guest", grant, wasi, quotas).expect("host")
}

fn default_host() -> ScriptHost {
    host(
        ScriptGrant::default(),
        WasiAllowlist::default(),
        ScriptQuotas::default(),
    )
}

#[test]
fn benign_script_commits_via_authority() {
    let mut h = default_host();
    let hash0 = h.state_hash();
    let report = h
        .run_component(&wat_fixtures::benign_increment())
        .expect("run");
    assert_eq!(report.outcome_code, err::OK);
    assert_eq!(report.guest_value, Some(42));
    assert_eq!(report.revision_after, report.revision_before + 1);
    assert_ne!(report.hash_after, hash0);
    assert!(report.fuel_consumed > 0, "fuel accounting: {report:?}");
    assert_eq!(h.audit().count_code(err::COMMAND_COMMITTED), 1);
    assert_eq!(h.audit().count_code(err::GUEST_LOG), 1);
    // 计数器真实落入权威状态（经 M0 命令路径，非宿主直写）。
    let state = h.executor_state();
    let counter = state
        .get("settings")
        .and_then(|s| s.get("script_counter_7"))
        .and_then(|v| v.as_f64());
    assert_eq!(counter, Some(5.0));
}

#[test]
fn capability_denied_named_and_audited_hash_unchanged() {
    let mut h = default_host();
    let report = h
        .run_component(&wat_fixtures::capability_denied())
        .expect("run");
    assert_eq!(report.outcome_code, err::OK);
    assert_eq!(report.guest_value, Some(status::CAPABILITY_DENIED));
    assert!(report.hash_unchanged(), "{report:?}");
    assert_eq!(h.audit().count_code(err::CAPABILITY_DENIED), 1);
    assert_eq!(h.audit().count_code(err::COMMAND_COMMITTED), 0);
}

#[test]
fn unknown_command_named_and_audited() {
    let mut h = default_host();
    let report = h
        .run_component(&wat_fixtures::unknown_command())
        .expect("run");
    assert_eq!(report.guest_value, Some(status::UNKNOWN_COMMAND));
    assert!(report.hash_unchanged());
    assert_eq!(h.audit().count_code(err::UNKNOWN_COMMAND), 1);
}

#[test]
fn full_grant_create_delete_roundtrip() {
    let mut h = host(
        ScriptGrant::allowing(&[cmd::CREATE_ENTITY, cmd::DELETE_ENTITY]),
        WasiAllowlist::default(),
        ScriptQuotas::default(),
    );
    let report = h
        .run_component(&wat_fixtures::create_and_delete())
        .expect("run");
    assert_eq!(report.guest_value, Some(0));
    assert_eq!(report.revision_after, report.revision_before + 2);
    assert_eq!(h.audit().count_code(err::COMMAND_COMMITTED), 2);
}

#[test]
fn executor_permission_denied_surfaces_named() {
    let mut h = default_host();
    h.set_actor_capability("scene.edit", false);
    let report = h
        .run_component(&wat_fixtures::benign_increment())
        .expect("run");
    // guest 自检失败返回 99（submit 被执行器拒绝，哈希未变）。
    assert_eq!(report.guest_value, Some(99));
    assert!(report.hash_unchanged());
    assert_eq!(h.audit().count_code(err::EXECUTOR_REJECTED), 1);
    let rec = h
        .audit()
        .records()
        .iter()
        .find(|r| r.code == err::EXECUTOR_REJECTED)
        .expect("audit record");
    assert!(
        rec.detail.contains("PERMISSION_DENIED") || rec.detail.contains("PERMISSION_REVOKED"),
        "{}",
        rec.detail
    );
}

#[test]
fn forged_host_call_rejected_at_instantiation() {
    let mut h = default_host();
    let e = h
        .run_component(&wat_fixtures::forged_host_call())
        .expect_err("forged import must fail");
    assert_eq!(e.code, err::MISSING_IMPORT, "{e}");
    assert_eq!(h.audit().count_code(err::MISSING_IMPORT), 1);
}

#[test]
fn wasi_escape_attempts_denied_by_default() {
    for (name, wat) in [
        ("env", wat_fixtures::wasi_env_escape()),
        ("fs", wat_fixtures::wasi_fs_escape()),
        ("socket", wat_fixtures::wasi_socket_escape()),
    ] {
        let mut h = default_host();
        let e = h.run_component(&wat).expect_err(name);
        assert_eq!(e.code, err::MISSING_IMPORT, "{name}: {e}");
    }
}

#[test]
fn wasi_clocks_grant_opens_only_clocks() {
    let wasi = WasiAllowlist {
        clocks: true,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), wasi, ScriptQuotas::default());
    let report = h
        .run_component(&wat_fixtures::wasi_clocks())
        .expect("clocks run");
    assert_eq!(report.guest_value, Some(42));
    // clocks 授予不连带 fs/env/socket。
    for wat in [
        wat_fixtures::wasi_fs_escape(),
        wat_fixtures::wasi_env_escape(),
        wat_fixtures::wasi_socket_escape(),
    ] {
        let e = h.run_component(&wat).expect_err("still denied");
        assert_eq!(e.code, err::MISSING_IMPORT);
    }
    // 默认宿主下 clocks 同样缺席。
    let mut h2 = default_host();
    let e = h2
        .run_component(&wat_fixtures::wasi_clocks())
        .expect_err("denied");
    assert_eq!(e.code, err::MISSING_IMPORT);
}

#[test]
fn wasi_random_and_stdio_grants() {
    let wasi = WasiAllowlist {
        random: true,
        stdio_capture: true,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), wasi, ScriptQuotas::default());
    let report = h
        .run_component(&wat_fixtures::wasi_random())
        .expect("random");
    assert_eq!(report.guest_value, Some(42));
    let report = h.run_component(&wat_fixtures::wasi_stdio()).expect("stdio");
    assert_eq!(report.guest_value, Some(42));
    // stdio 捕获管道接线存在（本夹具不写字节，捕获为空且宿主可读）。
    assert!(h.stdout_contents().is_empty());
    let mut h2 = default_host();
    assert_eq!(
        h2.run_component(&wat_fixtures::wasi_random())
            .expect_err("denied")
            .code,
        err::MISSING_IMPORT
    );
    assert_eq!(
        h2.run_component(&wat_fixtures::wasi_stdio())
            .expect_err("denied")
            .code,
        err::MISSING_IMPORT
    );
}

#[test]
fn wasi_ungrantable_capabilities_rejected_named() {
    for wasi in [
        WasiAllowlist {
            filesystem: true,
            ..Default::default()
        },
        WasiAllowlist {
            environment: true,
            ..Default::default()
        },
        WasiAllowlist {
            network: true,
            ..Default::default()
        },
    ] {
        let e = match ScriptHost::with_empty_scene(
            "script:guest",
            ScriptGrant::default(),
            wasi,
            ScriptQuotas::default(),
        ) {
            Ok(_) => panic!("ungrantable WASI must be rejected"),
            Err(e) => e,
        };
        assert_eq!(e.code, err::WASI_NOT_GRANTABLE);
    }
}

#[test]
fn fuel_quota_terminates_named_hash_unchanged() {
    let quotas = ScriptQuotas {
        fuel: 50_000,
        time_ms: 30_000,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), WasiAllowlist::default(), quotas);
    let report = h
        .run_component(&wat_fixtures::infinite_loop())
        .expect("run");
    assert_eq!(report.outcome_code, err::FUEL_EXHAUSTED, "{report:?}");
    assert!(report.hash_unchanged());
    assert_eq!(h.audit().count_code(err::FUEL_EXHAUSTED), 1);
}

#[test]
fn time_quota_terminates_named_hash_unchanged() {
    let quotas = ScriptQuotas {
        fuel: u64::MAX / 4,
        time_ms: 50,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), WasiAllowlist::default(), quotas);
    let report = h
        .run_component(&wat_fixtures::infinite_loop())
        .expect("run");
    assert_eq!(report.outcome_code, err::TIME_QUOTA, "{report:?}");
    assert!(report.hash_unchanged());
    assert_eq!(h.audit().count_code(err::TIME_QUOTA), 1);
}

#[test]
fn memory_quota_terminates_named_hash_unchanged() {
    let quotas = ScriptQuotas {
        memory_bytes: 1024 * 1024,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), WasiAllowlist::default(), quotas);
    let report = h.run_component(&wat_fixtures::memory_bomb()).expect("run");
    assert_eq!(report.outcome_code, err::MEMORY_QUOTA, "{report:?}");
    assert!(report.hash_unchanged());
    assert_eq!(h.audit().count_code(err::MEMORY_QUOTA), 1);
}

#[test]
fn stack_quota_terminates_named_hash_unchanged() {
    let quotas = ScriptQuotas {
        stack_bytes: 64 * 1024,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), WasiAllowlist::default(), quotas);
    let report = h
        .run_component(&wat_fixtures::stack_overflow())
        .expect("run");
    assert_eq!(report.outcome_code, err::STACK_QUOTA, "{report:?}");
    assert!(report.hash_unchanged());
    assert_eq!(h.audit().count_code(err::STACK_QUOTA), 1);
}

#[test]
fn instance_quota_named_and_recovers_after_release() {
    let quotas = ScriptQuotas {
        max_instances: 2,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), WasiAllowlist::default(), quotas);
    let wat = wat_fixtures::benign_increment();
    let a = h.instantiate(&wat).expect("a");
    let _b = h.instantiate(&wat).expect("b");
    assert_eq!(h.live_instances(), 2);
    let e = h.instantiate(&wat).expect_err("quota");
    assert_eq!(e.code, err::INSTANCE_QUOTA);
    assert_eq!(h.audit().count_code(err::INSTANCE_QUOTA), 1);
    h.release(a).expect("release");
    let _c = h.instantiate(&wat).expect("after release");
    assert_eq!(h.live_instances(), 2);
}

#[test]
fn quota_exhaustion_does_not_poison_host() {
    // 配额终止后宿主仍可运行良性脚本（隔离不等于宿主死亡）。
    let quotas = ScriptQuotas {
        fuel: 50_000,
        ..Default::default()
    };
    let mut h = host(ScriptGrant::default(), WasiAllowlist::default(), quotas);
    let report = h
        .run_component(&wat_fixtures::infinite_loop())
        .expect("loop");
    assert_eq!(report.outcome_code, err::FUEL_EXHAUSTED);
    let report = h
        .run_component(&wat_fixtures::benign_increment())
        .expect("benign");
    assert_eq!(report.guest_value, Some(42), "{report:?}");
    assert_eq!(report.revision_after, 1);
}

#[test]
fn invalid_component_named() {
    let mut h = default_host();
    let e = h
        .run_component("(component (core module (func (invalid))")
        .expect_err("bad wat");
    assert_eq!(e.code, err::INVALID_COMPONENT);
    assert_eq!(h.audit().count_code(err::INVALID_COMPONENT), 1);
}

#[test]
fn rhai_reserved_not_enabled() {
    const { assert!(!rhai_reserved::ENABLED) };
    let e = rhai_reserved::run_rhai("print(1)").expect_err("disabled");
    assert_eq!(e.code, err::RHAI_NOT_ENABLED);
}

#[test]
fn audit_log_serializes_with_hashes() {
    let mut h = default_host();
    h.run_component(&wat_fixtures::benign_increment())
        .expect("run");
    let json = aether_core_types::canonical_stringify(&h.audit().to_json());
    assert!(json.contains("SCRIPT_COMMAND_COMMITTED"));
    assert!(json.contains("hashBefore"));
    assert!(json.contains("script:guest"));
}
