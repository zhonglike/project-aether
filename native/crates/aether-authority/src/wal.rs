//! WAL（TS `wal.ts` 移植）：长度前缀 LE + payload + CRC32 LE 帧、SHA-256
//! 哈希链（epoch 公式）、分段 `wal-%06d.log`、append+fsync、外部变更检测、
//! 8MiB 轮转；scan 四类损坏分类（INCOMPLETE_TAIL / CORRUPTED_RECORD /
//! CHAIN_OR_SEQUENCE_BREAK / STALE_EPOCH_TAIL）与 stale/bypass/built-upon
//! excision 语义逐字对照 TS scanWal。
//!
//! A2 范围说明：TS 的 wal-lock 临界区守卫（flock 持有者写帧）属租约层，
//! 本模块实现直写模式（尺寸复验 = WAL_EXTERNAL_CHANGE）与恢复侧
//! excise/truncate 原语；fencing 临界区在租约集成时接入 WalWriter 之外。

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use crate::executor::{WalAppendError, WalWriter};

pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
pub const DEFAULT_MAX_SEGMENT_BYTES: u64 = 8 * 1024 * 1024;

pub fn segment_name(id: u64) -> String {
    format!("wal-{id:06}.log")
}

fn js_seq_str(log_seq: &Value) -> String {
    match log_seq {
        Value::Number(n) => n
            .as_f64()
            .map(crate::js_num_str)
            .unwrap_or_else(|| n.to_string()),
        other => crate::js_string_coerce(other),
    }
}

/// computeRecordHash：epoch 缺省走旧公式，epoch 存在绑定 `e{epoch}`。
pub fn compute_record_hash(
    prev_hash: &str,
    log_seq: &Value,
    record: &Value,
    epoch: Option<&Value>,
) -> String {
    let canonical = aether_core_types::canonical_stringify(record);
    let seq = js_seq_str(log_seq);
    let text = match epoch {
        None => format!("{prev_hash}:{seq}:{canonical}"),
        Some(e) => format!("{prev_hash}:{seq}:e{}:{canonical}", js_seq_str(e)),
    };
    aether_core_types::sha256_hex(text.as_bytes())
}

/// encodeFrame：u32 LE 长度前缀 + payload + u32 LE CRC32(payload)。
pub fn encode_frame(frame: &Value) -> Vec<u8> {
    let payload = serde_json::to_vec(frame).unwrap_or_default();
    let mut out = Vec::with_capacity(4 + payload.len() + 4);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&payload);
    out.extend_from_slice(&aether_core_types::crc32(&payload).to_le_bytes());
    out
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ---- 文件 WAL 写者 ------------------------------------------------------------

pub struct WalStart {
    pub segment_id: u64,
    pub offset: u64,
    pub last_log_seq: u64,
    pub last_hash: String,
    pub epoch: u64,
}

pub struct FileWalWriter {
    dir: PathBuf,
    file: File,
    pub segment_id: u64,
    pub offset: u64,
    pub last_log_seq: u64,
    pub last_hash: String,
    pub epoch: u64,
    max_segment_bytes: u64,
}

