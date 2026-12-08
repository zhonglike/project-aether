//! Preview IPC (G15-A A2, PREVIEW_IPC.md): Host-side server logic in Rust
//! (reference implementation + native Player peer), Linux UDS transport.
//!
//! Security shape (bridge #47 Q-03, HF-11/20):
//! - This crate NEVER writes authority state. `preview.submitCommand` is
//!   dispatched only through the injected [`PreviewHandler`]; the upper
//!   layer (Core Host / native authority owner) re-checks permissions
//!   and submits via M0. There is no SQLite/WAL/scene-file code path in
//!   this crate and no dependency on `aether-authority` write internals
//!   (asserted by the NAT-L1-28 architecture test).
//! - Transport: UDS with 0600 permissions + SO_PEERCRED peer uid check.
//!   Frame: 4-byte big-endian length + UTF-8 JSON, 1 MiB cap.
//! - Handshake: hello/challenge/auth with HMAC-SHA256 over
//!   clientNonce||serverNonce||sessionId, constant-time proof compare.
//!   SHA-256 is hand-written in this crate (aether-core-types does not
//!   yet export a byte-level SHA-256; swap to it when it lands — the
//!   HMAC construction here is byte-exact either way, locked by the
//!   RFC 4231 test vector below).
//! - Session binding: project/scene/actor/scope/expiry; requestId
//!   idempotency; monotonic sequence (rollback -> IPC_REPLAY, gap > 64
//!   -> IPC_SEQUENCE_GAP + re-handshake); scope enforcement with audit;
//!   immediate revocation; auth-failure and request rate limiting.
//! - Assets are requested by assetId only; the server returns an opaque
//!   handle id, never a filesystem path. Package entries are validated
//!   by [`validate_package_entries`] before any load.
//! - Sessions live only in memory: Host restart voids every session and
//!   a restarted Player must be re-issued a session (NAT-L1-30).

use std::collections::HashMap;
use std::io::{Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub fn crate_name() -> &'static str {
    "aether-ipc"
}

pub fn dependency_names() -> Vec<&'static str> {
    vec![aether_core_types::crate_name()]
}

// ---------------------------------------------------------------- codes
pub const IPC_AUTH_FAILED: &str = "IPC_AUTH_FAILED";
pub const IPC_EPOCH_MISMATCH: &str = "IPC_EPOCH_MISMATCH";
pub const IPC_ACTOR_MISMATCH: &str = "IPC_ACTOR_MISMATCH";
pub const IPC_PROTOCOL_VERSION: &str = "IPC_PROTOCOL_VERSION";
pub const IPC_UNKNOWN_OP: &str = "IPC_UNKNOWN_OP";
pub const IPC_VALIDATION: &str = "IPC_VALIDATION";
pub const IPC_MALFORMED_FRAME: &str = "IPC_MALFORMED_FRAME";
pub const IPC_FRAME_TOO_LARGE: &str = "IPC_FRAME_TOO_LARGE";
pub const IPC_REPLAY: &str = "IPC_REPLAY";
pub const IPC_SEQUENCE_GAP: &str = "IPC_SEQUENCE_GAP";
pub const IPC_SCOPE_DENIED: &str = "IPC_SCOPE_DENIED";
pub const IPC_SESSION_REVOKED: &str = "IPC_SESSION_REVOKED";
pub const IPC_SESSION_IN_USE: &str = "IPC_SESSION_IN_USE";
pub const IPC_SESSION_EXPIRED: &str = "IPC_SESSION_EXPIRED";
pub const IPC_RATE_LIMITED: &str = "IPC_RATE_LIMITED";
pub const IPC_PEER_DENIED: &str = "IPC_PEER_DENIED";
pub const ASSET_PATH_FORBIDDEN: &str = "ASSET_PATH_FORBIDDEN";
pub const ASSET_NOT_PUBLISHED: &str = "ASSET_NOT_PUBLISHED";
pub const ASSET_HASH_MISMATCH: &str = "ASSET_HASH_MISMATCH";
pub const PACKAGE_ENTRY_REJECTED: &str = "PACKAGE_ENTRY_REJECTED";
pub const PACKAGE_TOO_LARGE: &str = "PACKAGE_TOO_LARGE";

pub const SUPPORTED_PROTOCOL_VERSION: u64 = 1;
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;
pub const SEQUENCE_GAP_WINDOW: u64 = 64;
pub const AUTH_FAILURE_LIMIT: usize = 5;
pub const AUTH_FAILURE_WINDOW: Duration = Duration::from_secs(60);

// ------------------------------------------------------------- SHA-256
const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bitlen = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bitlen.to_be_bytes());
    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for i in 0..8 {
        out[i * 4..i * 4 + 4].copy_from_slice(&h[i].to_be_bytes());
    }
    out
}

pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&sha256_bytes(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend(k.iter().map(|b| b ^ 0x36));
    inner.extend_from_slice(msg);
    let ih = sha256_bytes(&inner);
    let mut outer = Vec::with_capacity(96);
    outer.extend(k.iter().map(|b| b ^ 0x5c));
    outer.extend_from_slice(&ih);
    sha256_bytes(&outer)
}

/// Constant-time equality (lengths are public: fixed-size proofs).
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

pub fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    let b = s.as_bytes();
    for i in (0..b.len()).step_by(2) {
        let hi = (b[i] as char).to_digit(16)?;
        let lo = (b[i + 1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    Some(out)
}

fn random_bytes(n: usize) -> Vec<u8> {
    let mut v = vec![0u8; n];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        let _ = f.read_exact(&mut v);
    }
    v
}

// ----------------------------------------------------------------- JSON
/// Minimal JSON value (no serde in the vendored set). Parser is
/// depth- and size-bounded; serializer escapes per RFC 8259.
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(pairs) => pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_u64(&self) -> Option<u64> {
        match self {
            Json::Num(n) if *n >= 0.0 && n.fract() == 0.0 && *n <= u64::MAX as f64 => {
                Some(*n as u64)
            }
            _ => None,
        }
    }
    pub fn obj(pairs: Vec<(&str, Json)>) -> Json {
        Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
    pub fn to_string_compact(&self) -> String {
        let mut s = String::new();
        self.write(&mut s);
        s
    }
    fn write(&self, out: &mut String) {
        match self {
            Json::Null => out.push_str("null"),
            Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Json::Num(n) => {
                if n.fract() == 0.0 && n.is_finite() && n.abs() < 9.007_199_254_740_992e15 {
                    out.push_str(&format!("{}", *n as i64));
                } else {
                    out.push_str(&format!("{n}"));
                }
            }
            Json::Str(s) => write_json_string(s, out),
            Json::Arr(items) => {
                out.push('[');
                for (i, it) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    it.write(out);
                }
                out.push(']');
            }
            Json::Obj(pairs) => {
                out.push('{');
                for (i, (k, v)) in pairs.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_json_string(k, out);
                    out.push(':');
                    v.write(out);
                }
                out.push('}');
            }
        }
    }
}

fn write_json_string(s: &str, out: &mut String) {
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
}

struct Parser<'a> {
    b: &'a [u8],
    pos: usize,
    depth: usize,
}

pub fn parse_json(text: &str) -> Option<Json> {
    let mut p = Parser {
        b: text.as_bytes(),
        pos: 0,
        depth: 0,
    };
    p.ws();
    let v = p.value()?;
    p.ws();
    if p.pos == p.b.len() {
        Some(v)
    } else {
        None
    }
}

