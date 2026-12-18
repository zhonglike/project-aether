//! 场景/命令/信封 Rust 类型镜像 + canonical 序列化 + SHA-256/CRC32（与 TS hash.ts/serialize.ts 逐字等价实现目标）。无内部依赖；纯函数，金标向量主场。
//!
//! G15-A A2 核心类型层实现。TS 真实实现对齐源：
//! - `packages/engine-core/src/serialize.ts`（canonicalStringify / stateHash）
//! - `packages/engine-core/src/hash.ts`（SHA-256 / CRC32 IEEE）
//! - `packages/engine-core/src/delta.ts`（diffStates / applyDelta / invertDelta / deepEqual / getAtPath）
//! - 共享规范 `docs/g15a/CANONICAL_FLOAT_SPEC.md`（UTF-16 键序、浮点定版表、孤代理保留）
//!
//! 值表示：`serde_json::Value`（与 authority 层契约一致）。数字一律按
//! IEEE 754 binary64 语义处理（与 JS Number 一致）：canonical 输出经
//! [`js_number_to_string`] 逐字复现 ECMAScript `Number::toString`，
//! 不得用 Rust 默认格式化或 serde_json 的数字输出替代（serde_json 的
//! Ryu 输出记法与 JS 不同，如 `1e21` 对 `1e+21`，且其最短数字在
//! 精确中点情形与 JS 的最近偶数舍入有别，见 [`js_number_to_string`]）。
//!
//! 依赖边界由 `native/tools/check-deps.py` 自动检查：本 crate 无内部依赖。

/// 值域类型再导出：下游 crate（如 aether-scene）只依赖本 crate 即可
/// 使用同一 `Value`/`Map`/`Number` 类型，无需直连 serde_json
/// （依赖边界：scene 仅依赖 core-types，见 check-deps.py）。
pub use serde_json::{Map, Number, Value, Value as JsonValue};

/// 本 crate 的名称：供 workspace 冒烟与依赖图核对。
pub fn crate_name() -> &'static str {
    "aether-core-types"
}

// ===========================================================================
// SHA-256（hash.ts sha256Bytes 逐字移植）
// ===========================================================================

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