impl FileWalWriter {
    pub fn open(dir: &Path, start: WalStart, max_segment_bytes: u64) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let path = dir.join(segment_name(start.segment_id));
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        // 恢复前缀先落盘（TS 构造器 fsync 语义）。
        file.sync_all()?;
        Ok(Self {
            dir: dir.to_path_buf(),
            file,
            segment_id: start.segment_id,
            offset: start.offset,
            last_log_seq: start.last_log_seq,
            last_hash: start.last_hash,
            epoch: start.epoch,
            max_segment_bytes,
        })
    }

    pub fn current_size(&self) -> io::Result<u64> {
        Ok(self.file.metadata()?.len())
    }

    fn rotate(&mut self) -> io::Result<()> {
        self.segment_id += 1;
        self.offset = 0;
        let path = self.dir.join(segment_name(self.segment_id));
        self.file = OpenOptions::new().create(true).append(true).open(path)?;
        Ok(())
    }

    /// append + fsync；外部尺寸变更 -> WAL_EXTERNAL_CHANGE（零字节写入）。
    pub fn append_frame(&mut self, record: &Value) -> Result<Value, WalAppendError> {
        let actual = self
            .current_size()
            .map_err(|e| WalAppendError::fault(format!("WAL size check failed: {e}")))?;
        if actual != self.offset {
            return Err(WalAppendError::external_change(format!(
                "WAL segment size {actual} != expected offset {} (external writer)",
                self.offset
            )));
        }
        let log_seq = self.last_log_seq + 1;
        let epoch_v = json!(self.epoch);
        let record_hash =
            compute_record_hash(&self.last_hash, &json!(log_seq), record, Some(&epoch_v));
        let mut frame = Map::new();
        frame.insert("logSeq".to_string(), json!(log_seq));
        frame.insert(
            "prevHash".to_string(),
            Value::String(self.last_hash.clone()),
        );
        frame.insert("recordHash".to_string(), Value::String(record_hash.clone()));
        frame.insert("epoch".to_string(), epoch_v);
        frame.insert("ts".to_string(), json!(now_ms()));
        frame.insert("record".to_string(), record.clone());
        let frame = Value::Object(frame);
        let bytes = encode_frame(&frame);
        self.file
            .write_all(&bytes)
            .and_then(|_| self.file.sync_all())
            .map_err(|e| WalAppendError::fault(format!("WAL append/fsync failed: {e}")))?;
        self.offset += bytes.len() as u64;
        self.last_log_seq = log_seq;
        self.last_hash = record_hash;
        if self.offset >= self.max_segment_bytes {
            self.rotate()
                .map_err(|e| WalAppendError::fault(format!("WAL rotate failed: {e}")))?;
        }
        Ok(frame)
    }
}

impl WalWriter for FileWalWriter {
    fn append(&mut self, record: &Value) -> Result<(), WalAppendError> {
        self.append_frame(record).map(|_| ())
    }
}

// ---- 扫描 ---------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct ScanAnchor {
    pub segment_id: u64,
    pub offset: u64,
    pub next_log_seq: u64,
    pub prev_hash: String,
    pub epoch_floor: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Corruption {
    pub class: String,
    pub segment_id: u64,
    pub offset: u64,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Excision {
    pub class: String,
    pub segment_id: u64,
    pub start_offset: u64,
    pub end_offset: u64,
    pub epoch: u64,
    pub log_seq: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcceptedStale {
    pub segment_id: u64,
    pub offset: u64,
    pub epoch: u64,
    pub log_seq: u64,
}

#[derive(Debug, Clone)]
pub struct ScanResult {
    pub frames: Vec<Value>,
    pub corruption: Option<Corruption>,
    pub excisions: Vec<Excision>,
    pub accepted_stale_history: Vec<AcceptedStale>,
    pub end_segment_id: u64,
    pub end_offset: u64,
    pub last_log_seq: u64,
    pub last_hash: String,
}

impl ScanResult {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("frames".to_string(), Value::Array(self.frames.clone()));
        if let Some(c) = &self.corruption {
            m.insert(
                "corruption".to_string(),
                json!({"class": c.class, "segmentId": c.segment_id, "offset": c.offset, "detail": c.detail}),
            );
        }
        if !self.excisions.is_empty() {
            m.insert(
                "excisions".to_string(),
                Value::Array(
                    self.excisions
                        .iter()
                        .map(|e| {
                            json!({"class": e.class, "segmentId": e.segment_id, "startOffset": e.start_offset,
                                   "endOffset": e.end_offset, "epoch": e.epoch, "logSeq": e.log_seq})
                        })
                        .collect(),
                ),
            );
        }
        if !self.accepted_stale_history.is_empty() {
            m.insert(
                "acceptedStaleHistory".to_string(),
                Value::Array(
                    self.accepted_stale_history
                        .iter()
                        .map(|a| json!({"segmentId": a.segment_id, "offset": a.offset, "epoch": a.epoch, "logSeq": a.log_seq}))
                        .collect(),
                ),
            );
        }
        m.insert("endSegmentId".to_string(), json!(self.end_segment_id));
        m.insert("endOffset".to_string(), json!(self.end_offset));
        m.insert("lastLogSeq".to_string(), json!(self.last_log_seq));
        m.insert(
            "lastHash".to_string(),
            Value::String(self.last_hash.clone()),
        );
        Value::Object(m)
    }
}

pub fn list_segments(dir: &Path) -> Vec<u64> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut ids: Vec<u64> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let digits = name.strip_prefix("wal-")?.strip_suffix(".log")?;
            if digits.len() == 6 && digits.chars().all(|c| c.is_ascii_digit()) {
                digits.parse::<u64>().ok()
            } else {
                None
            }
        })
        .collect();
    ids.sort_unstable();
    ids
}