impl<'a> Parser<'a> {
    fn ws(&mut self) {
        while self.pos < self.b.len() && matches!(self.b[self.pos], b' ' | b'\t' | b'\n' | b'\r') {
            self.pos += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.b.get(self.pos).copied()
    }
    fn value(&mut self) -> Option<Json> {
        if self.depth > 64 {
            return None;
        }
        match self.peek()? {
            b'{' => {
                self.depth += 1;
                self.pos += 1;
                let mut pairs = Vec::new();
                self.ws();
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                    self.depth -= 1;
                    return Some(Json::Obj(pairs));
                }
                loop {
                    self.ws();
                    let key = match self.value()? {
                        Json::Str(s) => s,
                        _ => return None,
                    };
                    self.ws();
                    if self.peek() != Some(b':') {
                        return None;
                    }
                    self.pos += 1;
                    self.ws();
                    let v = self.value()?;
                    pairs.push((key, v));
                    self.ws();
                    match self.peek()? {
                        b',' => {
                            self.pos += 1;
                        }
                        b'}' => {
                            self.pos += 1;
                            break;
                        }
                        _ => return None,
                    }
                }
                self.depth -= 1;
                Some(Json::Obj(pairs))
            }
            b'[' => {
                self.depth += 1;
                self.pos += 1;
                let mut items = Vec::new();
                self.ws();
                if self.peek() == Some(b']') {
                    self.pos += 1;
                    self.depth -= 1;
                    return Some(Json::Arr(items));
                }
                loop {
                    self.ws();
                    items.push(self.value()?);
                    if items.len() > 4096 {
                        return None;
                    }
                    self.ws();
                    match self.peek()? {
                        b',' => {
                            self.pos += 1;
                        }
                        b']' => {
                            self.pos += 1;
                            break;
                        }
                        _ => return None,
                    }
                }
                self.depth -= 1;
                Some(Json::Arr(items))
            }
            b'"' => {
                self.pos += 1;
                let mut s = String::new();
                loop {
                    let c = self.peek()?;
                    self.pos += 1;
                    match c {
                        b'"' => break,
                        b'\\' => {
                            let e = self.peek()?;
                            self.pos += 1;
                            match e {
                                b'"' => s.push('"'),
                                b'\\' => s.push('\\'),
                                b'/' => s.push('/'),
                                b'n' => s.push('\n'),
                                b'r' => s.push('\r'),
                                b't' => s.push('\t'),
                                b'b' => s.push('\u{0008}'),
                                b'f' => s.push('\u{000c}'),
                                b'u' => {
                                    if self.pos + 4 > self.b.len() {
                                        return None;
                                    }
                                    let hex = std::str::from_utf8(&self.b[self.pos..self.pos + 4])
                                        .ok()?;
                                    let cp = u32::from_str_radix(hex, 16).ok()?;
                                    self.pos += 4;
                                    s.push(char::from_u32(cp)?);
                                }
                                _ => return None,
                            }
                        }
                        _ => {
                            // Reassemble UTF-8: back up and decode one char.
                            self.pos -= 1;
                            let rest = std::str::from_utf8(&self.b[self.pos..]).ok()?;
                            let ch = rest.chars().next()?;
                            s.push(ch);
                            self.pos += ch.len_utf8();
                        }
                    }
                }
                Some(Json::Str(s))
            }
            b't' => {
                if self.b[self.pos..].starts_with(b"true") {
                    self.pos += 4;
                    Some(Json::Bool(true))
                } else {
                    None
                }
            }
            b'f' => {
                if self.b[self.pos..].starts_with(b"false") {
                    self.pos += 5;
                    Some(Json::Bool(false))
                } else {
                    None
                }
            }
            b'n' => {
                if self.b[self.pos..].starts_with(b"null") {
                    self.pos += 4;
                    Some(Json::Null)
                } else {
                    None
                }
            }
            _ => {
                let start = self.pos;
                while self.pos < self.b.len()
                    && matches!(
                        self.b[self.pos],
                        b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9'
                    )
                {
                    self.pos += 1;
                }
                if start == self.pos {
                    return None;
                }
                std::str::from_utf8(&self.b[start..self.pos])
                    .ok()?
                    .parse::<f64>()
                    .ok()
                    .map(Json::Num)
            }
        }
    }
}

// ---------------------------------------------------------------- frames
pub fn write_frame(w: &mut impl Write, payload: &[u8]) -> std::io::Result<()> {
    let len = (payload.len() as u32).to_be_bytes();
    w.write_all(&len)?;
    w.write_all(payload)?;
    w.flush()
}

pub enum FrameRead {
    Frame(Vec<u8>),
    Closed,
    TooLarge,
    Malformed,
}

/// Read one frame. Zero length is a malformed frame; length above the
/// 1 MiB cap is rejected WITHOUT allocating/reading the body.
pub fn read_frame(r: &mut impl Read) -> FrameRead {
    let mut hdr = [0u8; 4];
    match r.read_exact(&mut hdr) {
        Ok(()) => {}
        Err(_) => return FrameRead::Closed,
    }
    let len = u32::from_be_bytes(hdr) as usize;
    if len == 0 {
        return FrameRead::Malformed;
    }
    if len > MAX_FRAME_BYTES {
        return FrameRead::TooLarge;
    }
    let mut buf = vec![0u8; len];
    match r.read_exact(&mut buf) {
        Ok(()) => FrameRead::Frame(buf),
        Err(_) => FrameRead::Closed,
    }
}

// ------------------------------------------------------------ peer cred
/// SO_PEERCRED via libc (std `peer_cred` is still unstable in 1.100).
pub fn peer_cred(stream: &UnixStream) -> Option<(i32, u32)> {
    use std::os::unix::io::AsRawFd;
    let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            &mut cred as *mut _ as *mut libc::c_void,
            &mut len,
        )
    };
    if rc != 0 {
        return None;
    }
    Some((cred.pid, cred.uid))
}

pub fn own_uid() -> u32 {
    unsafe { libc::getuid() }
}

/// Bind a preview UDS with 0600 permissions (owner-only).
pub fn bind_preview_socket(path: &Path) -> std::io::Result<UnixListener> {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::remove_file(path);
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

// --------------------------------------------------------------- session
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    Read,
    Edit,
    Control,
}