/// SHA-256 摘要字节（TS `sha256Bytes` 等价）。
pub fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (input.len() as u64).wrapping_mul(8);
    let padded_len = (input.len() + 9).div_ceil(64) * 64;
    let mut msg = vec![0u8; padded_len];
    msg[..input.len()].copy_from_slice(input);
    msg[input.len()] = 0x80;
    msg[padded_len - 8..padded_len - 4].copy_from_slice(&((bit_len >> 32) as u32).to_be_bytes());
    msg[padded_len - 4..].copy_from_slice(&(bit_len as u32).to_be_bytes());
    let mut w = [0u32; 64];
    for block in (0..padded_len).step_by(64) {
        for t in 0..16 {
            w[t] = u32::from_be_bytes([
                msg[block + t * 4],
                msg[block + t * 4 + 1],
                msg[block + t * 4 + 2],
                msg[block + t * 4 + 3],
            ]);
        }
        for t in 16..64 {
            let s0 = w[t - 15].rotate_right(7) ^ w[t - 15].rotate_right(18) ^ (w[t - 15] >> 3);
            let s1 = w[t - 2].rotate_right(17) ^ w[t - 2].rotate_right(19) ^ (w[t - 2] >> 10);
            w[t] = w[t - 16]
                .wrapping_add(s0)
                .wrapping_add(w[t - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for t in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[t])
                .wrapping_add(w[t]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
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
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// SHA-256 小写十六进制（TS `sha256Hex` 等价；字符串入参按 UTF-8 编码）。
pub fn sha256_hex(input: &[u8]) -> String {
    let digest = sha256_bytes(input);
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

// ===========================================================================
// CRC32 IEEE（hash.ts crc32 逐字移植，同表同算法）
// ===========================================================================

const CRC_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut n = 0usize;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xedb88320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
};

/// CRC32（IEEE 多项式，TS `crc32` 等价）。
pub fn crc32(input: &[u8]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for &b in input {
        c = CRC_TABLE[((c ^ b as u32) & 0xff) as usize] ^ (c >> 8);
    }
    c ^ 0xffff_ffff
}

// ===========================================================================
// JS 数字格式化（ECMAScript Number::toString / JSON.stringify 数字语义）
// ===========================================================================

/// 最短往返十进制有效数字：返回 (digits, n)，满足
/// `value = digits × 10^(n-k)`（k = digits 长度，`10^(n-1) ≤ value < 10^n`），
/// 且 digits 为 ECMAScript 选定的最短数字串（最近舍入、精确中点取偶数末位）。
///
/// 实现要点：Rust 的 `{}`/`{:e}` 最短输出在「精确中点」情形与 JS 不一致
/// （实测 124 万个随机 f64 中 48 例：Rust 取奇数末位、JS 取偶数末位，
/// 如 2053524661556322.25 → Rust `...22.3`、JS `...22.2`）。故用 Rust
/// 精确格式化 `{:.*e}`（正确最近舍入）逐位探最短位数，再对精确中点
/// 做偶数末位修正；修正后须复验往返相等才采纳（2 的幂下侧间距减半时
/// 下候选可能不往返，此时 JS 亦取上候选）。
fn shortest_digits(a: f64) -> (String, i32) {
    debug_assert!(a > 0.0 && a.is_finite());
    for prec in 0..=17usize {
        let s = format!("{:.*e}", prec, a);
        let back: f64 = s.parse().expect("formatted f64 must parse");
        if back != a {
            continue;
        }
        let (mant, exp_str) = s.split_once('e').expect("LowerExp contains e");
        let exp: i32 = exp_str.parse().expect("exponent parses");
        let mut digits: Vec<u8> = mant.bytes().filter(|b| *b != b'.').collect();
        // 精确中点检测：第 k+1 位（0 起 prec+1）恰为 '5' 且其后精确展开全零。
        let s2 = format!("{:.*e}", prec + 1, a);
        let d2: Vec<u8> = s2
            .split_once('e')
            .expect("LowerExp contains e")
            .0
            .bytes()
            .filter(|b| *b != b'.')
            .collect();
        if d2.last() == Some(&b'5') {
            // f64 精确十进制展开至多约 768 位有效数字，800 位精度格式化即精确值。
            let exact = format!("{:.800e}", a);
            let ed: Vec<u8> = exact
                .split_once('e')
                .expect("LowerExp contains e")
                .0
                .bytes()
                .filter(|b| *b != b'.')
                .collect();
            let beyond_zero = ed.iter().skip(prec + 2).all(|b| *b == b'0');
            if beyond_zero && digits.last().map(|d| (d - b'0') % 2 == 1).unwrap_or(false) {
                let mut cand = digits.clone();
                *cand.last_mut().expect("digits non-empty") -= 1;
                let cand_str = format!(
                    "{}e{}",
                    String::from_utf8(cand.clone()).expect("digits are ASCII"),
                    exp - prec as i32
                );
                if cand_str.parse::<f64>().expect("candidate parses") == a {
                    digits = cand;
                }
            }
        }
        while digits.len() > 1 && digits.last() == Some(&b'0') {
            digits.pop();
        }
        return (
            String::from_utf8(digits).expect("digits are ASCII"),
            exp + 1,
        );
    }
    unreachable!("17 significant digits always round-trip an f64")
}

/// JS `JSON.stringify` 的数字编码（ECMAScript `Number::toString(x, 10)`）：
/// NaN/±Infinity → `"null"`；±0 → `"0"`；`1e-6 ≤ |x| < 1e21` 定点记法；
/// 其余指数记法（正指数带 `+`、无前导零）。与 TS 逐向量一致
/// （见 `docs/g15a/CANONICAL_FLOAT_SPEC.md` §2 定版表）。
pub fn js_number_to_string(v: f64) -> String {
    if v.is_nan() || v.is_infinite() {
        return "null".to_string();
    }
    if v == 0.0 {
        return "0".to_string();
    }
    let sign = if v < 0.0 { "-" } else { "" };
    let (digits, n) = shortest_digits(v.abs());
    let k = digits.len() as i32;
    let mut out = String::with_capacity(digits.len() + 24);
    out.push_str(sign);
    if k <= n && n <= 21 {
        out.push_str(&digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        out.push_str(&digits[..n as usize]);
        out.push('.');
        out.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        if k == 1 {
            out.push_str(&digits);
        } else {
            out.push_str(&digits[..1]);
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        let e = n - 1;
        if e >= 0 {
            out.push('+');
        }
        out.push_str(&e.to_string());
    }
    out
}

// ===========================================================================
// canonical 序列化（serialize.ts canonicalStringify）
// ===========================================================================

/// 按 UTF-16 代码单元序比较两个键（JS `Object.keys().sort()` 默认序，
/// 规范 §1 定版）。与 UTF-8 字节序在星平面字符与 BMP 高位字符间有别：
/// `"\u{1F600}"`（首单元 0xD83D）排在 `"\uFFFD"` 之前。
fn cmp_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn write_json_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        // 数字按 f64 语义编码（JS Number 域）：u64/i64 存储经 as_f64 舍入，
        // 与 TS JSON.parse 的 f64 结果逐字一致（如 9007199254740993 → …992）。
        Value::Number(n) => out.push_str(&js_number_to_string(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => write_json_string(s, out),
        Value::Array(arr) => {
            out.push('[');
            for (i, v) in arr.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(v, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            // TS: Object.keys(obj).filter(k => obj[k] !== undefined).sort()
            // Value 域无 undefined（JSON 往返不产生），缺失键即不存在，无需过滤。
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| cmp_utf16(a, b));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json_string(k, out);
                out.push(':');
                write_canonical(&map[*k], out);
            }
            out.push('}');
        }
    }
}

/// canonical 序列化：对象键递归按 UTF-16 代码单元序排序的 JSON
/// （TS `canonicalStringify` 等价）。等值状态与插入序无关地同哈希。
pub fn canonical_stringify(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

/// JS 数组下标键判定（ECMAScript OrdinaryOwnPropertyKeys）：规范十进制
/// uint32 串且不等于 2^32-1（"01"/"+1"/"4294967295" 均非下标键）。
fn js_array_index_key(k: &str) -> Option<u32> {
    if k.is_empty() || (k.len() > 1 && k.starts_with('0')) {
        return None;
    }
    if !k.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: u32 = k.parse().ok()?;
    (n != u32::MAX).then_some(n)
}

fn write_js_json(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&js_number_to_string(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => write_json_string(s, out),
        Value::Array(arr) => {
            out.push('[');
            for (i, v) in arr.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_js_json(v, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            // JS 自有键序：数组下标键数值升序在前，其余字符串键插入序
            // （preserve_order 的 Map 迭代序即插入序）。
            let mut indexed: Vec<(u32, &String)> = Vec::new();
            let mut rest: Vec<&String> = Vec::new();
            for k in map.keys() {
                match js_array_index_key(k) {
                    Some(n) => indexed.push((n, k)),
                    None => rest.push(k),
                }
            }
            indexed.sort_by_key(|(n, _)| *n);
            out.push('{');
            for (i, k) in indexed.iter().map(|(_, k)| *k).chain(rest).enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json_string(k, out);
                out.push(':');
                write_js_json(&map[k], out);
            }
            out.push('}');
        }
    }
}

/// JS `JSON.stringify` 等价序列化（Value 域）：对象键序敏感——下标键
/// 升序在前、其余插入序，与 canonical 的递归排序不同。precondition
/// 对象等值（TS `JSON.stringify(a) === JSON.stringify(b)`）用此形，
/// 不得用 canonical 形替代（TD-050(5)）。
pub fn js_json_stringify(value: &Value) -> String {
    let mut out = String::new();
    write_js_json(value, &mut out);
    out
}

/// 状态哈希：SHA-256(canonical UTF-8 字节) 小写十六进制（TS `stateHash` 等价）。
pub fn state_hash(value: &Value) -> String {
    sha256_hex(canonical_stringify(value).as_bytes())
}

// ===========================================================================
// Delta（delta.ts 逐字移植）
// ===========================================================================

/// 状态增量操作（TS `DeltaOp`）。`op` 为 `"set"` 或 `"delete"`；
/// `set` 带 `value`，`delete` 的 `value` 为 `None`（JSON 形无 value 键）。
#[derive(Clone, Debug, PartialEq)]
pub struct DeltaOp {
    pub op: String,
    pub path: Vec<String>,
    pub value: Option<Value>,
}

impl DeltaOp {
    pub fn set(path: Vec<String>, value: Value) -> Self {
        DeltaOp {
            op: "set".to_string(),
            path,
            value: Some(value),
        }
    }

    pub fn delete(path: Vec<String>) -> Self {
        DeltaOp {
            op: "delete".to_string(),
            path,
            value: None,
        }
    }

    pub fn is_set(&self) -> bool {
        self.op == "set"
    }

    /// WAL 记录 JSON 形：`{"op":"set","path":[...],"value":...}` /
    /// `{"op":"delete","path":[...]}`（delete 无 value 键，与 TS 一致）。
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("op".to_string(), Value::String(self.op.clone()));
        m.insert(
            "path".to_string(),
            Value::Array(self.path.iter().map(|p| Value::String(p.clone())).collect()),
        );
        if let Some(v) = &self.value {
            m.insert("value".to_string(), v.clone());
        }
        Value::Object(m)
    }

    /// 从 WAL 记录 JSON 形解析；畸形（op 非 set/delete、path 非字符串数组、
    /// set 缺 value 键）返回 `None`。
    pub fn from_value(v: &Value) -> Option<DeltaOp> {
        let obj = v.as_object()?;
        let op = obj.get("op")?.as_str()?;
        if op != "set" && op != "delete" {
            return None;
        }
        let path_arr = obj.get("path")?.as_array()?;
        let mut path = Vec::with_capacity(path_arr.len());
        for seg in path_arr {
            path.push(seg.as_str()?.to_string());
        }
        let value = if op == "set" {
            Some(obj.get("value")?.clone())
        } else {
            None
        };
        Some(DeltaOp {
            op: op.to_string(),
            path,
            value,
        })
    }
}

/// 深相等（TS `deepEqual`）：数字按 f64 等值（`1` 与 `1.0` 相等、`-0 == 0`、
/// NaN 与自身不等——Value 域无 NaN，此为语义登记）；对象键集须相等且逐键深等；
/// 数组逐元素深等；类型不同即不等。
pub fn deep_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => {
            // TS: a === b（f64 等值）。u64/i64 存储先经 as_f64 归一，
            // 使 9007199254740993(u64) 与 9007199254740992(f64) 如 JS 般相等。
            match (x.as_f64(), y.as_f64()) {
                (Some(fx), Some(fy)) => fx == fy,
                _ => x == y,
            }
        }
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| deep_equal(u, v))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter().all(|(k, v)| match y.get(k) {
                    Some(w) => deep_equal(v, w),
                    None => false,
                })
        }
        _ => false,
    }
}

fn diff_into(before: &Value, after: &Value, path: &mut Vec<String>, ops: &mut Vec<DeltaOp>) {
    if deep_equal(before, after) {
        return;
    }
    if let (Value::Object(b), Value::Object(a)) = (before, after) {
        // TS: keys = Set([...Object.keys(before), ...Object.keys(after)]) 插入序。
        // preserve_order 下 Map 迭代序即插入序，与 TS 同序；无此特性时为
        // 排序序——apply 语义与顺序无关，WAL 记录哈希对帧内 record 原样
        // canonical（键排序）故跨运行时可验（A2 口径，见任务登记）。
        let mut keys: Vec<&String> = b.keys().collect();
        for k in a.keys() {
            if !b.contains_key(k) {
                keys.push(k);
            }
        }
        for k in keys {
            match (b.get(k), a.get(k)) {
                (Some(_), None) => {
                    let mut p = path.clone();
                    p.push(k.clone());
                    ops.push(DeltaOp::delete(p));
                }
                (None, Some(av)) => {
                    let mut p = path.clone();
                    p.push(k.clone());
                    ops.push(DeltaOp::set(p, av.clone()));
                }
                (Some(bv), Some(av)) => {
                    path.push(k.clone());
                    diff_into(bv, av, path, ops);
                    path.pop();
                }
                (None, None) => unreachable!("key from union"),
            }
        }
        return;
    }
    // 非双对象（含数组整体）：整值 set（TS 同）。
    ops.push(DeltaOp::set(path.clone(), after.clone()));
}

/// 计算把 `before` 变为 `after` 的增量（TS `diffStates`）：对象递归、
/// 数组整体 set、键消失为 delete、键新增为 set。
pub fn diff_states(before: &Value, after: &Value) -> Vec<DeltaOp> {
    let mut ops = Vec::new();
    diff_into(before, after, &mut Vec::new(), &mut ops);
    ops
}

/// 沿对象路径取值（TS `getAtPath`）：任一段非对象或键缺失即 `None`
/// （TS 返回 undefined）；空路径返回根自身。
pub fn get_at_path<'a>(root: &'a Value, path: &[String]) -> Option<&'a Value> {
    let mut cur = root;
    for seg in path {
        cur = cur.as_object()?.get(seg)?;
    }
    Some(cur)
}