enum Parsed {
    Ok { frame: Value, byte_len: u64 },
    Err { class: &'static str, detail: String },
}

/// parseFrameAt：长度/CRC/JSON/recordHash 校验（纯函数，无 epoch/链策略）。
fn parse_frame_at(data: &[u8], offset: usize) -> Parsed {
    let remaining = data.len() - offset;
    if remaining < 4 {
        return Parsed::Err {
            class: "INCOMPLETE_TAIL",
            detail: "truncated length prefix".to_string(),
        };
    }
    let len = u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap()) as usize;
    if remaining < 4 + len + 4 {
        return Parsed::Err {
            class: "INCOMPLETE_TAIL",
            detail: format!(
                "frame declares {len} payload bytes, only {} available",
                remaining - 4
            ),
        };
    }
    let payload = &data[offset + 4..offset + 4 + len];
    let stored_crc =
        u32::from_le_bytes(data[offset + 4 + len..offset + 8 + len].try_into().unwrap());
    if aether_core_types::crc32(payload) != stored_crc {
        return Parsed::Err {
            class: "CORRUPTED_RECORD",
            detail: "CRC32 mismatch on complete frame".to_string(),
        };
    }
    let frame: Value = match std::str::from_utf8(payload)
        .map_err(|_| ())
        .and_then(|t| aether_core_types::parse_json(t).map_err(|_| ()))
    {
        Ok(v) => v,
        Err(_) => {
            return Parsed::Err {
                class: "CORRUPTED_RECORD",
                detail: "payload JSON unparseable despite valid CRC".to_string(),
            }
        }
    };
    let prev_hash = frame.get("prevHash").and_then(|v| v.as_str()).unwrap_or("");
    let log_seq = frame.get("logSeq").cloned().unwrap_or(Value::Null);
    let record = frame.get("record").cloned().unwrap_or(Value::Null);
    let epoch = frame.get("epoch").filter(|e| !e.is_null());
    let recomputed = compute_record_hash(prev_hash, &log_seq, &record, epoch);
    if recomputed
        != frame
            .get("recordHash")
            .and_then(|v| v.as_str())
            .unwrap_or("")
    {
        return Parsed::Err {
            class: "CORRUPTED_RECORD",
            detail: "recordHash mismatch (tampered or corrupted payload)".to_string(),
        };
    }
    Parsed::Ok {
        frame,
        byte_len: (4 + len + 4) as u64,
    }
}

fn frame_epoch(frame: &Value) -> Option<i64> {
    frame
        .get("epoch")
        .filter(|e| !e.is_null())
        .and_then(crate::as_int)
}
fn frame_seq(frame: &Value) -> i64 {
    frame
        .get("logSeq")
        .and_then(crate::as_int)
        .unwrap_or(i64::MIN)
}
fn frame_prev(frame: &Value) -> &str {
    frame.get("prevHash").and_then(|v| v.as_str()).unwrap_or("")
}
fn frame_hash(frame: &Value) -> &str {
    frame
        .get("recordHash")
        .and_then(|v| v.as_str())
        .unwrap_or("")
}

struct AheadFrame {
    frame: Value,
    start: u64,
    byte_len: u64,
}