impl Scope {
    pub fn parse(s: &str) -> Option<Scope> {
        match s {
            "preview.read" => Some(Scope::Read),
            "preview.edit" => Some(Scope::Edit),
            "preview.control" => Some(Scope::Control),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SessionConfig {
    pub session_id: String,
    pub project_id: String,
    pub scene_id: String,
    pub actor: String,
    /// Authority fencing epoch this session was issued under. A peer that
    /// presents a different epoch (or host instance) is rejected at hello
    /// with IPC_EPOCH_MISMATCH, matching Core Host CP-T77 semantics.
    pub fencing_epoch: u64,
    pub host_instance_id: String,
    pub scopes: Vec<Scope>,
    /// 256-bit session token (never logged, never audited).
    pub token: Vec<u8>,
    pub issued_at_ms: u64,
    pub expires_at_ms: u64,
    pub protocol_version: u64,
}

#[derive(Debug, Clone)]
pub struct AssetRecord {
    pub handle_id: String,
    pub content_hash: String,
    pub published: bool,
}

/// Handler injected by the upper layer. `submit` MUST route through M0
/// (actor re-check + authority submit); this crate only forwards.
pub trait PreviewHandler: Send + Sync {
    fn on_sync(&self, last_revision: u64) -> Json;
    /// Returns (committed, rejection code if any, response payload).
    fn on_submit(&self, actor: &str, envelope: &Json) -> (bool, Option<String>, Json);
    fn on_control(&self, action: &str) -> Json;
}

#[derive(Debug, Clone)]
pub struct AuditRecord {
    pub ts_ms: u64,
    pub session_id: String,
    pub actor: String,
    pub request_id: String,
    pub sequence: u64,
    pub op: String,
    pub result: String, // "ok" | "rejected"
    pub code: Option<String>,
    pub correlation_id: String,
}

impl AuditRecord {
    pub fn to_json(&self) -> Json {
        let mut pairs = vec![
            ("ts", Json::Num(self.ts_ms as f64)),
            ("sessionId", Json::Str(self.session_id.clone())),
            ("actor", Json::Str(self.actor.clone())),
            ("requestId", Json::Str(self.request_id.clone())),
            ("sequence", Json::Num(self.sequence as f64)),
            ("op", Json::Str(self.op.clone())),
            ("result", Json::Str(self.result.clone())),
            ("correlationId", Json::Str(self.correlation_id.clone())),
        ];
        if let Some(c) = &self.code {
            pairs.push(("code", Json::Str(c.clone())));
        }
        Json::obj(pairs)
    }
}

#[derive(Default)]
pub struct AuditLog {
    records: Vec<AuditRecord>,
}

impl AuditLog {
    pub fn push(&mut self, r: AuditRecord) {
        self.records.push(r);
    }
    pub fn records(&self) -> &[AuditRecord] {
        &self.records
    }
    pub fn export_json(&self) -> String {
        Json::Arr(self.records.iter().map(|r| r.to_json()).collect()).to_string_compact()
    }
}

struct ServerState {
    connection_active: bool,
    revoked: bool,
    seen_requests: HashMap<String, String>,
    last_sequence: u64,
    auth_failures: Vec<Instant>,
    bucket_tokens: f64,
    bucket_last: Instant,
}

pub struct PreviewServer {
    pub config: SessionConfig,
    handler: Arc<dyn PreviewHandler>,
    assets: HashMap<String, AssetRecord>,
    pub audit: Arc<Mutex<AuditLog>>,
    state: Mutex<ServerState>,
    rate_capacity: f64,
    rate_refill_per_sec: f64,
    now_ms: Arc<dyn Fn() -> u64 + Send + Sync>,
}

fn system_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl PreviewServer {
    pub fn new(
        config: SessionConfig,
        handler: Arc<dyn PreviewHandler>,
        assets: HashMap<String, AssetRecord>,
    ) -> Self {
        Self::with_clock(
            config,
            handler,
            assets,
            Arc::new(system_now_ms),
            120.0,
            60.0,
        )
    }

    pub fn with_clock(
        config: SessionConfig,
        handler: Arc<dyn PreviewHandler>,
        assets: HashMap<String, AssetRecord>,
        now_ms: Arc<dyn Fn() -> u64 + Send + Sync>,
        rate_capacity: f64,
        rate_refill_per_sec: f64,
    ) -> Self {
        PreviewServer {
            config,
            handler,
            assets,
            audit: Arc::new(Mutex::new(AuditLog::default())),
            state: Mutex::new(ServerState {
                connection_active: false,
                revoked: false,
                seen_requests: HashMap::new(),
                last_sequence: 0,
                auth_failures: Vec::new(),
                bucket_tokens: rate_capacity,
                bucket_last: Instant::now(),
            }),
            rate_capacity,
            rate_refill_per_sec,
            now_ms,
        }
    }

    /// Immediate revocation: in-flight and future requests are rejected
    /// with IPC_SESSION_REVOKED; already-committed M0 commands are not
    /// rolled back (M0 semantics, handled by the upper layer).
    pub fn revoke(&self) {
        self.state.lock().unwrap().revoked = true;
    }

    pub fn is_revoked(&self) -> bool {
        self.state.lock().unwrap().revoked
    }

    fn audit(&self, request_id: &str, sequence: u64, op: &str, ok: bool, code: Option<&str>) {
        self.audit.lock().unwrap().push(AuditRecord {
            ts_ms: (self.now_ms)(),
            session_id: self.config.session_id.clone(),
            actor: self.config.actor.clone(),
            request_id: request_id.to_string(),
            sequence,
            op: op.to_string(),
            result: if ok {
                "ok".to_string()
            } else {
                "rejected".to_string()
            },
            code: code.map(|c| c.to_string()),
            correlation_id: request_id.to_string(),
        });
    }

    fn rate_allow(&self, st: &mut ServerState) -> bool {
        let now = Instant::now();
        let elapsed = now.duration_since(st.bucket_last).as_secs_f64();
        st.bucket_tokens =
            (st.bucket_tokens + elapsed * self.rate_refill_per_sec).min(self.rate_capacity);
        st.bucket_last = now;
        if st.bucket_tokens >= 1.0 {
            st.bucket_tokens -= 1.0;
            true
        } else {
            false
        }
    }

    /// Accept loop; spawns a thread per connection. Stops when `stop`
    /// is set (listener must be nonblocking or a dummy connect wakes it).
    pub fn serve(self: &Arc<Self>, listener: UnixListener, stop: Arc<AtomicBool>) {
        let _ = listener.set_nonblocking(true);
        while !stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let srv = Arc::clone(self);
                    std::thread::spawn(move || srv.serve_connection(stream));
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        }
    }

    fn reject_json(request_id: &str, sequence: u64, code: &str) -> String {
        Json::obj(vec![
            ("requestId", Json::Str(request_id.to_string())),
            ("sequence", Json::Num(sequence as f64)),
            ("status", Json::Str("rejected".to_string())),
            ("code", Json::Str(code.to_string())),
        ])
        .to_string_compact()
    }

    fn ok_json(request_id: &str, sequence: u64, payload: Json) -> String {
        Json::obj(vec![
            ("requestId", Json::Str(request_id.to_string())),
            ("sequence", Json::Num(sequence as f64)),
            ("status", Json::Str("ok".to_string())),
            ("payload", payload),
        ])
        .to_string_compact()
    }

    fn serve_connection(&self, mut stream: UnixStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
        // Peer identity: same uid only (SO_PEERCRED re-check).
        match peer_cred(&stream) {
            Some((_pid, uid)) if uid == own_uid() => {}
            _ => {
                let _ = write_frame(
                    &mut stream,
                    Self::reject_json("", 0, IPC_PEER_DENIED).as_bytes(),
                );
                return;
            }
        }
        // ---- handshake: hello
        let hello = match read_frame(&mut stream) {
            FrameRead::Frame(b) => b,
            FrameRead::TooLarge => {
                let _ = write_frame(
                    &mut stream,
                    Self::reject_json("", 0, IPC_FRAME_TOO_LARGE).as_bytes(),
                );
                return;
            }
            _ => return,
        };
        let hello = match std::str::from_utf8(&hello).ok().and_then(parse_json) {
            Some(j) => j,
            None => {
                let _ = write_frame(
                    &mut stream,
                    Self::reject_json("", 0, IPC_MALFORMED_FRAME).as_bytes(),
                );
                return;
            }
        };
        if hello.get("op").and_then(|v| v.as_str()) != Some("preview.hello") {
            let _ = write_frame(
                &mut stream,
                Self::reject_json("", 0, IPC_UNKNOWN_OP).as_bytes(),
            );
            return;
        }
        let proto = hello
            .get("protocolVersion")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if proto != SUPPORTED_PROTOCOL_VERSION || proto != self.config.protocol_version {
            self.audit("", 0, "preview.hello", false, Some(IPC_PROTOCOL_VERSION));
            let _ = write_frame(
                &mut stream,
                Self::reject_json("", 0, IPC_PROTOCOL_VERSION).as_bytes(),
            );
            return;
        }
        {
            let mut st = self.state.lock().unwrap();
            if st.revoked {
                self.audit("", 0, "preview.hello", false, Some(IPC_SESSION_REVOKED));
                let _ = write_frame(
                    &mut stream,
                    Self::reject_json("", 0, IPC_SESSION_REVOKED).as_bytes(),
                );
                return;
            }
            if hello.get("sessionId").and_then(|v| v.as_str())
                != Some(self.config.session_id.as_str())
            {
                self.audit("", 0, "preview.hello", false, Some(IPC_AUTH_FAILED));
                let _ = write_frame(
                    &mut stream,
                    Self::reject_json("", 0, IPC_AUTH_FAILED).as_bytes(),
                );
                return;
            }
            if let Some(epoch) = hello.get("fencingEpoch") {
                if epoch.as_u64() != Some(self.config.fencing_epoch) {
                    self.audit("", 0, "preview.hello", false, Some(IPC_EPOCH_MISMATCH));
                    let _ = write_frame(
                        &mut stream,
                        Self::reject_json("", 0, IPC_EPOCH_MISMATCH).as_bytes(),
                    );
                    return;
                }
            }
            if let Some(host) = hello.get("hostInstanceId").and_then(|v| v.as_str()) {
                if host != self.config.host_instance_id {
                    self.audit("", 0, "preview.hello", false, Some(IPC_EPOCH_MISMATCH));
                    let _ = write_frame(
                        &mut stream,
                        Self::reject_json("", 0, IPC_EPOCH_MISMATCH).as_bytes(),
                    );
                    return;
                }
            }
            if let Some(scene) = hello.get("sceneId").and_then(|v| v.as_str()) {
                if scene != self.config.scene_id {
                    self.audit("", 0, "preview.hello", false, Some(IPC_AUTH_FAILED));
                    let _ = write_frame(
                        &mut stream,
                        Self::reject_json("", 0, IPC_AUTH_FAILED).as_bytes(),
                    );
                    return;
                }
            }
            if let Some(project) = hello.get("projectId").and_then(|v| v.as_str()) {
                if project != self.config.project_id {
                    self.audit("", 0, "preview.hello", false, Some(IPC_AUTH_FAILED));
                    let _ = write_frame(
                        &mut stream,
                        Self::reject_json("", 0, IPC_AUTH_FAILED).as_bytes(),
                    );
                    return;
                }
            }
            if st.connection_active {
                self.audit("", 0, "preview.hello", false, Some(IPC_SESSION_IN_USE));
                let _ = write_frame(
                    &mut stream,
                    Self::reject_json("", 0, IPC_SESSION_IN_USE).as_bytes(),
                );
                return;
            }
            st.connection_active = true;
        }
        let client_nonce = hello
            .get("clientNonce")
            .and_then(|v| v.as_str())
            .and_then(hex_decode)
            .unwrap_or_default();
        let server_nonce = random_bytes(16);
        let challenge = Json::obj(vec![
            ("op", Json::Str("preview.challenge".to_string())),
            ("serverNonce", Json::Str(hex_encode(&server_nonce))),
            ("serverTimeMs", Json::Num((self.now_ms)() as f64)),
        ]);
        if write_frame(&mut stream, challenge.to_string_compact().as_bytes()).is_err() {
            self.state.lock().unwrap().connection_active = false;
            return;
        }
        // ---- handshake: auth
        let auth = match read_frame(&mut stream) {
            FrameRead::Frame(b) => b,
            _ => {
                self.state.lock().unwrap().connection_active = false;
                return;
            }
        };
        let auth = std::str::from_utf8(&auth).ok().and_then(parse_json);
        let auth_ok = (|| -> Option<Result<(), &'static str>> {
            let auth = auth.as_ref()?;
            if auth.get("op").and_then(|v| v.as_str()) != Some("preview.auth") {
                return Some(Err(IPC_UNKNOWN_OP));
            }
            if let Some(actor) = auth.get("actor").and_then(|v| v.as_str()) {
                if actor != self.config.actor {
                    return Some(Err(IPC_ACTOR_MISMATCH));
                }
            }
            if (self.now_ms)() > self.config.expires_at_ms {
                return Some(Err(IPC_SESSION_EXPIRED));
            }
            let proof = auth
                .get("proof")
                .and_then(|v| v.as_str())
                .and_then(hex_decode)?;
            let mut msg = Vec::new();
            msg.extend_from_slice(&client_nonce);
            msg.extend_from_slice(&server_nonce);
            msg.extend_from_slice(self.config.session_id.as_bytes());
            let expected = hmac_sha256(&self.config.token, &msg);
            if ct_eq(&proof, &expected) {
                Some(Ok(()))
            } else {
                Some(Err(IPC_AUTH_FAILED))
            }
        })();
        match auth_ok {
            Some(Ok(())) => {
                let established = Json::obj(vec![
                    ("op", Json::Str("preview.sessionEstablished".to_string())),
                    ("status", Json::Str("ok".to_string())),
                    (
                        "nextSequence",
                        Json::Num((self.state.lock().unwrap().last_sequence + 1) as f64),
                    ),
                    ("fencingEpoch", Json::Num(self.config.fencing_epoch as f64)),
                    (
                        "hostInstanceId",
                        Json::Str(self.config.host_instance_id.clone()),
                    ),
                    ("sceneId", Json::Str(self.config.scene_id.clone())),
                ]);
                if write_frame(&mut stream, established.to_string_compact().as_bytes()).is_err() {
                    self.state.lock().unwrap().connection_active = false;
                    return;
                }
            }
            other => {
                let code = match other {
                    Some(Err(c)) => c,
                    _ => IPC_AUTH_FAILED,
                };
                // Token-failure accounting: 5 within a minute revokes.
                if code == IPC_AUTH_FAILED {
                    let mut st = self.state.lock().unwrap();
                    let now = Instant::now();
                    st.auth_failures
                        .retain(|t| now.duration_since(*t) < AUTH_FAILURE_WINDOW);
                    st.auth_failures.push(now);
                    if st.auth_failures.len() >= AUTH_FAILURE_LIMIT {
                        st.revoked = true;
                    }
                }
                self.audit("", 0, "preview.auth", false, Some(code));
                let _ = write_frame(&mut stream, Self::reject_json("", 0, code).as_bytes());
                self.state.lock().unwrap().connection_active = false;
                return;
            }
        }
        // ---- established request loop
        loop {
            let frame = match read_frame(&mut stream) {
                FrameRead::Frame(b) => b,
                FrameRead::TooLarge => {
                    self.audit("", 0, "", false, Some(IPC_FRAME_TOO_LARGE));
                    let _ = write_frame(
                        &mut stream,
                        Self::reject_json("", 0, IPC_FRAME_TOO_LARGE).as_bytes(),
                    );
                    break;
                }
                FrameRead::Malformed => {
                    let _ = write_frame(
                        &mut stream,
                        Self::reject_json("", 0, IPC_MALFORMED_FRAME).as_bytes(),
                    );
                    break;
                }
                FrameRead::Closed => break,
            };
            let req = match std::str::from_utf8(&frame).ok().and_then(parse_json) {
                Some(j) => j,
                None => {
                    let _ = write_frame(
                        &mut stream,
                        Self::reject_json("", 0, IPC_MALFORMED_FRAME).as_bytes(),
                    );
                    continue;
                }
            };
            let (resp, close_after) = self.handle_request(&req);
            if write_frame(&mut stream, resp.as_bytes()).is_err() {
                break;
            }
            if close_after {
                break;
            }
        }
        self.state.lock().unwrap().connection_active = false;
    }

    fn handle_request(&self, req: &Json) -> (String, bool) {
        let op = req
            .get("op")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let request_id = req
            .get("requestId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let sequence = req.get("sequence").and_then(|v| v.as_u64()).unwrap_or(0);
        let reject = |code: &str| (Self::reject_json(&request_id, sequence, code), false);

        // Envelope hygiene.
        if request_id.is_empty() || request_id.len() > 128 || sequence == 0 {
            self.audit(&request_id, sequence, &op, false, Some(IPC_VALIDATION));
            return reject(IPC_VALIDATION);
        }
        if req.get("sessionId").and_then(|v| v.as_str()) != Some(self.config.session_id.as_str()) {
            self.audit(&request_id, sequence, &op, false, Some(IPC_AUTH_FAILED));
            return reject(IPC_AUTH_FAILED);
        }
        if let Some(actor) = req.get("actor").and_then(|v| v.as_str()) {
            if actor != self.config.actor {
                self.audit(&request_id, sequence, &op, false, Some(IPC_ACTOR_MISMATCH));
                return reject(IPC_ACTOR_MISMATCH);
            }
        }
        let payload = req.get("payload").cloned().unwrap_or(Json::Null);
        if !matches!(payload, Json::Obj(_)) && op != "preview.heartbeat" && op != "preview.close" {
            self.audit(&request_id, sequence, &op, false, Some(IPC_VALIDATION));
            return reject(IPC_VALIDATION);
        }

        let mut st = self.state.lock().unwrap();
        if st.revoked {
            drop(st);
            self.audit(&request_id, sequence, &op, false, Some(IPC_SESSION_REVOKED));
            return reject(IPC_SESSION_REVOKED);
        }
        if (self.now_ms)() > self.config.expires_at_ms {
            drop(st);
            self.audit(&request_id, sequence, &op, false, Some(IPC_SESSION_EXPIRED));
            return reject(IPC_SESSION_EXPIRED);
        }
        // Idempotency: a repeated requestId returns the original response
        // verbatim and never re-executes.
        if let Some(prev) = st.seen_requests.get(&request_id) {
            let resp = prev.clone();
            drop(st);
            self.audit(&request_id, sequence, &op, true, None);
            return (resp, false);
        }
        // Sequence monotonicity.
        if sequence <= st.last_sequence {
            drop(st);
            self.audit(&request_id, sequence, &op, false, Some(IPC_REPLAY));
            return reject(IPC_REPLAY);
        }
        if sequence > st.last_sequence + 1 + SEQUENCE_GAP_WINDOW {
            drop(st);
            self.audit(&request_id, sequence, &op, false, Some(IPC_SEQUENCE_GAP));
            return (
                Self::reject_json(&request_id, sequence, IPC_SEQUENCE_GAP),
                true,
            );
        }
        if !self.rate_allow(&mut st) {
            drop(st);
            self.audit(&request_id, sequence, &op, false, Some(IPC_RATE_LIMITED));
            return reject(IPC_RATE_LIMITED);
        }
        st.last_sequence = sequence;
        drop(st);

        let has = |s: Scope| self.config.scopes.contains(&s);
        let rej = |c: &str| {
            (
                Self::reject_json(&request_id, sequence, c),
                false,
                false,
                Some(c.to_string()),
            )
        };
        let (resp, close_after, ok, code): (String, bool, bool, Option<String>) = match op.as_str()
        {
            "preview.syncRequest" => {
                if !has(Scope::Read) {
                    rej(IPC_SCOPE_DENIED)
                } else {
                    let last_rev = payload
                        .get("lastRevision")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let delta = self.handler.on_sync(last_rev);
                    (
                        Self::ok_json(&request_id, sequence, delta),
                        false,
                        true,
                        None,
                    )
                }
            }
            "preview.submitCommand" => {
                if !has(Scope::Edit) {
                    rej(IPC_SCOPE_DENIED)
                } else {
                    match payload.get("envelope") {
                        Some(env @ Json::Obj(_))
                            if env
                                .get("actor")
                                .and_then(|v| v.as_str())
                                .is_some_and(|a| a != self.config.actor) =>
                        {
                            rej(IPC_ACTOR_MISMATCH)
                        }
                        Some(env @ Json::Obj(_))
                            if env.get("type").and_then(|v| v.as_str()).is_some()
                                && env.get("commandId").and_then(|v| v.as_str()).is_some() =>
                        {
                            // Forwarded ONLY via the injected handler (M0
                            // path owned by the upper layer).
                            let (committed, code, out) =
                                self.handler.on_submit(&self.config.actor, env);
                            if committed {
                                (Self::ok_json(&request_id, sequence, out), false, true, None)
                            } else {
                                rej(code.as_deref().unwrap_or("VALIDATION_ERROR"))
                            }
                        }
                        _ => rej(IPC_VALIDATION),
                    }
                }
            }
            "preview.control" => {
                if !has(Scope::Control) {
                    rej(IPC_SCOPE_DENIED)
                } else {
                    match payload.get("action").and_then(|v| v.as_str()) {
                        Some(a @ ("step" | "pause" | "resume" | "reset")) => {
                            let out = self.handler.on_control(a);
                            (Self::ok_json(&request_id, sequence, out), false, true, None)
                        }
                        _ => rej(IPC_VALIDATION),
                    }
                }
            }
            "preview.assetRequest" => {
                if !has(Scope::Read) {
                    rej(IPC_SCOPE_DENIED)
                } else if payload.get("path").is_some() {
                    rej(ASSET_PATH_FORBIDDEN)
                } else {
                    match payload.get("assetId").and_then(|v| v.as_str()) {
                        Some(id) if !id.is_empty() && id.len() <= 256 => {
                            if id.contains('/')
                                || id.contains('\\')
                                || id.contains("..")
                                || id.contains(':')
                            {
                                rej(ASSET_PATH_FORBIDDEN)
                            } else {
                                match self.assets.get(id) {
                                    Some(rec) if rec.published => {
                                        if let Some(want) =
                                            payload.get("contentHash").and_then(|v| v.as_str())
                                        {
                                            if want != rec.content_hash {
                                                rej(ASSET_HASH_MISMATCH)
                                            } else {
                                                (
                                                    Self::ok_json(
                                                        &request_id,
                                                        sequence,
                                                        Json::obj(vec![
                                                            (
                                                                "handleId",
                                                                Json::Str(rec.handle_id.clone()),
                                                            ),
                                                            ("assetId", Json::Str(id.to_string())),
                                                        ]),
                                                    ),
                                                    false,
                                                    true,
                                                    None,
                                                )
                                            }
                                        } else {
                                            (
                                                Self::ok_json(
                                                    &request_id,
                                                    sequence,
                                                    Json::obj(vec![
                                                        (
                                                            "handleId",
                                                            Json::Str(rec.handle_id.clone()),
                                                        ),
                                                        ("assetId", Json::Str(id.to_string())),
                                                    ]),
                                                ),
                                                false,
                                                true,
                                                None,
                                            )
                                        }
                                    }
                                    _ => rej(ASSET_NOT_PUBLISHED),
                                }
                            }
                        }
                        _ => rej(IPC_VALIDATION),
                    }
                }
            }
            "preview.heartbeat" => (
                Self::ok_json(
                    &request_id,
                    sequence,
                    Json::obj(vec![("serverTimeMs", Json::Num((self.now_ms)() as f64))]),
                ),
                false,
                true,
                None,
            ),
            "preview.close" => {
                self.revoke();
                (
                    Self::ok_json(
                        &request_id,
                        sequence,
                        Json::obj(vec![("closed", Json::Bool(true))]),
                    ),
                    true,
                    true,
                    None,
                )
            }
            _ => rej(IPC_UNKNOWN_OP),
        };
        self.audit(&request_id, sequence, &op, ok, code.as_deref());
        self.state
            .lock()
            .unwrap()
            .seen_requests
            .insert(request_id.clone(), resp.clone());
        (resp, close_after)
    }
}

// ---------------------------------------------------- package validation
#[derive(Debug, Clone)]
pub struct PackageEntry {
    pub path: String,
    pub is_symlink: bool,
    pub size: u64,
}

pub const MAX_PACKAGE_ENTRY_BYTES: u64 = 256 * 1024 * 1024;
pub const MAX_PACKAGE_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;

/// Validate export-package entries before any load: rejects `..`
/// traversal, absolute paths (POSIX or Windows-drive), backslash
/// traversal, symlink entries, and oversize entries/totals. Pure
/// function — writes nothing to disk.
pub fn validate_package_entries(entries: &[PackageEntry]) -> Result<(), &'static str> {
    let mut total: u64 = 0;
    for e in entries {
        if e.is_symlink {
            return Err(PACKAGE_ENTRY_REJECTED);
        }
        let p = &e.path;
        if p.is_empty() || p.starts_with('/') || p.starts_with('\\') {
            return Err(PACKAGE_ENTRY_REJECTED);
        }
        let bytes = p.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
            return Err(PACKAGE_ENTRY_REJECTED);
        }
        for comp in p.split(['/', '\\']) {
            if comp == ".." || comp.is_empty() {
                return Err(PACKAGE_ENTRY_REJECTED);
            }
        }
        if e.size > MAX_PACKAGE_ENTRY_BYTES {
            return Err(PACKAGE_TOO_LARGE);
        }
        total = total.saturating_add(e.size);
        if total > MAX_PACKAGE_TOTAL_BYTES {
            return Err(PACKAGE_TOO_LARGE);
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- client
/// Player-side client helper (also the test driver).
pub struct PreviewClient {
    stream: UnixStream,
    pub session_id: String,
    seq: u64,
}

impl PreviewClient {
    pub fn connect(path: &Path) -> std::io::Result<PreviewClient> {
        let stream = UnixStream::connect(path)?;
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        Ok(PreviewClient {
            stream,
            session_id: String::new(),
            seq: 0,
        })
    }

    pub fn send_json(&mut self, j: &Json) -> std::io::Result<()> {
        write_frame(&mut self.stream, j.to_string_compact().as_bytes())
    }

    pub fn recv_json(&mut self) -> Option<Json> {
        match read_frame(&mut self.stream) {
            FrameRead::Frame(b) => std::str::from_utf8(&b).ok().and_then(parse_json),
            _ => None,
        }
    }

    /// Full handshake. Returns Ok(nextSequence) or Err(code).
    pub fn handshake(
        &mut self,
        session_id: &str,
        token: &[u8],
        protocol_version: u64,
    ) -> Result<u64, String> {
        self.handshake_bound(session_id, token, protocol_version, None, None)
    }

    /// Handshake presenting the expected authority binding (fencing epoch /
    /// host instance). A mismatch is rejected by the server with
    /// IPC_EPOCH_MISMATCH before any session is established.
    pub fn handshake_bound(
        &mut self,
        session_id: &str,
        token: &[u8],
        protocol_version: u64,
        fencing_epoch: Option<u64>,
        host_instance_id: Option<&str>,
    ) -> Result<u64, String> {
        self.session_id = session_id.to_string();
        let client_nonce = random_bytes(16);
        let mut hello = vec![
            ("op", Json::Str("preview.hello".to_string())),
            ("sessionId", Json::Str(session_id.to_string())),
            ("protocolVersion", Json::Num(protocol_version as f64)),
            ("clientNonce", Json::Str(hex_encode(&client_nonce))),
        ];
        if let Some(epoch) = fencing_epoch {
            hello.push(("fencingEpoch", Json::Num(epoch as f64)));
        }
        if let Some(host) = host_instance_id {
            hello.push(("hostInstanceId", Json::Str(host.to_string())));
        }
        self.send_json(&Json::obj(hello))
            .map_err(|e| e.to_string())?;
        let challenge = self.recv_json().ok_or("no challenge")?;
        if challenge.get("status").and_then(|v| v.as_str()) == Some("rejected") {
            return Err(challenge
                .get("code")
                .and_then(|v| v.as_str())
                .unwrap_or("?")
                .to_string());
        }
        let server_nonce = challenge
            .get("serverNonce")
            .and_then(|v| v.as_str())
            .and_then(hex_decode)
            .ok_or("bad challenge")?;
        let mut msg = Vec::new();
        msg.extend_from_slice(&client_nonce);
        msg.extend_from_slice(&server_nonce);
        msg.extend_from_slice(session_id.as_bytes());
        let proof = hmac_sha256(token, &msg);
        self.send_json(&Json::obj(vec![
            ("op", Json::Str("preview.auth".to_string())),
            ("sessionId", Json::Str(session_id.to_string())),
            ("proof", Json::Str(hex_encode(&proof))),
        ]))
        .map_err(|e| e.to_string())?;
        let est = self.recv_json().ok_or("no established")?;
        if est.get("status").and_then(|v| v.as_str()) == Some("rejected") {
            return Err(est
                .get("code")
                .and_then(|v| v.as_str())
                .unwrap_or("?")
                .to_string());
        }
        let next = est
            .get("nextSequence")
            .and_then(|v| v.as_u64())
            .unwrap_or(1);
        self.seq = next - 1;
        Ok(next)
    }

    pub fn request(&mut self, op: &str, request_id: &str, payload: Json) -> Option<Json> {
        self.seq += 1;
        self.request_with_seq(op, request_id, self.seq, payload)
    }

    pub fn request_with_seq(
        &mut self,
        op: &str,
        request_id: &str,
        sequence: u64,
        payload: Json,
    ) -> Option<Json> {
        let _ = self.send_json(&Json::obj(vec![
            ("op", Json::Str(op.to_string())),
            ("requestId", Json::Str(request_id.to_string())),
            ("sequence", Json::Num(sequence as f64)),
            ("sessionId", Json::Str(self.session_id.clone())),
            ("payload", payload),
        ]));
        self.recv_json()
    }
}

// ----------------------------------------------------------------- tests
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[derive(Default)]
    struct FakeHandler {
        submits: AtomicUsize,
        last_actor: Mutex<String>,
    }
    impl PreviewHandler for FakeHandler {
        fn on_sync(&self, last_revision: u64) -> Json {
            Json::obj(vec![
                ("revision", Json::Num((last_revision + 1) as f64)),
                ("stateHash", Json::Str("abc".into())),
            ])
        }
        fn on_submit(&self, actor: &str, _envelope: &Json) -> (bool, Option<String>, Json) {
            self.submits.fetch_add(1, Ordering::SeqCst);
            *self.last_actor.lock().unwrap() = actor.to_string();
            (
                true,
                None,
                Json::obj(vec![
                    ("status", Json::Str("committed".into())),
                    ("revision", Json::Num(7.0)),
                ]),
            )
        }
        fn on_control(&self, action: &str) -> Json {
            Json::obj(vec![("action", Json::Str(action.into()))])
        }
    }

    struct Rig {
        dir: std::path::PathBuf,
        sock: std::path::PathBuf,
        server: Arc<PreviewServer>,
        handler: Arc<FakeHandler>,
        stop: Arc<AtomicBool>,
        token: Vec<u8>,
    }

    fn rig(tag: &str, scopes: Vec<Scope>) -> Rig {
        rig_clock(tag, scopes, Arc::new(system_now_ms), 120.0, 60.0)
    }

    fn rig_clock(
        tag: &str,
        scopes: Vec<Scope>,
        now_ms: Arc<dyn Fn() -> u64 + Send + Sync>,
        cap: f64,
        refill: f64,
    ) -> Rig {
        let dir =
            std::env::temp_dir().join(format!("aether-ipc-test-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let sock = dir.join("preview.sock");
        let token = vec![7u8; 32];
        let handler = Arc::new(FakeHandler::default());
        let mut assets = HashMap::new();
        assets.insert(
            "mesh-hero".to_string(),
            AssetRecord {
                handle_id: "h-1".into(),
                content_hash: "deadbeef".into(),
                published: true,
            },
        );
        assets.insert(
            "secret-unpublished".to_string(),
            AssetRecord {
                handle_id: "h-2".into(),
                content_hash: "cafe".into(),
                published: false,
            },
        );
        let now = (now_ms)();
        let config = SessionConfig {
            session_id: "sess-1".into(),
            project_id: "proj-1".into(),
            scene_id: "scene-1".into(),
            actor: "player".into(),
            fencing_epoch: 7,
            host_instance_id: "host-1".into(),
            scopes,
            token: token.clone(),
            issued_at_ms: now,
            expires_at_ms: now + 3_600_000,
            protocol_version: SUPPORTED_PROTOCOL_VERSION,
        };
        let server = Arc::new(PreviewServer::with_clock(
            config,
            handler.clone(),
            assets,
            now_ms,
            cap,
            refill,
        ));
        let listener = bind_preview_socket(&sock).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let srv = Arc::clone(&server);
        let st = Arc::clone(&stop);
        std::thread::spawn(move || srv.serve(listener, st));
        Rig {
            dir,
            sock,
            server,
            handler,
            stop,
            token,
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn code_of(resp: &Json) -> String {
        resp.get("code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    }
    fn status_of(resp: &Json) -> String {
        resp.get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    }

    fn established(r: &Rig) -> PreviewClient {
        let mut c = PreviewClient::connect(&r.sock).unwrap();
        c.handshake("sess-1", &r.token, SUPPORTED_PROTOCOL_VERSION)
            .unwrap();
        c
    }

    fn submit_payload() -> Json {
        Json::obj(vec![(
            "envelope",
            Json::obj(vec![
                ("commandId", Json::Str("cmd-1".into())),
                ("type", Json::Str("scene.rename".into())),
                ("params", Json::obj(vec![])),
            ]),
        )])
    }

    // CP-T77 parity: wrong fencing epoch / host instance at hello ->
    // IPC_EPOCH_MISMATCH, no session; spoofed actor after establishment
    // -> IPC_ACTOR_MISMATCH with zero handler execution.
    #[test]
    fn nat_l1_20_epoch_and_actor_mismatch_rejected() {
        let r = rig("epoch", vec![Scope::Read, Scope::Edit]);
        let mut c1 = PreviewClient::connect(&r.sock).unwrap();
        let err = c1
            .handshake_bound(
                "sess-1",
                &r.token,
                SUPPORTED_PROTOCOL_VERSION,
                Some(999),
                None,
            )
            .unwrap_err();
        assert_eq!(err, IPC_EPOCH_MISMATCH);
        let mut c2 = PreviewClient::connect(&r.sock).unwrap();
        let err = c2
            .handshake_bound(
                "sess-1",
                &r.token,
                SUPPORTED_PROTOCOL_VERSION,
                Some(7),
                Some("someone-else"),
            )
            .unwrap_err();
        assert_eq!(err, IPC_EPOCH_MISMATCH);
        let mut c3 = PreviewClient::connect(&r.sock).unwrap();
        c3.handshake_bound(
            "sess-1",
            &r.token,
            SUPPORTED_PROTOCOL_VERSION,
            Some(7),
            Some("host-1"),
        )
        .unwrap();
        let spoof = Json::obj(vec![(
            "envelope",
            Json::obj(vec![
                ("commandId", Json::Str("spoof-1".into())),
                ("actor", Json::Str("mallory".into())),
                ("type", Json::Str("scene.setSetting".into())),
                ("params", Json::obj(vec![])),
            ]),
        )]);
        let resp = c3
            .request("preview.submitCommand", "spoof-req", spoof)
            .unwrap();
        assert_eq!(code_of(&resp), IPC_ACTOR_MISMATCH);
        assert_eq!(
            r.handler.submits.load(Ordering::SeqCst),
            0,
            "spoofed actor never reaches handler"
        );
    }

    #[test]
    fn sha256_and_hmac_vectors() {
        assert_eq!(
            hex_encode(&sha256_bytes(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // RFC 4231 test case 1
        let key = vec![0x0bu8; 20];
        assert_eq!(
            hex_encode(&hmac_sha256(&key, b"Hi There")),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }

    // NAT-L1-20: wrong token -> IPC_AUTH_FAILED, no session; requests
    // without establishment never reach the handler. 5 failures revoke.
    #[test]
    fn nat_l1_20_wrong_token_rejected_and_failure_limit_revokes() {
        let r = rig("20", vec![Scope::Read, Scope::Edit]);
        let mut c = PreviewClient::connect(&r.sock).unwrap();
        let err = c.handshake("sess-1", &[9u8; 32], 1).unwrap_err();
        assert_eq!(err, IPC_AUTH_FAILED);
        assert_eq!(r.handler.submits.load(Ordering::SeqCst), 0);
        for _ in 0..4 {
            let mut c = PreviewClient::connect(&r.sock).unwrap();
            assert_eq!(
                c.handshake("sess-1", &[9u8; 32], 1).unwrap_err(),
                IPC_AUTH_FAILED
            );
        }
        assert!(
            r.server.is_revoked(),
            "5 auth failures within a minute must revoke"
        );
        let mut c = PreviewClient::connect(&r.sock).unwrap();
        assert_eq!(
            c.handshake("sess-1", &r.token, 1).unwrap_err(),
            IPC_SESSION_REVOKED
        );
    }

    // NAT-L1-21: replayed requestId+sequence returns the original
    // response with zero duplicate execution.
    #[test]
    fn nat_l1_21_replay_idempotent_no_duplicate_execution() {
        let r = rig("21", vec![Scope::Read, Scope::Edit]);
        let mut c = established(&r);
        let first = c
            .request("preview.submitCommand", "req-1", submit_payload())
            .unwrap();
        assert_eq!(status_of(&first), "ok");
        let replay = c
            .request_with_seq("preview.submitCommand", "req-1", 1, submit_payload())
            .unwrap();
        assert_eq!(
            replay, first,
            "idempotent replay returns original response verbatim"
        );
        assert_eq!(
            r.handler.submits.load(Ordering::SeqCst),
            1,
            "zero duplicate execution"
        );
    }

    // NAT-L1-22: sequence rollback -> IPC_REPLAY; jump >64 -> IPC_SEQUENCE_GAP.
    #[test]
    fn nat_l1_22_sequence_rollback_and_gap_rejected() {
        let r = rig("22", vec![Scope::Read]);
        let mut c = established(&r);
        let ok = c
            .request("preview.heartbeat", "r1", Json::obj(vec![]))
            .unwrap();
        assert_eq!(status_of(&ok), "ok");
        let back = c
            .request_with_seq("preview.heartbeat", "r2", 1, Json::obj(vec![]))
            .unwrap();
        assert_eq!(code_of(&back), IPC_REPLAY);
        let gap = c
            .request_with_seq("preview.heartbeat", "r3", 200, Json::obj(vec![]))
            .unwrap();
        assert_eq!(code_of(&gap), IPC_SEQUENCE_GAP);
    }

    // NAT-L1-23: read-only session submitCommand -> IPC_SCOPE_DENIED + audit.
    #[test]
    fn nat_l1_23_scope_violation_rejected_and_audited() {
        let r = rig("23", vec![Scope::Read]);
        let mut c = established(&r);
        let resp = c
            .request("preview.submitCommand", "s1", submit_payload())
            .unwrap();
        assert_eq!(code_of(&resp), IPC_SCOPE_DENIED);
        assert_eq!(r.handler.submits.load(Ordering::SeqCst), 0);
        let audit = r.server.audit.lock().unwrap();
        assert!(audit
            .records()
            .iter()
            .any(|a| a.op == "preview.submitCommand"
                && a.result == "rejected"
                && a.code.as_deref() == Some(IPC_SCOPE_DENIED)));
        let exported = audit.export_json();
        assert!(
            !exported.contains(&hex_encode(&r.token)),
            "audit must never contain the token"
        );
    }

    // NAT-L1-24: after revocation requests get IPC_SESSION_REVOKED.
    #[test]
    fn nat_l1_24_revoked_session_rejected() {
        let r = rig("24", vec![Scope::Read, Scope::Edit]);
        let mut c = established(&r);
        let ok = c
            .request("preview.heartbeat", "h1", Json::obj(vec![]))
            .unwrap();
        assert_eq!(status_of(&ok), "ok");
        r.server.revoke();
        let resp = c
            .request("preview.heartbeat", "h2", Json::obj(vec![]))
            .unwrap();
        assert_eq!(code_of(&resp), IPC_SESSION_REVOKED);
    }

    // NAT-L1-25: oversized frame -> IPC_FRAME_TOO_LARGE + disconnect;
    // zero-length frame -> IPC_MALFORMED_FRAME.
    #[test]
    fn nat_l1_25_oversized_and_malformed_frames() {
        let r = rig("25", vec![Scope::Read]);
        let mut c = established(&r);
        let big_len = (MAX_FRAME_BYTES as u32 + 1).to_be_bytes();
        c.stream.write_all(&big_len).unwrap();
        let resp = c.recv_json().unwrap();
        assert_eq!(code_of(&resp), IPC_FRAME_TOO_LARGE);
        assert!(
            c.recv_json().is_none(),
            "session disconnected after oversized frame"
        );

        let r2 = rig("25b", vec![Scope::Read]);
        let mut c2 = established(&r2);
        c2.stream.write_all(&0u32.to_be_bytes()).unwrap();
        let resp2 = c2.recv_json().unwrap();
        assert_eq!(code_of(&resp2), IPC_MALFORMED_FRAME);
    }

    // NAT-L1-26: path-bearing asset requests rejected; assetId channel
    // returns an opaque handle, never a path.
    #[test]
    fn nat_l1_26_asset_path_requests_rejected() {
        let r = rig("26", vec![Scope::Read]);
        let mut c = established(&r);
        let with_path = c
            .request(
                "preview.assetRequest",
                "a1",
                Json::obj(vec![("path", Json::Str("/etc/passwd".into()))]),
            )
            .unwrap();
        assert_eq!(code_of(&with_path), ASSET_PATH_FORBIDDEN);
        let traversal = c
            .request(
                "preview.assetRequest",
                "a2",
                Json::obj(vec![("assetId", Json::Str("../../etc/passwd".into()))]),
            )
            .unwrap();
        assert_eq!(code_of(&traversal), ASSET_PATH_FORBIDDEN);
        let ok = c
            .request(
                "preview.assetRequest",
                "a3",
                Json::obj(vec![
                    ("assetId", Json::Str("mesh-hero".into())),
                    ("contentHash", Json::Str("deadbeef".into())),
                ]),
            )
            .unwrap();
        assert_eq!(status_of(&ok), "ok");
        let payload = ok.get("payload").unwrap();
        assert_eq!(
            payload.get("handleId").and_then(|v| v.as_str()),
            Some("h-1")
        );
        assert!(
            payload.get("path").is_none(),
            "server must never return a path"
        );
        let unpublished = c
            .request(
                "preview.assetRequest",
                "a4",
                Json::obj(vec![("assetId", Json::Str("secret-unpublished".into()))]),
            )
            .unwrap();
        assert_eq!(code_of(&unpublished), ASSET_NOT_PUBLISHED);
        let bad_hash = c
            .request(
                "preview.assetRequest",
                "a5",
                Json::obj(vec![
                    ("assetId", Json::Str("mesh-hero".into())),
                    ("contentHash", Json::Str("0000".into())),
                ]),
            )
            .unwrap();
        assert_eq!(code_of(&bad_hash), ASSET_HASH_MISMATCH);
    }

    // NAT-L1-27: package traversal/symlink/absolute entries rejected,
    // zero files written.
    #[test]
    fn nat_l1_27_package_traversal_rejected() {
        let good = vec![PackageEntry {
            path: "assets/mesh.bin".into(),
            is_symlink: false,
            size: 10,
        }];
        assert!(validate_package_entries(&good).is_ok());
        for bad in [
            PackageEntry {
                path: "../escape.txt".into(),
                is_symlink: false,
                size: 1,
            },
            PackageEntry {
                path: "a/../../escape.txt".into(),
                is_symlink: false,
                size: 1,
            },
            PackageEntry {
                path: "/etc/passwd".into(),
                is_symlink: false,
                size: 1,
            },
            PackageEntry {
                path: "C:\\Windows\\evil.dll".into(),
                is_symlink: false,
                size: 1,
            },
            PackageEntry {
                path: "link".into(),
                is_symlink: true,
                size: 1,
            },
            PackageEntry {
                path: "a\\..\\b".into(),
                is_symlink: false,
                size: 1,
            },
        ] {
            assert_eq!(
                validate_package_entries(&[bad]),
                Err(PACKAGE_ENTRY_REJECTED)
            );
        }
        assert_eq!(
            validate_package_entries(&[PackageEntry {
                path: "big.bin".into(),
                is_symlink: false,
                size: MAX_PACKAGE_ENTRY_BYTES + 1
            }]),
            Err(PACKAGE_TOO_LARGE)
        );
    }

    // NAT-L1-28: preview cannot write directly. Architecture: this
    // crate's Cargo.toml has no rusqlite and no aether-authority dep.
    // Runtime: submitCommand reaches ONLY the injected handler, with
    // the session-bound actor.
    #[test]
    fn nat_l1_28_no_direct_write_path() {
        let toml = include_str!("../Cargo.toml");
        assert!(
            !toml.contains("rusqlite"),
            "ipc must not depend on rusqlite"
        );
        assert!(
            !toml.contains("aether-authority"),
            "ipc must not depend on authority write internals"
        );
        let r = rig("28", vec![Scope::Read, Scope::Edit]);
        let mut c = established(&r);
        let resp = c
            .request("preview.submitCommand", "w1", submit_payload())
            .unwrap();
        assert_eq!(status_of(&resp), "ok");
        assert_eq!(r.handler.submits.load(Ordering::SeqCst), 1);
        assert_eq!(
            *r.handler.last_actor.lock().unwrap(),
            "player",
            "handler receives the session-bound actor for M0 re-check"
        );
        // Unknown direct-write-shaped op is rejected by name.
        let direct = c
            .request(
                "preview.writeSceneFile",
                "w2",
                Json::obj(vec![("path", Json::Str("x".into()))]),
            )
            .unwrap();
        assert_eq!(code_of(&direct), IPC_UNKNOWN_OP);
    }

    // NAT-L1-29: old protocol version rejected, no silent downgrade.
    #[test]
    fn nat_l1_29_old_protocol_version_rejected() {
        let r = rig("29", vec![Scope::Read]);
        let mut c = PreviewClient::connect(&r.sock).unwrap();
        assert_eq!(
            c.handshake("sess-1", &r.token, 0).unwrap_err(),
            IPC_PROTOCOL_VERSION
        );
        let mut c2 = PreviewClient::connect(&r.sock).unwrap();
        assert_eq!(
            c2.handshake("sess-1", &r.token, 99).unwrap_err(),
            IPC_PROTOCOL_VERSION
        );
    }

    // NAT-L1-30: after close (Player restart), the old session is dead;
    // reconnecting with old credentials is refused — a fresh session
    // must be issued. Host restart equivalent: a brand-new server
    // instance knows nothing of the old session's request history.
    #[test]
    fn nat_l1_30_restart_does_not_restore_authorization() {
        let r = rig("30", vec![Scope::Read, Scope::Edit]);
        let mut c = established(&r);
        let ok = c
            .request("preview.heartbeat", "h1", Json::obj(vec![]))
            .unwrap();
        assert_eq!(status_of(&ok), "ok");
        let closed = c.request("preview.close", "c1", Json::obj(vec![])).unwrap();
        assert_eq!(status_of(&closed), "ok");
        drop(c);
        std::thread::sleep(Duration::from_millis(50));
        let mut c2 = PreviewClient::connect(&r.sock).unwrap();
        assert_eq!(
            c2.handshake("sess-1", &r.token, 1).unwrap_err(),
            IPC_SESSION_REVOKED
        );
        // Fresh server (Host restart) with a re-issued session: old
        // sessionId is unknown.
        let r2 = rig("30b", vec![Scope::Read]);
        let mut c3 = PreviewClient::connect(&r2.sock).unwrap();
        assert_eq!(
            c3.handshake("sess-OLD", &r2.token, 1).unwrap_err(),
            IPC_AUTH_FAILED
        );
    }

    // NAT-L1-31: second connection with the same sessionId is rejected
    // while the original session keeps working.
    #[test]
    fn nat_l1_31_second_connection_same_session_rejected() {
        let r = rig("31", vec![Scope::Read]);
        let mut c1 = established(&r);
        let mut c2 = PreviewClient::connect(&r.sock).unwrap();
        assert_eq!(
            c2.handshake("sess-1", &r.token, 1).unwrap_err(),
            IPC_SESSION_IN_USE
        );
        let ok = c1
            .request("preview.heartbeat", "h1", Json::obj(vec![]))
            .unwrap();
        assert_eq!(status_of(&ok), "ok", "original session unaffected");
    }

    // Supporting: request rate limiting (token bucket).
    #[test]
    fn rate_limit_rejects_burst() {
        let r = rig_clock("rate", vec![Scope::Read], Arc::new(system_now_ms), 2.0, 0.0);
        let mut c = established(&r);
        assert_eq!(
            status_of(
                &c.request("preview.heartbeat", "r1", Json::obj(vec![]))
                    .unwrap()
            ),
            "ok"
        );
        assert_eq!(
            status_of(
                &c.request("preview.heartbeat", "r2", Json::obj(vec![]))
                    .unwrap()
            ),
            "ok"
        );
        assert_eq!(
            code_of(
                &c.request("preview.heartbeat", "r3", Json::obj(vec![]))
                    .unwrap()
            ),
            IPC_RATE_LIMITED
        );
    }

    // Supporting: session expiry via injected clock.
    #[test]
    fn expired_session_rejected() {
        let clock = Arc::new(Mutex::new(system_now_ms()));
        let c2 = Arc::clone(&clock);
        let r = rig_clock(
            "exp",
            vec![Scope::Read],
            Arc::new(move || *c2.lock().unwrap()),
            120.0,
            60.0,
        );
        let mut c = established(&r);
        *clock.lock().unwrap() += 7_200_000;
        assert_eq!(
            code_of(
                &c.request("preview.heartbeat", "h1", Json::obj(vec![]))
                    .unwrap()
            ),
            IPC_SESSION_EXPIRED
        );
    }

    // Supporting: socket file is 0600 and peer cred resolves.
    #[test]
    fn socket_permissions_and_peer_cred() {
        use std::os::unix::fs::PermissionsExt;
        let r = rig("perm", vec![Scope::Read]);
        let mode = std::fs::metadata(&r.sock).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let (a, _b) = UnixStream::pair().unwrap();
        let (pid, uid) = peer_cred(&a).unwrap();
        assert_eq!(uid, own_uid());
        assert!(pid > 0);
    }

    // Supporting: malformed JSON payload -> IPC_VALIDATION, unknown op
    // -> IPC_UNKNOWN_OP, bad envelope -> IPC_VALIDATION.
    #[test]
    fn validation_and_unknown_op() {
        let r = rig("val", vec![Scope::Read, Scope::Edit]);
        let mut c = established(&r);
        let bad_env = c
            .request(
                "preview.submitCommand",
                "v1",
                Json::obj(vec![(
                    "envelope",
                    Json::obj(vec![("type", Json::Str("x".into()))]),
                )]),
            )
            .unwrap();
        assert_eq!(code_of(&bad_env), IPC_VALIDATION);
        let unknown = c
            .request("preview.teleport", "v2", Json::obj(vec![]))
            .unwrap();
        assert_eq!(code_of(&unknown), IPC_UNKNOWN_OP);
    }
}
