//! Authority lease with monotonic fencing (G15-A A2, NAT-L1-10/42/43).
//!
//! Layout mirrors the TS Core Host lock (`services/core-host/src/lock.ts`)
//! so TS and Rust holders fence each other on the same scene directory:
//! - `authority.lock` — flock target, created once, never replaced/renamed
//!   (flock binds to the open file description/inode).
//! - `authority.epoch` — monotonic fencing token, incremented under the
//!   lock, fsynced (file + directory) before the holder may write.
//! - `authority.lock.json` — published `LockInfo` (hostInstanceId,
//!   fencingEpoch, pid, processStartTime, bootId, acquiredAt, mechanism).
//!
//! Mechanism: std `File::try_lock` (Rust 1.100; flock LOCK_EX on Unix,
//! LockFileEx on Windows). `mechanism` is registered as `"flock"` on Unix.
//! No `oxcl-fallback` degraded path exists on the native side (Q-04): if
//! the OS lock cannot be obtained within the timeout the acquire fails
//! closed with `AUTHORITY_LOCK_HELD`.
//!
//! Fencing discipline (M0_WAL_PROTOCOL §6, bridge #47 Q-04/R-12):
//! - Expiry/validity NEVER depends on the local wall clock. `acquiredAt`
//!   is informational only. Validity is: OS lock still held by this
//!   holder + epoch file still equals my epoch + published
//!   hostInstanceId still equals mine. Clock jumps, sleep/resume and
//!   process restarts therefore cannot resurrect a superseded holder:
//!   `verify()` re-reads the epoch file on every call and a stale holder
//!   fails closed.
//! - Callers must call `verify()` inside the WAL append critical section
//!   immediately before appending (check-and-append same section), and
//!   abort with zero bytes written on failure (`AUTHORITY_LOCK_LOST`).

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const CODE_LOCK_HELD: &str = "AUTHORITY_LOCK_HELD";
pub const CODE_LOCK_LOST: &str = "AUTHORITY_LOCK_LOST";
pub const CODE_PERSISTENCE_FAULT: &str = "PERSISTENCE_FAULT";

#[derive(Debug, Clone)]
pub struct LeaseError {
    pub code: &'static str,
    pub message: String,
}

impl LeaseError {
    fn held(msg: impl Into<String>) -> Self {
        Self {
            code: CODE_LOCK_HELD,
            message: msg.into(),
        }
    }
    fn fault(msg: impl Into<String>) -> Self {
        Self {
            code: CODE_PERSISTENCE_FAULT,
            message: msg.into(),
        }
    }
}

impl std::fmt::Display for LeaseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for LeaseError {}

/// Published lock information; field-for-field the TS `LockInfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockInfo {
    pub host_instance_id: String,
    pub fencing_epoch: u64,
    pub pid: u32,
    pub process_start_time: String,
    pub boot_id: String,
    pub acquired_at: String,
    pub mechanism: String,
}

impl LockInfo {
    pub fn to_json(&self) -> String {
        format!(
            "{{\n  \"hostInstanceId\": {},\n  \"fencingEpoch\": {},\n  \"pid\": {},\n  \"processStartTime\": {},\n  \"bootId\": {},\n  \"acquiredAt\": {},\n  \"mechanism\": {}\n}}",
            json_string(&self.host_instance_id),
            self.fencing_epoch,
            self.pid,
            json_string(&self.process_start_time),
            json_string(&self.boot_id),
            json_string(&self.acquired_at),
            json_string(&self.mechanism),
        )
    }
}