/// scanWal 逐字移植（见文件头语义说明）。
#[allow(unused_assignments)] // 控制流逐字镜像 TS scanWal（中途赋值在部分路径上被覆盖）
pub fn scan_wal(dir: &Path, anchor: &ScanAnchor) -> ScanResult {
    let mut frames: Vec<Value> = Vec::new();
    let mut excisions: Vec<Excision> = Vec::new();
    let mut accepted_stale: Vec<AcceptedStale> = Vec::new();
    let mut expected_seq: i64 = anchor.next_log_seq as i64;
    let mut prev_hash = anchor.prev_hash.clone();
    let mut end_segment_id = anchor.segment_id;
    let mut end_offset = anchor.offset;
    let mut running_max: i64 = 0;
    let floor = anchor.epoch_floor as i64;
    let mut seen_epoch_frame = false;

    let segments: Vec<u64> = list_segments(dir)
        .into_iter()
        .filter(|id| *id >= anchor.segment_id)
        .collect();

    macro_rules! finish {
        ($corruption:expr) => {
            ScanResult {
                frames: std::mem::take(&mut frames),
                corruption: $corruption,
                excisions: std::mem::take(&mut excisions),
                accepted_stale_history: std::mem::take(&mut accepted_stale),
                end_segment_id,
                end_offset,
                last_log_seq: (expected_seq - 1).max(0) as u64,
                last_hash: prev_hash.clone(),
            }
        };
    }

    for (seg_idx, seg_id) in segments.iter().enumerate() {
        let seg_id = *seg_id;
        let data = fs::read(dir.join(segment_name(seg_id))).unwrap_or_default();
        let is_last_segment = seg_idx == segments.len() - 1;
        let mut offset: u64 = if seg_id == anchor.segment_id {
            anchor.offset
        } else {
            0
        };

        let look_ahead = |from: u64| -> Vec<AheadFrame> {
            let mut ahead = Vec::new();
            let mut probe = from as usize;
            while probe < data.len() && ahead.len() < 16 {
                match parse_frame_at(&data, probe) {
                    Parsed::Ok { frame, byte_len } => {
                        ahead.push(AheadFrame {
                            frame,
                            start: probe as u64,
                            byte_len,
                        });
                        probe += byte_len as usize;
                    }
                    Parsed::Err { .. } => break,
                }
            }
            ahead
        };
        let find_bypass = |ahead: &[AheadFrame], prev_hash: &str, expected_seq: i64| -> i64 {
            for i in 1..ahead.len() {
                let f = &ahead[i].frame;
                if frame_prev(f) == prev_hash && frame_seq(f) == expected_seq {
                    if let Some(epoch) = frame_epoch(f) {
                        let all_superseded = ahead[..i]
                            .iter()
                            .all(|a| frame_epoch(&a.frame).unwrap_or(0) < epoch);
                        if all_superseded {
                            return i as i64;
                        }
                        return -1;
                    }
                }
            }
            -1
        };

        while (offset as usize) < data.len() {
            let parsed = parse_frame_at(&data, offset as usize);
            let (frame, byte_len) = match parsed {
                Parsed::Ok { frame, byte_len } => (frame, byte_len),
                Parsed::Err { class, detail } => {
                    if class == "INCOMPLETE_TAIL" && is_last_segment {
                        end_segment_id = seg_id;
                        end_offset = offset;
                        return finish!(Some(Corruption {
                            class: "INCOMPLETE_TAIL".to_string(),
                            segment_id: seg_id,
                            offset,
                            detail,
                        }));
                    }
                    let (cls, det) = if class == "INCOMPLETE_TAIL" {
                        (
                            "CHAIN_OR_SEQUENCE_BREAK".to_string(),
                            format!("{detail} in non-final segment"),
                        )
                    } else {
                        (class.to_string(), detail)
                    };
                    end_segment_id = seg_id;
                    end_offset = offset;
                    return finish!(Some(Corruption {
                        class: cls,
                        segment_id: seg_id,
                        offset,
                        detail: det
                    }));
                }
            };
            let is_stale = |f: &Value, seen: bool, rmax: i64| -> bool {
                match frame_epoch(f) {
                    None => seen,
                    Some(e) => e < rmax,
                }
            };
            if is_stale(&frame, seen_epoch_frame, running_max) {
                let detail = match frame_epoch(&frame) {
                    None => {
                        "legacy epoch-less frame after epoch-bearing frames (epoch regression to 0)"
                            .to_string()
                    }
                    Some(e) => format!(
                        "frame epoch {e} < running maximum epoch {running_max} (superseded writer)"
                    ),
                };
                let ahead = look_ahead(offset);
                // built-upon：陈旧帧自前缀链起、后继 epoch 合法帧链在其上。
                let mut cur_hash = prev_hash.clone();
                let mut built_upon: i64 = -1;
                for (i, (cur_seq, a)) in (expected_seq..).zip(ahead.iter()).enumerate() {
                    if frame_prev(&a.frame) != cur_hash || frame_seq(&a.frame) != cur_seq {
                        break;
                    }
                    cur_hash = frame_hash(&a.frame).to_string();
                    if let Some(e) = frame_epoch(&a.frame) {
                        if e >= running_max {
                            built_upon = i as i64;
                            break;
                        }
                    }
                }
                if built_upon > 0 {
                    for a in ahead.iter().take(built_upon as usize + 1) {
                        frames.push(a.frame.clone());
                        let stale_now = is_stale(&a.frame, seen_epoch_frame, running_max);
                        let below_floor = frame_epoch(&a.frame).map(|e| e < floor).unwrap_or(false);
                        if stale_now || below_floor {
                            accepted_stale.push(AcceptedStale {
                                segment_id: seg_id,
                                offset: a.start,
                                epoch: frame_epoch(&a.frame).unwrap_or(0) as u64,
                                log_seq: frame_seq(&a.frame).max(0) as u64,
                            });
                        }
                        if let Some(e) = frame_epoch(&a.frame) {
                            seen_epoch_frame = true;
                            running_max = running_max.max(e);
                        }
                        prev_hash = frame_hash(&a.frame).to_string();
                        expected_seq += 1;
                        offset = a.start + a.byte_len;
                        end_segment_id = seg_id;
                        end_offset = offset;
                    }
                    continue;
                }
                let bypass = find_bypass(&ahead, &prev_hash, expected_seq);
                if bypass > 0 {
                    for a in ahead.iter().take(bypass as usize) {
                        excisions.push(Excision {
                            class: "STALE_EPOCH_EXCISED".to_string(),
                            segment_id: seg_id,
                            start_offset: a.start,
                            end_offset: a.start + a.byte_len,
                            epoch: frame_epoch(&a.frame).unwrap_or(0) as u64,
                            log_seq: frame_seq(&a.frame).max(0) as u64,
                        });
                    }
                    offset = ahead[bypass as usize].start;
                    continue;
                }
                end_segment_id = seg_id;
                end_offset = offset;
                if is_last_segment {
                    return finish!(Some(Corruption {
                        class: "STALE_EPOCH_TAIL".to_string(),
                        segment_id: seg_id,
                        offset,
                        detail,
                    }));
                }
                return finish!(Some(Corruption {
                    class: "CHAIN_OR_SEQUENCE_BREAK".to_string(),
                    segment_id: seg_id,
                    offset,
                    detail: format!("{detail} (non-final segment; cannot truncate)"),
                }));
            }
            if frame_seq(&frame) != expected_seq || frame_prev(&frame) != prev_hash {
                let ahead = look_ahead(offset);
                let bypass = find_bypass(&ahead, &prev_hash, expected_seq);
                if bypass > 0 {
                    for a in ahead.iter().take(bypass as usize) {
                        excisions.push(Excision {
                            class: "STALE_EPOCH_EXCISED".to_string(),
                            segment_id: seg_id,
                            start_offset: a.start,
                            end_offset: a.start + a.byte_len,
                            epoch: frame_epoch(&a.frame).unwrap_or(0) as u64,
                            log_seq: frame_seq(&a.frame).max(0) as u64,
                        });
                    }
                    offset = ahead[bypass as usize].start;
                    continue;
                }
                let detail = if frame_seq(&frame) != expected_seq {
                    format!("logSeq {} != expected {}", frame_seq(&frame), expected_seq)
                } else {
                    "prevHash does not match previous recordHash".to_string()
                };
                end_segment_id = seg_id;
                end_offset = offset;
                return finish!(Some(Corruption {
                    class: "CHAIN_OR_SEQUENCE_BREAK".to_string(),
                    segment_id: seg_id,
                    offset,
                    detail,
                }));
            }
            // 链合法帧亦可能被后继 bypass（floor-0 交错）。
            {
                let ahead = look_ahead(offset);
                let bypass = find_bypass(&ahead, &prev_hash, expected_seq);
                if bypass > 0 {
                    for a in ahead.iter().take(bypass as usize) {
                        excisions.push(Excision {
                            class: "STALE_EPOCH_EXCISED".to_string(),
                            segment_id: seg_id,
                            start_offset: a.start,
                            end_offset: a.start + a.byte_len,
                            epoch: frame_epoch(&a.frame).unwrap_or(0) as u64,
                            log_seq: frame_seq(&a.frame).max(0) as u64,
                        });
                    }
                    offset = ahead[bypass as usize].start;
                    continue;
                }
            }
            frames.push(frame.clone());
            if let Some(e) = frame_epoch(&frame) {
                seen_epoch_frame = true;
                if e < floor {
                    accepted_stale.push(AcceptedStale {
                        segment_id: seg_id,
                        offset,
                        epoch: e as u64,
                        log_seq: frame_seq(&frame).max(0) as u64,
                    });
                }
                running_max = running_max.max(e);
            }
            prev_hash = frame_hash(&frame).to_string();
            expected_seq += 1;
            offset += byte_len;
            end_segment_id = seg_id;
            end_offset = offset;
        }
        end_segment_id = seg_id;
        end_offset = data.len() as u64;
    }
    finish!(None)
}

