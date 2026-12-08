//! 标志存储 + 条件求值（TS `flags.ts` 逐字镜像）。
//!
//! 真值表（与 M14 脚本比较节点同口径）：
//! - 数值比较双边强转 Number；任一侧非数值 → gt/gte/lt/lte 为 false
//!   （不抛错、NaN 永不为真）。
//! - eq/ne 严格类型感知：1 !== "1"，true !== 1。
//! - truthy：已设置且不是 false/0/""；未设置即 falsy。
//! - set/unset 测存在性；ne 在未设置时为 true。

use std::collections::BTreeMap;

use serde_json::Value;

use crate::model::{CmpOp, Condition, FlagEffect, FlagValue, TestOp};

pub type FlagStore = BTreeMap<String, FlagValue>;

/// TS falsy 判定：false | 0（含 -0）| ""。
fn is_falsy_value(current: Option<&FlagValue>) -> bool {
    match current {
        Some(FlagValue::Bool(false)) => true,
        Some(FlagValue::Num(n)) => *n == 0.0,
        Some(FlagValue::Str(s)) => s.is_empty(),
        _ => false,
    }
}

pub fn eval_condition(cond: &Condition, flags: &FlagStore) -> bool {
    match cond {
        Condition::All(items) => items.iter().all(|c| eval_condition(c, flags)),
        Condition::Any(items) => items.iter().any(|c| eval_condition(c, flags)),
        Condition::Not(inner) => !eval_condition(inner, flags),
        Condition::Test { flag, op } => {
            let present = flags.contains_key(flag);
            let current = flags.get(flag);
            match op {
                TestOp::Set => present,
                TestOp::Unset => !present,
                TestOp::Truthy => present && !is_falsy_value(current),
                TestOp::Falsy => !present || is_falsy_value(current),
            }
        }
        Condition::Cmp { flag, op, value } => {
            let present = flags.contains_key(flag);
            let current = flags.get(flag);
            match op {
                CmpOp::Eq => present && current == Some(value),
                CmpOp::Ne => !present || current != Some(value),
                CmpOp::Gt | CmpOp::Gte | CmpOp::Lt | CmpOp::Lte => {
                    if !present {
                        return false;
                    }
                    let a = current.map(|c| c.js_number()).unwrap_or(f64::NAN);
                    let b = value.js_number();
                    if !a.is_finite() || !b.is_finite() {
                        return false;
                    }
                    match op {
                        CmpOp::Gt => a > b,
                        CmpOp::Gte => a >= b,
                        CmpOp::Lt => a < b,
                        _ => a <= b,
                    }
                }
            }
        }
    }
}

pub fn apply_effects(effects: &[FlagEffect], flags: &mut FlagStore) {
    for e in effects {
        if !e.add {
            flags.insert(e.flag.clone(), e.value.clone());
        } else {
            let cur = flags.get(&e.flag).map(|v| v.js_number()).unwrap_or(0.0);
            let delta = e.value.js_number();
            let cur = if cur.is_finite() { cur } else { 0.0 };
            let delta = if delta.is_finite() { delta } else { 0.0 };
            flags.insert(e.flag.clone(), FlagValue::Num(cur + delta));
        }
    }
}

/// 标志 → JSON 对象（键序由 canonical 序列化统一排序，此处用
/// BTreeMap 保证确定性输出）。
pub fn flags_to_value(flags: &FlagStore) -> Value {
    let mut map = serde_json::Map::new();
    for (k, v) in flags {
        map.insert(k.clone(), v.to_value());
    }
    Value::Object(map)
}

/// JSON 对象 → 标志存储（非 number/string/boolean 值丢弃，TS 同口径）。
pub fn flags_from_value(obj: Option<&Value>) -> FlagStore {
    let mut flags = FlagStore::new();
    if let Some(map) = obj.and_then(|v| v.as_object()) {
        for (k, v) in map {
            if let Some(fv) = FlagValue::from_value(v) {
                flags.insert(k.clone(), fv);
            }
        }
    }
    flags
}
