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

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

fn td050_temp_dir(tag: &str) -> std::path::PathBuf {
    let base = std::env::var("TMPDIR").unwrap_or_else(|_| "/tmp".into());
    let dir =
        std::path::PathBuf::from(base).join(format!("aether-td050-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("td050 temp dir");
    dir
}

/// TD-050 金标包比对（桥接 #49 三项）：缺省 ID 注入语义（新鲜提交 +
/// WAL 重放 + 崩溃恢复）、浮点解析三一致向量、孤代理边界。
pub fn run_td050_suite(dir: &Path) -> Value {
    use aether_authority::checkpoint::SceneStore;
    use aether_authority::wal::{scan_wal, segment_name as wal_segment_name, ScanAnchor};
    use aether_authority::{err, replay_records, AetherError};
    use std::cell::Cell;
    use std::collections::VecDeque;
    use std::rc::Rc;

    let mut diffs: Vec<Value> = Vec::new();
    let mut diff = |id: &str, field: &str, expected: Value, actual: Value| {
        diffs.push(json!({"id": id, "field": field, "expected": expected, "actual": actual}));
    };
    let initial = match read_json(&dir.join("initial-scene.json")) {
        Ok(v) => v,
        Err(e) => return json!({"pass": false, "fatal": e, "diffs": []}),
    };
    let vectors = match read_json(&dir.join("vectors.json")) {
        Ok(v) => v,
        Err(e) => return json!({"pass": false, "fatal": e, "diffs": []}),
    };
    let expected = read_json(&dir.join("expected.json")).unwrap_or(Value::Null);
    let generated_ids: Vec<String> = expected
        .get("generatedIds")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    // ---- TD-050(1) 浮点向量：解析→canonical→哈希三一致 ----
    let mut float_pass = 0u64;
    let mut float_total = 0u64;
    if let Some(arr) = vectors.get("floatVectors").and_then(|v| v.as_array()) {
        for f in arr {
            float_total += 1;
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let input = f.get("inputJson").and_then(|v| v.as_str()).unwrap_or("");
            let want = f.get("canonical").and_then(|v| v.as_str()).unwrap_or("");
            let want_sha = f.get("sha256").and_then(|v| v.as_str()).unwrap_or("");
            let mut ok = true;
            match canonical_stringify_json_text(input) {
                Ok(got) if got == want => {}
                Ok(got) => {
                    diff(name, "textCanonical", json!(want), json!(got));
                    ok = false;
                }
                Err(e) => {
                    diff(
                        name,
                        "textCanonical",
                        json!(want),
                        json!(format!("Err: {e}")),
                    );
                    ok = false;
                }
            }
            if sha256_hex(want.as_bytes()) != want_sha {
                diff(
                    name,
                    "sha256OfCanonical",
                    json!(want_sha),
                    json!(sha256_hex(want.as_bytes())),
                );
                ok = false;
            }
            match aether_core_types::parse_json(input) {
                Ok(value) => {
                    if canonical_stringify(&value) != want {
                        diff(
                            name,
                            "valueCanonical",
                            json!(want),
                            json!(canonical_stringify(&value)),
                        );
                        ok = false;
                    }
                    if state_hash(&value) != want_sha {
                        diff(
                            name,
                            "valueHash",
                            json!(want_sha),
                            json!(state_hash(&value)),
                        );
                        ok = false;
                    }
                    if let Some(bits) = f.get("bits").and_then(|v| v.as_str()) {
                        let want_bits =
                            u64::from_str_radix(bits.trim_start_matches("0x"), 16).unwrap_or(0);
                        let got_bits = value.as_f64().map(|x| x.to_bits());
                        if got_bits != Some(want_bits) {
                            diff(
                                name,
                                "bits",
                                json!(bits),
                                json!(got_bits.map(|b| format!("{b:#x}"))),
                            );
                            ok = false;
                        }
                    }
                    if f.get("overflow").and_then(|v| v.as_bool()) == Some(true) && !value.is_null()
                    {
                        diff(name, "overflowMapsToNull", json!("null"), value.clone());
                        ok = false;
                    }
                }
                Err(e) => {
                    diff(name, "valueParse", json!(want), json!(format!("Err: {e}")));
                    ok = false;
                }
            }
            if ok {
                float_pass += 1;
            }
        }
    }
    let mut rejected_pass = 0u64;
    let mut rejected_total = 0u64;
    if let Some(arr) = vectors
        .get("floatRejectedVectors")
        .and_then(|v| v.as_array())
    {
        for f in arr {
            rejected_total += 1;
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let input = f.get("inputJson").and_then(|v| v.as_str()).unwrap_or("");
            let text_err = canonical_stringify_json_text(input).is_err();
            let value_err = aether_core_types::parse_json(input).is_err();
            if text_err && value_err {
                rejected_pass += 1;
            } else {
                diff(
                    name,
                    "parseRejection",
                    json!("both Err"),
                    json!({"textErr": text_err, "valueErr": value_err}),
                );
            }
        }
    }
    let mut bits_pass = 0u64;
    let mut bits_total = 0u64;
    if let Some(arr) = vectors.get("floatBitsVectors").and_then(|v| v.as_array()) {
        for f in arr {
            bits_total += 1;
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let bits = f.get("inputBits").and_then(|v| v.as_str()).unwrap_or("0x0");
            let want = f.get("canonical").and_then(|v| v.as_str()).unwrap_or("");
            let want_sha = f.get("sha256").and_then(|v| v.as_str()).unwrap_or("");
            let n = u64::from_str_radix(bits.trim_start_matches("0x"), 16).unwrap_or(0);
            let got = js_number_to_string(f64::from_bits(n));
            let mut ok = got == want && sha256_hex(got.as_bytes()) == want_sha;
            if got != want {
                diff(name, "bitsCanonical", json!(want), json!(got));
                ok = false;
            }
            // 有限值：canonical 文本再解析须稳定（往返）
            if f64::from_bits(n).is_finite() {
                match canonical_stringify_json_text(&got) {
                    Ok(round) if round == want => {}
                    other => {
                        diff(
                            name,
                            "bitsRoundTrip",
                            json!(want),
                            json!(format!("{other:?}")),
                        );
                        ok = false;
                    }
                }
            }
            if ok {
                bits_pass += 1;
            }
        }
    }

    // ---- TD-050(4) 孤代理边界 ----
    let mut surr_pass = 0u64;
    let mut surr_total = 0u64;
    if let Some(arr) = vectors.get("surrogateVectors").and_then(|v| v.as_array()) {
        for s in arr {
            surr_total += 1;
            let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let input = s.get("inputJson").and_then(|v| v.as_str()).unwrap_or("");
            let want = s.get("canonical").and_then(|v| v.as_str()).unwrap_or("");
            let want_sha = s.get("sha256").and_then(|v| v.as_str()).unwrap_or("");
            let mut ok = true;
            match canonical_stringify_json_text(input) {
                Ok(got) if got == want && sha256_hex(got.as_bytes()) == want_sha => {}
                Ok(got) => {
                    diff(name, "textCanonical", json!(want), json!(got));
                    ok = false;
                }
                Err(e) => {
                    diff(
                        name,
                        "textCanonical",
                        json!(want),
                        json!(format!("Err: {e}")),
                    );
                    ok = false;
                }
            }
            if name.contains("validPair") {
                match aether_core_types::parse_json(input) {
                    Ok(value) if canonical_stringify(&value) == want => {}
                    other => {
                        diff(
                            name,
                            "valueParseValidPair",
                            json!(want),
                            json!(format!("{other:?}")),
                        );
                        ok = false;
                    }
                }
            } else {
                match aether_core_types::parse_json(input) {
                    Err(e) if e.contains("lone surrogate") => {}
                    other => {
                        diff(
                            name,
                            "valueParseFailClosed",
                            json!("Err lone surrogate"),
                            json!(format!("{other:?}")),
                        );
                        ok = false;
                    }
                }
            }
            if ok {
                surr_pass += 1;
            }
        }
    }
    // TS 编码的含孤代理 WAL 帧：Rust 扫描须 fail-closed（CORRUPTED_RECORD，零帧接受）
    let mut wal_surr_ok = false;
    if let Some(w) = vectors.get("walSurrogateVector") {
        let frame_hex = w.get("frameHex").and_then(|v| v.as_str()).unwrap_or("");
        match hex_decode(frame_hex) {
            Some(bytes) => {
                let wdir = td050_temp_dir("walsurr");
                std::fs::write(wdir.join(wal_segment_name(0)), &bytes).expect("write segment");
                let scan = scan_wal(
                    &wdir,
                    &ScanAnchor {
                        segment_id: 0,
                        offset: 0,
                        next_log_seq: 1,
                        prev_hash: GENESIS_HASH.to_string(),
                        epoch_floor: 0,
                    },
                );
                let class = scan
                    .corruption
                    .as_ref()
                    .map(|c| c.class.clone())
                    .unwrap_or_default();
                if class == "CORRUPTED_RECORD" && scan.frames.is_empty() {
                    wal_surr_ok = true;
                } else {
                    diff(
                        "walSurrogate",
                        "scanClass",
                        json!("CORRUPTED_RECORD + 0 frames"),
                        json!({"class": class, "frames": scan.frames.len()}),
                    );
                }
                let _ = std::fs::remove_dir_all(&wdir);
            }
            None => diff(
                "walSurrogate",
                "frameHex",
                json!("hex"),
                json!("undecodable"),
            ),
        }
    }

    // ---- TD-050(2) 步骤：新鲜提交（确定性生成器喂 TS 捕获的 ID 序列） ----
    let grants = vectors.get("actors").cloned();
    let steps_arr: Vec<Value> = vectors
        .get("steps")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut ex = Executor::with_grants(initial.clone(), MemoryWalWriter::new(), grants.as_ref());
    let gen_calls = Rc::new(Cell::new(0usize));
    // TD-050(2) entropy fail-closed steps (#51): flagged steps run with a
    // failing generator, mirroring TS globalThis.crypto removal; both
    // sides must yield the verbatim transient PERSISTENCE_FAULT, zero WAL,
    // and a same-id retry commit on the following step.
    let entropy_failure = Rc::new(Cell::new(false));
    {
        let counter = gen_calls.clone();
        let entropy = entropy_failure.clone();
        let mut queue: VecDeque<String> = generated_ids.iter().cloned().collect();
        ex.set_uuid_generator(move || {
            counter.set(counter.get() + 1);
            if entropy.get() {
                return Err(AetherError::new(
                    err::PERSISTENCE_FAULT,
                    "OS random source unavailable (td050 golden entropyFailure step)",
                ));
            }
            queue.pop_front().ok_or_else(|| {
                AetherError::new(err::PERSISTENCE_FAULT, "td050 golden: uuid queue exhausted")
            })
        });
    }
    let mut steps_pass = 0u64;
    let mut steps_total = 0u64;
    for step in &steps_arr {
        steps_total += 1;
        let id = step.get("id").and_then(|v| v.as_str()).unwrap_or("?");
        let kind = step
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("command");
        let envelope = step.get("envelope").cloned().unwrap_or(Value::Null);
        let want_result = step.get("result").cloned().unwrap_or(Value::Null);
        entropy_failure.set(
            step.get("entropyFailure")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
        );
        let wal_before = ex.wal().records.len();
        let got_result = if kind == "transaction" {
            ex.submit_transaction(&envelope)
        } else {
            ex.submit(&envelope)
        };
        let mut step_ok = true;
        let gv = result_view(&got_result);
        for field in ["status", "code", "rebased"] {
            let want = want_result.get(field).cloned().unwrap_or(Value::Null);
            let got = gv.get(field).cloned().unwrap_or(Value::Null);
            if canonical_stringify(&want) != canonical_stringify(&got) {
                diff(id, field, want, got);
                step_ok = false;
            }
        }
        if let Some(want_rev) = step.get("revisionAfter") {
            if canonical_stringify(want_rev) != canonical_stringify(&json!(ex.revision())) {
                diff(id, "revisionAfter", want_rev.clone(), json!(ex.revision()));
                step_ok = false;
            }
        }
        if let Some(want_hash) = step.get("resultingStateHash").and_then(|v| v.as_str()) {
            if ex.state_hash() != want_hash {
                diff(
                    id,
                    "resultingStateHash",
                    json!(want_hash),
                    json!(ex.state_hash()),
                );
                step_ok = false;
            }
        }
        // WAL 记录逐字段对照（params/fingerprint/resultingStateHash 为 TD-050 实质）
        let ts_records = step
            .get("walRecords")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let rust_records: Vec<Value> = ex.wal().records[wal_before..].to_vec();
        if ts_records.len() != rust_records.len() {
            diff(
                id,
                "walRecordCount",
                json!(ts_records.len()),
                json!(rust_records.len()),
            );
            step_ok = false;
        } else {
            for (i, (ts_rec, rust_rec)) in ts_records.iter().zip(rust_records.iter()).enumerate() {
                for field in [
                    "kind",
                    "commandId",
                    "transactionId",
                    "code",
                    "fingerprint",
                    "resultingStateHash",
                    "revision",
                ] {
                    let want = ts_rec.get(field).cloned().unwrap_or(Value::Null);
                    let got = rust_rec.get(field).cloned().unwrap_or(Value::Null);
                    if canonical_stringify(&want) != canonical_stringify(&got) {
                        diff(id, &format!("wal[{i}].{field}"), want, got);
                        step_ok = false;
                    }
                }
                // params：commit 存 canonical params；transaction 存 canonicalCommands
                let ts_params =
                    if ts_rec.get("kind").and_then(|v| v.as_str()) == Some("transaction") {
                        ts_rec.get("commands").cloned().unwrap_or(Value::Null)
                    } else {
                        ts_rec.get("params").cloned().unwrap_or(Value::Null)
                    };
                let rust_params =
                    if rust_rec.get("kind").and_then(|v| v.as_str()) == Some("transaction") {
                        rust_rec.get("commands").cloned().unwrap_or(Value::Null)
                    } else {
                        rust_rec.get("params").cloned().unwrap_or(Value::Null)
                    };
                if canonical_stringify(&ts_params) != canonical_stringify(&rust_params) {
                    diff(id, &format!("wal[{i}].params"), ts_params, rust_params);
                    step_ok = false;
                }
            }
        }
        if let Some(gen_id) = step.get("generatedId").and_then(|v| v.as_str()) {
            if ex.state()["entities"].get(gen_id).is_none() {
                diff(id, "generatedEntityExists", json!(gen_id), json!("missing"));
                step_ok = false;
            }
        }
        if step_ok {
            steps_pass += 1;
        }
    }
    // Generator calls = successful injections + one failed attempt per
    // entropyFailure step (each such step injects exactly once).
    let entropy_steps = steps_arr
        .iter()
        .filter(|s| {
            s.get("entropyFailure")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
        })
        .count();
    if gen_calls.get() != generated_ids.len() + entropy_steps {
        diff(
            "steps",
            "uuidGeneratorCalls",
            json!(generated_ids.len() + entropy_steps),
            json!(gen_calls.get()),
        );
    }

    // ---- TD-050(2) WAL 重放：TS 记录 → Rust 重放，哈希逐字一致且不重注入 ----
    let mut replay_ok = false;
    {
        let mut all_records: Vec<Value> = Vec::new();
        for step in &steps_arr {
            if let Some(recs) = step.get("walRecords").and_then(|v| v.as_array()) {
                all_records.extend(recs.iter().cloned());
            }
        }
        let replayed = replay_records(&initial, &all_records);
        let want_final = expected
            .get("finalStateHash")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let want_rev = expected
            .get("finalRevision")
            .and_then(|v| v.as_f64())
            .map(|f| f as u64)
            .unwrap_or(0);
        if state_hash(&replayed) == want_final {
            replay_ok = true;
        } else {
            diff(
                "replay",
                "finalStateHash",
                json!(want_final),
                json!(state_hash(&replayed)),
            );
        }
        // 恢复后重提交首步与事务步：账本命中，生成器零调用
        let mut restored =
            Executor::with_grants(initial.clone(), MemoryWalWriter::new(), grants.as_ref());
        let restore_calls = Rc::new(Cell::new(0usize));
        {
            let counter = restore_calls.clone();
            restored.set_uuid_generator(move || {
                counter.set(counter.get() + 1);
                Err(AetherError::new(
                    err::PERSISTENCE_FAULT,
                    "generator must not run during replay",
                ))
            });
        }
        restored.restore_from_records(replayed, want_rev, &all_records, None);
        if let Some(first) = steps_arr.first() {
            let env0 = first.get("envelope").cloned().unwrap_or(Value::Null);
            let r = restored.submit(&env0);
            if r.get("status").and_then(|v| v.as_str()) != Some("committed")
                || restored.revision() != want_rev
            {
                diff(
                    "replay",
                    "resubmitAfterRestore",
                    json!("committed, revision unchanged"),
                    r,
                );
                replay_ok = false;
            }
        }
        if restore_calls.get() != 0 {
            diff(
                "replay",
                "generatorCallsDuringRestore",
                json!(0),
                json!(restore_calls.get()),
            );
            replay_ok = false;
        }
    }

    // ---- TD-050(2) 崩溃恢复：SceneStore 落盘 → 丢弃执行器 → 重开恢复 ----
    let mut crash_ok = false;
    {
        let cdir = td050_temp_dir("crash");
        let hash_before;
        {
            let mut store = SceneStore::new(&cdir);
            match store.create(&initial) {
                Ok(()) => {}
                Err(e) => diff(
                    "crash",
                    "storeCreate",
                    json!("ok"),
                    json!(e.message.clone()),
                ),
            }
            let mut cex = Executor::with_grants(initial.clone(), store, grants.as_ref());
            let mut queue: VecDeque<String> = generated_ids.iter().cloned().collect();
            cex.set_uuid_generator(move || {
                queue.pop_front().ok_or_else(|| {
                    AetherError::new(err::PERSISTENCE_FAULT, "td050 crash: uuid queue exhausted")
                })
            });
            // 提交首步（缺省 ID）与显式 ID 步（t005）
            for idx in [0usize, 4usize] {
                if let Some(step) = steps_arr.get(idx) {
                    let env = step.get("envelope").cloned().unwrap_or(Value::Null);
                    let r = cex.submit(&env);
                    if r.get("status").and_then(|v| v.as_str()) != Some("committed") {
                        diff("crash", "submitBeforeCrash", json!("committed"), r);
                    }
                }
            }
            hash_before = cex.state_hash();
            // cex/store 在此丢弃：模拟进程崩溃（SIGKILL 变体见 boundary 测试）
        }
        let mut store2 = SceneStore::new(&cdir);
        match store2.load() {
            Ok(Some(loaded)) => {
                let gen0 = generated_ids.first().cloned().unwrap_or_default();
                let id_ok = loaded.state["entities"].get(&gen0).is_some()
                    && loaded.state["entities"].get("explicit-1").is_some();
                let hash_ok = state_hash(&loaded.state) == hash_before;
                let records = loaded.records.clone();
                let revision = loaded.revision;
                let mut rex = Executor::with_grants(loaded.state.clone(), store2, grants.as_ref());
                rex.restore_from_records(
                    loaded.state.clone(),
                    revision,
                    &records,
                    loaded.executor_state.as_ref(),
                );
                let env0 = steps_arr
                    .first()
                    .and_then(|s| s.get("envelope"))
                    .cloned()
                    .unwrap_or(Value::Null);
                let r = rex.submit(&env0);
                let resubmit_ok = r.get("status").and_then(|v| v.as_str()) == Some("committed")
                    && rex.revision() == revision
                    && rex.state()["entities"]
                        .as_object()
                        .map(|m| m.len())
                        .unwrap_or(0)
                        == loaded.state["entities"]
                            .as_object()
                            .map(|m| m.len())
                            .unwrap_or(0);
                crash_ok = id_ok && hash_ok && resubmit_ok;
                if !id_ok {
                    diff(
                        "crash",
                        "entityIdsAfterRecovery",
                        json!(gen0),
                        json!("missing"),
                    );
                }
                if !hash_ok {
                    diff(
                        "crash",
                        "hashAfterRecovery",
                        json!(hash_before),
                        json!(state_hash(&loaded.state)),
                    );
                }
                if !resubmit_ok {
                    diff(
                        "crash",
                        "resubmitAfterRecovery",
                        json!("committed, no second entity"),
                        r,
                    );
                }
            }
            Ok(None) => diff("crash", "storeLoad", json!("Some"), json!("None")),
            Err(e) => diff("crash", "storeLoad", json!("Ok"), json!(e.message.clone())),
        }
        let _ = std::fs::remove_dir_all(&cdir);
    }

    json!({
        "suite": "td050",
        "pass": diffs.is_empty(),
        "float": {"pass": float_pass, "total": float_total},
        "floatRejected": {"pass": rejected_pass, "total": rejected_total},
        "floatBits": {"pass": bits_pass, "total": bits_total},
        "surrogate": {"pass": surr_pass, "total": surr_total},
        "walSurrogateFailClosed": wal_surr_ok,
        "steps": {"pass": steps_pass, "total": steps_total},
        "replayNoReinject": replay_ok,
        "crashRecovery": crash_ok,
        "finalRevision": ex.revision(),
        "finalStateHash": ex.state_hash(),
        "diffs": diffs,
    })
}

/// 写比对报告到指定路径（证据落盘）。
/// A4 LOAD GAP 金标包：同一输入集在 TS（生成基线）与 Rust
/// （deserialize_scene 等价路径）双侧判定逐字一致——接受比
/// stateHash，拒绝比 (code, message)；并逐例验证
/// validate-then-swap 拒绝零污染（load_scene_into 拒绝后活场景
/// canonical 逐字节不变）。
pub fn run_load_gap_suite(dir: &Path) -> Value {
    let mut diffs: Vec<Value> = Vec::new();
    let mut total = 0usize;
    let mut passed = 0usize;
    let mut zero_pollution = 0usize;
    let doc = match read_json(&dir.join("cases.json")) {
        Ok(v) => v,
        Err(e) => {
            return json!({
                "suite": "load-gap", "pass": false,
                "diffs": [json!({"case": "(load)", "detail": e})],
                "total": 0, "passed": 0, "zeroPollution": 0,
            });
        }
    };
    let cases = doc["cases"].as_array().cloned().unwrap_or_default();
    // Live scene for zero-pollution checks: a known-valid scene.
    let mut live = aether_scene::empty_scene("load-gap-live", "Live");
    let live_before = canonical_stringify(&live);
    for case in &cases {
        total += 1;
        let id = case["id"].as_str().unwrap_or("?").to_string();
        let text = case["sceneText"].as_str().unwrap_or("");
        let expected = &case["expected"];
        let decision = expected["decision"].as_str().unwrap_or("");
        let mut case_ok = true;
        let mut detail = String::new();
        match aether_core_types::parse_json(text) {
            Err(_) => {
                // Unparseable text: TS deserializeScene rejects by name.
                if decision != "reject"
                    || expected["code"].as_str() != Some("VALIDATION_ERROR")
                    || expected["message"].as_str() != Some("scene JSON is not parseable")
                {
                    case_ok = false;
                    detail = "rust: unparseable text; ts expectation differs".to_string();
                }
            }
            Ok(raw) => match aether_scene::validate_scene_typed(&raw) {
                Ok(validated) => {
                    if decision != "accept" {
                        case_ok = false;
                        detail = format!(
                            "rust accepts, ts rejects {}: {}",
                            expected["code"].as_str().unwrap_or(""),
                            expected["message"].as_str().unwrap_or("")
                        );
                    } else {
                        let hash = state_hash(&validated);
                        if Some(hash.as_str()) != expected["stateHash"].as_str() {
                            case_ok = false;
                            detail = format!(
                                "stateHash rust {hash} != ts {}",
                                expected["stateHash"].as_str().unwrap_or("")
                            );
                        }
                    }
                    // Accept must swap cleanly into the live scene.
                    let mut live2 = live.clone();
                    if aether_scene::load_scene_into(&mut live2, &raw).is_err() {
                        case_ok = false;
                        detail = "load_scene_into rejected a validated scene".to_string();
                    }
                }
                Err(e) => {
                    if decision != "reject" {
                        case_ok = false;
                        detail = format!("rust rejects {}: {}; ts accepts", e.code, e.message);
                    } else if Some(e.code) != expected["code"].as_str()
                        || Some(e.message.as_str()) != expected["message"].as_str()
                    {
                        case_ok = false;
                        detail = format!(
                            "rust {}: {} != ts {}: {}",
                            e.code,
                            e.message,
                            expected["code"].as_str().unwrap_or(""),
                            expected["message"].as_str().unwrap_or("")
                        );
                    }
                    // Zero pollution: rejected load leaves live untouched.
                    let before = canonical_stringify(&live);
                    let _ = aether_scene::load_scene_into(&mut live, &raw);
                    if canonical_stringify(&live) == before {
                        zero_pollution += 1;
                    } else {
                        case_ok = false;
                        detail = "rejected load polluted the live scene".to_string();
                    }
                }
            },
        }
        if case_ok {
            passed += 1;
        } else {
            diffs.push(json!({"case": id, "detail": detail}));
        }
    }
    if canonical_stringify(&live) != live_before {
        diffs.push(json!({"case": "(live)", "detail": "live scene changed across rejected loads"}));
    }
    json!({
        "suite": "load-gap",
        "pass": diffs.is_empty() && passed == total,
        "total": total,
        "passed": passed,
        "zeroPollution": zero_pollution,
        "diffs": diffs,
    })
}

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
    fn nat_td050_default_id_float_surrogate_suite() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../golden/td050");
        let report = run_td050_suite(&dir);
        if report["pass"] != json!(true) {
            let diffs = report["diffs"].as_array().cloned().unwrap_or_default();
            for d in diffs.iter().take(20) {
                eprintln!("DIFF {}", serde_json::to_string(d).unwrap_or_default());
            }
            panic!("td050 suite failed with {} diffs", diffs.len());
        }
        assert_eq!(report["steps"]["pass"], report["steps"]["total"]);
        assert_eq!(report["float"]["pass"], report["float"]["total"]);
        assert_eq!(report["surrogate"]["pass"], report["surrogate"]["total"]);
        assert_eq!(report["walSurrogateFailClosed"], json!(true));
        assert_eq!(report["replayNoReinject"], json!(true));
        assert_eq!(report["crashRecovery"], json!(true));
    }

    #[test]
    fn nat_a4_load_gap_suite() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../golden/load-gap");
        let report = run_load_gap_suite(&dir);
        if report["pass"] != json!(true) {
            let diffs = report["diffs"].as_array().cloned().unwrap_or_default();
            for d in diffs.iter().take(30) {
                eprintln!("DIFF {}", serde_json::to_string(d).unwrap_or_default());
            }
            panic!("load-gap suite failed with {} diffs", diffs.len());
        }
        assert_eq!(report["passed"], report["total"]);
        // 29 reject cases: 28 reach load_scene_into and prove zero
        // pollution; truncated-json-text rejects at the parse layer
        // (no Value exists to swap), live untouched by construction.
        assert_eq!(report["zeroPollution"], json!(28));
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
        // TD-050(1)：权威/金标路径禁止 serde_json 文本解析，统一走 parse_json
        let mut expected: Value = aether_core_types::parse_json(
            &std::fs::read_to_string(dst.join("expected.json")).unwrap(),
        )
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
