//! A2 checkpoint 双向兼容工具（Rust 侧）：与 native/tools/checkpoint-roundtrip.mts 对照。
//!   rust-read <dir> [--checkpoint]   加载 TS/Rust 写的 store，恢复执行器，
//!                                    重试 sidecar 终局命令验证幂等收敛，打印字段 JSON；
//!                                    --checkpoint 时发布 Rust 写的新一代 checkpoint。
//!   rust-write <dir>                 以金标 initial-scene 建 store，执行金标 steps
//!                                    （经 SceneStore WAL），发布 checkpoint，写 sidecar。
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use aether_authority::checkpoint::SceneStore;
use aether_authority::executor::Executor;
use aether_core_types::parse_json;

fn read_json(path: &Path) -> Value {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    parse_json(&text).unwrap_or_else(|e| panic!("parse {}: {e}", path.display()))
}

fn fields(slice: &str, state_hash: &str, revision: u64, epoch: u64, log_seq: u64) -> Value {
    json!({"slice": slice, "stateHash": state_hash, "revision": revision, "permissionEpoch": epoch, "logSeq": log_seq})
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(|s| s.as_str()).unwrap_or("");
    let dir = PathBuf::from(args.get(2).cloned().unwrap_or_default());
    match mode {
        "rust-read" => {
            let do_checkpoint = args.iter().any(|a| a == "--checkpoint");
            let sidecar_path = PathBuf::from(format!("{}.a2-roundtrip.json", dir.display()));
            let sidecar = if sidecar_path.exists() {
                Some(read_json(&sidecar_path))
            } else {
                None
            };
            let slice = sidecar
                .as_ref()
                .and_then(|s| s.get("slice").and_then(|v| v.as_str()))
                .unwrap_or("adventure")
                .to_string();
            let mut store = SceneStore::new(&dir);
            let loaded = store
                .load()
                .unwrap_or_else(|e| panic!("load failed: {e}"))
                .expect("store exists");
            if loaded.corruption.is_some() {
                panic!("load reported corruption: {:?}", loaded.corruption);
            }
            let revision = loaded.revision;
            let log_seq = loaded.last_log_seq;
            let records = loaded.records.clone();
            let grants = json!({"owner": ["scene.edit", "scene.force-undo", "scene.admin"], "alice": ["scene.edit"], "bob": ["scene.edit"]});
            let mut ex = Executor::with_grants(loaded.state.clone(), store, Some(&grants));
            ex.restore_from_records(
                loaded.state.clone(),
                revision,
                &records,
                loaded.executor_state.as_ref(),
            );
            let hash_before = ex.state_hash();
            let epoch = ex.permissions.epoch;
            // 终局命令重试：恢复后同 commandId 必须返回原 committed 且状态不变。
            let mut converged = true;
            let mut retry_status = "none".to_string();
            if let Some(sc) = &sidecar {
                if let Some(env) = sc.get("terminalEnvelope") {
                    let r = ex.submit(env);
                    retry_status = r
                        .get("status")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    converged = retry_status == "committed"
                        && ex.state_hash() == hash_before
                        && ex.revision() == revision;
                }
            }
            if do_checkpoint {
                let cp_state = ex.export_checkpoint_state();
                let state = ex.state();
                let rev = ex.revision();
                let ep = ex.permissions.epoch;
                // SceneStore 在 Executor 内不可达本体：以 wal_mut 无法发布；
                // 经新 store 实例 load 后发布等价（同一目录、同一 WAL 端点）。
                drop(ex);
                let mut store2 = SceneStore::new(&dir);
                let loaded2 = store2
                    .load()
                    .unwrap_or_else(|e| panic!("reload failed: {e}"))
                    .expect("store exists");
                assert_eq!(loaded2.revision, rev);
                store2
                    .checkpoint(&state, rev, ep, Some(&cp_state))
                    .unwrap_or_else(|e| panic!("checkpoint failed: {e}"));
                let mut store3 = SceneStore::new(&dir);
                let loaded3 = store3
                    .load()
                    .unwrap_or_else(|e| panic!("post-checkpoint load failed: {e}"))
                    .expect("store exists");
                assert_eq!(aether_core_types::state_hash(&loaded3.state), hash_before);
            }
            let out = json!({
                "mode": "rust-read", "dir": dir.display().to_string(),
                "fields": fields(&slice, &hash_before, revision, epoch, log_seq),
                "terminalRetry": retry_status, "converged": converged,
                "checkpointPublished": do_checkpoint,
            });
            println!("{}", serde_json::to_string_pretty(&out).unwrap());
            if !converged {
                std::process::exit(1);
            }
        }
        "rust-write" => {
            let golden = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../golden/a2-parity");
            let initial = read_json(&golden.join("initial-scene.json"));
            let vectors = read_json(&golden.join("vectors.json"));
            let mut store = SceneStore::new(&dir);
            store
                .create(&initial)
                .unwrap_or_else(|e| panic!("create failed: {e}"));
            let grants = vectors.get("actors").cloned();
            let mut ex = Executor::with_grants(initial.clone(), store, grants.as_ref());
            let mut terminal_envelope = Value::Null;
            if let Some(steps) = vectors.get("steps").and_then(|v| v.as_array()) {
                for step in steps {
                    let kind = step
                        .get("kind")
                        .and_then(|v| v.as_str())
                        .unwrap_or("command");
                    let env = step.get("envelope").cloned().unwrap_or(Value::Null);
                    match kind {
                        "transaction" => {
                            ex.submit_transaction(&env);
                        }
                        "permission" => {
                            let actor = env.get("actor").and_then(|v| v.as_str()).unwrap_or("");
                            let cap = env.get("capability").and_then(|v| v.as_str()).unwrap_or("");
                            if env.get("action").and_then(|v| v.as_str()) == Some("revoke") {
                                let _ = ex.revoke_permission(actor, cap);
                            } else {
                                let _ = ex.grant_permission(actor, cap);
                            }
                        }
                        _ => {
                            ex.submit(&env);
                            terminal_envelope = env;
                        }
                    }
                }
            }
            let cp_state = ex.export_checkpoint_state();
            let state = ex.state();
            let rev = ex.revision();
            let epoch = ex.permissions.epoch;
            let hash = ex.state_hash();
            drop(ex);
            let mut store2 = SceneStore::new(&dir);
            let loaded = store2
                .load()
                .unwrap_or_else(|e| panic!("reload failed: {e}"))
                .expect("store exists");
            assert_eq!(loaded.revision, rev);
            let log_seq = loaded.last_log_seq;
            store2
                .checkpoint(&state, rev, epoch, Some(&cp_state))
                .unwrap_or_else(|e| panic!("checkpoint failed: {e}"));
            let f = fields("adventure", &hash, rev, epoch, log_seq);
            let sidecar =
                json!({"slice": "adventure", "terminalEnvelope": terminal_envelope, "expected": f});
            let sidecar_path = PathBuf::from(format!("{}.a2-roundtrip.json", dir.display()));
            std::fs::write(
                &sidecar_path,
                serde_json::to_string_pretty(&sidecar).unwrap(),
            )
            .unwrap();
            println!(
                "{}",
                serde_json::to_string_pretty(
                    &json!({"mode": "rust-write", "dir": dir.display().to_string(), "fields": f})
                )
                .unwrap()
            );
        }
        _ => {
            eprintln!("usage: checkpoint_tool rust-read <dir> [--checkpoint] | rust-write <dir>");
            std::process::exit(2);
        }
    }
}
