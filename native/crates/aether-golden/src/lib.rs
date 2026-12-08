//! 金标比对器（dev-only）：消费 TS 生成的金标包（native/golden/<suite>/），
//! 以 Rust 执行器独立执行同初始场景/同命令序列，逐层比对 L-A 权威语义
//! （接受/拒绝码、revision、rebased、resultingStateHash、permissionEpoch）、
//! canonical/hash 向量、迁移向量。任一差异 = FAIL 并定位（NAT-L2-10）。

use std::path::Path;

use serde_json::{json, Value};

use aether_authority::executor::{Executor, MemoryWalWriter};
use aether_authority::wal::{compute_record_hash, segment_name, GENESIS_HASH};
use aether_core_types::{
    canonical_stringify, canonical_stringify_json_text, crc32, js_number_to_string, sha256_hex,
    state_hash,
};
use aether_scene::validate_scene_typed;

pub fn crate_name() -> &'static str {
    "aether-golden"
}

pub fn dependency_names() -> Vec<&'static str> {
    vec![
        aether_core_types::crate_name(),
        aether_scene::crate_name(),
        aether_authority::crate_name(),
        aether_vn::crate_name(),
        aether_racing::crate_name(),
    ]
}

fn read_json(path: &Path) -> Result<Value, String> {
    // JS 语义解析（f64 正确舍入）：serde_json 的浮点解析对部分长尾数
    // 差 1 ulp（如 1.5e-300），与 TS JSON.parse 不一致，必须走 core-types
    // 的 parse_json（A2 金标 s094 实证）。
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    aether_core_types::parse_json(&text).map_err(|e| format!("parse {}: {e}", path.display()))
}

fn result_view(r: &Value) -> Value {
    json!({
        "status": r.get("status").and_then(|v| v.as_str()).unwrap_or(""),
        "code": r.get("code").cloned().unwrap_or(Value::Null),
        "revision": r.get("revision").cloned().unwrap_or(Value::Null),
        "rebased": r.get("rebased").and_then(|v| v.as_bool()).unwrap_or(false),
    })
}