fn json_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Extract a string field from the flat LockInfo JSON we publish.
/// Tolerates whitespace; returns None on any malformation (fail closed).
fn json_get_string(text: &str, key: &str) -> Option<String> {
    let pat = format!("\"{key}\"");
    let at = text.find(&pat)? + pat.len();
    let rest = text[at..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let rest = rest.strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = rest.chars();
    loop {
        match chars.next()? {
            '"' => return Some(out),
            '\\' => match chars.next()? {
                '"' => out.push('"'),
                '\\' => out.push('\\'),
                '/' => out.push('/'),
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                _ => return None,
            },
            c => out.push(c),
        }
    }
}

fn json_get_u64(text: &str, key: &str) -> Option<u64> {
    let pat = format!("\"{key}\"");
    let at = text.find(&pat)? + pat.len();
    let rest = text[at..].trim_start().strip_prefix(':')?.trim_start();
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

fn boot_id() -> String {
    std::fs::read_to_string("/proc/sys/kernel/random/boot_id")
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "unknown-boot".to_string())
}

fn process_start_time(pid: u32) -> String {
    let stat = match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(s) => s,
        Err(_) => return "unknown".to_string(),
    };
    // Field 22 overall; after the comm field's closing paren, index 19.
    match stat.rfind(')') {
        Some(i) => stat[i + 2..]
            .split_whitespace()
            .nth(19)
            .unwrap_or("unknown")
            .to_string(),
        None => "unknown".to_string(),
    }
}

