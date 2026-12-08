//! Voxel 域加载深校验（TS `voxel.ts` validateVoxelDatabase /
//! decodeChunk / seedFingerprint / chunkChecksum /
//! validateChunkRecord / validateVoxelWorld /
//! validateVoxelWorldComponent 逐字镜像）。

use aether_core_types::{sha256_hex, Value};
use std::collections::HashSet;

use super::{arr, get, is_int, js_entries, js_str, num};

#[derive(Clone, Debug)]
pub struct VoxelIssue {
    pub code: &'static str,
    pub message: String,
}

fn issue(code: &'static str, message: String) -> VoxelIssue {
    VoxelIssue { code, message }
}

const SEED_MISMATCH: &str = "VOX_SEED_MISMATCH";
const VERSION_UNSUPPORTED: &str = "VOX_VERSION_UNSUPPORTED";
const CHECKSUM_MISMATCH: &str = "VOX_CHECKSUM_MISMATCH";
const COORDINATE_OUT_OF_RANGE: &str = "VOX_COORDINATE_OUT_OF_RANGE";
const BLOCK_NOT_IN_PALETTE: &str = "VOX_BLOCK_NOT_IN_PALETTE";
const PAYLOAD_LENGTH: &str = "VOX_PAYLOAD_LENGTH";
const NOT_INITIALIZED: &str = "VOX_NOT_INITIALIZED";
const INVALID_DATABASE: &str = "VOX_INVALID_DATABASE";
const INVALID_STATE: &str = "VOX_INVALID_STATE";
const MALFORMED_PAYLOAD: &str = "VOX_MALFORMED_PAYLOAD";
const DUPLICATE_ID: &str = "VOX_DUPLICATE_ID";

const CHUNK_VOLUME: usize = 4096;
const VOXEL_FORMAT_VERSION: i64 = 1;
const MAX_CHUNK_COORD: i64 = 1_000_000;
const MAX_BLOCK_DEFS: usize = 512;

fn is_record(v: &Value) -> bool {
    v.is_object()
}

fn check_bounded_int(
    errors: &mut Vec<VoxelIssue>,
    field: &str,
    v: Option<&Value>,
    min: f64,
    max: f64,
) {
    match v {
        Some(Value::Number(n)) => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            if f.is_nan() {
                errors.push(issue(INVALID_DATABASE, format!("{field} must not be NaN")));
            } else if !f.is_finite() {
                errors.push(issue(INVALID_DATABASE, format!("{field} must be finite")));
            } else if f.fract() != 0.0 || f < min || f > max {
                errors.push(issue(
                    INVALID_DATABASE,
                    format!(
                        "{field} {} outside integer range {}..{}",
                        super::js_num(f),
                        super::js_num(min),
                        super::js_num(max)
                    ),
                ));
            }
        }
        _ => errors.push(issue(INVALID_DATABASE, format!("{field} must be a number"))),
    }
}