/// 运行 a2-parity 金标包，返回比对报告（pass + 逐项差异定位）。
pub fn run_parity_suite(dir: &Path) -> Value {
    let mut diffs: Vec<Value> = Vec::new();
    let initial = match read_json(&dir.join("initial-scene.json")) {
        Ok(v) => v,
        Err(e) => return json!({"pass": false, "fatal": e, "diffs": []}),
    };
    let vectors = match read_json(&dir.join("vectors.json")) {
        Ok(v) => v,
        Err(e) => return json!({"pass": false, "fatal": e, "diffs": []}),
    };
    let expected = read_json(&dir.join("expected.json")).unwrap_or(Value::Null);

    let mut canon_pass = 0u64;
    let mut canon_total = 0u64;
    if let Some(arr) = vectors.get("canonicalVectors").and_then(|v| v.as_array()) {
        for c in arr {
            if c.get("executable").and_then(|v| v.as_bool()) == Some(false) {
                continue;
            }
            canon_total += 1;
            let name = c.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let want = c.get("canonical").and_then(|v| v.as_str()).unwrap_or("");
            let got = if let Some(bits) = c.get("inputBits").and_then(|v| v.as_str()) {
                let n = u64::from_str_radix(bits.trim_start_matches("0x"), 16).unwrap_or(0);
                js_number_to_string(f64::from_bits(n))
            } else if let Some(text) = c.get("inputJson").and_then(|v| v.as_str()) {
                canonical_stringify_json_text(text).unwrap_or_default()
            } else if let Some(input) = c.get("input") {
                canonical_stringify(input)
            } else {
                String::new()
            };
            if got == want {
                canon_pass += 1;
            } else {
                diffs.push(
                    json!({"id": name, "field": "canonical", "expected": want, "actual": got}),
                );
            }
        }
    }

    let mut hash_pass = 0u64;
    let mut hash_total = 0u64;
    if let Some(arr) = vectors.get("hashVectors").and_then(|v| v.as_array()) {
        for h in arr {
            hash_total += 1;
            let name = h.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let ok = if let Some(want) = h.get("sha256").and_then(|v| v.as_str()) {
                let input = h.get("input").and_then(|v| v.as_str()).unwrap_or("");
                let got = sha256_hex(input.as_bytes());
                if got != want {
                    diffs.push(
                        json!({"id": name, "field": "sha256", "expected": want, "actual": got}),
                    );
                }
                got == want
            } else if let Some(want) = h.get("crc32").and_then(|v| v.as_f64()).map(|f| f as u64) {
                let input = h.get("input").and_then(|v| v.as_str()).unwrap_or("");
                let got = crc32(input.as_bytes()) as u64;
                if got != want {
                    diffs.push(
                        json!({"id": name, "field": "crc32", "expected": want, "actual": got}),
                    );
                }
                got == want
            } else if let Some(want) = h.get("stateHash").and_then(|v| v.as_str()) {
                let got = state_hash(&initial);
                if got != want {
                    diffs.push(
                        json!({"id": name, "field": "stateHash", "expected": want, "actual": got}),
                    );
                }
                got == want
            } else if name == "wal.genesisHash" {
                let want = h.get("value").and_then(|v| v.as_str()).unwrap_or("");
                if GENESIS_HASH != want {
                    diffs.push(json!({"id": name, "field": "value", "expected": want, "actual": GENESIS_HASH}));
                }
                GENESIS_HASH == want
            } else if name.starts_with("wal.segmentName.") {
                let id: u64 = name
                    .rsplit('.')
                    .next()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
                let want = h.get("value").and_then(|v| v.as_str()).unwrap_or("");
                let got = segment_name(id);
                if got != want {
                    diffs.push(
                        json!({"id": name, "field": "value", "expected": want, "actual": got}),
                    );
                }
                got == want
            } else if name.starts_with("wal.computeRecordHash") {
                let prev = h
                    .get("prevHash")
                    .and_then(|v| v.as_str())
                    .unwrap_or(GENESIS_HASH);
                let seq = h.get("logSeq").cloned().unwrap_or(json!(1));
                let record = h.get("record").cloned().unwrap_or(Value::Null);
                let got = compute_record_hash(prev, &seq, &record, h.get("epoch"));
                let want = h.get("recordHash").and_then(|v| v.as_str()).unwrap_or("");
                if got != want {
                    diffs.push(
                        json!({"id": name, "field": "recordHash", "expected": want, "actual": got}),
                    );
                }
                got == want
            } else {
                diffs.push(json!({"id": name, "field": "kind", "expected": "known", "actual": "unknown hash vector kind"}));
                false
            };
            if ok {
                hash_pass += 1;
            }
        }
    }

    let mut mig_pass = 0u64;
    let mut mig_total = 0u64;
    if let Some(arr) = vectors.get("migrationVectors").and_then(|v| v.as_array()) {
        for m in arr {
            mig_total += 1;
            let name = m.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let input = m.get("input").cloned().unwrap_or(Value::Null);
            let exp = m.get("expected").cloned().unwrap_or(Value::Null);
            match validate_scene_typed(&input) {
                Ok(scene) => {
                    if let Some(err_code) = exp.get("code").and_then(|v| v.as_str()) {
                        diffs.push(json!({"id": name, "field": "errorCode", "expected": err_code, "actual": "accepted"}));
                        continue;
                    }
                    let want_canon = exp.get("canonical").and_then(|v| v.as_str()).unwrap_or("");
                    let got_canon = canonical_stringify(&scene);
                    let want_hash = exp.get("stateHash").and_then(|v| v.as_str()).unwrap_or("");
                    let got_hash = state_hash(&scene);
                    if got_canon == want_canon && got_hash == want_hash {
                        mig_pass += 1;
                    } else {
                        if got_canon != want_canon {
                            diffs.push(json!({"id": name, "field": "canonical", "expected": want_canon, "actual": got_canon}));
                        }
                        if got_hash != want_hash {
                            diffs.push(json!({"id": name, "field": "stateHash", "expected": want_hash, "actual": got_hash}));
                        }
                    }
                }
                Err(e) => {
                    let want_code = exp.get("code").and_then(|v| v.as_str()).unwrap_or("");
                    if !want_code.is_empty() && e.code == want_code {
                        mig_pass += 1;
                    } else {
                        diffs.push(json!({"id": name, "field": "errorCode", "expected": want_code, "actual": e.code}));
                    }
                }
            }
        }
    }

    let grants = vectors.get("actors").cloned();
    let mut ex = Executor::with_grants(initial.clone(), MemoryWalWriter::new(), grants.as_ref());
    let mut steps_pass = 0u64;
    let mut steps_total = 0u64;
    if let Some(steps) = vectors.get("steps").and_then(|v| v.as_array()) {
        for step in steps {
            steps_total += 1;
            let id = step.get("id").and_then(|v| v.as_str()).unwrap_or("?");
            let kind = step
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("command");
            let envelope = step.get("envelope").cloned().unwrap_or(Value::Null);
            let want_result = step
                .get("rustExpected")
                .cloned()
                .unwrap_or_else(|| step.get("result").cloned().unwrap_or(Value::Null));
            let got_result = match kind {
                "transaction" => ex.submit_transaction(&envelope),
                "permission" => {
                    let actor = envelope.get("actor").and_then(|v| v.as_str()).unwrap_or("");
                    let cap = envelope
                        .get("capability")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let action = envelope
                        .get("action")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let res = if action == "revoke" {
                        ex.revoke_permission(actor, cap)
                    } else {
                        ex.grant_permission(actor, cap)
                    };
                    match res {
                        Ok(_) => {
                            json!({"status": "committed", "revision": ex.revision(), "commandId": id})
                        }
                        Err(e) => json!({
                            "status": "rejected",
                            "code": e.code.clone().unwrap_or_else(|| "PERSISTENCE_FAULT".into()),
                            "commandId": id
                        }),
                    }
                }
                _ => ex.submit(&envelope),
            };
            let mut step_ok = true;
            let gv = result_view(&got_result);
            for field in ["status", "code", "rebased"] {
                let want = want_result.get(field).cloned().unwrap_or(Value::Null);
                let got = gv.get(field).cloned().unwrap_or(Value::Null);
                // 数值按 JS 域比较（canonical 形）：serde_json Number 跨
                // f64/u64 存储表示不等（1.0 != 1），不得用 Value 直接等值。
                if canonical_stringify(&want) != canonical_stringify(&got) {
                    diffs.push(json!({"id": id, "field": field, "expected": want, "actual": got}));
                    step_ok = false;
                }
            }
            // revision 以 revisionAfter 为准（拒绝步 TS 记当前 revision，
            // Rust SubmitResult 拒绝不带 revision 字段）。
            if let Some(want_rev) = step.get("revisionAfter") {
                let got_rev = json!(ex.revision());
                if canonical_stringify(want_rev) != canonical_stringify(&got_rev) {
                    diffs.push(json!({"id": id, "field": "revisionAfter", "expected": want_rev, "actual": got_rev}));
                    step_ok = false;
                }
            }
            if let Some(want_hash) = step.get("resultingStateHash").and_then(|v| v.as_str()) {
                let got_hash = ex.state_hash();
                if got_hash != want_hash {
                    diffs.push(json!({"id": id, "field": "resultingStateHash", "expected": want_hash, "actual": got_hash}));
                    step_ok = false;
                }
            }
            if let Some(want_epoch) = step
                .get("permissionEpoch")
                .and_then(|v| v.as_f64())
                .map(|f| f as u64)
            {
                let got_epoch = ex.permissions.epoch;
                if got_epoch != want_epoch {
                    diffs.push(json!({"id": id, "field": "permissionEpoch", "expected": want_epoch, "actual": got_epoch}));
                    step_ok = false;
                }
            }
            if step_ok {
                steps_pass += 1;
            }
        }
    }

    if let Some(want) = expected.get("finalStateHash").and_then(|v| v.as_str()) {
        let got = ex.state_hash();
        if got != want {
            diffs.push(
                json!({"id": "final", "field": "finalStateHash", "expected": want, "actual": got}),
            );
        }
    }
    if let Some(want) = expected
        .get("finalRevision")
        .and_then(|v| v.as_f64())
        .map(|f| f as u64)
    {
        if ex.revision() != want {
            diffs.push(json!({"id": "final", "field": "finalRevision", "expected": want, "actual": ex.revision()}));
        }
    }

    json!({
        "suite": vectors.get("suite").cloned().unwrap_or(json!("a2-parity")),
        "pass": diffs.is_empty(),
        "canonical": {"pass": canon_pass, "total": canon_total},
        "hash": {"pass": hash_pass, "total": hash_total},
        "migration": {"pass": mig_pass, "total": mig_total},
        "steps": {"pass": steps_pass, "total": steps_total},
        "finalRevision": ex.revision(),
        "finalStateHash": ex.state_hash(),
        "diffs": diffs,
    })
}

