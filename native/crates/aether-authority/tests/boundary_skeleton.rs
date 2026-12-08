//! 权威边界测试（A2 启用版，NAT 系列映射见 docs/g15a/HF11_24_TEST_MAP.md）。
//! A1 占位已全部转为真实行为测试：NAT-L1-09/10/40/41/42。

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use aether_authority::checkpoint::SceneStore;
use aether_authority::lease::{AuthorityLease, CODE_LOCK_HELD};
use aether_authority::wal::{FileWalWriter, WalStart, GENESIS_HASH};
use aether_authority::{err, Executor, MemoryWalWriter, WalWriter};

fn temp_dir(tag: &str) -> PathBuf {
    let base = std::env::var("TMPDIR").unwrap_or_else(|_| "/tmp".into());
    let dir = PathBuf::from(base).join(format!("aether-boundary-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn scene() -> Value {
    json!({"formatVersion":2,"sceneId":"b1","name":"B","settings":{},"entities":{},"terrain":{"heights":{}}})
}

fn create_env(id: &str) -> Value {
    json!({"commandId":id,"actor":"owner","baseRevision":0,"type":"entity.create","params":{"entityId":"e1","name":"E1"}})
}

fn wait_file(path: &Path, timeout: Duration) -> String {
    let deadline = Instant::now() + timeout;
    loop {
        if let Ok(text) = std::fs::read_to_string(path) {
            if !text.trim().is_empty() {
                return text;
            }
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {}",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn spawn_child(test_name: &str, env_key: &str, dir: &Path) -> Child {
    let exe = std::env::current_exe().unwrap();
    Command::new(exe)
        .args([test_name, "--nocapture", "--exact"])
        .env(env_key, dir)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

fn sigkill(child: &mut Child) {
    Command::new("kill")
        .args(["-9", &child.id().to_string()])
        .status()
        .unwrap();
    let _ = child.wait();
}

// NAT-L1-40: the only authority write shape is Executor::submit /
// submit_transaction over a WalWriter. State clones handed out are
// copies: mutating a mirror can never write authority state.
#[test]
fn nat_l1_40_authority_api_only_via_command_submit() {
    assert_eq!(
        aether_authority::submit_command_placeholder("{}"),
        Err("NAT_NOT_IMPLEMENTED_A1")
    );
    let mut ex = Executor::new(scene(), MemoryWalWriter::new());
    let r = ex.submit(&create_env("c1"));
    assert_eq!(r["status"], "committed", "{r}");
    assert_eq!(ex.wal().records.len(), 1);
    let hash = ex.state_hash();
    let mut mirror = ex.state();
    mirror["entities"]["e1"]["name"] = json!("Forged");
    mirror["settings"]["injected"] = json!(true);
    assert_eq!(
        ex.state_hash(),
        hash,
        "mirror mutation must not reach authority state"
    );
    assert_eq!(ex.state()["entities"]["e1"]["name"], json!("E1"));
}

// NAT-L1-10: fencing double-writer. (a) lease contention: second
// acquire fails AUTHORITY_LOCK_HELD while the holder verifies.
// (b) WAL layer: a stale second FileWalWriter appending after the
// legitimate writer advanced the segment is rejected
// WAL_EXTERNAL_CHANGE with zero bytes written.
#[test]
fn nat_l1_10_fencing_double_writer() {
    let dir = temp_dir("fencing");
    let holder = AuthorityLease::acquire(&dir, 1000).unwrap();
    let err = AuthorityLease::acquire(&dir, 150).unwrap_err();
    assert_eq!(err.code, CODE_LOCK_HELD);
    assert!(holder.verify());
    holder.release();

    let wal_dir = dir.join("wal");
    let start = || WalStart {
        segment_id: 1,
        offset: 0,
        last_log_seq: 0,
        last_hash: GENESIS_HASH.to_string(),
        epoch: 1,
    };
    let mut a = FileWalWriter::open(&wal_dir, start(), 8 * 1024 * 1024).unwrap();
    let mut b = FileWalWriter::open(&wal_dir, start(), 8 * 1024 * 1024).unwrap();
    a.append(&json!({"kind":"decision","commandId":"a1"}))
        .unwrap();
    let size_after_a = std::fs::metadata(wal_dir.join("wal-000001.log"))
        .unwrap()
        .len();
    let err = b
        .append(&json!({"kind":"decision","commandId":"b1"}))
        .unwrap_err();
    assert_eq!(err.code.as_deref(), Some(err::WAL_EXTERNAL_CHANGE));
    let size_after_b = std::fs::metadata(wal_dir.join("wal-000001.log"))
        .unwrap()
        .len();
    assert_eq!(
        size_after_b, size_after_a,
        "stale writer must append zero bytes"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// NAT-L1-41: bypass attempt. A forged commit frame appended directly
// to the WAL (bypassing Executor) with a delta that does not match
// its recorded resultingStateHash is rejected at load: replay
// recomputation fails closed with CORRUPTION, never settled.
#[test]
fn nat_l1_41_bypass_attempt_rejected() {
    let dir = temp_dir("bypass");
    let mut store = SceneStore::new(&dir);
    store.create(&scene()).unwrap();
    let mut ex = Executor::with_grants(scene(), store, None);
    let r = ex.submit(&create_env("c1"));
    assert_eq!(r["status"], "committed", "{r}");
    let legit_hash = ex.state_hash();
    drop(ex);

    // Forge: append a commit frame claiming a settings injection while
    // keeping the legitimate resultingStateHash.
    let mut store2 = SceneStore::new(&dir);
    let loaded = store2.load().unwrap().unwrap();
    assert_eq!(loaded.revision, 1);
    let forged = json!({
        "kind": "commit", "commandId": "forged-1", "actor": "owner",
        "type": "scene.setSetting", "params": {"key": "injected", "value": true},
        "baseRevision": 1, "revision": 2,
        "delta": [{"op": "set", "path": ["settings", "injected"], "value": true}],
        "inverseDelta": [{"op": "delete", "path": ["settings", "injected"]}],
        "footprint": {"read": [], "write": []}, "affectedPaths": [["settings", "injected"]],
        "permissionEpoch": 0, "resultingStateHash": legit_hash, "assetRefs": [],
        "fingerprint": "forged"
    });
    let mut writer = FileWalWriter::open(
        &dir.join("wal"),
        WalStart {
            segment_id: loaded.end_segment_id,
            offset: loaded.end_offset,
            last_log_seq: loaded.last_log_seq,
            last_hash: loaded.last_hash.clone(),
            epoch: 0,
        },
        8 * 1024 * 1024,
    )
    .unwrap();
    writer.append(&forged).unwrap();
    drop(writer);
    drop(store2);

    let mut store3 = SceneStore::new(&dir);
    match store3.load() {
        Ok(Some(outcome)) => {
            assert!(
                outcome.corruption.is_some(),
                "forged frame must surface as corruption, got revision {}",
                outcome.revision
            );
            assert_eq!(outcome.revision, 1, "forged revision must never settle");
            assert!(outcome.state["settings"].get("injected").is_none());
        }
        Ok(None) => panic!("store vanished"),
        Err(e) => assert_eq!(e.code, "CORRUPTION"),
    }
    let _ = std::fs::remove_dir_all(&dir);
}

// NAT-L1-42 child entry: acquires the lease and holds it.
#[test]
fn nat_l1_42_child_holder_entry() {
    let dir = match std::env::var("AETHER_BOUNDARY_CHILD_DIR") {
        Ok(d) => d,
        Err(_) => return,
    };
    let lease = AuthorityLease::acquire(Path::new(&dir), 5000).unwrap();
    std::fs::write(
        Path::new(&dir).join("child-ready"),
        lease.epoch().to_string(),
    )
    .unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

// NAT-L1-42: two processes contend for one scene lease; exactly one
// holder wins, the loser is named-rejected, and after SIGKILL the
// successor takes over with epoch+1.
#[test]
fn nat_l1_42_lease_contention_single_holder() {
    let dir = temp_dir("contention");
    let mut child = spawn_child(
        "nat_l1_42_child_holder_entry",
        "AETHER_BOUNDARY_CHILD_DIR",
        &dir,
    );
    let epoch_text = wait_file(&dir.join("child-ready"), Duration::from_secs(15));
    let child_epoch: u64 = epoch_text.trim().parse().unwrap();
    let err = AuthorityLease::acquire(&dir, 200).unwrap_err();
    assert_eq!(err.code, CODE_LOCK_HELD);
    sigkill(&mut child);
    let successor = AuthorityLease::acquire(&dir, 3000).unwrap();
    assert_eq!(successor.epoch(), child_epoch + 1);
    assert!(successor.verify());
    successor.release();
    let _ = std::fs::remove_dir_all(&dir);
}

// NAT-L1-09 child entry: submits with a fence that reports lock loss
// after the WAL append (frame durable, no ACK issued), records the
// outcome, then waits to be killed.
#[test]
fn nat_l1_09_child_entry() {
    let dir = match std::env::var("AETHER_ACK_CHILD_DIR") {
        Ok(d) => d,
        Err(_) => return,
    };
    let dir = Path::new(&dir);
    let mut store = SceneStore::new(dir);
    store.create(&scene()).unwrap();
    let mut ex = Executor::with_grants(scene(), store, None);
    ex.set_fence_check(|| false);
    let r = ex.submit(&create_env("ack-1"));
    let code = r
        .get("code")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    std::fs::write(dir.join("child-result"), code).unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

// NAT-L1-09: ACK-before-crash convergence. The child process makes a
// commit durable but is SIGKILLed before any ACK reaches the caller
// (fence loss path returns AUTHORITY_LOCK_LOST, never committed).
// After recovery, retrying the same commandId returns the original
// committed result exactly once: revision advances by one, hash
// equals the single-commit hash, no double-apply.
#[test]
fn nat_l1_09_ack_before_crash_converges() {
    let dir = temp_dir("ackcrash");
    let mut child = spawn_child("nat_l1_09_child_entry", "AETHER_ACK_CHILD_DIR", &dir);
    let code = wait_file(&dir.join("child-result"), Duration::from_secs(20));
    assert_eq!(
        code.trim(),
        err::LOCK_LOST,
        "child must not have received a committed ACK"
    );
    sigkill(&mut child);

    // Expected single-commit hash from an uninterrupted run.
    let mut reference = Executor::new(scene(), MemoryWalWriter::new());
    let rr = reference.submit(&create_env("ack-1"));
    assert_eq!(rr["status"], "committed");
    let expected_hash = reference.state_hash();

    let mut store = SceneStore::new(&dir);
    let loaded = store.load().unwrap().unwrap();
    assert_eq!(loaded.revision, 1, "durable frame must survive SIGKILL");
    assert_eq!(aether_core_types::state_hash(&loaded.state), expected_hash);
    let records = loaded.records.clone();
    let mut ex = Executor::with_grants(loaded.state.clone(), store, None);
    ex.restore_from_records(
        loaded.state.clone(),
        loaded.revision,
        &records,
        loaded.executor_state.as_ref(),
    );
    let retry = ex.submit(&create_env("ack-1"));
    assert_eq!(retry["status"], "committed", "{retry}");
    assert_eq!(ex.revision(), 1, "retry must not double-apply");
    assert_eq!(ex.state_hash(), expected_hash);
    let _ = std::fs::remove_dir_all(&dir);
}

// TD-050(2) child: submits an entity.create WITHOUT entityId (injected
// UUID from a deterministic generator), records the generated id, then
// waits to be SIGKILLed. The frame is durable; no ACK semantics needed.
#[test]
fn td050_child_entry() {
    let dir = match std::env::var("AETHER_TD050_CHILD_DIR") {
        Ok(d) => d,
        Err(_) => return,
    };
    let dir = Path::new(&dir);
    let mut store = SceneStore::new(dir);
    store.create(&scene()).unwrap();
    let mut ex = Executor::with_grants(scene(), store, None);
    ex.set_uuid_generator(|| Ok("22222222-2222-4222-8222-222222222222".to_string()));
    let env = json!({"commandId":"td050-crash-1","actor":"owner","baseRevision":0,"type":"entity.create","params":{"name":"Crash Auto"}});
    let r = ex.submit(&env);
    assert_eq!(r["status"], "committed", "{r}");
    std::fs::write(
        dir.join("child-result"),
        format!("{} {}", ex.state_hash(), ex.revision()),
    )
    .unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

// TD-050(2): crash recovery for default-ID creates. After SIGKILL, the
// recovered entity carries the id injected at submit time (WAL canonical
// params), the hash equals the pre-crash hash, and resubmitting the
// original envelope (still without entityId) returns the recorded
// committed result without creating a second entity or generating a
// new id.
#[test]
fn td050_default_id_crash_recovery() {
    let dir = temp_dir("td050crash");
    let mut child = spawn_child("td050_child_entry", "AETHER_TD050_CHILD_DIR", &dir);
    let result = wait_file(&dir.join("child-result"), Duration::from_secs(20));
    let mut parts = result.split_whitespace();
    let pre_crash_hash = parts.next().unwrap_or("").to_string();
    sigkill(&mut child);

    let mut store = SceneStore::new(&dir);
    let loaded = store.load().unwrap().unwrap();
    assert_eq!(loaded.revision, 1, "durable frame must survive SIGKILL");
    assert_eq!(aether_core_types::state_hash(&loaded.state), pre_crash_hash);
    assert!(
        loaded.state["entities"]
            .get("22222222-2222-4222-8222-222222222222")
            .is_some(),
        "recovered entity must carry the submit-time injected id"
    );
    let records = loaded.records.clone();
    let mut ex = Executor::with_grants(loaded.state.clone(), store, None);
    ex.set_uuid_generator(|| {
        Err(aether_authority::AetherError::new(
            err::PERSISTENCE_FAULT,
            "generator must not run during recovery resubmit",
        ))
    });
    ex.restore_from_records(
        loaded.state.clone(),
        loaded.revision,
        &records,
        loaded.executor_state.as_ref(),
    );
    let env = json!({"commandId":"td050-crash-1","actor":"owner","baseRevision":0,"type":"entity.create","params":{"name":"Crash Auto"}});
    let retry = ex.submit(&env);
    assert_eq!(retry["status"], "committed", "{retry}");
    assert_eq!(ex.revision(), 1, "retry must not double-apply");
    assert_eq!(ex.state_hash(), pre_crash_hash);
    assert_eq!(
        ex.state()["entities"].as_object().unwrap().len(),
        1,
        "retry must not create a second entity"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// Keep Arc import used on all platforms (fence closures in future tests).
#[allow(dead_code)]
fn _arc_marker(_: Arc<()>) {}