fn color_ok(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

pub fn validate_voxel_database(raw: &Value) -> Vec<VoxelIssue> {
    let mut errors: Vec<VoxelIssue> = Vec::new();
    if !is_record(raw) {
        return vec![issue(
            INVALID_DATABASE,
            "voxel database must be an object".to_string(),
        )];
    }
    let db = raw;
    check_bounded_int(&mut errors, "seed", get(db, "seed"), 0.0, 4294967295.0);
    check_bounded_int(
        &mut errors,
        "generatorVersion",
        get(db, "generatorVersion"),
        1.0,
        999.0,
    );
    if is_int(get(db, "generatorVersion")) && super::int_of(get(db, "generatorVersion")) != 1 {
        errors.push(issue(
            VERSION_UNSUPPORTED,
            format!(
                "generatorVersion {} is not supported (supported: {})",
                js_str(get(db, "generatorVersion")),
                "1"
            ),
        ));
    }
    check_bounded_int(
        &mut errors,
        "baseHeight",
        get(db, "baseHeight"),
        -512.0,
        2048.0,
    );
    check_bounded_int(&mut errors, "amplitude", get(db, "amplitude"), 0.0, 512.0);
    check_bounded_int(&mut errors, "seaLevel", get(db, "seaLevel"), -512.0, 2048.0);
    check_bounded_int(&mut errors, "biomeScale", get(db, "biomeScale"), 1.0, 512.0);
    if !matches!(get(db, "blocks"), Some(Value::Array(_))) {
        errors.push(issue(
            INVALID_DATABASE,
            "blocks must be an array".to_string(),
        ));
        return errors;
    }
    let blocks = arr(get(db, "blocks"));
    if blocks.is_empty() || blocks.len() > MAX_BLOCK_DEFS {
        errors.push(issue(
            INVALID_DATABASE,
            format!("blocks count {} outside 1..{MAX_BLOCK_DEFS}", blocks.len()),
        ));
    }
    let mut seen: HashSet<i64> = HashSet::new();
    let mut has_air = false;
    for (i, b) in blocks.iter().enumerate() {
        if !is_record(b) {
            errors.push(issue(
                INVALID_DATABASE,
                format!("blocks[{i}] must be an object"),
            ));
            continue;
        }
        let label = if is_int(get(b, "id")) {
            format!("block {}", js_str(get(b, "id")))
        } else {
            format!("blocks[{i}]")
        };
        check_bounded_int(
            &mut errors,
            &format!("{label} id"),
            get(b, "id"),
            0.0,
            65535.0,
        );
        if is_int(get(b, "id")) {
            let id = super::int_of(get(b, "id"));
            if seen.contains(&id) {
                errors.push(issue(DUPLICATE_ID, format!("duplicate block id {id}")));
            }
            seen.insert(id);
            if id == 0 {
                has_air = true;
            }
        }
        let name_ok = matches!(get(b, "name"), Some(Value::String(s)) if !s.is_empty() && s.chars().count() <= 64);
        if !name_ok {
            errors.push(issue(
                INVALID_DATABASE,
                format!("{label} name must be a non-empty string of at most 64 characters"),
            ));
        }
        if !matches!(get(b, "solid"), Some(Value::Bool(_))) {
            errors.push(issue(
                INVALID_DATABASE,
                format!("{label} solid must be a boolean"),
            ));
        }
        if let Some(t) = get(b, "transparent") {
            if !matches!(t, Value::Bool(_)) {
                errors.push(issue(
                    INVALID_DATABASE,
                    format!("{label} transparent must be a boolean when present"),
                ));
            }
        }
        let color_ok_flag = matches!(get(b, "color"), Some(Value::String(s)) if color_ok(s));
        if !color_ok_flag {
            errors.push(issue(
                INVALID_DATABASE,
                format!("{label} color must be a '#rrggbb' string"),
            ));
        }
        if num(get(b, "id")) == 0.0 && get(b, "solid") == Some(&Value::Bool(true)) {
            errors.push(issue(
                INVALID_DATABASE,
                "block 0 (air) must not be solid".to_string(),
            ));
        }
    }
    if !has_air {
        errors.push(issue(
            INVALID_DATABASE,
            "blocks must include id 0 (air)".to_string(),
        ));
    }
    errors
}

// ---- chunk codec (decode path) ----

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64_value(c: u8) -> Option<u32> {
    B64_ALPHABET.iter().position(|&x| x == c).map(|p| p as u32)
}

fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i] as u32;
        let b1 = if i + 1 < bytes.len() {
            bytes[i + 1] as u32
        } else {
            0
        };
        let b2 = if i + 2 < bytes.len() {
            bytes[i + 2] as u32
        } else {
            0
        };
        out.push(B64_ALPHABET[(b0 >> 2) as usize] as char);
        out.push(B64_ALPHABET[(((b0 & 3) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < bytes.len() {
            out.push(B64_ALPHABET[(((b1 & 15) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < bytes.len() {
            out.push(B64_ALPHABET[(b2 & 63) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn base64_decode_strict(data: &str) -> Option<Vec<u8>> {
    let bytes = data.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return None;
    }
    let pad = if data.ends_with("==") {
        2
    } else if data.ends_with('=') {
        1
    } else {
        0
    };
    let body = &bytes[..bytes.len() - pad];
    for &ch in body {
        b64_value(ch)?;
    }
    let out_len = (bytes.len() / 4) * 3 - pad;
    let mut out: Vec<u8> = Vec::with_capacity(out_len);
    let mut i = 0;
    while i < bytes.len() {
        let c0 = b64_value(bytes[i])?;
        let c1 = b64_value(bytes[i + 1])?;
        let c2 = if bytes[i + 2] == b'=' {
            0
        } else {
            b64_value(bytes[i + 2])?
        };
        let c3 = if bytes[i + 3] == b'=' {
            0
        } else {
            b64_value(bytes[i + 3])?
        };
        if out.len() < out_len {
            out.push(((c0 << 2) | (c1 >> 4)) as u8);
        }
        if out.len() < out_len {
            out.push((((c1 & 15) << 4) | (c2 >> 2)) as u8);
        }
        if out.len() < out_len {
            out.push((((c2 & 3) << 6) | c3) as u8);
        }
        i += 4;
    }
    if base64_encode(&out) != data {
        return None;
    }
    Some(out)
}

fn palette_bits(palette_size: usize) -> u32 {
    let mut bits = 0u32;
    while (1usize << bits) < palette_size {
        bits += 1;
    }
    bits
}

fn chunk_payload_bytes(palette_size: usize) -> usize {
    (CHUNK_VOLUME * palette_bits(palette_size) as usize).div_ceil(8)
}

fn decode_chunk(palette: &[Value], data: &Value) -> Result<Vec<u16>, VoxelIssue> {
    if palette.is_empty() || palette.len() > 65536 {
        return Err(issue(
            MALFORMED_PAYLOAD,
            "palette must be a non-empty array".to_string(),
        ));
    }
    let mut ids: Vec<u16> = Vec::with_capacity(palette.len());
    for (i, idv) in palette.iter().enumerate() {
        if !is_int(Some(idv)) || num(Some(idv)) < 0.0 || num(Some(idv)) > 65535.0 {
            return Err(issue(
                MALFORMED_PAYLOAD,
                format!(
                    "palette[{i}] must be an integer 0..65535, got {}",
                    js_str(Some(idv))
                ),
            ));
        }
        let id = super::int_of(Some(idv)) as u16;
        if i > 0 && id <= ids[i - 1] {
            return Err(issue(
                MALFORMED_PAYLOAD,
                "palette must be strictly ascending (canonical encoding)".to_string(),
            ));
        }
        ids.push(id);
    }
    let Some(data_str) = data.as_str() else {
        return Err(issue(
            MALFORMED_PAYLOAD,
            "data must be a base64 string".to_string(),
        ));
    };
    let Some(bytes) = base64_decode_strict(data_str) else {
        return Err(issue(
            MALFORMED_PAYLOAD,
            "data is not canonical base64".to_string(),
        ));
    };
    let expected_bytes = chunk_payload_bytes(ids.len());
    if bytes.len() != expected_bytes {
        return Err(issue(
            PAYLOAD_LENGTH,
            format!(
                "payload is {} bytes, expected {} for palette size {}",
                bytes.len(),
                expected_bytes,
                ids.len()
            ),
        ));
    }
    let bits = palette_bits(ids.len());
    let mut out = vec![0u16; CHUNK_VOLUME];
    if bits == 0 {
        out.fill(ids[0]);
        return Ok(out);
    }
    let mask: u32 = (1 << bits) - 1;
    let mut acc: u32 = 0;
    let mut acc_bits: u32 = 0;
    let mut byte_pos: usize = 0;
    for (i, slot) in out.iter_mut().enumerate() {
        while acc_bits < bits {
            acc |= (bytes[byte_pos] as u32) << acc_bits;
            byte_pos += 1;
            acc_bits += 8;
        }
        let idx = acc & mask;
        acc >>= bits;
        acc_bits -= bits;
        if idx as usize >= ids.len() {
            return Err(issue(
                BLOCK_NOT_IN_PALETTE,
                format!(
                    "palette index {idx} at cell {i} outside palette size {}",
                    ids.len()
                ),
            ));
        }
        *slot = ids[idx as usize];
    }
    if acc != 0 {
        return Err(issue(
            MALFORMED_PAYLOAD,
            "trailing payload bits must be zero (canonical encoding)".to_string(),
        ));
    }
    Ok(out)
}

// ---- fingerprints / checksums ----

fn seed_fingerprint(db: &Value) -> String {
    let mut blocks: Vec<&Value> = arr(get(db, "blocks")).iter().collect();
    blocks.sort_by_key(|b| super::int_of(get(b, "id")));
    let joined = blocks
        .iter()
        .map(|b| {
            format!(
                "{}:{}:{}:{}:{}",
                js_str(get(b, "id")),
                js_str(get(b, "name")),
                if get(b, "solid") == Some(&Value::Bool(true)) {
                    1
                } else {
                    0
                },
                if get(b, "transparent") == Some(&Value::Bool(true)) {
                    1
                } else {
                    0
                },
                js_str(get(b, "color")).to_lowercase()
            )
        })
        .collect::<Vec<_>>()
        .join(";");
    sha256_hex(
        format!(
            "voxdb1|seed={}|gv={}|base={}|amp={}|sea={}|biome={}|blocks={}",
            js_str(get(db, "seed")),
            js_str(get(db, "generatorVersion")),
            js_str(get(db, "baseHeight")),
            js_str(get(db, "amplitude")),
            js_str(get(db, "seaLevel")),
            js_str(get(db, "biomeScale")),
            joined
        )
        .as_bytes(),
    )
}

fn chunk_checksum(record: &Value) -> String {
    let palette_join = arr(get(record, "palette"))
        .iter()
        .map(|v| js_str(Some(v)))
        .collect::<Vec<_>>()
        .join(",");
    sha256_hex(
        format!(
            "voxchunk1|{},{},{}|{}|v={}|palette={}|data={}",
            js_str(get(record, "cx")),
            js_str(get(record, "cy")),
            js_str(get(record, "cz")),
            js_str(get(record, "seedFingerprint")),
            js_str(get(record, "version")),
            palette_join,
            js_str(get(record, "data"))
        )
        .as_bytes(),
    )
}

fn is_valid_chunk_coord(cx: Option<&Value>, cy: Option<&Value>, cz: Option<&Value>) -> bool {
    is_int(cx)
        && is_int(cy)
        && is_int(cz)
        && super::int_of(cx).abs() <= MAX_CHUNK_COORD
        && super::int_of(cy).abs() <= MAX_CHUNK_COORD
        && super::int_of(cz).abs() <= MAX_CHUNK_COORD
}

pub fn validate_chunk_record(record: &Value, db: &Value) -> Vec<VoxelIssue> {
    let mut errors: Vec<VoxelIssue> = Vec::new();
    let db_issues = validate_voxel_database(db);
    if !db_issues.is_empty() {
        return db_issues;
    }
    if !is_record(record) {
        return vec![issue(
            INVALID_STATE,
            "chunk record must be an object".to_string(),
        )];
    }
    let r = record;
    let label = format!(
        "chunk ({}, {}, {})",
        js_str(get(r, "cx")),
        js_str(get(r, "cy")),
        js_str(get(r, "cz"))
    );
    if !is_valid_chunk_coord(get(r, "cx"), get(r, "cy"), get(r, "cz")) {
        errors.push(issue(
            COORDINATE_OUT_OF_RANGE,
            format!("{label} coordinate outside +/-{MAX_CHUNK_COORD}"),
        ));
    }
    if num(get(r, "version")) != VOXEL_FORMAT_VERSION as f64
        || !matches!(get(r, "version"), Some(Value::Number(_)))
    {
        errors.push(issue(
            VERSION_UNSUPPORTED,
            format!(
                "{label} version {} is not supported (expected {VOXEL_FORMAT_VERSION})",
                js_str(get(r, "version"))
            ),
        ));
    }
    if get(r, "seedFingerprint").and_then(|v| v.as_str()) != Some(seed_fingerprint(db).as_str()) {
        errors.push(issue(
            SEED_MISMATCH,
            format!("{label} seed fingerprint does not match the world database"),
        ));
    }
    let world_ids: HashSet<i64> = arr(get(db, "blocks"))
        .iter()
        .filter(|b| is_int(get(b, "id")))
        .map(|b| super::int_of(get(b, "id")))
        .collect();
    let palette = get(r, "palette");
    let mut palette_shape_ok = matches!(palette, Some(Value::Array(a)) if !a.is_empty());
    if !palette_shape_ok {
        errors.push(issue(
            MALFORMED_PAYLOAD,
            format!("{label} palette must be a non-empty array"),
        ));
    } else {
        let pal = arr(palette);
        for (i, idv) in pal.iter().enumerate() {
            if !is_int(Some(idv)) || num(Some(idv)) < 0.0 || num(Some(idv)) > 65535.0 {
                errors.push(issue(
                    MALFORMED_PAYLOAD,
                    format!(
                        "{label} palette[{i}] must be an integer 0..65535, got {}",
                        js_str(Some(idv))
                    ),
                ));
                palette_shape_ok = false;
            } else if !world_ids.contains(&super::int_of(Some(idv))) {
                errors.push(issue(
                    BLOCK_NOT_IN_PALETTE,
                    format!(
                        "{label} palette id {} is not in the world palette",
                        js_str(Some(idv))
                    ),
                ));
            }
            if i > 0
                && is_int(Some(idv))
                && is_int(Some(&pal[i - 1]))
                && super::int_of(Some(idv)) <= super::int_of(Some(&pal[i - 1]))
            {
                errors.push(issue(
                    MALFORMED_PAYLOAD,
                    format!("{label} palette must be strictly ascending (canonical encoding)"),
                ));
                palette_shape_ok = false;
            }
        }
    }
    match get(r, "data") {
        Some(Value::String(_)) => {
            if palette_shape_ok {
                let pal = arr(palette);
                let data = get(r, "data").expect("string checked");
                if let Err(decoded) = decode_chunk(pal, data) {
                    errors.push(issue(
                        decoded.code,
                        format!("{label} payload rejected: {}", decoded.message),
                    ));
                }
            }
        }
        _ => errors.push(issue(
            MALFORMED_PAYLOAD,
            format!("{label} data must be a base64 string"),
        )),
    }
    let checksum_ok = matches!(get(r, "checksum"), Some(Value::String(s)) if s.len() == 64 && s.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)));
    if !checksum_ok {
        errors.push(issue(
            CHECKSUM_MISMATCH,
            format!("{label} checksum must be a 64-character lowercase hex SHA-256"),
        ));
    } else if is_int(get(r, "cx"))
        && is_int(get(r, "cy"))
        && is_int(get(r, "cz"))
        && matches!(get(r, "seedFingerprint"), Some(Value::String(_)))
        && is_int(get(r, "version"))
        && matches!(get(r, "palette"), Some(Value::Array(_)))
        && matches!(get(r, "data"), Some(Value::String(_)))
        && get(r, "checksum").and_then(|v| v.as_str()) != Some(chunk_checksum(r).as_str())
    {
        errors.push(issue(
            CHECKSUM_MISMATCH,
            format!("{label} checksum does not match its fields"),
        ));
    }
    errors
}

fn parse_chunk_key(key: &str) -> Option<(i64, i64, i64)> {
    let parts: Vec<&str> = key.split(',').collect();
    if parts.len() != 3 {
        return None;
    }
    let mut nums = [0i64; 3];
    for (i, p) in parts.iter().enumerate() {
        let digits = p.strip_prefix('-').unwrap_or(p);
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let n: i64 = p.parse().ok()?;
        // String(n) === p（拒绝 "01"、"-0"、超安全整数）
        if n.to_string() != *p {
            return None;
        }
        nums[i] = n;
    }
    Some((nums[0], nums[1], nums[2]))
}

pub fn validate_voxel_world(world: &Value) -> Vec<VoxelIssue> {
    if !is_record(world) {
        return vec![issue(
            INVALID_STATE,
            "voxel world must be an object".to_string(),
        )];
    }
    let w = world;
    match get(w, "database") {
        None | Some(Value::Null) => {
            return vec![issue(
                NOT_INITIALIZED,
                "voxel world has no database".to_string(),
            )];
        }
        _ => {}
    }
    let db = get(w, "database").expect("checked").clone();
    let errors_db = validate_voxel_database(&db);
    if !errors_db.is_empty() {
        return errors_db;
    }
    if !matches!(get(w, "chunks"), Some(Value::Object(_))) {
        return vec![issue(
            INVALID_STATE,
            "voxel world chunks must be an object keyed by chunk key".to_string(),
        )];
    }
    let mut errors: Vec<VoxelIssue> = Vec::new();
    if let Some(Value::Object(chunks)) = get(w, "chunks") {
        for (key, record) in js_entries(chunks) {
            let Some(parsed) = parse_chunk_key(key) else {
                errors.push(issue(
                    INVALID_STATE,
                    format!("chunk key '{key}' is not a valid \"cx,cy,cz\" key"),
                ));
                continue;
            };
            let coords_match = is_record(record)
                && num(get(record, "cx")) == parsed.0 as f64
                && matches!(get(record, "cx"), Some(Value::Number(_)))
                && num(get(record, "cy")) == parsed.1 as f64
                && matches!(get(record, "cy"), Some(Value::Number(_)))
                && num(get(record, "cz")) == parsed.2 as f64
                && matches!(get(record, "cz"), Some(Value::Number(_)));
            if !coords_match {
                errors.push(issue(
                    INVALID_STATE,
                    format!("chunk record under key '{key}' does not carry matching coordinates"),
                ));
                continue;
            }
            for iss in validate_chunk_record(record, &db) {
                errors.push(issue(iss.code, format!("chunk '{key}': {}", iss.message)));
            }
        }
    }
    let last_step = get(w, "lastSessionStep");
    if let Some(ls) = last_step {
        if !is_int(Some(ls)) || super::int_of(Some(ls)) < 0 {
            errors.push(issue(
                INVALID_STATE,
                format!(
                    "lastSessionStep must be a non-negative integer, got {}",
                    js_str(Some(ls))
                ),
            ));
        }
    }
    if let Some(applied) = get(w, "appliedEdits") {
        if !is_record(applied) {
            errors.push(issue(
                INVALID_STATE,
                "appliedEdits must be an object keyed by editId".to_string(),
            ));
        } else if let Value::Object(m) = applied {
            let entries = js_entries(m);
            if !entries.is_empty() && last_step.is_none() {
                errors.push(issue(
                    INVALID_STATE,
                    "appliedEdits carries receipts but lastSessionStep is absent".to_string(),
                ));
            }
            for (edit_id, step) in entries {
                if edit_id.is_empty() {
                    errors.push(issue(
                        INVALID_STATE,
                        "appliedEdits keys must be non-empty editIds".to_string(),
                    ));
                }
                let step_bad = !is_int(Some(step))
                    || super::int_of(Some(step)) < 0
                    || (is_int(last_step) && super::int_of(Some(step)) > super::int_of(last_step));
                if step_bad {
                    errors.push(issue(
                        INVALID_STATE,
                        format!(
                            "appliedEdits['{edit_id}'] step {} outside 0..{}",
                            js_str(Some(step)),
                            js_str(last_step)
                        ),
                    ));
                }
            }
        }
    }
    errors
}

pub fn validate_voxel_world_component(raw: &Value) -> Vec<VoxelIssue> {
    if !is_record(raw) {
        return vec![issue(
            INVALID_STATE,
            "VoxelWorld component must be an object".to_string(),
        )];
    }
    let mut issues: Vec<VoxelIssue> = Vec::new();
    if let Some(enabled) = get(raw, "enabled") {
        if !matches!(enabled, Value::Bool(_)) {
            issues.push(issue(
                INVALID_STATE,
                "VoxelWorld.enabled must be a boolean".to_string(),
            ));
        }
    }
    // TS: world = raw.world ?? null
    let world = get(raw, "world").filter(|w| !w.is_null());
    let Some(world) = world else {
        return issues;
    };
    if !is_record(world) {
        issues.push(issue(
            INVALID_STATE,
            "VoxelWorld.world must be an object or null".to_string(),
        ));
        return issues;
    }
    match get(world, "database") {
        None | Some(Value::Null) => {
            if let Some(Value::Object(chunks)) = get(world, "chunks") {
                if !chunks.is_empty() {
                    issues.push(issue(
                        INVALID_STATE,
                        "VoxelWorld carries edited chunk records without a database".to_string(),
                    ));
                }
            }
            if let Some(Value::Object(applied)) = get(world, "appliedEdits") {
                if !applied.is_empty() {
                    issues.push(issue(
                        INVALID_STATE,
                        "VoxelWorld carries session edit receipts without a database".to_string(),
                    ));
                }
            }
            if let Some(chunks) = get(world, "chunks") {
                if !is_record(chunks) {
                    issues.push(issue(
                        INVALID_STATE,
                        "VoxelWorld.chunks must be an object keyed by chunk key".to_string(),
                    ));
                }
            }
            return issues;
        }
        _ => {}
    }
    issues.extend(validate_voxel_world(world));
    issues
}