/// excisedSegmentBytes：剔除 excision 区间后的段字节（纯读）。
pub fn excised_segment_bytes(
    dir: &Path,
    segment_id: u64,
    ranges: &[Excision],
) -> io::Result<Vec<u8>> {
    let data = fs::read(dir.join(segment_name(segment_id)))?;
    let mut sorted: Vec<&Excision> = ranges.iter().collect();
    sorted.sort_by_key(|r| r.start_offset);
    let mut out = Vec::new();
    let mut cursor = 0u64;
    for r in sorted {
        if r.start_offset > cursor {
            out.extend_from_slice(&data[cursor as usize..r.start_offset as usize]);
        }
        cursor = cursor.max(r.end_offset);
    }
    if (cursor as usize) < data.len() {
        out.extend_from_slice(&data[cursor as usize..]);
    }
    Ok(out)
}

/// exciseFrames：物理移除 excised 字节区间（临时文件 + rename + fsync）。
pub fn excise_frames(dir: &Path, excisions: &[Excision]) -> io::Result<()> {
    let mut by_segment: Vec<(u64, Vec<Excision>)> = Vec::new();
    for e in excisions {
        match by_segment.iter_mut().find(|(id, _)| *id == e.segment_id) {
            Some((_, list)) => list.push(e.clone()),
            None => by_segment.push((e.segment_id, vec![e.clone()])),
        }
    }
    for (seg_id, ranges) in by_segment {
        let seg_path = dir.join(segment_name(seg_id));
        let out = excised_segment_bytes(dir, seg_id, &ranges)?;
        let tmp = dir.join(format!(
            "{}.excise-tmp-{}",
            segment_name(seg_id),
            std::process::id()
        ));
        {
            let mut f = File::create(&tmp)?;
            f.write_all(&out)?;
            f.sync_all()?;
        }
        fs::rename(&tmp, &seg_path)?;
        File::open(dir)?.sync_all()?;
    }
    Ok(())
}