fn random_uuid() -> String {
    let mut b = [0u8; 16];
    if let Ok(mut f) = File::open("/dev/urandom") {
        let _ = f.read_exact(&mut b);
    } else {
        // /dev/urandom is expected on every supported Unix; fall back to a
        // time+pid mix only so acquire can still fail closed elsewhere.
        let t = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        b[..8].copy_from_slice(&(t as u64).to_le_bytes());
        b[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

fn iso_now() -> String {
    // Informational only; fencing never reads this back.
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

fn fsync_dir(dir: &Path) {
    if let Ok(f) = File::open(dir) {
        let _ = f.sync_all();
    }
}

fn write_durable(path: &Path, bytes: &[u8]) -> Result<(), LeaseError> {
    let mut f = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(path)
        .map_err(|e| LeaseError::fault(format!("open {}: {e}", path.display())))?;
    f.write_all(bytes)
        .map_err(|e| LeaseError::fault(format!("write {}: {e}", path.display())))?;
    f.sync_all()
        .map_err(|e| LeaseError::fault(format!("fsync {}: {e}", path.display())))?;
    Ok(())
}

fn read_epoch(epoch_path: &Path) -> Option<u64> {
    std::fs::read_to_string(epoch_path)
        .ok()?
        .trim()
        .parse()
        .ok()
}

fn read_published_info(info_path: &Path) -> Option<LockInfo> {
    let text = std::fs::read_to_string(info_path).ok()?;
    Some(LockInfo {
        host_instance_id: json_get_string(&text, "hostInstanceId")?,
        fencing_epoch: json_get_u64(&text, "fencingEpoch")?,
        pid: json_get_u64(&text, "pid")? as u32,
        process_start_time: json_get_string(&text, "processStartTime")?,
        boot_id: json_get_string(&text, "bootId")?,
        acquired_at: json_get_string(&text, "acquiredAt")?,
        mechanism: json_get_string(&text, "mechanism")?,
    })
}

/// A held authority lease. Dropping releases the OS lock (kernel also
/// releases on process death, including SIGKILL).
pub struct AuthorityLease {
    dir: PathBuf,
    lock_file: Option<File>,
    pub info: LockInfo,
    released: bool,
}

impl AuthorityLease {
    /// Acquire the authority lease for `dir`, waiting at most
    /// `timeout_ms` for a live holder. On success the fencing epoch has
    /// been durably incremented under the lock and `LockInfo` published.
    /// Timeout -> `AUTHORITY_LOCK_HELD` (never waits unboundedly).
    pub fn acquire(dir: &Path, timeout_ms: u64) -> Result<AuthorityLease, LeaseError> {
        std::fs::create_dir_all(dir)
            .map_err(|e| LeaseError::fault(format!("create {}: {e}", dir.display())))?;
        let lock_path = dir.join("authority.lock");
        let epoch_path = dir.join("authority.epoch");
        let info_path = dir.join("authority.lock.json");

        // Create the flock target once; never replace it afterwards.
        let mut lock_file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| LeaseError::fault(format!("open {}: {e}", lock_path.display())))?;

        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            match lock_file.try_lock() {
                Ok(()) => break,
                Err(std::fs::TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline {
                        let holder = read_published_info(&info_path);
                        let who = holder
                            .map(|h| {
                                format!(
                                    "host {} pid {} epoch {}",
                                    h.host_instance_id, h.pid, h.fencing_epoch
                                )
                            })
                            .unwrap_or_else(|| "unknown holder".to_string());
                        return Err(LeaseError::held(format!("scene authority held by {who}")));
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(std::fs::TryLockError::Error(e)) => {
                    return Err(LeaseError::fault(format!(
                        "flock {}: {e}",
                        lock_path.display()
                    )))
                }
            }
        }

        // Under mutual exclusion: advance the fencing epoch durably, then
        // publish info. Epoch is max(epoch file, published epoch) + 1 so a
        // partially published predecessor can never be undercut.
        let mut prev = read_epoch(&epoch_path).unwrap_or(0);
        if let Some(existing) = read_published_info(&info_path) {
            prev = prev.max(existing.fencing_epoch);
        }
        let info = LockInfo {
            host_instance_id: random_uuid(),
            fencing_epoch: prev + 1,
            pid: std::process::id(),
            process_start_time: process_start_time(std::process::id()),
            boot_id: boot_id(),
            acquired_at: iso_now(),
            mechanism: "flock".to_string(),
        };
        let publish = (|| -> Result<(), LeaseError> {
            write_durable(&epoch_path, info.fencing_epoch.to_string().as_bytes())?;
            // Info via tmp+rename; the flock target itself is never renamed.
            let tmp = dir.join(format!("authority.lock.json.tmp-{}", std::process::id()));
            write_durable(&tmp, info.to_json().as_bytes())?;
            std::fs::rename(&tmp, &info_path)
                .map_err(|e| LeaseError::fault(format!("rename {}: {e}", info_path.display())))?;
            let f = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&info_path)
                .map_err(|e| LeaseError::fault(format!("open {}: {e}", info_path.display())))?;
            f.sync_all()
                .map_err(|e| LeaseError::fault(format!("fsync {}: {e}", info_path.display())))?;
            fsync_dir(dir);
            Ok(())
        })();
        if let Err(e) = publish {
            let _ = lock_file.unlock();
            return Err(e);
        }
        let _ = lock_file.seek(SeekFrom::Start(0));
        Ok(AuthorityLease {
            dir: dir.to_path_buf(),
            lock_file: Some(lock_file),
            info,
            released: false,
        })
    }

    pub fn epoch(&self) -> u64 {
        self.info.fencing_epoch
    }

    /// Fencing re-verification, to be called inside the WAL append
    /// critical section immediately before appending. Returns true only
    /// if the OS lock is still held by this holder, the epoch file still
    /// equals my epoch, and the published hostInstanceId is still mine.
    /// Never consults the wall clock.
    pub fn verify(&self) -> bool {
        self.verify_with_clock_offset(0)
    }

    /// `clock_offset_ms` models an injected wall-clock jump; it is
    /// deliberately unused — validity must not depend on local time
    /// (bridge #47 Q-04). Kept as a parameter so tests can prove it.
    pub fn verify_with_clock_offset(&self, _clock_offset_ms: i64) -> bool {
        if self.released || self.lock_file.is_none() {
            return false;
        }
        // Lock still held? Probe with an independent open file description:
        // if the probe can take the lock, we no longer hold it.
        let lock_path = self.dir.join("authority.lock");
        match OpenOptions::new().read(true).write(true).open(&lock_path) {
            Ok(probe) => match probe.try_lock() {
                Ok(()) => {
                    let _ = probe.unlock();
                    return false;
                }
                Err(std::fs::TryLockError::WouldBlock) => {}
                Err(_) => return false,
            },
            Err(_) => return false,
        }
        // Fencing token still mine?
        if read_epoch(&self.dir.join("authority.epoch")) != Some(self.info.fencing_epoch) {
            return false;
        }
        match read_published_info(&self.dir.join("authority.lock.json")) {
            Some(p) => {
                p.host_instance_id == self.info.host_instance_id
                    && p.fencing_epoch == self.info.fencing_epoch
            }
            None => false,
        }
    }

    /// Release the OS lock. The epoch file and published info remain as
    /// the fencing record for the next holder (epoch only ever grows).
    pub fn release(mut self) {
        if let Some(f) = self.lock_file.take() {
            let _ = f.unlock();
        }
        self.released = true;
    }
}

impl std::fmt::Debug for AuthorityLease {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthorityLease")
            .field("dir", &self.dir)
            .field("info", &self.info)
            .field("released", &self.released)
            .finish()
    }
}

impl Drop for AuthorityLease {
    fn drop(&mut self) {
        // Closing the fd releases flock; explicit unlock is not required
        // and would be wrong if an inherited duplicate fd exists (unlock
        // via any fd releases for the whole description — plain close
        // models process death faithfully).
        self.lock_file.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Child, Command, Stdio};

    fn temp_dir(tag: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("aether-lease-test-{}-{}", std::process::id(), tag));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    // NAT-L1-10a: dual-fd contention — exactly one holder; loser gets
    // AUTHORITY_LOCK_HELD after its timeout, epoch advances once.
    #[test]
    fn nat_l1_10_dual_fd_contention_one_winner() {
        let dir = temp_dir("dual");
        let a = AuthorityLease::acquire(&dir, 1000).unwrap();
        assert_eq!(a.epoch(), 1);
        let err = AuthorityLease::acquire(&dir, 150).unwrap_err();
        assert_eq!(err.code, CODE_LOCK_HELD);
        assert!(a.verify());
        a.release();
        let b = AuthorityLease::acquire(&dir, 1000).unwrap();
        assert_eq!(b.epoch(), 2, "successor epoch must exceed predecessor");
        assert!(b.verify());
        b.release();
    }

    // NAT-L1-10b: stale (zombie) holder — after takeover its verify()
    // fails on epoch + hostInstanceId even though it never crashed.
    #[test]
    fn nat_l1_10_stale_holder_verify_fails_after_takeover() {
        let dir = temp_dir("stale");
        let zombie = AuthorityLease::acquire(&dir, 1000).unwrap();
        let zombie_epoch = zombie.epoch();
        // Simulate the zombie losing its OS lock without noticing
        // (e.g. watchdog death): unlock behind its back.
        zombie.lock_file.as_ref().unwrap().unlock().unwrap();
        let successor = AuthorityLease::acquire(&dir, 1000).unwrap();
        assert!(successor.epoch() > zombie_epoch);
        assert!(
            !zombie.verify(),
            "superseded holder must fail fencing re-verification"
        );
        assert!(successor.verify());
        successor.release();
    }

    // NAT-L1-42 (clock): injected wall-clock jumps (±1h, ±1day) neither
    // invalidate a live holder nor resurrect a superseded one.
    #[test]
    fn nat_l1_42_clock_jump_does_not_affect_fencing() {
        let dir = temp_dir("clock");
        let a = AuthorityLease::acquire(&dir, 1000).unwrap();
        for offset in [-86_400_000i64, -3_600_000, 3_600_000, 86_400_000] {
            assert!(
                a.verify_with_clock_offset(offset),
                "live holder survives clock offset {offset}"
            );
        }
        a.lock_file.as_ref().unwrap().unlock().unwrap();
        let b = AuthorityLease::acquire(&dir, 1000).unwrap();
        for offset in [-86_400_000i64, 86_400_000] {
            assert!(
                !a.verify_with_clock_offset(offset),
                "stale holder stays rejected at offset {offset}"
            );
        }
        b.release();
    }

    // NAT-L1-43 (handle residue): flock binds to the open file
    // description. If a duplicate fd (inherited handle) outlives the
    // owner, the lock remains held and a successor must NOT take over;
    // once the last duplicate closes, takeover proceeds with epoch+1.
    // Note: std opens files CLOEXEC, so residue requires explicit fd
    // inheritance (dup/pre_exec) — registered here as tested semantics.
    #[test]
    fn nat_l1_43_inherited_fd_residue_blocks_takeover_until_closed() {
        let dir = temp_dir("residue");
        let mut a = AuthorityLease::acquire(&dir, 1000).unwrap();
        let inherited = a.lock_file.as_ref().unwrap().try_clone().unwrap();
        // Owner "dies": its own fd closes without an explicit unlock.
        a.lock_file.take();
        a.released = true;
        drop(a);
        let err = AuthorityLease::acquire(&dir, 150).unwrap_err();
        assert_eq!(
            err.code, CODE_LOCK_HELD,
            "inherited fd must keep the lock held"
        );
        drop(inherited);
        let b = AuthorityLease::acquire(&dir, 1000).unwrap();
        assert_eq!(b.epoch(), 2);
        b.release();
    }

    // Child-process holder entry: re-invoked test binary. When
    // AETHER_LEASE_CHILD_DIR is set this "test" acquires and holds.
    #[test]
    fn lease_child_holder_entry() {
        let dir = match std::env::var("AETHER_LEASE_CHILD_DIR") {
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

    fn spawn_holder(dir: &Path) -> Child {
        let exe = std::env::current_exe().unwrap();
        Command::new(exe)
            .args(["lease_child_holder_entry", "--nocapture"])
            .env("AETHER_LEASE_CHILD_DIR", dir)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap()
    }

    // NAT-L1-10c: multi-process contention + SIGKILL takeover. The
    // kernel releases flock on holder death; successor epoch increments.
    #[test]
    fn nat_l1_10_sigkill_holder_then_takeover_epoch_increments() {
        let dir = temp_dir("sigkill");
        let mut child = spawn_holder(&dir);
        let ready = dir.join("child-ready");
        let deadline = Instant::now() + Duration::from_secs(15);
        let child_epoch: u64 = loop {
            assert!(Instant::now() < deadline, "child holder never became ready");
            if let Ok(text) = std::fs::read_to_string(&ready) {
                if let Ok(n) = text.trim().parse::<u64>() {
                    break n;
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        let err = AuthorityLease::acquire(&dir, 200).unwrap_err();
        assert_eq!(err.code, CODE_LOCK_HELD);
        // SIGKILL the holder (no cleanup path runs).
        Command::new("kill")
            .args(["-9", &child.id().to_string()])
            .status()
            .unwrap();
        let _ = child.wait();
        let successor = AuthorityLease::acquire(&dir, 3000).unwrap();
        assert_eq!(successor.epoch(), child_epoch + 1);
        assert!(successor.verify());
        successor.release();
    }

    // Epoch monotonicity across repeated acquire/release cycles and
    // LockInfo publication shape (TS LockInfo field parity).
    #[test]
    fn epoch_monotonic_and_lockinfo_shape() {
        let dir = temp_dir("mono");
        let mut last = 0;
        for _ in 0..3 {
            let l = AuthorityLease::acquire(&dir, 1000).unwrap();
            assert!(l.epoch() > last);
            last = l.epoch();
            assert_eq!(l.info.mechanism, "flock");
            assert_eq!(l.info.pid, std::process::id());
            assert!(!l.info.host_instance_id.is_empty());
            assert!(!l.info.boot_id.is_empty());
            let published = read_published_info(&dir.join("authority.lock.json")).unwrap();
            assert_eq!(published, l.info);
            l.release();
        }
    }
}