/// 写比对报告到指定路径（证据落盘）。
pub fn write_report(dir: &Path, out: &Path) -> Result<Value, String> {
    let report = run_parity_suite(dir);
    let text = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
    std::fs::write(out, text).map_err(|e| e.to_string())?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn suite_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../golden/a2-parity")
    }

    #[test]
    fn nat_l2_a2_parity_suite() {
        let report = run_parity_suite(&suite_dir());
        if report["pass"] != json!(true) {
            let diffs = report["diffs"].as_array().cloned().unwrap_or_default();
            for d in diffs.iter().take(20) {
                eprintln!("DIFF {}", serde_json::to_string(d).unwrap_or_default());
            }
            panic!("a2-parity suite failed with {} diffs", diffs.len());
        }
    }

    #[test]
    fn nat_l2_10_tampered_expectation_fails_and_locates() {
        let src = suite_dir();
        let base = std::env::var("TMPDIR").unwrap_or_else(|_| "/tmp".into());
        let dst = PathBuf::from(base).join(format!("aether-golden-tamper-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dst);
        std::fs::create_dir_all(&dst).unwrap();
        for f in [
            "initial-scene.json",
            "vectors.json",
            "expected.json",
            "manifest.json",
        ] {
            std::fs::copy(src.join(f), dst.join(f)).unwrap();
        }
        let mut expected: Value =
            serde_json::from_str(&std::fs::read_to_string(dst.join("expected.json")).unwrap())
                .unwrap();
        let orig = expected["finalStateHash"].as_str().unwrap().to_string();
        let tampered = format!("0{}", &orig[1..]);
        expected["finalStateHash"] = json!(tampered);
        std::fs::write(
            dst.join("expected.json"),
            serde_json::to_string_pretty(&expected).unwrap(),
        )
        .unwrap();
        let report = run_parity_suite(&dst);
        assert_eq!(report["pass"], json!(false));
        let diffs = report["diffs"].as_array().unwrap();
        assert!(
            diffs.iter().any(|d| d["field"] == json!("finalStateHash")),
            "tamper must be located: {diffs:?}"
        );
        let _ = std::fs::remove_dir_all(&dst);
    }
}