fn apply_op_in_place(root: &mut Value, op: &DeltaOp) {
    // 调用方保证 path 非空且 root 为对象时才进入遍历；非对象根的
    // 非空路径 op 在此为 no-op（见 apply_delta 文档登记）。
    let Some(mut cur) = root.as_object_mut() else {
        return;
    };
    for seg in &op.path[..op.path.len() - 1] {
        // TS: if (!isRecord(cur[seg])) cur[seg] = {}
        let entry = cur
            .entry(seg.clone())
            .or_insert_with(|| Value::Object(Map::new()));
        if !entry.is_object() {
            *entry = Value::Object(Map::new());
        }
        cur = entry.as_object_mut().expect("just ensured object");
    }
    let last = op.path[op.path.len() - 1].clone();
    if op.is_set() {
        // TS set 的 value 恒存在；None 视为畸形 op，按 Null 落值以保持
        // 键存在（自产 delta 不会出现；from_value 已拦截）。
        cur.insert(last, op.value.clone().unwrap_or(Value::Null));
    } else {
        cur.remove(&last);
    }
}

/// 应用增量，返回新状态（TS `applyDelta`）：不修改入参。
/// 根路径 `set` 立即以该值替换全状态并忽略后续 op（TS 同）；
/// 根路径 `delete` 跳过。中间段非对象时以 `{}` 替换（TS 同）。
///
/// 登记差异：根为非对象且 op 路径非空时，TS 对数组根设置具名属性
/// （canonical/JSON 均不可见，净效果不变）、对原始值根抛 TypeError；
/// Rust 侧统一 no-op——SceneData 恒为对象，此路径不可达。
pub fn apply_delta(state: &Value, delta: &[DeltaOp]) -> Value {
    let mut root = state.clone();
    for op in delta {
        if op.path.is_empty() {
            if op.is_set() {
                return op.value.clone().unwrap_or(Value::Null);
            }
            continue;
        }
        apply_op_in_place(&mut root, op);
    }
    root
}

/// 原地应用增量（TS `applyDeltaInPlace`，恢复重放快路径）：
/// 根路径 op 一律跳过（含 set，与 TS 同）。
pub fn apply_delta_in_place(state: &mut Value, delta: &[DeltaOp]) {
    for op in delta {
        if op.path.is_empty() {
            continue;
        }
        apply_op_in_place(state, op);
    }
}

/// `delta` 相对其应用前状态 `before` 的逆增量（TS `invertDelta`）：
/// 逆序逐 op 还原原值；set 且原缺失 → delete。
///
/// 登记差异：delete 且原缺失时 TS 产出 `set undefined`（应用后键存在但
/// canonical 跳过）；Rust 无 undefined，产出 delete（应用为 no-op，
/// canonical 等价）。diff 产出的 delta 不会出现此情形。
pub fn invert_delta(before: &Value, delta: &[DeltaOp]) -> Vec<DeltaOp> {
    let mut inverse = Vec::with_capacity(delta.len());
    for op in delta.iter().rev() {
        let original = get_at_path(before, &op.path);
        if op.is_set() {
            match original {
                None => inverse.push(DeltaOp::delete(op.path.clone())),
                Some(v) => inverse.push(DeltaOp::set(op.path.clone(), v.clone())),
            }
        } else {
            match original {
                Some(v) => inverse.push(DeltaOp::set(op.path.clone(), v.clone())),
                None => inverse.push(DeltaOp::delete(op.path.clone())),
            }
        }
    }
    inverse
}

// ===========================================================================
// JSON 文本解析（JS JSON.parse 语义；孤代理保留的 canonical 文本路径）
// ===========================================================================

/// 内部 AST：字符串以 UTF-16 代码单元序列承载，保留孤代理
/// （规范 §3 定版：TS 保留孤代理且 canonical 输出 `\ud800` 转义形式；
/// Rust `String` 无法承载，故文本路径独立于 `Value`）。
enum JVal {
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
    Arr(Vec<JVal>),
    Obj(Vec<(Vec<u16>, JVal)>),
}

