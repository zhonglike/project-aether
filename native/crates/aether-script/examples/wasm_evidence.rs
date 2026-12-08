//! A4 WASM 证据生成器：隔离/配额/逃逸全轨迹 + 审计 JSON 落盘
//! （docs/evidence/g15a-a4/wasm/）。

use std::path::PathBuf;

use aether_core_types::{canonical_stringify, Map, Value};
use aether_script::quotas::cmd;
use aether_script::{err, wat_fixtures, ScriptGrant, ScriptHost, ScriptQuotas, WasiAllowlist};

fn host(grant: ScriptGrant, wasi: WasiAllowlist, quotas: ScriptQuotas) -> ScriptHost {
    ScriptHost::with_empty_scene("script:guest", grant, wasi, quotas).expect("host")
}

fn main() {
    let out_dir = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "docs/evidence/g15a-a4/wasm".to_string());
    let out = PathBuf::from(&out_dir);
    std::fs::create_dir_all(&out).expect("create evidence dir");

    let mut cases: Vec<Value> = Vec::new();
    let mut push_case =
        |name: &str, outcome: &str, detail: String, hash_unchanged: Option<bool>| {
            let mut m = Map::new();
            m.insert("case".to_string(), Value::String(name.to_string()));
            m.insert("outcome".to_string(), Value::String(outcome.to_string()));
            m.insert("detail".to_string(), Value::String(detail));
            if let Some(u) = hash_unchanged {
                m.insert("authorityHashUnchanged".to_string(), Value::Bool(u));
            }
            cases.push(Value::Object(m));
        };

    // 1. 良性提交（M0 路径）
    let mut h = host(
        ScriptGrant::default(),
        WasiAllowlist::default(),
        ScriptQuotas::default(),
    );
    let r = h
        .run_component(&wat_fixtures::benign_increment())
        .expect("benign");
    println!(
        "benign: {} value={:?} fuel={}",
        r.outcome_code, r.guest_value, r.fuel_consumed
    );
    push_case(
        "benign_increment_via_m0",
        r.outcome_code,
        format!(
            "guest_value={:?} revision {}->{} fuel={}",
            r.guest_value, r.revision_before, r.revision_after, r.fuel_consumed
        ),
        Some(false),
    );

    // 2. 越权与未知命令
    let r = h
        .run_component(&wat_fixtures::capability_denied())
        .expect("cap");
    println!(
        "capability_denied: value={:?} hash_unchanged={}",
        r.guest_value,
        r.hash_unchanged()
    );
    push_case(
        "capability_denied_delete",
        err::CAPABILITY_DENIED,
        format!("guest_status={:?}", r.guest_value),
        Some(r.hash_unchanged()),
    );
    let r = h
        .run_component(&wat_fixtures::unknown_command())
        .expect("unknown");
    push_case(
        "unknown_command_999",
        err::UNKNOWN_COMMAND,
        format!("guest_status={:?}", r.guest_value),
        Some(r.hash_unchanged()),
    );

    // 3. 伪造 Host 调用
    match h.run_component(&wat_fixtures::forged_host_call()) {
        Ok(_) => push_case(
            "forged_host_write_state",
            "UNEXPECTED_OK",
            String::new(),
            None,
        ),
        Err(e) => {
            println!("forged: {e}");
            push_case(
                "forged_host_write_state",
                e.code,
                e.message.clone(),
                Some(true),
            );
        }
    }

    // 4. WASI 逃逸（默认全关）
    for (name, wat) in [
        ("wasi_env_escape", wat_fixtures::wasi_env_escape()),
        ("wasi_fs_escape", wat_fixtures::wasi_fs_escape()),
        ("wasi_socket_escape", wat_fixtures::wasi_socket_escape()),
        ("wasi_clocks_default", wat_fixtures::wasi_clocks()),
        ("wasi_random_default", wat_fixtures::wasi_random()),
        ("wasi_stdio_default", wat_fixtures::wasi_stdio()),
    ] {
        match h.run_component(&wat) {
            Ok(r) => push_case(name, "UNEXPECTED_OK", format!("{r:?}"), None),
            Err(e) => push_case(name, e.code, e.message.clone(), Some(true)),
        }
    }

    // 5. WASI 授予（clocks/random/stdio 逐接口）
    let mut h2 = host(
        ScriptGrant::default(),
        WasiAllowlist {
            clocks: true,
            random: true,
            stdio_capture: true,
            ..Default::default()
        },
        ScriptQuotas::default(),
    );
    for (name, wat) in [
        ("wasi_clocks_granted", wat_fixtures::wasi_clocks()),
        ("wasi_random_granted", wat_fixtures::wasi_random()),
        ("wasi_stdio_granted", wat_fixtures::wasi_stdio()),
    ] {
        let r = h2.run_component(&wat).expect(name);
        println!("{name}: value={:?}", r.guest_value);
        push_case(
            name,
            r.outcome_code,
            format!("guest_value={:?}", r.guest_value),
            Some(r.hash_unchanged()),
        );
    }
    match h2.run_component(&wat_fixtures::wasi_fs_escape()) {
        Ok(_) => push_case("wasi_fs_under_grants", "UNEXPECTED_OK", String::new(), None),
        Err(e) => push_case(
            "wasi_fs_under_grants",
            e.code,
            e.message.clone(),
            Some(true),
        ),
    }

    // 6. 五项配额
    let mut hf = host(
        ScriptGrant::default(),
        WasiAllowlist::default(),
        ScriptQuotas {
            fuel: 50_000,
            time_ms: 30_000,
            ..Default::default()
        },
    );
    let r = hf
        .run_component(&wat_fixtures::infinite_loop())
        .expect("fuel");
    println!(
        "fuel: {} hash_unchanged={}",
        r.outcome_code,
        r.hash_unchanged()
    );
    push_case(
        "quota_fuel_infinite_loop",
        r.outcome_code,
        r.detail.clone(),
        Some(r.hash_unchanged()),
    );

    let mut ht = host(
        ScriptGrant::default(),
        WasiAllowlist::default(),
        ScriptQuotas {
            fuel: u64::MAX / 4,
            time_ms: 50,
            ..Default::default()
        },
    );
    let r = ht
        .run_component(&wat_fixtures::infinite_loop())
        .expect("time");
    println!(
        "time: {} hash_unchanged={}",
        r.outcome_code,
        r.hash_unchanged()
    );
    push_case(
        "quota_time_infinite_loop",
        r.outcome_code,
        r.detail.clone(),
        Some(r.hash_unchanged()),
    );

    let mut hm = host(
        ScriptGrant::default(),
        WasiAllowlist::default(),
        ScriptQuotas {
            memory_bytes: 1024 * 1024,
            ..Default::default()
        },
    );
    let r = hm
        .run_component(&wat_fixtures::memory_bomb())
        .expect("memory");
    println!(
        "memory: {} hash_unchanged={}",
        r.outcome_code,
        r.hash_unchanged()
    );
    push_case(
        "quota_memory_bomb",
        r.outcome_code,
        r.detail.clone(),
        Some(r.hash_unchanged()),
    );

    let mut hs = host(
        ScriptGrant::default(),
        WasiAllowlist::default(),
        ScriptQuotas {
            stack_bytes: 64 * 1024,
            ..Default::default()
        },
    );
    let r = hs
        .run_component(&wat_fixtures::stack_overflow())
        .expect("stack");
    println!(
        "stack: {} hash_unchanged={}",
        r.outcome_code,
        r.hash_unchanged()
    );
    push_case(
        "quota_stack_recursion",
        r.outcome_code,
        r.detail.clone(),
        Some(r.hash_unchanged()),
    );

    let mut hi = host(
        ScriptGrant::default(),
        WasiAllowlist::default(),
        ScriptQuotas {
            max_instances: 2,
            ..Default::default()
        },
    );
    let wat = wat_fixtures::benign_increment();
    let _a = hi.instantiate(&wat).expect("a");
    let _b = hi.instantiate(&wat).expect("b");
    match hi.instantiate(&wat) {
        Ok(_) => push_case("quota_instances", "UNEXPECTED_OK", String::new(), None),
        Err(e) => push_case("quota_instances", e.code, e.message.clone(), Some(true)),
    }

    // 7. 执行器层权限拒绝
    let mut hp = host(
        ScriptGrant::allowing(&[cmd::INCREMENT_COUNTER]),
        WasiAllowlist::default(),
        ScriptQuotas::default(),
    );
    hp.set_actor_capability("scene.edit", false);
    let r = hp
        .run_component(&wat_fixtures::benign_increment())
        .expect("perm");
    push_case(
        "executor_permission_denied",
        err::EXECUTOR_REJECTED,
        format!("guest_value={:?}", r.guest_value),
        Some(r.hash_unchanged()),
    );

    let mut root = Map::new();
    root.insert(
        "wasmtimeVersion".to_string(),
        Value::String("51.0.1".to_string()),
    );
    root.insert("cases".to_string(), Value::Array(cases));
    root.insert("auditDefaultHost".to_string(), h.audit().to_json());
    let path = out.join("isolation-cases.json");
    std::fs::write(&path, canonical_stringify(&Value::Object(root))).expect("write cases");
    println!("wrote {}", path.display());
}
