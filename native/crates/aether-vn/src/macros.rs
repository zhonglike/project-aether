//! 宏展开（TS `macros.ts` 逐字镜像）：具名可复用行序列 + `${param}`
//! 替换。展开是纯 story→story 变换，在校验与运行时之前执行，系统其余
//! 部分永不见宏调用。嵌套宏递归展开（深度上限 8）。
//!
//! 替换面（TS `substLine`）：textKey / text / speaker / call /
//! effects.flag 与 effects 的字符串值。缺失参数保留 `${name}` 原样并
//! 记 issue；未知宏记 issue 且该行被丢弃（TS 同行为）。

use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub struct MacroIssue {
    pub path: String,
    pub message: String,
}

const MAX_DEPTH: usize = 8;

fn subst(value: &str, args: &serde_json::Map<String, Value>) -> String {
    let mut out = String::with_capacity(value.len());
    let bytes = value.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'$' && i + 1 < bytes.len() && bytes[i + 1] == b'{' {
            let start = i + 2;
            let mut j = start;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if j > start && j < bytes.len() && bytes[j] == b'}' {
                let name = &value[start..j];
                match args.get(name).and_then(|v| v.as_str()) {
                    Some(repl) => out.push_str(repl),
                    None => {
                        out.push_str("${");
                        out.push_str(name);
                        out.push('}');
                    }
                }
                i = j + 1;
                continue;
            }
        }
        // 按 char 推进，避免切碎多字节字符。
        let ch_len = value[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        out.push_str(&value[i..i + ch_len]);
        i += ch_len;
    }
    out
}

fn subst_line(line: &Value, args: &serde_json::Map<String, Value>) -> Value {
    let mut out = line.clone();
    let Some(obj) = out.as_object_mut() else {
        return out;
    };
    if let Some(tk) = obj
        .get("textKey")
        .and_then(|v| v.as_str())
        .map(String::from)
    {
        obj.insert("textKey".into(), Value::String(subst(&tk, args)));
    }
    if let Some(t) = obj.get("text").and_then(|v| v.as_str()).map(String::from) {
        obj.insert("text".into(), Value::String(subst(&t, args)));
    }
    if let Some(sp) = obj
        .get("speaker")
        .and_then(|v| v.as_str())
        .map(String::from)
    {
        obj.insert("speaker".into(), Value::String(subst(&sp, args)));
    }
    if let Some(c) = obj.get("call").and_then(|v| v.as_str()).map(String::from) {
        obj.insert("call".into(), Value::String(subst(&c, args)));
    }
    if let Some(effects) = obj.get_mut("effects").and_then(|v| v.as_array_mut()) {
        for e in effects.iter_mut() {
            if let Some(eo) = e.as_object_mut() {
                if let Some(f) = eo.get("flag").and_then(|v| v.as_str()).map(String::from) {
                    eo.insert("flag".into(), Value::String(subst(&f, args)));
                }
                if let Some(val) = eo.get("value").and_then(|v| v.as_str()).map(String::from) {
                    eo.insert("value".into(), Value::String(subst(&val, args)));
                }
            }
        }
    }
    out
}

fn expand_lines(
    lines: &[Value],
    story: &Value,
    path: &str,
    issues: &mut Vec<MacroIssue>,
    depth: usize,
) -> Vec<Value> {
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let Some(macro_name) = line.get("macro").and_then(|v| v.as_str()) else {
            out.push(line.clone());
            continue;
        };
        let macro_def = story.get("macros").and_then(|m| m.get(macro_name));
        let Some(macro_def) = macro_def else {
            issues.push(MacroIssue {
                path: format!("{path}[{i}]"),
                message: format!("unknown macro \"{macro_name}\""),
            });
            continue;
        };
        if depth >= MAX_DEPTH {
            issues.push(MacroIssue {
                path: format!("{path}[{i}]"),
                message: format!("macro expansion depth exceeded at \"{macro_name}\""),
            });
            continue;
        }
        let empty = serde_json::Map::new();
        let args = line
            .get("args")
            .and_then(|v| v.as_object())
            .unwrap_or(&empty);
        if let Some(params) = macro_def.get("params").and_then(|v| v.as_array()) {
            for p in params {
                if let Some(p) = p.as_str() {
                    if !args.contains_key(p) {
                        issues.push(MacroIssue {
                            path: format!("{path}[{i}]"),
                            message: format!("macro \"{macro_name}\" missing arg \"{p}\""),
                        });
                    }
                }
            }
        }
        let macro_lines = macro_def
            .get("lines")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let expanded: Vec<Value> = macro_lines.iter().map(|l| subst_line(l, args)).collect();
        out.extend(expand_lines(
            &expanded,
            story,
            &format!("{path}[{i}]"),
            issues,
            depth + 1,
        ));
    }
    out
}

/// 展开全部宏调用。返回新故事 Value（输入不变）与具名问题清单。
pub fn expand_macros(story: &Value) -> (Value, Vec<MacroIssue>) {
    let mut issues = Vec::new();
    let has_macros = story
        .get("macros")
        .and_then(|m| m.as_object())
        .map(|o| !o.is_empty())
        .unwrap_or(false);
    let scenes = story
        .get("scenes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if !has_macros {
        // 仍检查引用缺失宏的调用（TS 同行为）。
        for (si, sc) in scenes.iter().enumerate() {
            if let Some(lines) = sc.get("lines").and_then(|v| v.as_array()) {
                for (li, l) in lines.iter().enumerate() {
                    if let Some(m) = l.get("macro").and_then(|v| v.as_str()) {
                        issues.push(MacroIssue {
                            path: format!("scenes[{si}].lines[{li}]"),
                            message: format!("unknown macro \"{m}\""),
                        });
                    }
                }
            }
        }
        return (story.clone(), issues);
    }
    let mut next = story.clone();
    let mut new_scenes = Vec::new();
    for (si, sc) in scenes.iter().enumerate() {
        let mut sc = sc.clone();
        let lines = sc
            .get("lines")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let expanded = expand_lines(
            &lines,
            story,
            &format!("scenes[{si}].lines"),
            &mut issues,
            0,
        );
        if let Some(obj) = sc.as_object_mut() {
            obj.insert("lines".into(), Value::Array(expanded));
        }
        new_scenes.push(sc);
    }
    if let Some(obj) = next.as_object_mut() {
        obj.insert("scenes".into(), Value::Array(new_scenes));
    }
    (next, issues)
}