const MAX_JSON_DEPTH: usize = 1024;

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn err(&self, msg: &str) -> String {
        format!("{msg} at position {}", self.pos)
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    fn parse_value(&mut self, depth: usize) -> Result<JVal, String> {
        if depth > MAX_JSON_DEPTH {
            return Err(self.err("JSON nesting too deep"));
        }
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(depth),
            Some(b'[') => self.parse_array(depth),
            Some(b'"') => Ok(JVal::Str(self.parse_string()?)),
            Some(b't') => self.parse_literal("true", JVal::Bool(true)),
            Some(b'f') => self.parse_literal("false", JVal::Bool(false)),
            Some(b'n') => self.parse_literal("null", JVal::Null),
            Some(b'-' | b'0'..=b'9') => self.parse_number(),
            _ => Err(self.err("unexpected token")),
        }
    }

    fn parse_literal(&mut self, lit: &str, val: JVal) -> Result<JVal, String> {
        if self.bytes[self.pos..].starts_with(lit.as_bytes()) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(self.err("invalid literal"))
        }
    }

    fn parse_number(&mut self) -> Result<JVal, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        // int: 0 | [1-9][0-9]*
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(self.err("invalid number")),
        }
        // frac
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.err("invalid number"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        // exp
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.err("invalid number"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let token = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| self.err("invalid number"))?;
        // Rust f64 解析为最近偶数舍入：溢出 → ±Infinity，下溢 → 次正规/±0，
        // 与 JS JSON.parse 一致（规范 §2 解析规则）。
        let v: f64 = token.parse().map_err(|_| self.err("invalid number"))?;
        Ok(JVal::Num(v))
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        let mut v: u16 = 0;
        for _ in 0..4 {
            let b = self
                .peek()
                .ok_or_else(|| self.err("truncated \\u escape"))?;
            let digit = match b {
                b'0'..=b'9' => b - b'0',
                b'a'..=b'f' => b - b'a' + 10,
                b'A'..=b'F' => b - b'A' + 10,
                _ => return Err(self.err("invalid \\u escape")),
            };
            v = (v << 4) | digit as u16;
            self.pos += 1;
        }
        Ok(v)
    }

    fn parse_string(&mut self) -> Result<Vec<u16>, String> {
        // 入口 peek 为 '"'
        self.pos += 1;
        let mut units: Vec<u16> = Vec::new();
        loop {
            let b = self.peek().ok_or_else(|| self.err("unterminated string"))?;
            match b {
                b'"' => {
                    self.pos += 1;
                    return Ok(units);
                }
                b'\\' => {
                    self.pos += 1;
                    let e = self.peek().ok_or_else(|| self.err("unterminated escape"))?;
                    self.pos += 1;
                    match e {
                        b'"' => units.push('"' as u16),
                        b'\\' => units.push('\\' as u16),
                        b'/' => units.push('/' as u16),
                        b'b' => units.push(0x08),
                        b'f' => units.push(0x0c),
                        b'n' => units.push('\n' as u16),
                        b'r' => units.push('\r' as u16),
                        b't' => units.push('\t' as u16),
                        b'u' => {
                            let u = self.parse_hex4()?;
                            units.push(u);
                        }
                        _ => return Err(self.err("invalid escape")),
                    }
                }
                0x00..=0x1f => return Err(self.err("control character in string")),
                _ => {
                    // 原样 UTF-8 字符 → UTF-16 单元（输入为 &str，恒合法 UTF-8）
                    let rest = std::str::from_utf8(&self.bytes[self.pos..])
                        .map_err(|_| self.err("invalid UTF-8"))?;
                    let c = rest
                        .chars()
                        .next()
                        .ok_or_else(|| self.err("unterminated string"))?;
                    let mut buf = [0u16; 2];
                    units.extend_from_slice(c.encode_utf16(&mut buf));
                    self.pos += c.len_utf8();
                }
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<JVal, String> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JVal::Arr(items));
        }
        loop {
            items.push(self.parse_value(depth + 1)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JVal::Arr(items));
                }
                _ => return Err(self.err("expected ',' or ']'")),
            }
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<JVal, String> {
        self.pos += 1; // '{'
        let mut entries: Vec<(Vec<u16>, JVal)> = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JVal::Obj(entries));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(self.err("expected object key"));
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(self.err("expected ':'"));
            }
            self.pos += 1;
            let val = self.parse_value(depth + 1)?;
            // JS JSON.parse：重复键后值胜出（键位保持首次出现）。
            if let Some(slot) = entries.iter_mut().find(|(k, _)| *k == key) {
                slot.1 = val;
            } else {
                entries.push((key, val));
            }
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JVal::Obj(entries));
                }
                _ => return Err(self.err("expected ',' or '}'")),
            }
        }
    }
}

fn parse_jval(text: &str) -> Result<JVal, String> {
    let mut p = Parser {
        bytes: text.as_bytes(),
        pos: 0,
    };
    let v = p.parse_value(0)?;
    p.skip_ws();
    if p.pos != p.bytes.len() {
        return Err(p.err("trailing characters"));
    }
    Ok(v)
}

fn write_jstring(units: &[u16], out: &mut String) {
    out.push('"');
    let mut i = 0;
    while i < units.len() {
        let u = units[i];
        if (0xd800..0xdc00).contains(&u) {
            // 高代理：配对则解码为星平面字符原样输出；孤代理转义保留（规范 §3）。
            if i + 1 < units.len() && (0xdc00..0xe000).contains(&units[i + 1]) {
                let scalar =
                    0x10000 + (((u as u32) - 0xd800) << 10) + ((units[i + 1] as u32) - 0xdc00);
                out.push(char::from_u32(scalar).expect("valid surrogate pair"));
                i += 2;
            } else {
                out.push_str(&format!("\\u{u:04x}"));
                i += 1;
            }
        } else if (0xdc00..0xe000).contains(&u) {
            out.push_str(&format!("\\u{u:04x}"));
            i += 1;
        } else {
            let c = char::from_u32(u as u32).expect("BMP unit is a scalar");
            match c {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                '\u{08}' => out.push_str("\\b"),
                '\u{0c}' => out.push_str("\\f"),
                '\n' => out.push_str("\\n"),
                '\r' => out.push_str("\\r"),
                '\t' => out.push_str("\\t"),
                c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                c => out.push(c),
            }
            i += 1;
        }
    }
    out.push('"');
}

fn write_jcanonical(v: &JVal, out: &mut String) {
    match v {
        JVal::Null => out.push_str("null"),
        JVal::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        JVal::Num(n) => out.push_str(&js_number_to_string(*n)),
        JVal::Str(units) => write_jstring(units, out),
        JVal::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_jcanonical(item, out);
            }
            out.push(']');
        }
        JVal::Obj(entries) => {
            let mut sorted: Vec<&(Vec<u16>, JVal)> = entries.iter().collect();
            sorted.sort_by(|a, b| a.0.cmp(&b.0));
            out.push('{');
            for (i, (k, val)) in sorted.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_jstring(k, out);
                out.push(':');
                write_jcanonical(val, out);
            }
            out.push('}');
        }
    }
}