/// truncateTail：截断可截断尾（INCOMPLETE_TAIL / STALE_EPOCH_TAIL）。
pub fn truncate_tail(dir: &Path, segment_id: u64, offset: u64) -> io::Result<()> {
    let seg_path = dir.join(segment_name(segment_id));
    let f = OpenOptions::new().write(true).open(seg_path)?;
    f.set_len(offset)?;
    f.sync_all()
}

/// 从帧列表提取记录（恢复重放用）。
pub fn records_of(frames: &[Value]) -> Vec<Value> {
    frames
        .iter()
        .filter_map(|f| f.get("record").cloned())
        .collect()
}

/// 读段原始字节（测试/恢复工具）。
pub fn read_segment(dir: &Path, segment_id: u64) -> io::Result<Vec<u8>> {
    let mut f = File::open(dir.join(segment_name(segment_id)))?;
    f.seek(SeekFrom::Start(0))?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf)?;
    Ok(buf)
}

// ---- 测试（NAT-L1-08：WAL 四类注入 + excision/built-upon） ---------------------

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(tag: &str) -> PathBuf {
        let base = std::env::var_os("AETHER_TEST_TMP")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("aether-wal-test-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn frame_bytes(
        log_seq: u64,
        prev_hash: &str,
        epoch: Option<u64>,
        marker: &str,
    ) -> (Vec<u8>, String) {
        let record = json!({"kind": "decision", "commandId": marker, "actor": "owner", "type": "entity.rename",
            "fingerprint": "f", "status": "rejected", "code": "X", "message": marker,
            "baseRevision": 0, "permissionEpoch": 0});
        let epoch_v = epoch.map(|e| json!(e));
        let hash = compute_record_hash(prev_hash, &json!(log_seq), &record, epoch_v.as_ref());
        let mut frame = Map::new();
        frame.insert("logSeq".to_string(), json!(log_seq));
        frame.insert("prevHash".to_string(), Value::String(prev_hash.to_string()));
        frame.insert("recordHash".to_string(), Value::String(hash.clone()));
        if let Some(e) = epoch_v {
            frame.insert("epoch".to_string(), e);
        }
        frame.insert("record".to_string(), record);
        (encode_frame(&Value::Object(frame)), hash)
    }

    fn anchor() -> ScanAnchor {
        ScanAnchor {
            segment_id: 0,
            offset: 0,
            next_log_seq: 1,
            prev_hash: GENESIS_HASH.to_string(),
            epoch_floor: 0,
        }
    }

    fn write_seg(dir: &Path, seg: u64, bytes: &[u8]) {
        fs::write(dir.join(segment_name(seg)), bytes).unwrap();
    }

    #[test]
    fn nat_l1_08_incomplete_tail_truncates() {
        let dir = temp_dir("incomplete");
        let (f1, h1) = frame_bytes(1, GENESIS_HASH, Some(1), "a");
        let (f2, _) = frame_bytes(2, &h1, Some(1), "b");
        let mut data = f1.clone();
        data.extend_from_slice(&f2[..f2.len() / 2]);
        write_seg(&dir, 0, &data);
        let scan = scan_wal(&dir, &anchor());
        assert_eq!(scan.frames.len(), 1);
        let c = scan.corruption.expect("corruption");
        assert_eq!(c.class, "INCOMPLETE_TAIL");
        assert_eq!(c.offset, f1.len() as u64);
        truncate_tail(&dir, c.segment_id, c.offset).unwrap();
        let scan2 = scan_wal(&dir, &anchor());
        assert!(scan2.corruption.is_none());
        assert_eq!(scan2.frames.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_08_corrupted_record_blocks() {
        let dir = temp_dir("corrupt");
        let (mut f1, _) = frame_bytes(1, GENESIS_HASH, Some(1), "a");
        f1[10] ^= 0xff; // payload 内翻转 -> CRC 不符
        write_seg(&dir, 0, &f1);
        let scan = scan_wal(&dir, &anchor());
        assert_eq!(scan.frames.len(), 0);
        assert_eq!(scan.corruption.unwrap().class, "CORRUPTED_RECORD");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_08_chain_break_on_missing_frame() {
        let dir = temp_dir("chain");
        let (_, h1) = frame_bytes(1, GENESIS_HASH, Some(1), "a");
        let (f2, _) = frame_bytes(2, &h1, Some(1), "b");
        write_seg(&dir, 0, &f2); // 首帧缺失：seq/prevHash 均不符
        let scan = scan_wal(&dir, &anchor());
        assert_eq!(scan.frames.len(), 0);
        assert_eq!(scan.corruption.unwrap().class, "CHAIN_OR_SEQUENCE_BREAK");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_08_stale_epoch_tail_truncates() {
        let dir = temp_dir("stale");
        let (f1, h1) = frame_bytes(1, GENESIS_HASH, Some(2), "a");
        let (f2, _) = frame_bytes(2, &h1, Some(1), "stale");
        let mut data = f1.clone();
        data.extend_from_slice(&f2);
        write_seg(&dir, 0, &data);
        let scan = scan_wal(&dir, &anchor());
        assert_eq!(scan.frames.len(), 1);
        let c = scan.corruption.expect("corruption");
        assert_eq!(c.class, "STALE_EPOCH_TAIL");
        truncate_tail(&dir, c.segment_id, c.offset).unwrap();
        let scan2 = scan_wal(&dir, &anchor());
        assert!(scan2.corruption.is_none());
        assert_eq!(scan2.frames.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_08_stale_non_final_segment_is_chain_break() {
        let dir = temp_dir("stale-nonfinal");
        let (f1, h1) = frame_bytes(1, GENESIS_HASH, Some(2), "a");
        let (f2, _) = frame_bytes(2, &h1, Some(1), "stale");
        let mut data = f1;
        data.extend_from_slice(&f2);
        write_seg(&dir, 0, &data);
        let (f3, _) = frame_bytes(2, &h1, Some(2), "next-seg");
        write_seg(&dir, 1, &f3);
        let scan = scan_wal(&dir, &anchor());
        assert_eq!(scan.corruption.unwrap().class, "CHAIN_OR_SEQUENCE_BREAK");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_08_incomplete_non_final_segment_is_chain_break() {
        let dir = temp_dir("incomplete-nonfinal");
        let (f1, h1) = frame_bytes(1, GENESIS_HASH, Some(1), "a");
        let (f2, _) = frame_bytes(2, &h1, Some(1), "b");
        let mut data = f1;
        data.extend_from_slice(&f2[..6]);
        write_seg(&dir, 0, &data);
        write_seg(&dir, 1, &f2);
        let scan = scan_wal(&dir, &anchor());
        assert_eq!(scan.corruption.unwrap().class, "CHAIN_OR_SEQUENCE_BREAK");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_08_bypass_excision_keeps_successor() {
        let dir = temp_dir("bypass");
        let (f1, h1) = frame_bytes(1, GENESIS_HASH, Some(2), "a");
        let (fs_, _) = frame_bytes(2, &h1, Some(1), "stale");
        let (f2, _) = frame_bytes(2, &h1, Some(2), "successor");
        let mut data = f1;
        data.extend_from_slice(&fs_);
        data.extend_from_slice(&f2);
        write_seg(&dir, 0, &data);
        let scan = scan_wal(&dir, &anchor());
        assert!(scan.corruption.is_none(), "{:?}", scan.corruption);
        assert_eq!(scan.frames.len(), 2);
        assert_eq!(scan.excisions.len(), 1);
        assert_eq!(scan.excisions[0].class, "STALE_EPOCH_EXCISED");
        assert_eq!(scan.excisions[0].epoch, 1);
        excise_frames(&dir, &scan.excisions).unwrap();
        let scan2 = scan_wal(&dir, &anchor());
        assert!(scan2.corruption.is_none());
        assert!(scan2.excisions.is_empty());
        assert_eq!(scan2.frames.len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nat_l1_08_built_upon_stale_accepted_as_history() {
        let dir = temp_dir("built-upon");
        let (f1, h1) = frame_bytes(1, GENESIS_HASH, Some(2), "a");
        let (fs_, hs) = frame_bytes(2, &h1, Some(1), "stale");
        let (f2, _) = frame_bytes(3, &hs, Some(2), "successor");
        let mut data = f1;
        data.extend_from_slice(&fs_);
        data.extend_from_slice(&f2);
        write_seg(&dir, 0, &data);
        let scan = scan_wal(&dir, &anchor());
        assert!(scan.corruption.is_none(), "{:?}", scan.corruption);
        assert_eq!(scan.frames.len(), 3);
        assert_eq!(scan.accepted_stale_history.len(), 1);
        assert_eq!(scan.accepted_stale_history[0].epoch, 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_epochless_prefix_accepted_then_regression_is_stale() {
        let dir = temp_dir("legacy");
        let (f1, h1) = frame_bytes(1, GENESIS_HASH, None, "legacy");
        let (f2, h2) = frame_bytes(2, &h1, Some(1), "epoch1");
        let (f3, _) = frame_bytes(3, &h2, None, "legacy-after");
        let mut data = f1;
        data.extend_from_slice(&f2);
        data.extend_from_slice(&f3);
        write_seg(&dir, 0, &data);
        let scan = scan_wal(&dir, &anchor());
        assert_eq!(scan.frames.len(), 2);
        assert_eq!(scan.corruption.unwrap().class, "STALE_EPOCH_TAIL");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn writer_rotation_and_anchor_scan() {
        let dir = temp_dir("rotate");
        let mut w = FileWalWriter::open(
            &dir,
            WalStart {
                segment_id: 0,
                offset: 0,
                last_log_seq: 0,
                last_hash: GENESIS_HASH.to_string(),
                epoch: 3,
            },
            300, // 小段触发轮转
        )
        .unwrap();
        for i in 0..5 {
            w.append(
                &json!({"kind": "decision", "commandId": format!("c{i}"), "actor": "owner",
                "type": "entity.rename", "fingerprint": "f", "status": "rejected", "code": "X",
                "message": "m", "baseRevision": 0, "permissionEpoch": 0}),
            )
            .unwrap();
        }
        assert!(
            w.segment_id >= 1,
            "expected rotation, segment {}",
            w.segment_id
        );
        let scan = scan_wal(&dir, &anchor());
        assert!(scan.corruption.is_none(), "{:?}", scan.corruption);
        assert_eq!(scan.frames.len(), 5);
        assert_eq!(scan.last_log_seq, 5);
        // 从锚点续扫：只取后续帧。
        let scan2 = scan_wal(
            &dir,
            &ScanAnchor {
                segment_id: 0,
                offset: 0,
                next_log_seq: 4,
                prev_hash: scan.frames[2]
                    .get("recordHash")
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_string(),
                epoch_floor: 0,
            },
        );
        // 锚点 offset=0 但 nextLogSeq=4：首帧 seq 不符 -> CHAIN（锚点须自洽，属调用方责任）。
        assert_eq!(scan2.corruption.unwrap().class, "CHAIN_OR_SEQUENCE_BREAK");
        let _ = fs::remove_dir_all(&dir);
    }
}