/// JSON 文本 → canonical 字符串（JS `canonicalStringify(JSON.parse(text))`
/// 等价，含孤代理保留与溢出数字 → `null`）。金标 `inputJson` 向量走此路径。
pub fn canonical_stringify_json_text(text: &str) -> Result<String, String> {
    let v = parse_jval(text)?;
    let mut out = String::new();
    write_jcanonical(&v, &mut out);
    Ok(out)
}

/// JSON 文本 → 状态哈希（canonical 文本路径的 SHA-256）。
pub fn state_hash_json_text(text: &str) -> Result<String, String> {
    Ok(sha256_hex(canonical_stringify_json_text(text)?.as_bytes()))
}

fn units_to_string(units: &[u16]) -> Result<String, String> {
    // TD-050(4)：Value 域（Rust String）无法承载孤代理。旧行为静默替换为
    // U+FFFD 会与 TS 的逐字保留静默分叉（同输入异哈希）；定版为具名
    // fail-closed 拒绝。逐字保真路径是 canonical 文本路径
    // （canonical_stringify_json_text），其输出与 TS 逐字一致。
    let mut s = String::new();
    let mut i = 0;
    while i < units.len() {
        let u = units[i];
        if (0xd800..0xdc00).contains(&u)
            && i + 1 < units.len()
            && (0xdc00..0xe000).contains(&units[i + 1])
        {
            let scalar = 0x10000 + (((u as u32) - 0xd800) << 10) + ((units[i + 1] as u32) - 0xdc00);
            s.push(char::from_u32(scalar).expect("valid surrogate pair"));
            i += 2;
        } else if (0xd800..0xe000).contains(&u) {
            return Err(format!(
                "lone surrogate U+{u:04X} in string: Value domain cannot represent it (fail-closed; canonical text path preserves it)"
            ));
        } else {
            s.push(char::from_u32(u as u32).expect("BMP unit is a scalar"));
            i += 1;
        }
    }
    Ok(s)
}

fn jval_to_value(v: JVal) -> Result<Value, String> {
    Ok(match v {
        JVal::Null => Value::Null,
        JVal::Bool(b) => Value::Bool(b),
        JVal::Num(n) => {
            // TD-050(1)：溢出文本（1e999）在 TS 内存域为 ±Infinity，canonical
            // 编码为 null（CANONICAL_FLOAT_SPEC §2 定版：canonical 层面
            // NaN/Infinity 与 null 不可区分）。Value 域以 Null 承载可使
            // 解析→canonical→哈希三一致；残留差异仅在算术语义
            // （如 incrementCounter 对溢出设置再增），登记于
            // docs/g15a/DEEP_VALIDATION_MATRIX.md §5。
            match Number::from_f64(n) {
                Some(num) => Value::Number(num),
                None => Value::Null,
            }
        }
        JVal::Str(units) => Value::String(units_to_string(&units)?),
        JVal::Arr(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(jval_to_value(item)?);
            }
            Value::Array(out)
        }
        JVal::Obj(entries) => {
            let mut map = Map::new();
            for (k, val) in entries {
                map.insert(units_to_string(&k)?, jval_to_value(val)?);
            }
            Value::Object(map)
        }
    })
}

/// JSON 文本 → `Value`（JS `JSON.parse` 语义：数字按 f64 舍入、
/// 重复键后值胜出）。TD-050 定版：孤代理具名 fail-closed 拒绝
/// （Value 域无法承载，禁止静默替换；文本 canonical 路径逐字保真）；
/// 溢出数字（`1e999`）映射为 `Null`（canonical 等价，见
/// CANONICAL_FLOAT_SPEC §2）；嵌套深度上限 [`MAX_JSON_DEPTH`]。
pub fn parse_json(text: &str) -> Result<Value, String> {
    jval_to_value(parse_jval(text)?)
}

// ===========================================================================
// 测试（NAT-L1-01 canonical 向量 / NAT-L1-02 指纹向量 / delta 往返）
// 金标来源：native/golden/a2-parity/vectors.json + TS 真实实现实测输出。
// ===========================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn v(json: &str) -> Value {
        parse_json(json).expect("test JSON parses")
    }

    // ---- NAT-L1-01: canonical 浮点向量（vectors.json inputBits） ----

    #[test]
    fn nat_l1_01_float_bit_vectors() {
        let cases: &[(u64, &str)] = &[
            (0x0000000000000000, "0"),
            (0x8000000000000000, "0"), // -0
            (0x3ff0000000000000, "1"),
            (0x3fb999999999999a, "0.1"),
            (0x3fd5555555555555, "0.3333333333333333"),
            (0x3fd3333333333334, "0.30000000000000004"),
            (0x400921fb54442d18, "3.141592653589793"),
            (0x444b1ae4d6e2ef50, "1e+21"),
            (0x444b1ae4d6e2ef4f, "999999999999999900000"),
            (0x3eb0c6f7a0b5ed8d, "0.000001"),
            (0x3e7ad7f29abcaf48, "1e-7"),
            (0x433fffffffffffff, "9007199254740991"),
            (0x0000000000000001, "5e-324"),
            (0x0010000000000000, "2.2250738585072014e-308"),
            (0x7fefffffffffffff, "1.7976931348623157e+308"),
            (0x7ff8000000000000, "null"), // NaN
            (0x7ff0000000000001, "null"), // NaN payload
            (0x7ff0000000000000, "null"), // +Inf
            (0xfff0000000000000, "null"), // -Inf
        ];
        for (bits, expected) in cases {
            assert_eq!(
                js_number_to_string(f64::from_bits(*bits)),
                *expected,
                "bits {bits:#x}"
            );
        }
    }

    #[test]
    fn nat_l1_01_float_text_vectors() {
        // vectors.json inputJson 数字向量（文本路径：溢出 → null、>2^53 舍入）
        let cases: &[(&str, &str)] = &[
            ("9007199254740993", "9007199254740992"),
            ("1e-320", "1e-320"),
            ("1e999", "null"),
            ("-1e999", "null"),
            ("1e-999", "0"),
            ("-1e-999", "0"),
            ("1.5e300", "1.5e+300"),
            ("123456789012345680000", "123456789012345680000"),
            ("123456789.123456789", "123456789.12345679"),
            ("0.1", "0.1"),
            ("1e21", "1e+21"),
            ("1e-7", "1e-7"),
            ("-0", "0"),
            ("5e-324", "5e-324"),
            ("1.7976931348623157e308", "1.7976931348623157e+308"),
        ];
        for (input, expected) in cases {
            assert_eq!(
                canonical_stringify_json_text(input).unwrap(),
                *expected,
                "input {input}"
            );
        }
    }

    #[test]
    fn nat_l1_01_float_tie_to_even() {
        // 精确中点：JS 取偶数末位（Rust 默认最短取奇数末位，须修正）。
        // 2053524661556322.25 精确可表示，17 位候选 …22.2 / …22.3 中点。
        assert_eq!(
            js_number_to_string(2_053_524_661_556_322.3),
            "2053524661556322.2"
        );
        assert_eq!(
            js_number_to_string(971_845_477_362_647.3),
            "971845477362647.2"
        );
        assert_eq!(
            js_number_to_string(-10_410_143_782_233.063),
            "-10410143782233.062"
        );
        assert_eq!(
            js_number_to_string(122_114_458_916_343.63),
            "122114458916343.62"
        );
    }

    #[test]
    fn nat_l1_01_float_notation_boundaries() {
        let cases: &[(f64, &str)] = &[
            (1e20, "100000000000000000000"),
            (1.5e21, "1.5e+21"),
            (5e21, "5e+21"),
            (1e100, "1e+100"),
            (0.000001234, "0.000001234"),
            (2.5e-7, "2.5e-7"),
            (1.5e-323, "1.5e-323"),
            (123.456, "123.456"),
            (100.0, "100"),
            (1234567890123456800.0, "1234567890123456800"),
            (1e15 + 0.5, "1000000000000000.5"),
            (-1.5, "-1.5"),
            (0.5, "0.5"),
            (2.0, "2"),
        ];
        for (x, expected) in cases {
            assert_eq!(js_number_to_string(*x), *expected, "x {x}");
        }
    }

    // ---- NAT-L1-01: canonical 结构向量 ----

    #[test]
    fn nat_l1_01_struct_vectors() {
        let cases: &[(&str, &str)] = &[
            (
                r#"{"b":1,"a":{"d":4,"c":3}}"#,
                r#"{"a":{"c":3,"d":4},"b":1}"#,
            ),
            ("[3,1,2]", "[3,1,2]"),
            ("[0.1,1e21,-0]", "[0.1,1e+21,0]"),
            (
                r#"{"s":"a\"b\\c\nd\u0001e"}"#,
                r#"{"s":"a\"b\\c\nd\u0001e"}"#,
            ),
            ("{}", "{}"),
            ("[]", "[]"),
            (
                r#"{"a":null,"b":[null,true,false]}"#,
                r#"{"a":null,"b":[null,true,false]}"#,
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(
                canonical_stringify_json_text(input).unwrap(),
                *expected,
                "input {input}"
            );
            // Value 路径与文本路径一致（无孤代理/溢出时）
            assert_eq!(canonical_stringify(&v(input)), *expected, "value {input}");
        }
    }

    #[test]
    fn nat_l1_01_utf16_key_order() {
        // 😀 首单元 0xD83D < U+FFFD：UTF-16 序中 😀 在前（UTF-8 字节序相反）
        let input = "{\"\\ufffd\":2,\"\\ud83d\\ude00\":1}";
        let expected = "{\"😀\":1,\"�\":2}";
        assert_eq!(canonical_stringify_json_text(input).unwrap(), expected);
        assert_eq!(canonical_stringify(&v(input)), expected);
    }

    #[test]
    fn nat_l1_01_unicode_raw_and_escapes() {
        assert_eq!(
            canonical_stringify_json_text(r#"{"s":"中文😀"}"#).unwrap(),
            r#"{"s":"中文😀"}"#
        );
        // 控制字符短转义与 \u00XX 小写十六进制；DEL 不转义
        let val = Value::String("a\u{08}\u{0c}\n\r\t\u{01}\u{1f}\u{7f}b".to_string());
        assert_eq!(
            canonical_stringify(&val),
            r#""a\b\f\n\r\t\u0001\u001f"#.to_string() + "\u{7f}b\""
        );
    }

    #[test]
    fn nat_l1_01_lone_surrogate_preserved_in_text_path() {
        assert_eq!(
            canonical_stringify_json_text(r#"{"s":"\ud800"}"#).unwrap(),
            r#"{"s":"\ud800"}"#
        );
        assert_eq!(
            canonical_stringify_json_text(r#"{"s":"\udc00x\ud800"}"#).unwrap(),
            r#"{"s":"\udc00x\ud800"}"#
        );
        // 配对代理正常解码为星平面字符
        assert_eq!(
            canonical_stringify_json_text(r#"{"s":"\ud83d\ude00"}"#).unwrap(),
            "{\"s\":\"😀\"}"
        );
        // TD-050(4)：Value 路径具名 fail-closed 拒绝（禁止静默替换为 U+FFFD）
        let err = parse_json(r#"{"s":"\ud800"}"#).expect_err("lone surrogate rejected");
        assert!(err.contains("lone surrogate"), "{err}");
    }

    #[test]
    fn td050_lone_surrogate_boundary_matrix() {
        // 文本 canonical 路径与 TS 逐字一致（保留并转义）；Value 路径全部具名拒绝。
        let cases: &[(&str, &str)] = &[
            (r#"{"s":"\ud800"}"#, r#"{"s":"\ud800"}"#),
            (r#"{"s":"\udc00"}"#, r#"{"s":"\udc00"}"#),
            (r#"{"s":"a\ud800b"}"#, r#"{"s":"a\ud800b"}"#),
            (r#"{"s":"\ud800\ud800"}"#, r#"{"s":"\ud800\ud800"}"#),
            // 反序对（低代理在前）不是合法配对：两单元各自孤代理保留
            (r#"{"s":"\udc00\ud800"}"#, r#"{"s":"\udc00\ud800"}"#),
            (r#"{"s":"\ud83dx"}"#, r#"{"s":"\ud83dx"}"#),
            (r#"["\ud800"]"#, r#"["\ud800"]"#),
            (r#"{"\ud800":1}"#, r#"{"\ud800":1}"#),
        ];
        for (input, expected) in cases {
            assert_eq!(
                canonical_stringify_json_text(input).unwrap(),
                *expected,
                "text path {input}"
            );
            let err = parse_json(input).expect_err("Value path must fail closed");
            assert!(err.contains("lone surrogate"), "{input}: {err}");
        }
        // 合法配对双路径一致
        assert_eq!(v(r#""\ud83d\ude00""#), Value::String("😀".into()));
        assert_eq!(
            canonical_stringify(&v(r#""\ud83d\ude00""#)),
            canonical_stringify_json_text(r#""\ud83d\ude00""#).unwrap()
        );
    }

    #[test]
    fn td050_float_parse_three_way_consistency() {
        // 解析→canonical→哈希三一致：Value 路径与文本路径同 canonical 同哈希，
        // 含溢出（→null）与次正规/舍入边界。TS 对照向量全量在 td050 金标包。
        let cases: &[(&str, &str)] = &[
            ("0", "0"),
            ("-0", "0"),
            ("1", "1"),
            ("-1", "-1"),
            ("9007199254740991", "9007199254740991"),
            ("9007199254740993", "9007199254740992"),
            ("-9007199254740993", "-9007199254740992"),
            ("123456789012345678901234567890", "1.2345678901234568e+29"),
            ("0.1", "0.1"),
            ("0.30000000000000004", "0.30000000000000004"),
            ("1e21", "1e+21"),
            ("999999999999999900000", "999999999999999900000"),
            ("1e-6", "0.000001"),
            ("1e-7", "1e-7"),
            ("1E5", "100000"),
            ("1e+5", "100000"),
            ("1.5E-7", "1.5e-7"),
            ("0e999", "0"),
            ("-0e999", "0"),
            ("1e005", "100000"),
            ("5e-324", "5e-324"),
            ("4.9e-324", "5e-324"),
            ("2.4e-324", "0"),
            ("2.5e-324", "5e-324"),
            ("1e-323", "1e-323"),
            ("1.5e-323", "1.5e-323"),
            ("2.2250738585072009e-308", "2.225073858507201e-308"),
            ("2.2250738585072014e-308", "2.2250738585072014e-308"),
            ("1.7976931348623157e308", "1.7976931348623157e+308"),
            ("1e309", "null"),
            ("-1e309", "null"),
            ("1e999", "null"),
            ("1e-999", "0"),
            ("-1e-999", "0"),
            ("4503599627370496.5", "4503599627370496"),
            ("4503599627370497.5", "4503599627370498"),
            ("0.49999999999999994", "0.49999999999999994"),
            ("1.5e-300", "1.5e-300"), // TD-050(1) serde_json 1-ulp 原始失败样本回归
        ];
        for (input, expected) in cases {
            let text_canon = canonical_stringify_json_text(input).unwrap();
            assert_eq!(text_canon, *expected, "text {input}");
            let value = v(input);
            assert_eq!(canonical_stringify(&value), *expected, "value {input}");
            assert_eq!(
                state_hash(&value),
                state_hash_json_text(input).unwrap(),
                "hash {input}"
            );
            assert_eq!(state_hash(&value), sha256_hex(expected.as_bytes()));
        }
        // 次正规位级：最小次正规数 bits == 1
        assert_eq!(v("5e-324").as_f64().unwrap().to_bits(), 1);
        assert_eq!(v("1e-323").as_f64().unwrap().to_bits(), 2);
    }

    #[test]
    fn td050_float_parse_rejections() {
        // TS JSON.parse 同样拒绝的字面量/畸形数字（NaN/Infinity 非 JSON 数字）。
        for input in [
            "NaN",
            "Infinity",
            "-Infinity",
            "+1",
            ".5",
            "1.",
            "01",
            "1e",
            "1e+",
            "0x10",
            "1_000",
            "--1",
            "1..2",
            "",
            "-",
            "1e999x",
        ] {
            assert!(
                parse_json(input).is_err(),
                "Value path must reject {input:?}"
            );
            assert!(
                canonical_stringify_json_text(input).is_err(),
                "text path must reject {input:?}"
            );
        }
    }

    #[test]
    fn nat_l1_01_canonical_scene_golden() {
        // TS 真实实现实测金标（serialize.ts canonicalStringify/stateHash）
        let scene = v(
            r#"{"formatVersion":2,"sceneId":"s1","name":"测试场景","settings":{"gravity":9.8,"racing":null,"nested":{"z":1,"a":[1,0.1,1e21,1e-7,-0]}},"entities":{"e1":{"id":"e1","name":"Hero","parentId":null,"tags":["a","b"],"components":{"Transform":{"position":{"x":1.5,"y":-0,"z":123456789.123456789}},"Custom":{"keep":9007199254740993,"tiny":5e-324,"big":1.7976931348623157e308}}},"e2":{"id":"e2","name":"NPC \"quoted\" \\ \n","parentId":"e1","tags":[],"components":{}}},"terrain":{"heights":{}},"unknownTop":{"deep":[true,null,"x"]}}"#,
        );
        let expected = r#"{"entities":{"e1":{"components":{"Custom":{"big":1.7976931348623157e+308,"keep":9007199254740992,"tiny":5e-324},"Transform":{"position":{"x":1.5,"y":0,"z":123456789.12345679}}},"id":"e1","name":"Hero","parentId":null,"tags":["a","b"]},"e2":{"components":{},"id":"e2","name":"NPC \"quoted\" \\ \n","parentId":"e1","tags":[]}},"formatVersion":2,"name":"测试场景","sceneId":"s1","settings":{"gravity":9.8,"nested":{"a":[1,0.1,1e+21,1e-7,0],"z":1},"racing":null},"terrain":{"heights":{}},"unknownTop":{"deep":[true,null,"x"]}}"#;
        assert_eq!(canonical_stringify(&scene), expected);
        assert_eq!(
            state_hash(&scene),
            "2caa07513505c70326aafa47d518656ca9cd55facaf720790af4725a4c9e6bc6"
        );
    }

    #[test]
    fn nat_l1_01_key_order_insertion_independent() {
        let a = v(r#"{"x":1,"y":{"b":2,"a":3}}"#);
        let b = v(r#"{"y":{"a":3,"b":2},"x":1}"#);
        assert_eq!(canonical_stringify(&a), canonical_stringify(&b));
        assert_eq!(state_hash(&a), state_hash(&b));
    }

    // ---- NAT-L1-02: 指纹/哈希向量 ----

    #[test]
    fn nat_l1_02_sha256_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        let million_a = vec![b'a'; 1_000_000];
        assert_eq!(
            sha256_hex(&million_a),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
    }

    #[test]
    fn nat_l1_02_crc32_vectors() {
        assert_eq!(crc32(b"123456789"), 0xcbf43926);
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"abc"), 0x352441c2);
    }

    #[test]
    fn nat_l1_02_state_hash_text_path() {
        // 文本路径与 Value 路径对同一场景同哈希
        let text = r#"{"b":1,"a":[0.1,1e21]}"#;
        assert_eq!(state_hash_json_text(text).unwrap(), state_hash(&v(text)));
        assert_eq!(
            state_hash(&v("{}")),
            sha256_hex(b"{}"),
            "stateHash = sha256(canonical)"
        );
    }

    // ---- delta ----

    #[test]
    fn nat_l1_01_delta_golden() {
        // TS delta.ts 实测金标
        let before = v(r#"{"a":1,"b":{"x":1,"y":2},"c":[1,2],"d":"gone"}"#);
        let after = v(r#"{"a":1,"b":{"x":9,"y":2,"z":3},"c":[1,2,3],"e":true}"#);
        let delta = diff_states(&before, &after);
        let delta_json = Value::Array(delta.iter().map(|op| op.to_value()).collect());
        assert_eq!(
            canonical_stringify(&delta_json),
            r#"[{"op":"set","path":["b","x"],"value":9},{"op":"set","path":["b","z"],"value":3},{"op":"set","path":["c"],"value":[1,2,3]},{"op":"delete","path":["d"]},{"op":"set","path":["e"],"value":true}]"#
        );
        assert!(deep_equal(&apply_delta(&before, &delta), &after));
        let inverse = invert_delta(&before, &delta);
        let inverse_json = Value::Array(inverse.iter().map(|op| op.to_value()).collect());
        assert_eq!(
            canonical_stringify(&inverse_json),
            r#"[{"op":"delete","path":["e"]},{"op":"set","path":["d"],"value":"gone"},{"op":"set","path":["c"],"value":[1,2]},{"op":"delete","path":["b","z"]},{"op":"set","path":["b","x"],"value":1}]"#
        );
        assert!(deep_equal(&apply_delta(&after, &inverse), &before));
    }

    #[test]
    fn delta_roundtrip_nested_scene() {
        let before = v(
            r#"{"entities":{"e1":{"components":{"Transform":{"position":{"x":0,"y":0}}}},"e2":{"components":{}}},"settings":{"a":1}}"#,
        );
        let after = v(
            r#"{"entities":{"e1":{"components":{"Transform":{"position":{"x":5,"y":0},"extra":true}}}},"settings":{"a":1,"b":[1,2]}}"#,
        );
        let delta = diff_states(&before, &after);
        assert!(deep_equal(&apply_delta(&before, &delta), &after));
        // 原地版同结果
        let mut in_place = before.clone();
        apply_delta_in_place(&mut in_place, &delta);
        assert!(deep_equal(&in_place, &after));
        // 逆增量还原
        let inverse = invert_delta(&before, &delta);
        assert!(deep_equal(&apply_delta(&after, &inverse), &before));
        // 等值 → 空 delta
        assert!(diff_states(&before, &before.clone()).is_empty());
    }

    #[test]
    fn delta_root_and_array_semantics() {
        // 非对象根：整值 set 于根路径；apply 根 set 立即返回
        let d = diff_states(&v("[1,2]"), &v(r#"{"a":1}"#));
        assert_eq!(d.len(), 1);
        assert!(d[0].path.is_empty() && d[0].is_set());
        assert!(deep_equal(&apply_delta(&v("[1,2]"), &d), &v(r#"{"a":1}"#)));
        // 数组整体 set（不逐元素）
        let d2 = diff_states(&v(r#"{"c":[1,2]}"#), &v(r#"{"c":[1,3]}"#));
        assert_eq!(d2.len(), 1);
        assert_eq!(d2[0].path, vec!["c".to_string()]);
        // apply 中间段非对象 → 以 {} 替换后深入（TS 同）
        let state = v(r#"{"a":5}"#);
        let op = DeltaOp::set(vec!["a".into(), "b".into()], v("7"));
        assert!(deep_equal(
            &apply_delta(&state, &[op]),
            &v(r#"{"a":{"b":7}}"#)
        ));
        // in_place 跳过根 op（TS 同）
        let mut s2 = v(r#"{"a":1}"#);
        apply_delta_in_place(&mut s2, &[DeltaOp::set(vec![], v("9"))]);
        assert!(deep_equal(&s2, &v(r#"{"a":1}"#)));
    }

    #[test]
    fn delta_deep_equal_number_semantics() {
        assert!(deep_equal(&v("1"), &v("1.0")));
        assert!(deep_equal(&v("-0"), &v("0")));
        assert!(deep_equal(&v("9007199254740993"), &v("9007199254740992")));
        assert!(!deep_equal(&v("1"), &v("2")));
        assert!(!deep_equal(&v(r#"{"a":1}"#), &v(r#"{"a":1,"b":2}"#)));
        assert!(!deep_equal(&v("[1,2]"), &v("[2,1]")));
        assert!(!deep_equal(&v("null"), &v("0")));
    }

    #[test]
    fn delta_get_at_path_and_op_json_roundtrip() {
        let root = v(r#"{"a":{"b":{"c":42}},"arr":[1,2]}"#);
        assert_eq!(
            get_at_path(&root, &["a".into(), "b".into(), "c".into()]),
            Some(&v("42"))
        );
        assert_eq!(get_at_path(&root, &[]), Some(&root));
        assert_eq!(get_at_path(&root, &["arr".into(), "0".into()]), None);
        assert_eq!(get_at_path(&root, &["missing".into()]), None);

        let op = DeltaOp::set(vec!["x".into()], Value::Null);
        let back = DeltaOp::from_value(&op.to_value()).expect("roundtrip");
        assert_eq!(back, op);
        assert_eq!(back.value, Some(Value::Null));
        let del = DeltaOp::delete(vec!["x".into()]);
        assert_eq!(DeltaOp::from_value(&del.to_value()), Some(del));
        assert_eq!(DeltaOp::from_value(&v(r#"{"op":"set","path":[]}"#)), None);
        assert_eq!(DeltaOp::from_value(&v(r#"{"op":"move","path":[]}"#)), None);
    }

    // ---- JSON 文本解析 ----

    #[test]
    fn json_parse_semantics() {
        // 重复键后值胜出
        assert_eq!(v(r#"{"a":1,"a":2}"#)["a"], v("2"));
        // 转义与代理对
        assert_eq!(v(r#""\ud83d\ude00""#), Value::String("😀".into()));
        assert_eq!(v(r#""a\/b""#), Value::String("a/b".into()));
        // 数字 f64 舍入
        assert_eq!(canonical_stringify(&v("1e2")), "100");
        assert_eq!(canonical_stringify(&v("-0.5e-1")), "-0.05");
        // 非法输入具名拒绝
        assert!(parse_json("{").is_err());
        assert!(parse_json("[1,]").is_err());
        assert!(parse_json(r#"{"a":}"#).is_err());
        assert!(parse_json("01").is_err());
        // TD-050(1)：溢出映射为 Null（canonical 等价），不再拒绝
        assert_eq!(v("1e999"), Value::Null);
        assert_eq!(v("-1e999"), Value::Null);
        assert!(parse_json("tru").is_err());
        assert!(parse_json("{} extra").is_err());
        assert!(parse_json("\"\u{01}\"").is_err());
        // 深度上限
        let deep = "[".repeat(2000) + &"]".repeat(2000);
        assert!(parse_json(&deep).is_err());
    }

    #[test]
    fn json_canonical_roundtrip_stability() {
        // canonical 输出再解析再 canonical 恒等（WAL 帧哈希往返稳定性根基）
        let samples = [
            r#"{"z":[1,0.1,1e21,1e-7,-0,5e-324],"a":{"中文":"值","😀":true}}"#,
            r#"{"n":9007199254740993,"m":123456789.123456789}"#,
            r#"[[[[1]]],{"k":null}]"#,
        ];
        for s in samples {
            let c1 = canonical_stringify_json_text(s).unwrap();
            let c2 = canonical_stringify_json_text(&c1).unwrap();
            assert_eq!(c1, c2, "sample {s}");
            assert_eq!(state_hash_json_text(s).unwrap(), state_hash(&v(s)));
        }
    }

    #[test]
    fn js_json_stringify_key_order_matches_js() {
        // 向量经 Node JSON.stringify 实测（TD-050(5)）：下标键数值升序
        // 在前（4294967294 为最大下标键），其余插入序；"01" 与
        // "4294967295" 非下标键、留在插入序段。
        let o = v(r#"{"b":1,"2":2,"a":3,"10":4,"1":5,"01":6,"4294967295":7,"4294967294":8}"#);
        assert_eq!(
            js_json_stringify(&o),
            r#"{"1":5,"2":2,"10":4,"4294967294":8,"b":1,"a":3,"01":6,"4294967295":7}"#
        );
        // 嵌套对象同样键序敏感（与 canonical 排序形不同）。
        assert_eq!(
            js_json_stringify(&v(r#"{"x":{"b":1,"a":2}}"#)),
            r#"{"x":{"b":1,"a":2}}"#
        );
        assert_ne!(
            js_json_stringify(&v(r#"{"x":{"b":1,"a":2}}"#)),
            js_json_stringify(&v(r#"{"x":{"a":2,"b":1}}"#))
        );
        // 标量/数组与 JSON.stringify 一致。
        assert_eq!(
            js_json_stringify(&v(r#"[1,"a",null,true,0.1]"#)),
            r#"[1,"a",null,true,0.1]"#
        );
        assert_eq!(js_json_stringify(&Value::Null), "null");
    }
}
